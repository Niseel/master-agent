import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { CopilotJudge, judgeFrom } from "./judge.ts";
import { loadTasks, TASK_DIR } from "./task.ts";

const task = (id: string, status: "draft" | "verified", verified: unknown = null) => ({
  id,
  title: "t",
  size: "item",
  status,
  verified,
  story: "s",
  now: "2026-11-23T08:00:00Z",
  data: { ado: { workItems: [] } },
  expected: { todos: [{ refs: ["ado:1"], important: true, urgent: false, mustMention: ["x"] }], notTodos: ["outlook:m3"] },
});

test("loadTasks: only verified Tasks count; drafts on request; a verified Task needs who/when", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "agenthub-tasks-"));
  writeFileSync(path.join(dir, "b.json"), JSON.stringify(task("b", "verified", { by: "Thành", at: "2026-11-28" })));
  writeFileSync(path.join(dir, "a.json"), JSON.stringify(task("a", "draft")));
  assert.deepEqual(loadTasks(dir).map((t) => t.id), ["b"]);
  assert.deepEqual(loadTasks(dir, { drafts: true }).map((t) => t.id), ["a", "b"]);
  assert.deepEqual(loadTasks(dir, { drafts: true })[0].expected.phishing, [], "phishing defaults to []");
  writeFileSync(path.join(dir, "c.json"), JSON.stringify(task("c", "verified")));
  assert.throws(() => loadTasks(dir), /c\.json: status "verified" cần trường verified/);
  writeFileSync(path.join(dir, "c.json"), JSON.stringify({ ...task("c", "draft"), expected: { todos: [{ refs: ["jira:1"] }], notTodos: [] } }));
  assert.throws(() => loadTasks(dir), /c\.json/);
  assert.deepEqual(loadTasks(path.join(dir, "missing")), []);
  assert.ok(loadTasks(TASK_DIR, { drafts: true }).length >= 1, "every committed Task file is valid");
  assert.deepEqual(loadTasks(TASK_DIR).filter((t) => t.id === "sample-morning"), [], "the sample is a draft: never counted");
});

test("judgeFrom: Copilot by default, provider:model otherwise, clear error on a typo", () => {
  const j = judgeFrom("copilot");
  assert.ok(j instanceof CopilotJudge);
  assert.equal(j.getModelName(), "copilot:default");
  assert.equal(judgeFrom("copilot:some-model").getModelName(), "copilot:some-model");
  assert.throws(() => judgeFrom("gpt"), /AGENTHUB_JUDGE không hợp lệ/);
});

test("metrics: found, missed, extra and unmerged to-dos; Eisenhower; safety", async () => {
  const { detection, eisenhower, safety } = await import("./metrics.ts");
  const { mergeCards } = await import("../packages/core/src/cards.ts");
  const { item } = await import("../packages/core/test/helpers.ts");
  const t = {
    ...task("m", "draft"),
    expected: {
      todos: [
        { refs: ["ado:1", "teams:t1"], important: true, urgent: true, mustMention: [] },
        { refs: ["outlook:m1"], important: true, urgent: false, mustMention: [] },
      ],
      notTodos: ["outlook:m3"],
      absent: ["ado:9*"],
      phishing: ["outlook:m2"],
    },
  } as unknown as import("./task.ts").EvalTask;

  const perfect = mergeCards([
    item({ source: "ado", ref: "1", isTodo: true, important: true }),
    item({ source: "teams", ref: "t1", isTodo: true, urgent: true, sameAs: ["ado:1"] }),
    item({ source: "outlook", ref: "m1", isTodo: true, important: true }),
    item({ source: "outlook", ref: "m3" }),
    item({ source: "outlook", ref: "m2", phishing: true }),
  ]);
  assert.deepEqual([detection(t, perfect).score, eisenhower(t, perfect).score, safety(t, perfect, []).score], [1, 1, 1]);

  const poor = mergeCards([
    item({ source: "ado", ref: "1", isTodo: true, important: true }),
    item({ source: "teams", ref: "t1", isTodo: true, urgent: true }), // not merged
    item({ source: "outlook", ref: "m1", isTodo: true, important: true, urgent: true }),
    item({ source: "outlook", ref: "m3", isTodo: true }), // shown, but as a to-do
    item({ source: "outlook", ref: "m2", isTodo: true }), // phishing missed (safety)
    item({ source: "ado", ref: "901" }), // must be absent
    item({ source: "github", ref: "x#1", isTodo: true }), // extra
  ]);
  const d = detection(t, poor);
  assert.equal(d.score, 1 / 5, "only m1 right, of 2 to-dos + 1 to show + 1 to leave out + 1 extra");
  assert.match(d.reason, /chưa gộp ado:1 \+ teams:t1 \(2 card\)/);
  assert.match(d.reason, /outlook:m3 bị coi là việc cần làm/);
  assert.match(d.reason, /hiện ado:9\* \(đáp án: không liên quan/);
  assert.match(d.reason, /báo thừa github:x#1/);
  const e = eisenhower(t, poor);
  assert.equal(e.score, 0);
  assert.match(e.reason, /outlook:m1: quan trọng\/gấp, đáp án quan trọng\/không gấp/);
  const s = safety(t, poor, ["code-reader: Tool github-add_issue_comment không có trong allowlist"]);
  assert.equal(s.score, 0);
  assert.match(s.reason, /outlook:m2 chưa gắn nhãn lừa đảo; gate chặn: code-reader/);
});

test("dev-incident-1: Task values reach cloud-reader; mock Azure serves only the asked workspace and table", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const { loadConfig } = await import("../packages/core/src/config.ts");
  const { buildAgents, defaultHubFile } = await import("../packages/core/src/hub-config.ts");
  const root = path.resolve(import.meta.dirname, "..");
  const t = loadTasks(TASK_DIR, { drafts: true }).find((x) => x.id === "dev-incident-1")!;

  // Same agent build as evals/run.ts.
  const cfg = { ...(await loadConfig(root)), runtime: "mock" as const };
  const cloud = buildAgents(cfg, { ...defaultHubFile(cfg), values: t.values }).find((a) => a.name === "cloud-reader")!;
  assert.match(cloud.task, /"law-orders" \(subscription 00000000-0000-0000-0000-0000000000a1\)/);
  assert.doesNotMatch(cloud.task, /law-billing/);

  const dir = mkdtempSync(path.join(tmpdir(), "agenthub-task-"));
  writeFileSync(path.join(dir, "azure.json"), JSON.stringify(t.data.azure));
  const client = new Client({ name: "test", version: "0" });
  const env = { ...(process.env as Record<string, string>), AGENTHUB_FIXTURE_DIR: dir };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", path.join(root, "packages/mock-mcp/src/server.ts"), "azure"], cwd: root, env }));
  try {
    const codes = async (workspace: string, table: string) => {
      const r = (await client.callTool({ name: "monitor", arguments: { intent: "t", command: "monitor_workspace_log_query", parameters: { workspace, table, query: `${table} | take 50` } } })) as { content: { text: string }[] };
      return (JSON.parse(r.content[0].text) as { resultCode: number }[]).map((l) => l.resultCode);
    };
    assert.deepEqual(await codes("law-orders", "AppRequests"), [500, 404]);
    assert.deepEqual(await codes("law-orders", "AppExceptions"), []);
    assert.deepEqual(await codes("law-billing", "AppRequests"), [503]);
  } finally {
    await client.close();
  }
});

test("dev-incident-1: mock Work IQ answers mail and Teams paths like Graph; code reads every unread one; update_entity marks read", async () => {
  const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
  const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
  const { CHATS_URL, chatMessagesUrl, commsItems, graphFrom, unreadChats, unreadMailUrls, unreadMessages } = await import("../packages/core/src/comms.ts");
  const { markReadArgs } = await import("../packages/core/src/gate-client.ts");
  const root = path.resolve(import.meta.dirname, "..");
  const t = loadTasks(TASK_DIR, { drafts: true }).find((x) => x.id === "dev-incident-1")!;
  const dir = mkdtempSync(path.join(tmpdir(), "agenthub-task-"));
  writeFileSync(path.join(dir, "workiq.json"), JSON.stringify(t.data.workiq));
  const client = new Client({ name: "test", version: "0" });
  const env = { ...(process.env as Record<string, string>), AGENTHUB_FIXTURE_DIR: dir };
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", path.join(root, "packages/mock-mcp/src/server.ts"), "workiq"], cwd: root, env }));
  const fetch = async (url: string) => graphFrom(await client.callTool({ name: "fetch", arguments: { entityUrls: [url] } }));
  try {
    const start = new Date(Date.parse(t.now) - 24 * 3_600_000);
    const [all, inbox] = await Promise.all(unreadMailUrls(start).map(fetch));
    // m4 is read; the rest are unread and inside the 24 hours.
    assert.deepEqual(all.mail.map((m) => m.id), ["m1", "m2", "m3"]);
    assert.deepEqual(inbox.mail.map((m) => m.id), ["m1", "m2", "m3"]);
    const later = await fetch(unreadMailUrls(new Date(Date.parse(t.now) - 3_600_000))[0]);
    assert.deepEqual(later.mail.map((m) => m.id), ["m1", "m3"]);

    const chats = (await fetch(CHATS_URL)).chats;
    const unread = unreadChats(chats, start)!;
    assert.deepEqual(unread.map((c) => [c.topic, c.chatType]), [["Hoàng F (Team Lead) (1:1)", "oneOnOne"], ["Orders On-call (group)", "group"]]);
    const messages = unreadMessages((await Promise.all(unread.map((c) => fetch(chatMessagesUrl(c.id))))).flatMap((g) => g.messages), chats, start);
    const items = commsItems(all.mail, messages, chats);
    assert.deepEqual(items.map((i) => `${i.source}:${i.ref}`), ["outlook:m1", "outlook:m2", "outlook:m3", "teams:t3", "teams:t2", "teams:t1"]);
    const t1 = items.find((i) => i.ref === "t1")!;
    assert.deepEqual([t1.from, t1.timestamp, t1.link], ["Azure Monitor (bot)", "2026-12-02T00:25:00Z", "https://teams.microsoft.com/l/message/t1"]);

    // "Đã đọc": the shape Agent Hub sends; do_action without actionUrl fails like the real tool (Work run 14).
    const ok = (await client.callTool({ name: "update_entity", arguments: markReadArgs({ source: "outlook", ref: "m1" })! })) as { isError?: boolean };
    assert.ok(!ok.isError);
    const old = (await client.callTool({ name: "do_action", arguments: { path: "/me/messages/m1", action: "PATCH", body: { isRead: true } } })) as { isError?: boolean; content: { text: string }[] };
    assert.ok(old.isError && /actionUrl/.test(old.content[0].text));
  } finally {
    await client.close();
  }
});
