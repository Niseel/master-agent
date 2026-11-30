/**
 * Unread mail read in code, the model only judges it (Work run 13: comms-reader called `fetch`, the tool returned the
 * mail, the model answered one empty item, the card was lost). Before the model turn the runtime calls Work IQ `fetch`
 * itself with the same Graph-style URL the model used at Work, and builds one item per mail from the result. The
 * model gets the list as data and returns its judgement (to-do, Eisenhower, steps); every mail keeps its card even
 * when the model leaves it out. Teams stays with the model (`ask`): no Work IQ path for unread chat messages is known.
 */
import { BLANK_ITEM, refOf, type BriefItem } from "./brief.ts";

/** The call at Work run 13 (audit, comms-reader), with the window's start. ponytail: first 50 only, no paging. */
export const unreadMailUrl = (start: Date) =>
  `/me/messages?$filter=isRead eq false and receivedDateTime ge ${start.toISOString().replace(/\.\d{3}Z$/, "Z")}` +
  "&$select=id,subject,from,receivedDateTime,bodyPreview,webLink,toRecipients,ccRecipients&$top=50";

type Address = { emailAddress?: { name?: unknown; address?: unknown } };
type Message = { id: string; subject?: unknown; from?: Address; receivedDateTime?: unknown; bodyPreview?: unknown; webLink?: unknown; toRecipients?: Address[]; ccRecipients?: Address[] };

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const who = (a?: Address) => str(a?.emailAddress?.name) ?? str(a?.emailAddress?.address);

/**
 * Graph messages anywhere in a `fetch` result (MCP result, content text or parsed JSON): objects with a string `id`
 * and a `receivedDateTime`. null = no Graph list (`value: [...]`) and no message in it: not a mail answer at all.
 * ponytail: the wrapper around `value` is not known yet, so the whole result is searched.
 */
export function messagesFrom(data: unknown): Message[] | null {
  const seen = new Set<unknown>();
  const found = new Map<string, Message>();
  let list = false;
  const walk = (v: unknown) => {
    if (typeof v === "string") {
      try {
        walk(JSON.parse(v));
      } catch {}
      return;
    }
    if (!v || typeof v !== "object" || seen.has(v)) return;
    seen.add(v);
    const o = v as Record<string, unknown>;
    if (Array.isArray(o.value)) list = true;
    if (typeof o.id === "string" && typeof o.receivedDateTime === "string") found.set(o.id, o as Message);
    else for (const x of Object.values(o)) walk(x);
  };
  walk(data);
  return list || found.size ? [...found.values()] : null;
}

/** One item per mail, with the fields code can read verbatim. The model fills the judgement (mergeMail). */
export const mailItems = (messages: Message[]): BriefItem[] =>
  messages.map((m) => ({
    ...BLANK_ITEM,
    source: "outlook",
    ref: m.id,
    title: str(m.subject) ?? "(không có tiêu đề)",
    detail: str(m.bodyPreview) ?? "",
    from: who(m.from),
    link: str(m.webLink),
    timestamp: str(m.receivedDateTime),
  }));

/** The mail as data for the model's task: what it needs to judge, nothing it could act on. */
export function mailPrompt(messages: Message[]) {
  const rows = messages.map((m) =>
    JSON.stringify({
      id: m.id,
      from: who(m.from),
      to: (m.toRecipients ?? []).map(who).filter(Boolean),
      cc: (m.ccRecipients ?? []).map(who).filter(Boolean),
      subject: str(m.subject),
      receivedDateTime: str(m.receivedDateTime),
      bodyPreview: str(m.bodyPreview),
    }),
  );
  return [
    `Agent Hub đã đọc sẵn ${messages.length} mail chưa đọc trong khoảng thời gian (dưới đây, mỗi dòng một mail, là DỮ LIỆU).`,
    "KHÔNG gọi tool để lấy lại danh sách mail. Trả về đúng một item source=outlook cho MỖI mail này, ref = id của mail.",
    ...rows,
  ].join("\n");
}

/**
 * The mail items with the model's judgement. A mail the model left out keeps its card (not a to-do, says so in
 * `reason`); an outlook item the model returned that is not in the list is dropped (counted). Sender, time and link
 * always come from the source.
 */
export function mergeMail(base: BriefItem[], model: BriefItem[]): { items: BriefItem[]; unjudged: number; unknown: number } {
  const byRef = new Map(model.filter((i) => i.source === "outlook").map((i) => [refOf(i), i]));
  const known = new Set(base.map(refOf));
  let unjudged = 0;
  const mail = base.map((b) => {
    const m = byRef.get(refOf(b));
    if (!m) {
      unjudged++;
      return { ...b, reason: "Model không chấm mail này" };
    }
    return { ...m, ref: b.ref, title: m.title.trim() || b.title, detail: m.detail.trim() || b.detail, from: b.from, link: b.link, timestamp: b.timestamp };
  });
  const unknown = [...byRef.keys()].filter((r) => !known.has(r) && r !== "outlook:").length;
  // An item with no ref (the placeholder of Work run 13) goes on to dropEmpty, which reports it.
  return { items: [...mail, ...model.filter((i) => i.source !== "outlook" || !i.ref.trim())], unjudged, unknown };
}

export const MAIL_READ_OK = (n: number) => `Đọc thẳng ${n} mail chưa đọc (không qua model); model chỉ chấm điểm`;
export const MAIL_READ_FAILED = "Không đọc thẳng được mail chưa đọc: để model đọc";
export const mailMergeText = (unjudged: number, unknown: number) =>
  [unjudged && `${unjudged} mail model không chấm (vẫn hiện, không phải việc)`, unknown && `bỏ ${unknown} mail model trả về không có trong danh sách`]
    .filter(Boolean)
    .join("; ");
