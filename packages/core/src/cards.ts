/**
 * Check việc output (milestone-1 §5): source items -> to-do cards. Items that are the same thing or ask for the same
 * action (same `<source>:<ref>`, or linked through `sameAs`) merge into one card; items only about another (`related`)
 * stay separate cards with a link. Cards sort by Eisenhower quadrant, then ADO Priority, then deadline.
 * The user's marks (done / hidden) and todo edits live in a local state file and survive runs.
 * Pure functions (also used in the browser); the server keeps the state file.
 */
import { refOf, type BriefItem, type Source } from "./brief.ts";

export type Quadrant = 1 | 2 | 3 | 4;
/** Eisenhower: 1 important + urgent, 2 important, 3 urgent, 4 neither. */
export const quadrant = (important: boolean, urgent: boolean): Quadrant => (important ? (urgent ? 1 : 2) : urgent ? 3 : 4);
export const QUADRANT_LABEL: Record<Quadrant, string> = {
  1: "Làm ngay",
  2: "Lên lịch",
  3: "Làm nhanh hoặc nhờ người",
  4: "Để sau",
};
export const SOURCE_LABEL: Record<Source, string> = { outlook: "Outlook", teams: "Teams", ado: "Azure DevOps", github: "GitHub", azure: "Azure" };

export interface Card {
  /** Ref of the main item: the card's identity. */
  key: string;
  /** Main item first, then the others about the same work. */
  items: BriefItem[];
  title: string;
  summary: string;
  detail: string;
  reason: string;
  isTodo: boolean;
  important: boolean;
  urgent: boolean;
  quadrant: Quadrant;
  priority: number | null;
  dueDate: string | null;
  todos: string[];
  phishing: boolean;
  link: string | null;
  images: string[];
  /** Refs of other source items this card is only about (shown as links, not merged). */
  related: string[];
  /** Latest `timestamp` of its items. */
  updatedAt: string | null;
}

// The main item is the system of record (work item, PR, pipeline, alert), not the chat or mail about it.
const MAIN_RANK: Record<Source, number> = { ado: 0, github: 1, azure: 2, teams: 3, outlook: 4 };
const sorted = <T extends string | number>(xs: (T | null)[]) => xs.filter((x): x is T => x !== null && x !== "").sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
const min = <T extends string | number>(xs: (T | null)[]) => sorted(xs)[0] ?? null;
const max = <T extends string | number>(xs: (T | null)[]) => sorted(xs).at(-1) ?? null;

/** What "N mới so với …" names: the previous run's time when it was the same day, else its day. */
export const sinceLabel = (date: string, previousDate: string, previousAt?: string | null) =>
  previousAt && previousDate === date ? `lượt ${new Date(previousAt).toLocaleTimeString("vi-VN", { hour: "2-digit", minute: "2-digit" })}` : previousDate;

export function mergeCards(items: BriefItem[]): Card[] {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    if (!parent.has(x)) parent.set(x, x);
    const p = parent.get(x)!;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const union = (a: string, b: string) => parent.set(find(a), find(b));
  for (const i of items) {
    find(refOf(i));
    // A phishing item never joins real work, whatever it claims to be about.
    if (!i.phishing) for (const r of i.sameAs) union(refOf(i), r.trim());
  }
  const groups = new Map<string, BriefItem[]>();
  for (const i of items) {
    const root = i.phishing ? `phishing|${refOf(i)}` : find(refOf(i));
    groups.set(root, [...(groups.get(root) ?? []), i]);
  }
  const cards = [...groups.values()].map((group): Card => {
    const byRank = [...group].sort((a, b) => MAIN_RANK[a.source] - MAIN_RANK[b.source] || Number(b.isTodo) - Number(a.isTodo));
    const main = byRank[0];
    const important = group.some((i) => i.important);
    const urgent = group.some((i) => i.urgent);
    return {
      key: refOf(main),
      items: byRank,
      title: main.title,
      summary: main.summary,
      detail: main.detail,
      reason: main.reason,
      isTodo: group.some((i) => i.isTodo),
      important,
      urgent,
      quadrant: quadrant(important, urgent),
      priority: min(group.map((i) => i.priority)),
      dueDate: min(group.map((i) => i.dueDate)),
      todos: byRank.find((i) => i.todos.length)?.todos ?? [],
      phishing: group.some((i) => i.phishing),
      link: byRank.find((i) => i.link)?.link ?? null,
      images: [...new Set(group.flatMap((i) => i.images))],
      related: [...new Set(group.flatMap((i) => i.related.map((r) => r.trim())))].filter((r) => !group.some((i) => refOf(i) === r)),
      updatedAt: max(group.map((i) => i.timestamp)),
    };
  });
  // "Liên quan" shows on both cards: B lists A when A lists an item of B. A phishing card never shows on real work.
  const holder = new Map(cards.flatMap((c) => c.items.map((i) => [refOf(i), c] as const)));
  for (const c of cards) {
    if (c.phishing) continue;
    for (const r of c.related) {
      const d = holder.get(r);
      if (d && d !== c && !d.phishing && !d.related.some((x) => holder.get(x) === c)) d.related.push(c.key);
    }
  }
  return cards;
}

/** Values keys of the shared rules (edited on the Orchestrator node). Sender lists: one per line. */
export const RULE_KEYS = { important: "rules.important", urgent: "rules.urgent", vip: "rules.vip", muted: "rules.muted" } as const;

export interface SenderRules {
  /** Always important. */
  vip: string[];
  /** Never a to-do (still listed when unread). */
  muted: string[];
}

const lines = (s: string | undefined) => (s ?? "").split(/[\n;]/).map((x) => x.trim()).filter(Boolean);
export const senderRules = (values: Record<string, string>): SenderRules => ({ vip: lines(values[RULE_KEYS.vip]), muted: lines(values[RULE_KEYS.muted]) });

/** A sender entry (name or address part) found in the item's `from`, case-insensitively. */
const matches = (from: string | null, list: string[]) => !!from && list.some((x) => x.length > 1 && from.toLowerCase().includes(x.toLowerCase()));

/** The user's sender lists, applied in code so they hold whatever the model answered. */
export const applySenderRules = (i: BriefItem, r: SenderRules): BriefItem =>
  matches(i.from, r.muted) ? { ...i, isTodo: false, important: false } : matches(i.from, r.vip) ? { ...i, important: true } : i;

/** Quadrant, then ADO Priority (none last), then deadline (none last), then most recently changed. */
export const sortCards = <T extends Card>(cards: T[]) =>
  [...cards].sort(
    (a, b) =>
      a.quadrant - b.quadrant ||
      (a.priority ?? 9) - (b.priority ?? 9) ||
      (a.dueDate ?? "9").localeCompare(b.dueDate ?? "9") ||
      (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
  );

export interface TodoStep {
  text: string;
  done: boolean;
  /** Crossed out: dropped, kept visible. */
  struck: boolean;
}
export interface CardState {
  status: "open" | "done" | "hidden";
  /** When the user marked it. */
  at: string;
  /** The card's updatedAt when marked: a later change shows it again as "Cập nhật mới". */
  seen: string | null;
  /** The user's todo list once edited; replaces the model's suggestion. */
  todos?: TodoStep[];
  /** The card as it was when marked done / hidden: the Lưu trữ tab shows it after the source stops returning it. */
  snapshot?: CardSnapshot;
}
export type CardStates = Record<string, CardState>;

/** What the archive keeps of a card (milestone-2 §6): enough to read it again and open its source. */
export interface CardSnapshot {
  title: string;
  summary: string;
  reason: string;
  sources: Source[];
  refs: string[];
  link: string | null;
  dueDate: string | null;
  from: string[];
  /** Original content of each item, cut at 3000 characters. */
  items: { source: Source; ref: string; title: string; detail: string; link: string | null }[];
}

export const snapshotOf = (c: Card): CardSnapshot => ({
  title: c.title,
  summary: c.summary,
  reason: c.reason,
  sources: [...new Set(c.items.map((i) => i.source))],
  refs: c.items.map(refOf),
  link: c.link,
  dueDate: c.dueDate,
  from: [...new Set(c.items.map((i) => i.from).filter((f): f is string => !!f))],
  items: c.items.map((i) => ({ source: i.source, ref: i.ref, title: i.title, detail: (i.detail || i.summary).slice(0, 3000), link: i.link })),
});

/** Archived cards (done / hidden with a snapshot), most recently marked first. */
export const archived = (states: CardStates) =>
  Object.entries(states)
    .filter(([, s]) => s.status !== "open" && s.snapshot)
    .map(([key, s]) => ({ key, ...s, snapshot: s.snapshot! }))
    .sort((a, b) => b.at.localeCompare(a.at));

export type Mark = "ref" | "date" | "person" | "flag";
/**
 * Pieces of a text with what to tint for skimming (milestone-2 §6): work item / PR numbers, dates and times, the
 * people on the card, deadline words. Code only, no model. Overlaps go to the earlier match.
 */
export function highlight(text: string, people: string[] = []): { text: string; mark?: Mark }[] {
  const esc = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const names = people.map((p) => p.replace(/<.*>/, "").trim()).filter((p) => p.length > 2).map(esc);
  const parts: [Mark, string][] = [
    ["ref", String.raw`[\w.-]*[#!]\d+\b|\b(?:PR|Bug|Task|Story|WI|build)\s*#?\d{2,7}\b`],
    ["date", String.raw`\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b|\b\d{1,2}[:h]\d{2}\b|\b(?:hôm nay|ngày mai|thứ [2-7]|chủ nhật|cuối tuần|today|tomorrow)\b`],
    ["flag", String.raw`\b(?:hạn|deadline|gấp|khẩn|urgent|asap|blocked?|chặn|production|prod)\b`],
    ...(names.length ? [["person", `@?(?:${names.join("|")})`] as [Mark, string]] : []),
  ];
  const re = new RegExp(parts.map(([, p]) => `(${p})`).join("|"), "giu");
  const out: { text: string; mark?: Mark }[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (!m[0]) continue;
    if (m.index! > last) out.push({ text: text.slice(last, m.index) });
    out.push({ text: m[0], mark: parts[m.slice(1).findIndex(Boolean)][0] });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last) });
  return out;
}

export interface CardView extends Card {
  state: "open" | "done" | "hidden" | "updated";
  steps: TodoStep[];
  /** No ref of this card was in the previous day's brief. */
  isNew: boolean;
}

/**
 * Cards with the user's marks and sender lists applied. A state is found by any ref of the card, so a card whose main
 * item changed keeps it.
 */
export function viewCards(cards: Card[], states: CardStates, previousRefs?: Set<string>, rules?: SenderRules): CardView[] {
  const ruled = rules && (rules.vip.length || rules.muted.length) ? mergeCards(cards.flatMap((c) => c.items).map((i) => applySenderRules(i, rules))) : cards;
  return sortCards(ruled).map((c) => {
    const s = states[c.key] ?? c.items.map((i) => states[refOf(i)]).find(Boolean);
    const changed = !!s && s.status !== "open" && !!c.updatedAt && (!s.seen || c.updatedAt > s.seen);
    return {
      ...c,
      state: !s ? "open" : changed ? "updated" : s.status,
      steps: s?.todos ?? c.todos.map((text) => ({ text, done: false, struck: false })),
      isNew: !!previousRefs && !c.items.some((i) => previousRefs.has(refOf(i))),
    };
  });
}

/**
 * Items to keep from the last brief: mail / Teams that Agent Hub marked read in the source (the next run no longer sees
 * them as unread), until the user marks their card done or hidden (Thành, 2026-11-29).
 */
export function carryOver(prev: BriefItem[], now: BriefItem[], marked: Set<string>, states: CardStates): BriefItem[] {
  const have = new Set(now.map(refOf));
  return mergeCards(prev).flatMap((c) => {
    const s = states[c.key] ?? c.items.map((i) => states[refOf(i)]).find(Boolean);
    if (s && s.status !== "open") return [];
    return c.items.filter((i) => marked.has(refOf(i)) && !have.has(refOf(i)));
  });
}

const where = (c: Card) =>
  [
    ...new Set(c.items.map((i) => SOURCE_LABEL[i.source])),
    c.priority ? `P${c.priority}` : "",
    c.dueDate ? `hạn ${c.dueDate.slice(0, 10)}` : "",
  ].filter(Boolean).join(", ");

/** The to-do list as Markdown, to paste anywhere (milestone-1 §5 "Xuất"). Hidden cards are left out. */
/** One card as a Markdown list entry: title (linked), sources, summary, steps. Copy button on a card, and the export. */
export function cardMarkdown(v: CardView): string {
  const box = v.state === "done" ? "x" : " ";
  const title = v.link && /^https?:\/\//.test(v.link) ? `[${v.title}](${v.link})` : v.title;
  return [
    `- [${box}] **${title}** (${where(v)})${v.state === "updated" ? " — cập nhật mới" : ""}`,
    `  ${v.summary}`,
    ...v.steps.map((s) => `  - [${s.done ? "x" : " "}] ${s.struck ? `~~${s.text}~~` : s.text}`),
  ].join("\n");
}

export function cardsMarkdown(views: CardView[], date: string): string {
  const out = [`# Việc cần làm — ${date}`, ""];
  const todo = views.filter((v) => v.isTodo && !v.phishing && v.state !== "hidden");
  for (const q of [1, 2, 3, 4] as Quadrant[]) {
    const list = todo.filter((v) => v.quadrant === q);
    if (!list.length) continue;
    out.push(`## ${QUADRANT_LABEL[q]}`, "");
    for (const v of list) out.push(cardMarkdown(v));
    out.push("");
  }
  const phishing = views.filter((v) => v.phishing);
  if (phishing.length) out.push("## Nghi lừa đảo (không làm theo)", "", ...phishing.map((v) => `- ${v.title}`), "");
  return out.join("\n");
}
