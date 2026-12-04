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

/** Prefix of the short codes per source (A1): `m1` mail, `t1` Teams message, `w1` work item. */
const CODE_PREFIX: Partial<Record<Source, string>> = { outlook: "m", teams: "t", ado: "w" };

/**
 * Short codes the model sees in place of long ids (a Graph id is ~150 characters; a model copying it back is where
 * refs went wrong). Numbered per prefix in the items' order, so a prompt that lists the same items in the same order
 * shows the same codes.
 */
export function refCodes(items: Pick<BriefItem, "source" | "ref">[]): Map<string, Pick<BriefItem, "source" | "ref">> {
  const n: Record<string, number> = {};
  return new Map(
    items.map((i) => {
      const p = CODE_PREFIX[i.source] ?? i.source;
      n[p] = (n[p] ?? 0) + 1;
      return [`${p}${n[p]}`, i];
    }),
  );
}

/** The model's items with a short code turned back into the real source and id; a real id stays as it is. */
export const fromCodes = (items: BriefItem[], codes: Map<string, Pick<BriefItem, "source" | "ref">>) =>
  items.map((i) => {
    const b = codes.get(i.ref.trim().toLowerCase());
    return b ? { ...i, source: b.source, ref: b.ref } : i;
  });

/** Every field of an item but the ones a model must write: what a loose reply or a mail read in code starts from. */
export const BLANK_ITEM: Omit<BriefItem, "source" | "ref" | "title"> = {
  summary: "", detail: "", isTodo: false, important: false, urgent: false, from: null, reason: "", priority: null,
  dueDate: null, todos: [], sameAs: [], related: [], phishing: false, images: [], link: null, timestamp: null,
};

/** The JSON object (or array) in a reply: a ```json block first, else from the first "{" to the last "}". */
export function jsonIn(text: string): unknown {
  const tries = [...text.matchAll(/```(?:json)?\s*([\s\S]*?)```/gi)].map((m) => m[1]);
  tries.push(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1), text.slice(text.indexOf("["), text.lastIndexOf("]") + 1));
  for (const t of tries) {
    try {
      return JSON.parse(t);
    } catch {}
  }
  return null;
}

const SOURCE_ALIAS: Record<string, Source> = { mail: "outlook", email: "outlook", "azure devops": "ado", azuredevops: "ado", devops: "ado", "azure monitor": "azure" };

/**
 * One item as a model wrote it, made to fit the schema where the meaning is plain: a missing field gets its blank,
 * null in a list / text / yes-no field becomes the blank, `ref` 87 becomes "87", priority "2" becomes 2, a step
 * written as { text } becomes its text, "Outlook" becomes "outlook". A missing source comes from `sourceOf` (Work
 * run 14: adorepo-reader and code-reader left `source` out, every item was dropped).
 */
function loose(x: Record<string, unknown>, sourceOf?: (x: Record<string, unknown>) => Source | undefined): Record<string, unknown> {
  const o: Record<string, unknown> = { ...BLANK_ITEM, title: "", ref: "" };
  for (const [k, v] of Object.entries(x)) if (v !== null || !(k in o) || o[k] === null) o[k] = v;
  const src = typeof o.source === "string" ? o.source.trim().toLowerCase() : "";
  o.source = (SOURCES as readonly string[]).includes(src) ? src : (SOURCE_ALIAS[src] ?? sourceOf?.(o));
  if (typeof o.ref === "number") o.ref = String(o.ref);
  if (typeof o.priority === "string") o.priority = /^\d+$/.test(o.priority.trim()) ? Number(o.priority) : null;
  for (const k of ["todos", "sameAs", "related", "images"] as const) {
    if (Array.isArray(o[k])) o[k] = (o[k] as unknown[]).map((t) => (typeof t === "string" ? t : typeof (t as { text?: unknown })?.text === "string" ? (t as { text: string }).text : String(t)));
  }
  return o;
}

/**
 * Items of a reply written as plain text (Work run 13: under the strict response schema the model answered one
 * placeholder item, so no turn has a schema now). Each item is read on its own (`loose`); one still wrong for the
 * schema is dropped and its wrong fields named in `badFields`, the others are kept (Work run 14: one item without
 * `source` threw the whole answer away). null = no `{ items: [...] }` (or bare list) in the text at all.
 */
export function parseItems(text: string, sourceOf?: (x: Record<string, unknown>) => Source | undefined): { items: BriefItem[]; bad: number; badFields: string[] } | null {
  const raw = jsonIn(text);
  const list = Array.isArray(raw) ? raw : Array.isArray((raw as { items?: unknown } | null)?.items) ? (raw as { items: unknown[] }).items : null;
  if (!list) return null;
  const items: BriefItem[] = [];
  const badFields = new Set<string>();
  for (const x of list) {
    const r = BriefItem.safeParse(x && typeof x === "object" && !Array.isArray(x) ? loose(x as Record<string, unknown>, sourceOf) : x);
    if (r.success) items.push(r.data);
    else for (const i of r.error.issues) badFields.add(String(i.path[0] ?? "item"));
  }
  return { items, bad: list.length - items.length, badFields: [...badFields] };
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
export const badItemsText = (n: number, fields: string[]) => `Bỏ ${n} mục sai định dạng${fields.length ? ` (trường ${fields.join(", ")})` : ""}`;
/** Which sources the dropped items said they came from: enough to tell an agent's placeholder, no content. */
export const droppedText = (n: number, sources: string[] = []) =>
  `Bỏ ${n} mục rỗng (không có tiêu đề, tóm tắt và ref)${sources.length ? `: nguồn ${sources.join(", ")}` : ""}`;
