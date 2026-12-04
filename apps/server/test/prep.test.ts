import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import test from "node:test";
import { loadConfig } from "@agenthub/core/config";
import { createHubServer, Hub } from "../src/server.ts";

const root = path.resolve(import.meta.dirname, "../../..");
const auditLines = () =>
  readdirSync(process.env.AGENTHUB_LOG_DIR!)
    .filter((f) => f.startsWith("audit-"))
    .flatMap((f) => readFileSync(path.join(process.env.AGENTHUB_LOG_DIR!, f), "utf8").trim().split("\n"))
    .map((l) => JSON.parse(l) as { agent: string; tool: string; decision: string; args: unknown });

async function hubAfterBrief() {
  process.env.AGENTHUB_RUNTIME = "mock";
  process.env.AGENTHUB_SCENARIO = "brief-ok";
  const hub = new Hub(await loadConfig(root), { get: () => null });
  await hub.start("check việc").done;
  const server = createHubServer(hub);
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (p: string, body: unknown) => fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { hub, server, post };
}

test("prep (mock): work item card → context in code, code reader on the repo, pack with 2 numbers, drafts; outbox sends one", async () => {
  const { hub, server, post } = await hubAfterBrief();
  try {
    const { done } = hub.startPrep("ado:1234", "readiness");
    assert.throws(() => hub.startPrep("ado:1234", "readiness"), /Đang chuẩn bị/, "one prep at a time");
    const r = await done;
    assert.equal(r.status, "done", r.error ?? "");
    assert.ok(r.context.some((c) => c.title === "Work item #1234" && c.ok), "work item read in code");
    assert.ok(r.calls.every((c) => c.agent === "hub"), "context reads are the hub's own");
    assert.ok(r.calls.some((c) => c.tool === "ado-wit_work_item" && c.ok));
    assert.match(r.repo?.note ?? "", /orders/);
    assert.ok(r.pack!.findings.some((f) => /refund\.mjs:\d+/.test(f.ref ?? "")), "code reader found the refund code");
    assert.ok(r.readiness!.tools > 0 && r.readiness!.tools < 100, `tools ${r.readiness!.tools}`);
    assert.ok(r.readiness!.info < 100, "a step waits on a person");
    assert.match(r.pack!.plan, /^# /);
    const comment = r.pack!.drafts.find((d) => d.kind === "ado-comment")!;
    assert.equal(comment.target, "1234");
    assert.ok(r.pack!.drafts.every((d) => ["teams", "mail", "ado-comment"].includes(d.kind)), "only the playbook's kinds");

    // Not in the context and not typed by the user: refused before any call.
    const bad = await post("/api/outbox", { key: "ado:1234", id: comment.id, draft: { target: "1240" }, send: false });
    assert.equal(bad.status, 200, "editing is fine");
    const res = await post("/api/outbox", { key: "ado:1234", id: comment.id, draft: { body: "Đã đọc AC, đang làm." }, send: true, me: "Người dùng A" });
    const { draft } = (await res.json()) as { draft: { status: string; target: string; error: string | null } };
    assert.equal(draft.status, "sent", draft.error ?? "");
    assert.equal(draft.target, "1240", "the user's typed target");
    const write = auditLines().find((l) => l.agent === "hub" && l.tool === "ado-wit_work_item_comment_write")!;
    assert.equal(write.decision, "allow");
    assert.match(JSON.stringify(write.args), /Nội dung do AI \(Agent Hub\) soạn, Người dùng A đã duyệt/, "the AI note is added at send time");
    assert.equal((await post("/api/outbox", { key: "ado:1234", id: comment.id, send: true })).status, 409, "sent once");
  } finally {
    server.close();
  }
});

test("prep (mock): a Teams question gets its chat; a target from nowhere is refused; a general playbook runs without a card", async () => {
  const { hub, server, post } = await hubAfterBrief();
  try {
    const r = await hub.startPrep("teams:t1", "answer").done;
    assert.equal(r.status, "done", r.error ?? "");
    const teams = r.pack!.drafts.find((d) => d.kind === "teams");
    assert.ok(teams?.chatId, "Teams draft goes to the chat the message came from");
    const sent = (await (await post("/api/outbox", { key: "teams:t1", id: teams!.id, send: true })).json()) as { draft: { status: string } };
    assert.equal(sent.draft.status, "sent");

    // The model's own target, not read in this run and not typed by the user.
    hub.preps["teams:t1"].pack!.drafts.push({ ...teams!, id: "d99", chatId: "chat-999", status: "draft", edited: false });
    const res = await post("/api/outbox", { key: "teams:t1", id: "d99", send: true });
    assert.equal(res.status, 400);
    assert.match(((await res.json()) as { error: string }).error, /không có trong context/);
    assert.ok(!auditLines().some((l) => JSON.stringify(l.args ?? "").includes("chat-999")), "no call was made");

    const g = await hub.startPrep("x", "standup").done;
    assert.equal(g.key, "general:standup");
    assert.equal(g.status, "done", g.error ?? "");
    assert.ok(g.context.some((c) => c.gather === "board-mine"));
    assert.equal((await post("/api/prep", { key: "ado:1234", playbook: "nope" })).status, 400);
  } finally {
    server.close();
  }
});

test("prep (mock): Done chưa báo cáo starts the app only after a yes, screenshots it and attaches the image to the comment", async () => {
  const { hub, server } = await hubAfterBrief();
  try {
    assert.throws(() => hub.startPrep("x", "done-report"), /Cần xác nhận: Agent Hub sẽ chạy lệnh `node server.mjs`/);
    const r = await hub.startPrep("x", "done-report", true).done;
    assert.equal(r.status, "done", r.error ?? "");
    assert.ok(r.context.some((c) => c.gather === "done-unreported" && /#1250 \[Done\].*CHƯA CÓ COMMENT/.test(c.text)), "the Done item with no comment");
    assert.ok(r.context.some((c) => c.gather === "browser" && c.ok && /Orders demo/.test(c.text)), "the app answered in the test browser");
    assert.equal(r.evidence.length, 1);
    const comment = r.pack!.drafts.find((d) => d.kind === "ado-comment")!;
    assert.deepEqual(comment.images, r.evidence);
    const sent = await hub.outbox(r.key, comment.id, { target: "1250" }, true, "A");
    assert.equal(sent.status, "sent", sent.error ?? "");
    const lines = auditLines().filter((l) => l.agent === "hub");
    assert.ok(lines.some((l) => l.tool === "browser-browser_navigate" && l.decision === "allow"));
    assert.ok(lines.some((l) => l.tool === "ado-wit_work_item_attachment_upload" && l.decision === "allow"), "image uploaded first");
    const comments = lines.filter((l) => l.tool === "ado-wit_work_item_comment_write" && l.decision === "allow");
    assert.match(JSON.stringify(comments.at(-1)!.args), /!\[Ảnh 1\]\(https:/, "the comment shows the uploaded image");
  } finally {
    server.close();
  }
});
