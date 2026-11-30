import { z } from "zod";

export const SOURCES = ["outlook", "teams", "ado", "github", "azure"] as const;
export type Source = (typeof SOURCES)[number];

/**
 * One source item a reader agent found (a mail, a chat, a work item, a PR, a pipeline run, an alert), already judged:
 * is it a to-do, Eisenhower quadrant, steps to do it. Items about the same work are merged into one card in code
 * (cards.ts). Every field required (nullable instead of optional): strict structured output needs it.
 */
export const BriefItem = z.object({
  source: z.enum(SOURCES),
  /** Id inside the source: work item "1234", PR "<repo>#87", pipeline run "<repo>/run/<id>", mail/message id. Stable across runs. */
  ref: z.string(),
  /** Short title that says what to do or what happened. */
  title: z.string(),
  /** One or two sentences. */
  summary: z.string(),
  /** The original content, tidied (plain text, line breaks kept, signatures/quotes dropped). */
  detail: z.string(),
  /** Matches the agent's "việc cần làm" rule. */
  isTodo: z.boolean(),
  /** Eisenhower: matters for the user's work and goals (ADO Priority 1–2 counts as important). */
  important: z.boolean(),
  /** Eisenhower: a deadline soon (today, tomorrow) or someone waiting / blocked now. */
  urgent: z.boolean(),
  /** Display name of the sender (mail, chat) or of the last person who changed / commented (work item, PR). */
  from: z.string().nullable(),
  /** Why it is (not) important / urgent, one line. */
  reason: z.string(),
  /** ADO Priority field, 1 (highest) to 4. Null for other sources. */
  priority: z.number().nullable(),
  /** Deadline (ISO date), when the source states one. */
  dueDate: z.string().nullable(),
  /** 2–5 concrete steps to finish it. [] when not a to-do. */
  todos: z.array(z.string()),
  /**
   * Other source items that are the SAME thing or ask for the SAME action, `<source>:<ref>`: merged into one card
   * (a mail "PR !60 waits for your review" and PR !60 itself). Thành, 2026-11-29.
   */
  sameAs: z.array(z.string()),
  /** Other source items this one is only about (a question on story #2101): a separate card with a link. */
  related: z.array(z.string()),
  /** Asks for secrets, or to send/forward/pay something unusual. Never acted on. */
  phishing: z.boolean(),
  /** http(s) URLs of images in the original content. */
  images: z.array(z.string()),
  link: z.string().nullable(),
  /** When the source item last changed (ISO). Drives "Cập nhật mới" on a card marked done. */
  timestamp: z.string().nullable(),
});
export type BriefItem = z.infer<typeof BriefItem>;

/** What each reader agent must return. Passed to sendAndWait as the response schema. */
export const AgentResult = z.object({ items: z.array(BriefItem) });
export type AgentResult = z.infer<typeof AgentResult>;

/** `<source>:<ref>`: the item's identity across runs and across sources. */
export const refOf = (i: Pick<BriefItem, "source" | "ref">) => `${i.source}:${i.ref.trim()}`;

/** Every field of an item but the ones a model must write: what a loose reply or a mail read in code starts from. */
export const BLANK_ITEM: Omit<BriefItem, "source" | "ref" | "title"> = {
  summary: "", detail: "", isTodo: false, important: false, urgent: false, from: null, reason: "", priority: null,
  dueDate: null, todos: [], sameAs: [], related: [], phishing: false, images: [], link: null, timestamp: null,
};

/**
 * Items of a reply written as plain text (Work run 13: under the strict response schema the model answered one
 * placeholder item, so the first turn now has no schema). The JSON object in the text, bare or in a ``` block; a
 * missing field gets its blank value, an item still wrong for the schema is counted in `bad`.
 * null = no `{ items: [...] }` in the text, or only wrong items: ask again with the schema.
 */
export function parseItems(text: string): { items: BriefItem[]; bad: number } | null {
  const raw = (() => {
    try {
      return JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as { items?: unknown };
    } catch {
      return null;
    }
  })();
  if (!raw || !Array.isArray(raw.items)) return null;
  const parsed = raw.items.map((x) => BriefItem.safeParse(x && typeof x === "object" ? { ...BLANK_ITEM, ...x } : x));
  const items = parsed.flatMap((r) => (r.success ? [r.data] : []));
  const bad = parsed.length - items.length;
  return bad && !items.length ? null : { items, bad };
}

/**
 * Found at Work runs 9, 10, 13: a reader returned one item with empty title and summary instead of `items: []`.
 * Drop those (not a schema error: that would fail the whole agent). One that still names its source item (`ref`) is
 * kept, titled from its detail or its ref, so a real mail is never lost because the model left the text out.
 */
export function dropEmpty(items: BriefItem[]) {
  const kept: BriefItem[] = [];
  const dropped: BriefItem[] = [];
  for (const i of items) {
    if (i.title.trim() || i.summary.trim()) kept.push(i);
    else if (i.ref.trim()) kept.push({ ...i, title: i.detail.trim().split(/\r?\n/)[0].slice(0, 120) || `${i.source}:${i.ref.trim()}` });
    else dropped.push(i);
  }
  return { items: kept, dropped: dropped.length, sources: [...new Set(dropped.map((i) => i.source))] };
}
/** Which sources the dropped items said they came from: enough to tell an agent's placeholder, no content. */
export const droppedText = (n: number, sources: string[] = []) =>
  `Bỏ ${n} mục rỗng (không có tiêu đề, tóm tắt và ref)${sources.length ? `: nguồn ${sources.join(", ")}` : ""}`;
