import assert from "node:assert/strict";
import { mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { archived, highlight, type Card } from "../src/cards.ts";
import { callsFor, checkDraft, Draft } from "../src/outbox.ts";
import { PLAYBOOKS, playbook, suggest } from "../src/playbooks.ts";
import { emptyKnown, parseAsks, parsePack, readiness, type LeadData } from "../src/prep.ts";
import { inside, repoFor, repoTools } from "../src/repos.ts";

const card = (over: Partial<Card> = {}): Card =>
  ({ key: "k", title: "T", summary: "", reason: "", detail: "", sources: [], items: [], ...over }) as unknown as Card;

test("playbooks: 20, unique ids, every card suggestion ends with readiness", () => {
  assert.equal(PLAYBOOKS.length, 20);
  assert.equal(new Set(PLAYBOOKS.map((p) => p.id)).size, 20);
  const s = suggest(card({ items: [{ source: "ado", ref: "1234", title: "#1234 Bug: lỗi thanh toán", summary: "", detail: "Bug · Trạng thái: Active", related: [] }] as never }));
  assert.equal(s.at(-1), "readiness");
  assert.ok(s.includes("bug") && s.includes("code-plan"));
});

test("readiness: two numbers counted in code; waiting on a person is not 'enough info'", () => {
  assert.deepEqual(readiness([]), { tools: 0, info: 0 });
  assert.deepEqual(
    readiness([
      { info: "ok", tool: "ok", waitingOn: null },
      { info: "ok", tool: "missing", waitingOn: "B" },
      { info: "missing", tool: "ok", waitingOn: null },
      { info: "ok", tool: "ok", waitingOn: null },
    ]),
    { tools: 75, info: 50 },
  );
});

test("parseAsks / parsePack: only allowed agents and draft kinds, Teams chat filled, tool flag off without the gate", () => {
  assert.deepEqual(parseAsks('{"asks":[{"agent":"repo","question":"q"},{"agent":"repo","question":"again"},{"agent":"evil","question":"x"}]}', ["repo"]), [{ agent: "repo", question: "q" }]);
  const d: LeadData = { playbook: playbook("readiness")!, card: null, context: [], answers: [], known: emptyKnown(), chats: { B: "chat-1" }, repo: false };
  const p = parsePack(
    JSON.stringify({
      summary: "s",
      steps: [{ text: "đọc code", info: "ok", tool: "ok", needs: "repo" }, { text: "hỏi", info: "ok", tool: "ok", needs: "teams" }],
      drafts: [{ kind: "teams", to: "B", body: "hi" }, { kind: "wi-create", body: "x" }],
    }),
    d,
    { presets: new Set(["workiq"]), repo: false },
  )!;
  assert.deepEqual(p.drafts.map((x) => [x.kind, x.chatId]), [["teams", "chat-1"]], "wi-create is not a readiness write");
  assert.deepEqual(p.steps.map((s) => s.tool), ["missing", "ok"], "no repo, so the code step has no tool");
  assert.equal(parsePack("no json here", d, { presets: new Set(), repo: false }), null);
});

test("outbox: targets must come from the context unless typed; calls carry the AI note; PR review is COMMENT only", () => {
  const known = { ...emptyKnown(), workItems: ["1234"], prs: ["ado:orders!42"], chats: ["chat-1"] };
  const draft = (x: object) => Draft.parse({ id: "d1", kind: "ado-comment", body: "b", ...x });
  assert.equal(checkDraft(draft({ target: "1234" }), known), null);
  assert.match(checkDraft(draft({ target: "999" }), known)!, /không có trong context/);
  assert.equal(checkDraft(draft({ target: "999", edited: true }), known), null, "the user typed it");
  assert.match(checkDraft(draft({ kind: "wi-update", target: "1234", fields: { "System.AssignedTo": "x" } }), known)!, /Không được sửa trường/);
  assert.match(checkDraft(draft({ kind: "teams", chatId: null }), known)!, /chọn Mail/);
  assert.match(checkDraft(draft({ kind: "mail", to: "Lê C" }), known)!, /địa chỉ/);
  const [c] = callsFor(draft({ target: "1234" }), { project: "P", me: "A" });
  assert.equal(c.tool, "wit_work_item_comment_write");
  assert.match(String(c.args.comment), /Nội dung do AI \(Agent Hub\) soạn, A đã duyệt/);
  const gh = callsFor(draft({ kind: "pr-review", target: "github:o/r#5" }), { project: "", me: "A" });
  assert.equal(gh[0].tool, "pull_request_review_write");
  assert.equal(gh[0].args.event, "COMMENT");
});

test("repo tools: paths stay inside the worktree, symlinks out are refused", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "repo-"));
  writeFileSync(path.join(dir, "a.ts"), "const refund = 1;\n");
  symlinkSync("/etc", path.join(dir, "out"));
  assert.equal(inside(dir, "../x"), null);
  assert.equal(inside(dir, "out/hosts"), null);
  assert.ok(inside(dir, "/a.ts"), "a leading slash is the repo root");
  const t = repoTools(dir);
  assert.deepEqual((t.repo_search({ query: "refund" }) as { hits: unknown[] }).hits, [{ path: "a.ts", line: 1, text: "const refund = 1;" }]);
  assert.match(String((t.repo_read({ path: "a.ts" }) as { text: string }).text), /^1: const refund/);
  assert.ok("error" in t.repo_read({ path: "../../etc/passwd" }));
  const repos = { orders: { ref: "contoso/orders" }, web: { ref: "contoso/web" } };
  assert.equal(repoFor(card({ items: [{ source: "github", ref: "contoso/web#3", title: "", detail: "" }] as never }), repos)?.id, "web");
  assert.deepEqual(repoFor(card({ items: [{ source: "ado", ref: "orders!42", title: "", detail: "" }] as never }), repos), { id: "orders", repo: repos.orders, pr: 42 });
});

test("cards: highlight marks refs, dates and people; the archive keeps done / hidden cards with a snapshot", () => {
  const parts = highlight("Lê C hỏi về #1234 trước 28/11", ["Lê C <c@x.example>"]);
  assert.deepEqual(parts.filter((p) => p.mark).map((p) => [p.mark, p.text]), [["person", "Lê C"], ["ref", "#1234"], ["date", "28/11"]]);
  const snap = { title: "x" } as never;
  const list = archived({
    a: { status: "done", at: "2026-12-01T00:00:00Z", seen: null, snapshot: snap },
    b: { status: "hidden", at: "2026-12-02T00:00:00Z", seen: null, snapshot: snap },
    c: { status: "open", at: "2026-12-03T00:00:00Z", seen: null, snapshot: snap },
  });
  assert.deepEqual(list.map((x) => x.key), ["b", "a"]);
});

test("SdkPrepModel: the lead has no tool; the code reader gets only Agent Hub's repo tools; a reader agent keeps its gate", async () => {
  const { SdkPrepModel } = await import("../src/runtime/prep-sdk.ts");
  const { readerAgents } = await import("../src/agents.ts");
  const { loadConfig } = await import("../src/config.ts");
  const cfg = await loadConfig(path.resolve(import.meta.dirname, "../../.."));
  const dir = mkdtempSync(path.join(tmpdir(), "repo-"));
  writeFileSync(path.join(dir, "refund.ts"), "export const refund = 1;\n");
  type O = {
    tools?: { availableTools?: string[]; definitions?: { name: string; skipPermission?: boolean; handler: (a: unknown) => unknown }[] };
    hooks: { handlers: { onPreToolUse: (h: { toolName: string; toolArgs: unknown }) => { permissionDecision: string } } };
    mcp?: { servers: Record<string, unknown> };
  };
  const made: O[] = [];
  const client = {
    start: async () => {},
    stop: async () => {},
    createSession: async (o: O) => {
      made.push(o);
      return {
        on: () => () => {},
        abort: async () => {},
        disconnect: async () => {},
        rpc: { mcp: { list: async () => ({ servers: Object.keys(o.mcp?.servers ?? {}).map((name) => ({ name, status: "connected" })) }) } },
        sendAndWait: async () => ({ data: { content: "ok" } }),
      };
    },
  };
  const m = new SdkPrepModel(cfg, { repo: { dir, tools: repoTools(dir) } }, () => client as never);
  await m.lead("hỏi gì?");
  await m.ask("repo", "code hoàn tiền ở đâu?");
  const board = readerAgents(cfg).find((a) => a.name === "board-reader")!;
  await m.ask(board, "#1234 ra sao?");
  await m.close();
  const [lead, repo, reader] = made;
  assert.deepEqual(lead.tools?.availableTools, []);
  assert.equal(lead.hooks.handlers.onPreToolUse({ toolName: "ado-wit_work_item", toolArgs: {} }).permissionDecision, "deny");
  assert.deepEqual(repo.tools?.availableTools, ["custom:repo_list", "custom:repo_read", "custom:repo_search"]);
  assert.ok(repo.tools!.definitions!.every((d) => d.skipPermission));
  assert.match(String(repo.tools!.definitions!.find((d) => d.name === "repo_search")!.handler({ query: "refund" })), /refund\.ts/);
  assert.equal(repo.hooks.handlers.onPreToolUse({ toolName: "bash", toolArgs: {} }).permissionDecision, "deny");
  assert.equal(repo.hooks.handlers.onPreToolUse({ toolName: "repo_read", toolArgs: {} }).permissionDecision, "allow");
  assert.ok(reader.mcp && Object.keys(reader.mcp.servers).length > 0);
  assert.equal(reader.hooks.handlers.onPreToolUse({ toolName: "ado-wit_work_item_write", toolArgs: {} }).permissionDecision, "deny", "no write tool");
});
