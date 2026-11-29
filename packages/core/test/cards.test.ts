import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readerAgents } from "../src/agents.ts";
import { cardsMarkdown, mergeCards, quadrant, sortCards, viewCards, type CardStates } from "../src/cards.ts";
import { loadConfig } from "../src/config.ts";
import { summarize } from "../src/report.ts";
import { MockRuntime } from "../src/runtime/mock.ts";
import type { HubEvent } from "../src/events.ts";
import { item } from "./helpers.ts";

const root = path.resolve(import.meta.dirname, "../../..");

test("quadrant: Eisenhower 1 do, 2 schedule, 3 quick or delegate, 4 later", () => {
  assert.deepEqual([quadrant(true, true), quadrant(true, false), quadrant(false, true), quadrant(false, false)], [1, 2, 3, 4]);
});

test("mergeCards: the same thing or the same action becomes one card (sameAs); 'only about' stays separate; phishing never merges", () => {
  const cards = mergeCards([
    item({ source: "teams", ref: "t1", isTodo: true, urgent: true, sameAs: ["ado:1234"], todos: ["chat step"], timestamp: "2026-11-23T07:00:00Z" }),
    item({ source: "ado", ref: "1234", important: true, priority: 2, dueDate: "2026-11-28", timestamp: "2026-11-22T16:00:00Z" }),
    item({ source: "ado", ref: "orders!42", sameAs: ["ado:1234"], priority: 3, dueDate: "2026-11-27" }),
    // Two notifications of a PR that this run did not return still merge through the shared ref.
    item({ source: "teams", ref: "t2", sameAs: ["github:orders#87"] }),
    item({ source: "outlook", ref: "m5", sameAs: ["github:orders#87"] }),
    item({ source: "outlook", ref: "m2", phishing: true, sameAs: ["ado:1234"] }),
    // PO asks about the story: a different action, its own card with a link.
    item({ source: "outlook", ref: "m1", isTodo: true, related: ["ado:1234"] }),
  ]);
  assert.equal(cards.length, 4);
  assert.deepEqual(cards.find((c) => c.key === "outlook:m1")?.related, ["ado:1234"]);
  const story = cards.find((c) => c.key === "ado:1234")!;
  assert.deepEqual(story.items.map((i) => i.ref), ["1234", "orders!42", "t1"], "work item first, chat last");
  assert.equal(story.isTodo, true, "a to-do if any of its items is");
  assert.equal(story.quadrant, 1, "important from the work item, urgent from the chat");
  assert.equal(story.priority, 2);
  assert.equal(story.dueDate, "2026-11-27", "earliest deadline");
  assert.deepEqual(story.todos, ["chat step"], "first item that has steps");
  assert.equal(story.updatedAt, "2026-11-23T07:00:00Z");
  assert.equal(cards.find((c) => c.key === "teams:t2")?.items.length, 2);
  assert.equal(cards.find((c) => c.phishing)?.items.length, 1, "phishing stays alone");
});

test("sortCards: quadrant, then ADO Priority, then deadline", () => {
  const cards = mergeCards([
    item({ source: "ado", ref: "a", important: true, priority: 3 }),
    item({ source: "ado", ref: "b", important: true, priority: 1, dueDate: "2026-12-10" }),
    item({ source: "ado", ref: "c", important: true, priority: 1, dueDate: "2026-12-01" }),
    item({ source: "ado", ref: "d", important: true, urgent: true }),
    item({ source: "ado", ref: "e" }),
  ]);
  assert.deepEqual(sortCards(cards).map((c) => c.items[0].ref), ["d", "c", "b", "a", "e"]);
});

test("viewCards: done stays done until the source changes; edits replace the suggestion; state found by any ref", () => {
  const cards = mergeCards([
    item({ source: "ado", ref: "1", isTodo: true, todos: ["x"], timestamp: "2026-11-23T08:00:00Z" }),
    item({ source: "ado", ref: "2", isTodo: true, timestamp: "2026-11-23T08:00:00Z" }),
    item({ source: "teams", ref: "t", isTodo: true, related: ["ado:3"], timestamp: "2026-11-23T09:00:00Z" }),
    item({ source: "ado", ref: "4", isTodo: true }),
  ]);
  const states: CardStates = {
    "ado:1": { status: "done", at: "x", seen: "2026-11-23T08:00:00Z", todos: [{ text: "mine", done: true, struck: false }] },
    "ado:2": { status: "done", at: "x", seen: "2026-11-22T08:00:00Z" },
    // Saved under the chat's ref when the card had no work item; today the work item leads.
    "teams:t": { status: "hidden", at: "x", seen: "2026-11-23T09:00:00Z" },
  };
  const v = Object.fromEntries(viewCards(cards, states, new Set(["ado:4"])).map((c) => [c.key, c]));
  assert.equal(v["ado:1"].state, "done");
  assert.deepEqual(v["ado:1"].steps, [{ text: "mine", done: true, struck: false }]);
  assert.equal(v["ado:2"].state, "updated", "changed after it was marked done");
  assert.equal(v["teams:t"].state, "hidden");
  assert.deepEqual(v["ado:4"].steps, []);
  assert.equal(v["ado:4"].isNew, false);
  assert.equal(v["ado:1"].isNew, true);
});

test("brief-ok (mock): 12 items become 11 cards; a chat asking the same review merges with the PR", async () => {
  process.env.AGENTHUB_RUNTIME = "mock";
  process.env.AGENTHUB_SCENARIO = "brief-ok";
  const cfg = await loadConfig(root);
  const events: HubEvent[] = [];
  for await (const e of new MockRuntime(cfg).run({ prompt: "check việc", agents: readerAgents(cfg), budget: 150 })) events.push(e);
  const { cards } = summarize(events);
  assert.equal(cards.length, 11);
  assert.deepEqual(cards.find((c) => c.key === "ado:1234")?.items.map((i) => `${i.source}:${i.ref}`), ["ado:1234"]);
  assert.deepEqual(cards.find((c) => c.key === "teams:t1")?.related, ["ado:1234"], "the PO question links to the story");
  assert.deepEqual(cards.find((c) => c.key === "ado:1234")?.related, ["teams:t1", "ado:orders!42"], "and the story shows both, the other way");
  // The Liên quan step: one real pair across agents; phishing, same-agent and unknown pairs are dropped.
  assert.deepEqual(cards.find((c) => c.key === "outlook:m1")?.related, ["azure:orders-law/orders-api-5xx"]);
  assert.deepEqual(cards.find((c) => c.key === "azure:orders-law/orders-api-5xx")?.related, ["outlook:m1"]);
  assert.deepEqual(cards.find((c) => c.key === "github:orders/run/1")?.related, []);
  assert.deepEqual(cards.find((c) => c.key === "outlook:m2")?.related, [], "never on a phishing mail");
  assert.deepEqual(cards.find((c) => c.key === "github:orders#87")?.items.map((i) => i.source), ["github", "teams"]);
  const md = cardsMarkdown(viewCards(cards, {}), "2026-11-23");
  assert.match(md, /^# Việc cần làm — 2026-11-23/);
  assert.ok(md.indexOf("## Làm ngay") < md.indexOf("## Lên lịch"));
  assert.match(md, /- \[ \] \*\*\[CI fail trên main\]\(https:\/\/github\.com\/me\/orders\/actions\/runs\/1\)\*\*/);
  assert.match(md, /## Nghi lừa đảo[\s\S]*token/);
  assert.ok(!md.includes("Bản tin"), "not a to-do: left out");
});

test("sender lists: muted never a to-do, vip always important, applied in code at view time", async () => {
  const { senderRules, RULE_KEYS } = await import("../src/cards.ts");
  const cards = mergeCards([
    item({ source: "outlook", ref: "m1", from: "Newsletter <news@example.com>", isTodo: true, important: true }),
    item({ source: "teams", ref: "t1", from: "Sếp Lớn", isTodo: true }),
    item({ source: "outlook", ref: "m2", from: null, isTodo: true }),
  ]);
  const rules = senderRules({ [RULE_KEYS.muted]: "news@\n", [RULE_KEYS.vip]: "sếp lớn; x" });
  assert.deepEqual(rules, { vip: ["sếp lớn", "x"], muted: ["news@"] });
  const v = Object.fromEntries(viewCards(cards, {}, undefined, rules).map((c) => [c.key, c]));
  assert.equal(v["outlook:m1"].isTodo, false);
  assert.equal(v["outlook:m1"].important, false);
  assert.equal(v["teams:t1"].important, true);
  assert.equal(v["teams:t1"].quadrant, 2);
  assert.equal(v["outlook:m2"].isTodo, true, "no sender: unchanged");
  assert.ok(!rules.vip.includes("") && senderRules({}).vip.length === 0);
});

test("Liên quan step: prompt only with two agents, phishing left out; pairs checked in code", async () => {
  const { applyLinks, linkPrompt } = await import("../src/links.ts");
  const bug = item({ source: "ado", ref: "2130", title: "Thanh toán lỗi 500" });
  const log = item({ source: "azure", ref: "law-orders/500-post-payments", title: "POST /api/payments 500" });
  const fake = item({ source: "outlook", ref: "m3", title: "Xác minh tài khoản", phishing: true });
  assert.equal(linkPrompt({ "board-reader": [bug] }), null, "one agent: nothing to link");
  assert.equal(linkPrompt({ "board-reader": [bug], "comms-reader": [fake] }), null, "phishing is not linked");
  const prompt = linkPrompt({ "board-reader": [bug], "cloud-reader": [log], "comms-reader": [fake] })!;
  assert.match(prompt, /ado:2130 \| Thanh toán lỗi 500/);
  assert.match(prompt, /không tin cậy/);
  assert.ok(!prompt.includes("outlook:m3"));
  const out = applyLinks({ "board-reader": [bug], "cloud-reader": [log], "comms-reader": [fake] }, [
    { a: " ado:2130 ", b: "azure:law-orders/500-post-payments" },
    { a: "ado:2130", b: "outlook:m3" },
    { a: "ado:2130", b: "ado:9999" },
  ]);
  assert.deepEqual(out["board-reader"][0].related, ["azure:law-orders/500-post-payments"]);
  assert.deepEqual(out["cloud-reader"][0].related, ["ado:2130"]);
  assert.deepEqual(out["comms-reader"][0].related, []);
});

test("carryOver: mail marked read stays until its card is done or hidden", async () => {
  const { carryOver } = await import("../src/cards.ts");
  const prev = [item({ source: "outlook", ref: "m1" }), item({ source: "teams", ref: "t1" }), item({ source: "outlook", ref: "m2" }), item({ source: "ado", ref: "5" })];
  const marked = new Set(["outlook:m1", "teams:t1", "outlook:m2"]);
  const now = [item({ source: "teams", ref: "t1" })];
  const states: CardStates = { "outlook:m2": { status: "done", at: "x", seen: null } };
  assert.deepEqual(carryOver(prev, now, marked, states).map((i) => `${i.source}:${i.ref}`), ["outlook:m1"], "t1 is in the new run, m2 is done, ado:5 was not marked");
});
