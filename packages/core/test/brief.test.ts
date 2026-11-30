import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readerAgents } from "../src/agents.ts";
import { AgentResult, type BriefItem } from "../src/brief.ts";
import { item } from "./helpers.ts";
import { mergeCards } from "../src/cards.ts";
import { loadConfig } from "../src/config.ts";
import type { HubEvent } from "../src/events.ts";
import { hint, isBlocking, renderReport, saveReport, summarize } from "../src/report.ts";
import { MockRuntime } from "../src/runtime/mock.ts";

const root = path.resolve(import.meta.dirname, "../../..");


test("BriefItem schema rejects bad items", () => {
  assert.equal(AgentResult.safeParse({ items: [{ source: "azure", title: "x", priority: "urgent" }] }).success, false);
  assert.equal(AgentResult.safeParse({ items: [] }).success, true);
});

async function run(scenario: string) {
  process.env.AGENTHUB_RUNTIME = "mock";
  process.env.AGENTHUB_SCENARIO = scenario;
  const cfg = await loadConfig(root);
  const rt = new MockRuntime(cfg);
  const events: HubEvent[] = [];
  for await (const e of rt.run({ prompt: "check việc", agents: readerAgents(cfg), budget: 5 })) events.push(e);
  return events;
}

test("mock e2e: write tools from readers are denied (no approval queue), results valid", async () => {
  const ev = await run("brief-ok");
  const blocked = ev.find((e) => e.type === "tool.started" && e.tool === "do_action") as { callId: string } | undefined;
  assert.ok(blocked);
  const done = ev.find((e) => e.type === "tool.completed" && e.callId === blocked.callId) as { ok: boolean; error?: string };
  assert.equal(done.ok, false);
  assert.match(done.error!, /^Denied by preToolUse hook: Tool workiq-do_action /);
  const write = ev.find((e) => e.type === "tool.started" && e.tool === "add_issue_comment") as { callId: string };
  const writeDone = ev.find((e) => e.type === "tool.completed" && e.callId === write.callId) as { ok: boolean; error?: string };
  assert.match(writeDone.error!, /^Denied by preToolUse hook: Tool github-add_issue_comment /, "a write never waits for a user");
  const items = ev.flatMap((e) => (e.type === "agent.result" ? e.items : []));
  assert.equal(items.length, 12, "the empty item from the fixture is dropped");
  assert.ok(ev.some((e) => e.type === "message" && e.text.startsWith("Bỏ 1 mục rỗng")));
  assert.ok(items.some((i) => i.phishing && /token/.test(i.title)));
});

test("mock e2e: failures don't break the run; bad schema becomes agent.failed", async () => {
  const ev = await run("brief-failures");
  const failed = ev.filter((e) => e.type === "agent.failed").map((e) => (e as { agent: string }).agent);
  assert.deepEqual(failed.sort(), ["board-reader", "cloud-reader", "code-reader", "comms-reader"]);
  assert.equal(ev.filter((e) => e.type === "agent.result").length, 0);
  assert.equal(ev.filter((e) => e.type === "agent.completed").length, 0, "a failed agent does not also complete (as in sdk.ts)");
});

test("report: action items first, links only http(s), HTML escaped", () => {
  const html = renderReport({
    date: "2026-11-23",
    runtime: "mock",
    usedAiCredits: 1,
    maxAiCredits: 5,
    durationMs: 1000,
    failures: { "board-reader": "<b>auth</b>" },
    items: [],
    cards: mergeCards([
      item({ source: "teams", ref: "t1", title: "<script>x</script>", isTodo: true, important: true, urgent: true, link: "javascript:alert(1)", todos: ["<i>bước</i>"] }),
      item({ source: "github", ref: "r#1", title: "PR", link: "https://github.com/x" }),
      item({ source: "outlook", ref: "m9", title: "Gửi token", phishing: true }),
    ]),
  });
  assert.ok(!html.includes("<script>x"));
  assert.ok(!html.includes("<i>bước"));
  assert.ok(!html.includes("javascript:"));
  assert.ok(html.includes("&lt;b&gt;auth"));
  assert.ok(html.indexOf("Nghi lừa đảo") < html.indexOf("<h2>Làm ngay"), "phishing on top");
  assert.ok(html.indexOf("<h2>Làm ngay") < html.indexOf("<h2>Mục khác"), "to-dos before the rest");
});

test("scenario files are valid JSONL", () => {
  for (const f of ["brief-ok", "brief-failures", "brief-auth"]) {
    const text = readFileSync(path.join(root, "fixtures/scenarios", `${f}.jsonl`), "utf8");
    for (const line of text.split("\n").filter(Boolean)) JSON.parse(line);
  }
});

test("mock e2e: EULA / VS30063 tool errors and built-in github-mcp-server are reported", async () => {
  const ev = await run("brief-auth");
  const errors = ev.flatMap((e) => (e.type === "tool.completed" && e.error && !e.error.startsWith("Denied by") ? [e.error] : []));
  assert.ok(errors.some((e) => /EULA/.test(e)) && errors.some((e) => /VS30063/.test(e)));
  const blocked = ev.flatMap((e) => (e.type === "message" && e.text.startsWith("Bị chặn") ? [e.text] : []));
  assert.ok(blocked.some((t) => t.includes("github-mcp-server-get_me")), "built-in GitHub tool blocked");
  assert.ok(blocked.some((t) => t.includes("workiq-accept_eula")), "agent may not accept the EULA itself");

  const html = renderReport({
    date: "2026-11-23",
    runtime: "mock",
    usedAiCredits: 0,
    maxAiCredits: 120,
    durationMs: 0,
    failures: { "comms-reader": `Tool lỗi: ${errors[0]}`, "board-reader": `Tool lỗi: ${errors[1]}` },
    blocked,
    items: [],
    cards: [],
  });
  assert.ok(html.includes("npx -y @microsoft/workiq accept-eula"));
  assert.ok(html.includes("ADO_AZURE_CONFIG_DIR"));
  assert.ok(html.includes("<h2>Đã chặn</h2>"));
});

test("summarize: retried model errors are not failures; blocking errors drop the agent's items", async () => {
  const ok = summarize(await run("brief-ok"));
  assert.equal(ok.items.length, 12);
  assert.deepEqual(ok.failures, {}, "unknown arguments / WIQL / SYN0002 errors were retried");
  // One Azure workspace unreadable (403): a warning, cloud-reader items from the other workspace stay.
  assert.equal(ok.warnings?.length, 1);
  assert.match(ok.warnings![0], /^cloud-reader: .*InsufficientAccessError/);
  assert.ok(ok.items.some((i) => i.source === "azure"));
  const html = renderReport({ date: "2026-11-25", runtime: "mock", maxAiCredits: 120, durationMs: 0, ...ok });
  assert.ok(html.includes("<h2>Cảnh báo</h2>") && html.includes("Log Analytics Reader"));

  const auth = summarize(await run("brief-auth"));
  assert.deepEqual(Object.keys(auth.failures).sort(), ["board-reader", "cloud-reader", "comms-reader"]);
  assert.match(auth.failures["cloud-reader"], /"status":401/, "Azure 401 (revoked az token) is a failure, not a silent ✓");
  assert.match(auth.failures["comms-reader"], /^Tool lỗi: .*EULA/);
  assert.ok(!auth.items.some((i) => /EULA/.test(i.title)), "EULA item only restated the tool error");
  assert.equal(auth.items.length, 1);
  assert.equal(auth.blocked?.length, 4);
  assert.ok(auth.blocked!.some((b) => b.includes("github-list_workflow_runs")), "a guessed tool name is blocked");
  assert.deepEqual(auth.warnings, [], "denied calls are under Đã chặn only, not warnings too");
  const denied = (await run("brief-auth")).flatMap((e) => (e.type === "tool.completed" && e.error?.startsWith("Denied by preToolUse hook: ") ? [e.error] : []));
  assert.equal(denied.length, 4, "mock reports a denied call like the real runtime");
  assert.ok(denied.some((e) => e.includes("github-list ") && e.includes("github-actions_list")), "the model is told which tools it may call");
  assert.equal(auth.usedAiCredits, 4.2);
});

test("report hints: config and model mistakes", () => {
  for (const [error, want] of [
    ["Chưa cấu hình AZURE_SUBSCRIPTION / AZURE_LOG_WORKSPACE", ".env"],
    ["Chưa cấu hình đúng AZURE_SUBSCRIPTION: 1 giá trị cho mọi workspace", ".env"],
    ["Request rejected due to unknown arguments: resource-group", "cloud-reader"],
    ['{"status":400} ErrorCode: BadArgumentError', "KQL"],
    ["Expecting constant value. The error is caused by «SELECT».", "@Follows"],
    ['{"status":403} InsufficientAccessError', "az account get-access-token"],
    ["Could not find workspace 'w2'", "az login"],
    ["ErrorCode: BadArgumentError Inner: SyntaxError SYN0002 Query could not be parsed at 'last'", "lastSeen"],
    [`MCP server 'azure': {"status":401,"message":"Azure credentials not found or unavailable."}`, "az account get-access-token"],
    ["AADSTS50173: The provided grant has expired due to it being revoked (invalid_grant)", "az logout"],
  ]) assert.ok(hint(error)?.includes(want), error);
  assert.equal(isBlocking("Request rejected due to unknown arguments: x"), false);
  assert.equal(isBlocking("VS30063: You are not authorized"), true);
  assert.equal(isBlocking('{"status":403} InsufficientAccessError'), false, "one workspace must not drop the others");
  assert.equal(isBlocking('{"status":401,"message":"Azure credentials not found"}'), true);
});

test("summarize: a tool error that matches no hint is a warning, unless the agent failed anyway", () => {
  const long = "x".repeat(400);
  const s = summarize([
    { type: "tool.started", agent: "code-reader", server: "github", tool: "get_me", callId: "1" },
    { type: "tool.completed", callId: "1", ok: false, error: "upstream connect error (mock)" },
    { type: "tool.started", agent: "code-reader", server: "github", tool: "get_me", callId: "2" },
    { type: "tool.completed", callId: "2", ok: false, error: long },
    { type: "tool.started", agent: "board-reader", server: "ado", tool: "wit_query", callId: "3" },
    { type: "tool.completed", callId: "3", ok: false, error: "something odd (mock)" },
    { type: "agent.failed", agent: "board-reader", error: "Timeout" },
    { type: "agent.result", agent: "code-reader", items: [] },
  ]);
  assert.deepEqual(s.warnings, ["code-reader: upstream connect error (mock)", `code-reader: ${"x".repeat(300)}…`]);
  assert.deepEqual(s.failures, { "board-reader": "Timeout" });
});

test("có gì mới: items not in the last earlier brief (same runtime) are marked; no earlier brief marks nothing", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agenthub-new-"));
  const before = process.env.AGENTHUB_REPORT_DIR;
  process.env.AGENTHUB_REPORT_DIR = dir;
  const cfg = { root, runtime: "mock" as const, maxAiCredits: 120 };
  const wi = (ref: string, title = ref) => item({ source: "ado", ref, title, isTodo: true });
  const result = (items: BriefItem[]): HubEvent[] => [{ type: "agent.result", agent: "board-reader", items }];
  try {
    const day1 = saveReport(cfg, result([wi("1", "A"), wi("2", "B")]), 1, new Date("2026-11-25T08:00:00Z"));
    assert.equal(day1.report.previousDate, undefined);
    assert.ok(existsSync(path.join(dir, "brief-2026-11-25-mock.json")));
    saveReport({ ...cfg, runtime: "byok" }, result([]), 1, new Date("2026-11-26T08:00:00Z")); // other runtime: ignored
    // Same ref, new title = same item. The first run of a day compares with the last run of an earlier day.
    const day2 = saveReport(cfg, result([wi("1", "A (sửa)"), wi("2", "B"), wi("3", "C")]), 1, new Date("2026-11-27T08:00:00Z"));
    assert.equal(day2.report.previousDate, "2026-11-25");
    assert.deepEqual(day2.report.newKeys, ["ado:3"]);
    assert.match(readFileSync(day2.file, "utf8"), /1 mới so với 2026-11-25[\s\S]*<span class="badge new">Mới<\/span>/);
    // A rerun the same day compares with the run before it (Thành, 2026-11-30), named by its time.
    const rerun = saveReport(cfg, result([wi("1"), wi("2"), wi("3"), wi("4", "D")]), 1, new Date("2026-11-27T08:30:00Z"));
    assert.deepEqual([rerun.report.previousDate, rerun.report.previousAt, rerun.report.newKeys], ["2026-11-27", "2026-11-27T08:00:00.000Z", ["ado:4"]]);
    assert.match(readFileSync(rerun.file, "utf8"), /1 mới so với lượt \d\d:\d\d/);
    // A stopped run (Dừng) must not replace the memory with partial items.
    saveReport(cfg, result([]), 1, new Date("2026-11-27T09:00:00Z"), true);
    assert.equal(JSON.parse(readFileSync(path.join(dir, "brief-2026-11-27-mock.json"), "utf8")).items.length, 4);
  } finally {
    process.env.AGENTHUB_REPORT_DIR = before;
  }
});

test("saveReport carry: mail marked read by Agent Hub stays from the last brief (same day too) until done or hidden", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agenthub-carry-"));
  const before = process.env.AGENTHUB_REPORT_DIR;
  process.env.AGENTHUB_REPORT_DIR = dir;
  const cfg = { root, runtime: "mock" as const, maxAiCredits: 120 };
  const comms = (items: BriefItem[]): HubEvent[] => [{ type: "agent.result", agent: "comms-reader", items }];
  const m = (ref: string) => item({ source: "outlook", ref, isTodo: true });
  try {
    saveReport(cfg, comms([m("m1"), m("m2")]), 1, new Date("2026-11-27T08:00:00Z"));
    const marked = new Set(["outlook:m1"]);
    // Later the same day, m1 is no longer unread in Outlook: the run does not see it.
    const again = saveReport(cfg, comms([m("m2")]), 1, new Date("2026-11-27T10:00:00Z"), false, undefined, { marked, states: {} });
    assert.deepEqual(again.report.cards.map((c) => c.key).sort(), ["outlook:m1", "outlook:m2"]);
    const next = saveReport(cfg, comms([]), 1, new Date("2026-11-28T08:00:00Z"), false, undefined, { marked, states: {} });
    assert.deepEqual(next.report.cards.map((c) => c.key), ["outlook:m1"], "still there the next day: it was in the carried brief");
    const done = saveReport(cfg, comms([]), 1, new Date("2026-11-28T09:00:00Z"), false, undefined, { marked, states: { "outlook:m1": { status: "done", at: "x", seen: null } } });
    assert.deepEqual(done.report.cards, [], "gone once done");
  } finally {
    process.env.AGENTHUB_REPORT_DIR = before;
  }
});
