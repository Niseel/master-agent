/**
 * SdkRuntime with a fake Copilot client: no CLI, no model, no MCP server. Replays what Work run 13 saw
 * (docs/issues/2026-11-30-work13-bugs.md): a placeholder item from the model, a doubly prefixed tool name.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { z } from "zod";
import { readerAgents } from "../src/agents.ts";
import { loadConfig } from "../src/config.ts";
import type { HubEvent } from "../src/events.ts";
import { LinkResult } from "../src/links.ts";
import { FORMAT_PROMPT, SdkRuntime } from "../src/runtime/sdk.ts";

const root = path.resolve(import.meta.dirname, "../../..");

type Opts = { mcp: { servers: Record<string, unknown> }; permissions: { onRequest: (r: unknown, i: unknown) => { kind: string } } };
type Reply = string | { items: unknown[] } | { links: unknown[] };

/** One fake session per createSession; `replies`: the model's answers in order, or by prompt. `tool`: the MCP results. */
function fakeClient(replies: Reply[] | ((prompt: string) => Reply), tool: (name: string, args: Record<string, unknown>) => unknown = () => ({ content: [] })) {
  const sends: { prompt: string; schema: boolean }[] = [];
  const requests: { toolName: string; decision: string }[] = [];
  const client = {
    start: async () => {},
    stop: async () => {},
    createSession: async (opts: Opts) => ({
      on: () => () => {},
      abort: async () => {},
      disconnect: async () => {},
      rpc: {
        mcp: {
          list: async () => ({ servers: Object.keys(opts.mcp?.servers ?? {}).map((name) => ({ name, status: "connected" })) }),
          // SDK 2.0.4 at Work: the permission request of a direct call already carries `<server>-<tool>`.
          callTool: async ({ serverName, toolName, arguments: args }: { serverName: string; toolName: string; arguments: Record<string, unknown> }) => {
            const r = opts.permissions.onRequest({ kind: "mcp", serverName, toolName: `${serverName}-${toolName}`, args, readOnly: true, toolTitle: toolName }, { sessionId: "s" });
            requests.push({ toolName: `${serverName}-${toolName}`, decision: r.kind });
            if (r.kind !== "approve-once") throw new Error("Permission denied");
            return tool(toolName, args);
          },
        },
      },
      sendAndWait: async (o: { prompt: string }, schemaOrTimeout?: unknown) => {
        const schema = typeof schemaOrTimeout === "object" && schemaOrTimeout !== null;
        sends.push({ prompt: o.prompt, schema });
        const r = typeof replies === "function" ? replies(o.prompt) : replies.shift();
        if (r === undefined) throw new Error("no reply left");
        if (schema) return (schemaOrTimeout as z.ZodType).parse(typeof r === "string" ? JSON.parse(r) : r);
        return { data: { content: typeof r === "string" ? r : JSON.stringify(r) } };
      },
    }),
  };
  return { client, sends, requests };
}

async function run(
  agentName: string,
  fake: ReturnType<typeof fakeClient>,
  extra: string[] = [],
  ado = { org: "", project: "" },
  pick: { model?: string; effort?: string; agent?: { model?: string; effort?: string } } = {},
) {
  const cfg = { ...(await loadConfig(root)), runtime: "byok" as const, byok: { apiKey: "", baseUrl: "" }, ado };
  const agents = readerAgents(cfg)
    .filter((a) => [agentName, ...extra].includes(a.name))
    .map((a) => ({ ...a, ...pick.agent, missingConfig: undefined, mcpServers: Object.fromEntries(Object.keys(a.mcpServers).map((k) => [k, { type: "stdio", command: "none", tools: ["*"] }])) }));
  const rt = new SdkRuntime(cfg, () => fake.client as never);
  const events: HubEvent[] = [];
  for await (const e of rt.run({ prompt: "check việc", agents: agents as never, budget: 120, window: "24h", now: "2026-12-02T01:30:00Z", model: pick.model, effort: pick.effort })) events.push(e);
  return events;
}

const messages = (ev: HubEvent[]) => ev.flatMap((e) => (e.type === "message" ? [e.text] : []));
const items = (ev: HubEvent[], agent: string) => ev.flatMap((e) => (e.type === "agent.result" && e.agent === agent ? e.items : []));
const PLACEHOLDER = '{"items":[{"detail":"","dueDate":null,"from":null,"images":[],"important":false,"isTodo":false,"link":null,"phishing":false,"priority":null,"reason":"","ref":"","related":[],"sameAs":[],"source":"outlook","summary":"","timestamp":null,"title":"","todos":[],"urgent":false}]}';

/** A fake Work IQ `fetch`: one Graph list per path (mail in every folder, the Inbox, chats, a chat's messages). */
function graph(lists: { mail?: unknown[]; inbox?: unknown[]; chats?: unknown[]; messages?: Record<string, unknown[]> }, seen: string[] = []) {
  return (_name: string, args: Record<string, unknown>) => {
    const url = (args.entityUrls as string[])[0];
    seen.push(url);
    const base = url.split("?")[0];
    const value =
      base === "/me/messages" ? lists.mail : base === "/me/mailFolders/inbox/messages" ? (lists.inbox ?? lists.mail) : base === "/me/chats" ? lists.chats : lists.messages?.[base.split("/")[3]];
    return value ? { content: [{ type: "text", text: JSON.stringify([{ path: url, value }]) }] } : { isError: true, content: [{ type: "text", text: "not found" }] };
  };
}
// Graph-like ids: long, so a model copying them back is what short codes (m1, t1) avoid (A1).
const ID1 = `AAMkAD${"a".repeat(140)}1=`;
const ID2 = `AAMkAD${"b".repeat(140)}2=`;
const T1 = "1764633900000";
const T2 = "1764636000000";
const MAIL = [
  {
    id: ID1,
    subject: "Khách báo lỗi thanh toán",
    from: { emailAddress: { name: "Trần E" } },
    receivedDateTime: "2026-12-02T00:55:00Z",
    bodyPreview: "12 khách báo lỗi",
    uniqueBody: { contentType: "html", content: "<p>12 khách báo lỗi khi thanh toán.</p><p>Nhờ anh xem gấp.</p><div>-----Original Message-----</div><p>From: Hệ thống</p><p>thư cũ</p>" },
    webLink: "https://outlook.example/m1",
  },
  { id: ID2, subject: "Bản tin tuần", from: { emailAddress: { name: "HR" } }, receivedDateTime: "2026-12-01T03:00:00Z", bodyPreview: "Tin tuần", webLink: null },
];
const CHATS = [
  { id: "c1", topic: "On-call", chatType: "group", webUrl: "https://teams.example/c1", viewpoint: { lastMessageReadDateTime: "2026-12-02T00:30:00Z" }, lastMessagePreview: { createdDateTime: "2026-12-02T00:40:00Z" } },
  { id: "c2", topic: null, chatType: "oneOnOne", webUrl: null, viewpoint: { lastMessageReadDateTime: "2026-12-02T01:00:00Z" }, lastMessagePreview: { createdDateTime: "2026-12-02T00:50:00Z" } },
];
const msg = (id: string, at: string, text: string, extra = {}) => ({ id, messageType: "message", createdDateTime: at, from: { user: { displayName: "Lê C" } }, body: { contentType: "html", content: text }, ...extra });
const C1 = [msg(T2, "2026-12-02T00:40:00Z", "<p>An ơi xem bug <b>#2130</b></p>"), msg(T1, "2026-12-02T00:25:00Z", "đã đọc rồi"), { ...msg("t0", "2026-12-02T00:39:00Z", ""), messageType: "systemEventMessage", from: null }];

test("comms-reader: unread mail and Teams read in code survive the model's placeholder item (Work runs 13–14)", async () => {
  const seen: string[] = [];
  const fake = fakeClient([PLACEHOLDER], graph({ mail: MAIL, inbox: [MAIL[0]], chats: CHATS, messages: { c1: C1 } }, seen));
  const ev = await run("comms-reader", fake);

  assert.match(seen[0], /^\/me\/messages\?\$filter=isRead eq false and receivedDateTime ge 2026-12-01T01:30:00Z&\$select=/);
  assert.match(seen[1], /^\/me\/mailFolders\/inbox\/messages\?\$filter=/);
  assert.deepEqual(seen.slice(2), ["/me/chats?$expand=lastMessagePreview&$orderby=lastMessagePreview/createdDateTime desc&$top=50", "/me/chats/c1/messages?$top=20&$orderby=createdDateTime desc"], "c2 was read after its last message");
  assert.ok(fake.requests.every((r) => r.toolName === "workiq-fetch" && r.decision === "approve-once"), "a doubly prefixed name is not built again");
  const got = items(ev, "comms-reader");
  assert.deepEqual(got.map((i) => [i.source, i.ref, i.title, i.from, i.link]), [
    ["outlook", ID1, "Khách báo lỗi thanh toán", "Trần E", "https://outlook.example/m1"],
    ["outlook", ID2, "Bản tin tuần", "HR", null],
    ["teams", T2, "An ơi xem bug #2130", "Lê C", "https://teams.example/c1"],
  ]);
  // A2: the mail's own part (uniqueBody), the quoted earlier mail cut in code; bodyPreview when there is no uniqueBody.
  assert.equal(got[0].detail, "12 khách báo lỗi khi thanh toán.\nNhờ anh xem gấp.");
  assert.equal(got[1].detail, "Tin tuần");
  assert.match(seen[0], /\$select=[^&]*uniqueBody/);
  // A1 + A3: the model sees short codes and times said from the run's now, never the long ids.
  const prompt = fake.sends[0].prompt;
  assert.match(prompt, /\{"ref":"m1","from":"Trần E".*"when":"cách 35 phút","body":"12 khách báo lỗi khi thanh toán.\\nNhờ anh xem gấp."\}/);
  assert.match(prompt, /\{"ref":"m2",/);
  assert.match(prompt, /\{"ref":"t1","chat":"On-call".*"when":"cách 50 phút"/);
  assert.ok(!prompt.includes(ID1) && !prompt.includes(T2), "no long id in the prompt");
  assert.ok(messages(ev).includes("Đọc thẳng 2 mail và 1 tin Teams chưa đọc (Inbox 1, mọi thư mục 2) (không qua model); model chỉ chấm điểm"));
  assert.ok(messages(ev).includes("3 mục model không chấm (vẫn hiện, không phải việc)"));
  assert.ok(messages(ev).includes("Bỏ 1 mục rỗng (không có tiêu đề, tóm tắt và ref): nguồn outlook"));
  assert.match(fake.sends[0].prompt, /Agent Hub đã đọc sẵn 2 mail chưa đọc/);
  assert.match(fake.sends[0].prompt, /Agent Hub đã đọc sẵn 1 tin nhắn Teams chưa đọc/);
  assert.match(fake.sends[0].prompt, /"chat":"On-call","chatType":"group"/);
  assert.equal(fake.sends[0].schema, false, "no turn has a response schema");

  const audit = readdirSync(process.env.AGENTHUB_LOG_DIR!).filter((f) => f.startsWith("audit-")).flatMap((f) =>
    readFileSync(path.join(process.env.AGENTHUB_LOG_DIR!, f), "utf8").trim().split("\n").map((l) => JSON.parse(l)),
  );
  assert.ok(audit.some((l) => l.agent === "comms-reader" && l.tool === "workiq-fetch" && l.decision === "allow"));
  assert.ok(!audit.some((l) => /workiq-workiq-/.test(l.tool)));
});

test("comms-reader: the model's judgement wins, items without source match by ref; sender, time and link stay the source's", async () => {
  const reply = {
    items: [
      { ref: "M1", title: "Trả lời PO về hoàn tiền", summary: "PO cần chốt", isTodo: true, important: true, urgent: true, from: "sai", link: null, todos: ["Đọc", { text: "Trả lời" }] },
      { source: "Outlook", ref: "m9", title: "Mail bịa", summary: "x" },
      // The real id works as well as the code.
      { ref: T2, title: "Xem bug #2130", summary: "Lê C nhờ", isTodo: true },
    ],
  };
  const fake = fakeClient([`Kết quả:\n\`\`\`json\n${JSON.stringify(reply)}\n\`\`\``], graph({ mail: [MAIL[0]], chats: CHATS, messages: { c1: C1 } }));
  const ev = await run("comms-reader", fake);
  const got = items(ev, "comms-reader");
  assert.deepEqual(got.map((i) => `${i.source}:${i.ref}`), [`outlook:${ID1}`, `teams:${T2}`], "an item not in the lists read is dropped");
  const m1 = got[0];
  assert.deepEqual([m1.title, m1.isTodo, m1.urgent, m1.from, m1.link, m1.timestamp, m1.todos], ["Trả lời PO về hoàn tiền", true, true, "Trần E", "https://outlook.example/m1", "2026-12-02T00:55:00Z", ["Đọc", "Trả lời"]]);
  assert.ok(messages(ev).some((m) => m.includes("bỏ 1 mục model trả về không có trong danh sách đã đọc sẵn")));
  assert.equal(fake.sends.length, 1, "JSON in the text: no second turn");
});

test("comms-reader: a source whose read fails stays with the model; the other is still read in code", async () => {
  const fake = fakeClient([{ items: [{ source: "teams", ref: "t9", title: "Hỏi về bug", summary: "s" }, { ref: "m1", title: "Khách báo lỗi", summary: "s" }] }], graph({ mail: [MAIL[0]] }));
  const ev = await run("comms-reader", fake);
  assert.ok(messages(ev).includes("Không đọc thẳng được tin Teams chưa đọc: để model đọc"));
  assert.match(fake.sends[0].prompt, /đã đọc sẵn 1 mail/);
  assert.doesNotMatch(fake.sends[0].prompt, /tin nhắn Teams chưa đọc trong khoảng/);
  assert.deepEqual(items(ev, "comms-reader").map((i) => `${i.source}:${i.ref}`), [`outlook:${ID1}`, "teams:t9"]);

  const none = fakeClient([{ items: [{ source: "teams", ref: "t1", title: "Hỏi", summary: "s" }] }], () => ({ isError: true, content: [{ type: "text", text: "boom" }] }));
  const ev2 = await run("comms-reader", none);
  assert.ok(messages(ev2).includes("Không đọc thẳng được mail chưa đọc: để model đọc"));
  assert.doesNotMatch(none.sends[0].prompt, /đã đọc sẵn/);
  assert.deepEqual(items(ev2, "comms-reader").map((i) => i.ref), ["t1"]);
});

test("an item without source gets the agent's own; a wrong item is dropped alone, naming its fields (Work run 14)", async () => {
  const reply = { items: [{ ref: "orders!71", title: "Duyệt PR !71", summary: "s", link: "https://dev.azure.com/x/pr/71", priority: "2" }, { ref: 72, title: "PR 72", summary: "s", isTodo: "có" }] };
  const fake = fakeClient([reply]);
  const ev = await run("adorepo-reader", fake);
  assert.deepEqual(items(ev, "adorepo-reader").map((i) => [i.source, i.ref, i.priority]), [["ado", "orders!71", 2]]);
  assert.ok(messages(ev).includes("Bỏ 1 mục sai định dạng (trường isTodo)"));
  assert.equal(fake.sends.length, 1, "no second turn for one wrong item");
});

test("an answer without { items } JSON gets one more turn, still without a schema", async () => {
  const fake = fakeClient(["Tôi đã xem các PR, có một PR chờ review.", '```json\n{"items":[{"source":"github","ref":"orders#87","title":"Review PR #87","summary":"s"}]}\n```']);
  const ev = await run("code-reader", fake);
  assert.deepEqual(fake.sends.map((s) => s.schema), [false, false]);
  assert.equal(fake.sends[1].prompt, FORMAT_PROMPT);
  assert.ok(messages(ev).includes("Câu trả lời chưa có JSON { items }: hỏi lại một lượt"));
  assert.deepEqual(items(ev, "code-reader").map((i) => i.ref), ["orders#87"]);

  const never = fakeClient(["Không có gì.", "Vẫn không có gì."]);
  const ev2 = await run("code-reader", never);
  assert.ok(messages(ev2).includes("Hỏi lại vẫn không có JSON { items }: agent không có mục nào"));
  assert.deepEqual(items(ev2, "code-reader"), []);
});

test("a placeholder with no ref is dropped and says from which source; an item with only a ref is kept", async () => {
  const reply = { items: [{ source: "github", ref: "", title: "", summary: "" }, { source: "github", ref: "orders#90", title: "", summary: "", detail: "PR sửa timeout\nchi tiết" }] };
  const ev = await run("code-reader", fakeClient([reply]));
  assert.ok(messages(ev).includes("Bỏ 1 mục rỗng (không có tiêu đề, tóm tắt và ref): nguồn github"));
  assert.deepEqual(items(ev, "code-reader").map((i) => [i.ref, i.title]), [["orders#90", "PR sửa timeout"]]);
});

test("permission: the gate still rejects other tools, and the reject is audited", async () => {
  let opts: Opts | undefined;
  const fake = fakeClient([{ items: [] }]);
  const create = fake.client.createSession;
  fake.client.createSession = async (o: Opts) => ((opts = o), create(o));
  await run("code-reader", fake);
  const ask = (toolName: string) => opts!.permissions.onRequest({ kind: "mcp", serverName: "github", toolName, args: {}, readOnly: true, toolTitle: toolName }, { sessionId: "s" }).kind;
  assert.equal(ask("get_me"), "approve-once");
  assert.equal(ask("github-get_me"), "approve-once");
  assert.equal(ask("github-add_issue_comment"), "reject");
  const audit = readdirSync(process.env.AGENTHUB_LOG_DIR!).filter((f) => f.startsWith("audit-")).flatMap((f) => readFileSync(path.join(process.env.AGENTHUB_LOG_DIR!, f), "utf8").trim().split("\n"));
  assert.ok(audit.some((l) => l.includes('"tool":"github-add_issue_comment"') && l.includes('"reason":"permissions: ')));
});

test("Liên quan: the schema has no maxItems (strict output rejects it, Work run 13), pairs are capped in code", async () => {
  assert.doesNotMatch(JSON.stringify(z.toJSONSchema(LinkResult)), /maxItems|minItems/);
  const { applyLinks } = await import("../src/links.ts");
  const { item } = await import("./helpers.ts");
  const many = Array.from({ length: 60 }, (_, n) => ({ a: `ado:${n}`, b: `github:r#${n}` }));
  const by = { board: Array.from({ length: 60 }, (_, n) => item({ source: "ado", ref: String(n) })), code: Array.from({ length: 60 }, (_, n) => item({ source: "github", ref: `r#${n}` })) };
  const linked = Object.values(applyLinks(by, many)).flat().filter((i) => i.related.length);
  assert.equal(linked.length, 100, "50 pairs, both ways");
});

test("Liên quan step runs after two agents with items, inside the run", async () => {
  const real = fakeClient((prompt) =>
    prompt.includes("bước nối")
      ? { links: [{ a: "github:orders#87", b: "azure:law-orders/500-payments" }] }
      : prompt.includes("source=github")
        ? { items: [{ source: "github", ref: "orders#87", title: "PR sửa lỗi 500", summary: "s" }] }
        : { items: [{ source: "azure", ref: "law-orders/500-payments", title: "Lỗi 500 payments", summary: "s" }] },
  );
  const ev = await run("code-reader", real, ["cloud-reader"]);
  const links = ev.find((e) => e.type === "links") as { pairs: unknown[] } | undefined;
  assert.deepEqual(links?.pairs, [{ a: "github:orders#87", b: "azure:law-orders/500-payments" }]);
  assert.equal(real.sends.at(-1)!.schema, true, "the link turn keeps its (now valid) schema");
});

/** A fake ADO server: WIQL answers by query text, `get_batch` the work items asked for, `work` two sprints. */
function ado(wiql: { assigned: number[] | null; mentioned: number[] }, seen: Record<string, unknown>[] = []) {
  const wi = (id: number, title: string, iteration: string, state = "Active", extra: Record<string, unknown> = {}, links = true) => ({
    id,
    fields: {
      "System.Id": id, "System.Title": title, "System.State": state, "System.WorkItemType": "Bug", "System.IterationPath": iteration,
      "System.ChangedBy": { displayName: "Phạm D" }, "System.ChangedDate": "2026-12-02T01:00:00Z", ...extra,
    },
    // A batch read with `fields` has no `_links` (REST); one item keeps it to show both.
    ...(links ? { _links: { html: { href: `https://dev.example/wi/${id}` } } } : {}),
  });
  const all = [
    wi(2130, "Lỗi thanh toán", "Proj\\Sprint 5", "Active", { "Microsoft.VSTS.Common.Priority": 1, "System.Description": "<p>Mô tả gốc</p>" }),
    wi(2101, "Story hoàn tiền", "Proj\\Sprint 5", "Active", {}, false),
    wi(2099, "Đã xong", "Proj\\Sprint 4", "Resolved"),
    wi(2140, "Sprint sau", "Proj\\Sprint 6"),
    wi(2150, "Backlog", "Proj"),
  ];
  const sprints = [
    { name: "Sprint 5", path: "\\Proj\\Iteration\\Sprint 5", attributes: { startDate: "2026-11-24T00:00:00Z", finishDate: "2026-12-05T00:00:00Z" } },
    { name: "Sprint 6", path: "\\Proj\\Iteration\\Sprint 6", attributes: { startDate: "2026-12-08T00:00:00Z", finishDate: "2026-12-19T00:00:00Z" } },
  ];
  return (name: string, args: Record<string, unknown>) => {
    seen.push({ name, ...args });
    const text = (v: unknown) => ({ content: [{ type: "text", text: JSON.stringify(v) }] });
    if (name === "wit_query") {
      const ids = /@RecentMentions/.test(String(args.wiql)) ? wiql.mentioned : wiql.assigned;
      return ids ? text({ workItems: ids.map((id) => ({ id })) }) : { isError: true, content: [{ type: "text", text: "TF51005" }] };
    }
    if (name === "wit_work_item") return text(all.filter((w) => (args.ids as number[]).includes(w.id)));
    if (name === "work") return text({ value: sprints });
    return { content: [] };
  };
}

test("board-reader: the board read in code with fixed WIQL; the model judges by short code; open work items of the sprint keep their card", async () => {
  const { WORK_ITEM_FIELDS } = await import("../src/wit.ts");
  const seen: Record<string, unknown>[] = [];
  const reply = { items: [{ ref: "w1", title: "Sửa lỗi thanh toán", summary: "s", detail: "model viết lại", isTodo: true, urgent: true }, { ref: "9999", title: "bịa", summary: "x" }] };
  const fake = fakeClient([reply], ado({ assigned: [2130, 2101, 2140, 2150], mentioned: [2130, 2099] }, seen));
  const ev = await run("board-reader", fake, [], { org: "org1", project: "Proj" });
  const wiql = seen.filter((x) => x.name === "wit_query");
  assert.deepEqual(wiql.map((x) => [x.action, x.project]), [["wiql", "Proj"], ["wiql", "Proj"]]);
  assert.match(String(wiql[0].wiql), /\[System\.AssignedTo\] = @Me AND \[System\.State\] NOT IN \('Done', 'Closed', 'Removed'\) AND \[System\.TeamProject\] = @project ORDER BY \[System\.ChangedDate\] DESC$/);
  assert.match(String(wiql[1].wiql), /\[System\.Id\] IN \(@RecentMentions\) AND \[System\.ChangedDate\] >= @Today - 1 AND \[System\.TeamProject\] = @project ORDER BY/, "window 24h = 1 day");
  assert.ok(!wiql.some((x) => /\(\s*SELECT/i.test(String(x.wiql))), "no subquery");
  const batch = seen.filter((x) => x.name === "wit_work_item");
  assert.deepEqual(batch.map((x) => [x.action, x.ids, x.fields]), [["get_batch", [2130, 2099, 2101, 2140, 2150], WORK_ITEM_FIELDS]], "mentioned first; fields asked; no second enrich read");
  assert.deepEqual(seen.filter((x) => x.name === "work").map((x) => [x.action, x.project]), [["list_iterations", "Proj"]]);
  assert.ok(messages(ev).includes("Đọc thẳng 2 work item bằng WIQL (1 có comment tag bạn; bỏ 2 ở backlog hoặc sprint sau; không qua model); model chỉ chấm điểm"));
  const prompt = fake.sends[0].prompt;
  assert.match(prompt, /\{"ref":"w1","id":2130,.*"sprint":"sprint hiện tại".*"mentioned":true,"changedBy":"Phạm D","changed":"cách 30 phút"/);
  assert.match(prompt, /\{"ref":"w2","id":2101,.*"mentioned":false/);
  assert.doesNotMatch(prompt, /2099|2140|2150/, "closed, next-sprint and backlog items are not sent");
  assert.doesNotMatch(prompt, /@Me AND/, "the board was read in code: its WIQL task is not sent again");
  const got = items(ev, "board-reader");
  assert.deepEqual(got.map((i) => [i.ref, i.title, i.urgent, i.priority, i.from, i.link]), [
    ["2130", "Sửa lỗi thanh toán", true, 1, "Phạm D", "https://dev.example/wi/2130"],
    ["2101", "Story hoàn tiền", false, null, "Phạm D", "https://dev.azure.com/org1/Proj/_workitems/edit/2101"],
  ], "the model's judgement by code; the unjudged one kept; the made-up one dropped; a link built when the batch has none");
  assert.match(got[0].detail, /^Bug · Trạng thái: Active · Sprint: Proj\\Sprint 5\nMô tả gốc$/, "the original text wins over the model's");
});

test("board-reader: no sprint known leaves every open item; a WIQL read that fails leaves the board with the model", async () => {
  const noSprint = fakeClient([{ items: [] }], (name, args) => (name === "work" ? { isError: true, content: [{ type: "text", text: "x" }] } : ado({ assigned: [2101, 2140, 2150], mentioned: [] })(name, args)));
  const ev0 = await run("board-reader", noSprint);
  assert.ok(messages(ev0).includes("Đọc thẳng 3 work item bằng WIQL (0 có comment tag bạn; không lọc được theo sprint; không qua model); model chỉ chấm điểm"));
  assert.deepEqual(items(ev0, "board-reader").map((i) => i.ref), ["2101", "2140", "2150"]);

  const seen: Record<string, unknown>[] = [];
  const fake = fakeClient([{ items: [{ source: "ado", ref: "2101", title: "Story", summary: "s" }] }], ado({ assigned: null, mentioned: [] }, seen));
  const ev = await run("board-reader", fake, [], { org: "org1", project: "" });
  assert.ok(messages(ev).includes("Không đọc thẳng được board (WIQL): để model đọc"));
  assert.doesNotMatch(fake.sends[0].prompt, /đã đọc sẵn/);
  assert.match(fake.sends[0].prompt, /@Me AND/, "the model reads the board: its task is sent");
  assert.deepEqual(items(ev, "board-reader").map((i) => [i.ref, i.link]), [["2101", "https://dev.azure.com/org1/_workitems/edit/2101"]]);
  assert.deepEqual(seen.find((x) => x.name === "wit_work_item")?.fields !== undefined, true, "enrich asks for fields too");
});

test("boardWiql: the project scope only when a project is set", async () => {
  const { boardWiql } = await import("../src/wit.ts");
  assert.doesNotMatch(boardWiql(0).assigned, /TeamProject/);
  assert.match(boardWiql(0).mentioned, /@Today - 0 ORDER BY/);
  assert.match(boardWiql(3, "Orders").mentioned, /@Today - 3 AND \[System\.TeamProject\] = @project/);
});

test("dequote cuts quoted mail and signatures; ago says times from now", async () => {
  const { dequote } = await import("../src/comms.ts");
  const { ago } = await import("../src/agents.ts");
  assert.equal(dequote("Chào anh,\n\nOK nhé.\nFrom: Lê C <c@x>\nSent: Monday\nTo: me\ncũ"), "Chào anh,\nOK nhé.");
  assert.equal(dequote("From: tôi tới đây\nnội dung"), "From: tôi tới đây\nnội dung", "a From: line with no Sent/Date header is text");
  assert.equal(dequote("Được.\nOn Mon, Dec 1, 2026 at 9:00 AM Lê C wrote:\n> cũ"), "Được.");
  assert.equal(dequote("Được.\n________________\ncũ"), "Được.");
  assert.equal(dequote("Được.\n-- \nLê C | Team"), "Được.");
  // Review of run 16: Vietnamese Outlook header, "wrote:" wrapped, a "--" written in the text.
  assert.equal(dequote("Ok.\nTừ: Lê C\nĐã gửi: Thứ Hai\ncũ"), "Ok.");
  assert.equal(dequote("Ok.\nOn Mon, Dec 1, 2026 at 9:00 AM Lê C <c@example.com>\nwrote:\n> cũ"), "Ok.");
  assert.equal(dequote("Bước 1 -- xong\n--\nBước 2"), "Bước 1 -- xong\n--\nBước 2");
  assert.equal(dequote("Được.\n-----Original Message-----\ncũ"), "Được.");
  const now = new Date(2026, 11, 2, 9, 0);
  assert.equal(ago(new Date(2026, 11, 2, 8, 25).toISOString(), now), "cách 35 phút");
  assert.equal(ago(new Date(2026, 11, 2, 6, 10).toISOString(), now), "hôm nay 06:10 (cách 2 giờ)");
  assert.equal(ago(new Date(2026, 11, 1, 16, 10).toISOString(), now), "hôm qua 16:10");
  assert.equal(ago(new Date(2026, 10, 28, 9, 5).toISOString(), now), "4 ngày trước (28/11 09:05)");
  assert.equal(ago("không phải giờ", now), null);
});

test("model and effort: the run's choice reaches the session; an agent with its own model keeps it and only its own effort", async () => {
  const seen: { model?: string; effort?: string }[] = [];
  const spy = (fake: ReturnType<typeof fakeClient>) => {
    const create = fake.client.createSession;
    fake.client.createSession = async (o: Opts & { model?: string; inference?: { reasoningEffort?: string } }) => (seen.push({ model: o.model, effort: o.inference?.reasoningEffort }), create(o));
    return fake;
  };
  await run("code-reader", spy(fakeClient([{ items: [] }])), [], undefined, { model: "m-run", effort: "high" });
  await run("code-reader", spy(fakeClient([{ items: [] }])), [], undefined, { model: "m-run", effort: "high", agent: { model: "m-agent" } });
  await run("code-reader", spy(fakeClient([{ items: [] }])), [], undefined, { model: "m-run", effort: "high", agent: { model: "m-agent", effort: "low" } });
  await run("code-reader", spy(fakeClient([{ items: [] }])));
  assert.deepEqual(seen, [
    { model: "m-run", effort: "high" },
    { model: "m-agent", effort: undefined },
    { model: "m-agent", effort: "low" },
    { model: undefined, effort: undefined },
  ]);
});

test("a direct tool call carries its input and output to the UI (feedback 2026-12-01: open a call to debug it)", async () => {
  const fake = fakeClient([PLACEHOLDER], graph({ mail: [MAIL[0]], chats: [] }));
  const ev = await run("comms-reader", fake);
  const started = ev.find((e) => e.type === "tool.started" && e.tool === "fetch") as { callId: string; args?: { entityUrls: string[] } };
  assert.match(started.args!.entityUrls[0], /^\/me\/messages\?/);
  const done = ev.find((e) => e.type === "tool.completed" && e.callId === started.callId) as { result?: string };
  assert.match(done.result!, /Khách báo lỗi thanh toán/);
});
