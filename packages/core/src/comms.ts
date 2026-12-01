/**
 * Unread mail and Teams messages read in code; the model only judges them (Work run 13: comms-reader called `fetch`,
 * the tool returned the mail, the model answered one empty item, the card was lost; run 14: Teams 0 of 2). Before the
 * model turn the runtime calls Work IQ `fetch` itself with Graph-style paths and builds one item per mail / message.
 * The model gets them as data and returns its judgement (to-do, Eisenhower, steps); every one keeps its card even when
 * the model leaves it out. A source whose read fails stays with the model, as before.
 * ponytail: Graph paths and result shapes. Mail: the URL the model used at Work. Teams: Graph `chats` (viewpoint,
 * lastMessagePreview) and `chats/{id}/messages`, not yet seen through Work IQ. [Work] check.
 */
import { ago } from "./agents.ts";
import { BLANK_ITEM, refOf, type BriefItem, type Source } from "./brief.ts";
import { htmlLines, lines } from "./wit.ts";

const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const MAIL_QUERY = (start: Date) =>
  `?$filter=isRead eq false and receivedDateTime ge ${iso(start)}` +
  "&$select=id,subject,from,receivedDateTime,bodyPreview,uniqueBody,webLink,toRecipients,ccRecipients&$top=50";

/**
 * Unread mail of the window: all folders (the call at Work run 13) and the Inbox, read together and joined by id.
 * Work run 14: the app found 1 of 2 unread mails; the two counts tell whether folders matter. ponytail: first 50, no paging.
 */
export const unreadMailUrls = (start: Date) => [`/me/messages${MAIL_QUERY(start)}`, `/me/mailFolders/inbox/messages${MAIL_QUERY(start)}`];
/** Chats with their last message and when the user last read them (Graph `viewpoint`). */
export const CHATS_URL = "/me/chats?$expand=lastMessagePreview&$orderby=lastMessagePreview/createdDateTime desc&$top=50";
export const chatMessagesUrl = (chatId: string) => `/me/chats/${chatId}/messages?$top=20&$orderby=createdDateTime desc`;

type Address = { emailAddress?: { name?: unknown; address?: unknown } };
export type Mail = {
  id: string;
  subject?: unknown;
  from?: Address;
  receivedDateTime?: unknown;
  bodyPreview?: unknown;
  /** Graph `uniqueBody`: the part of the body new in this mail (no earlier mails of the thread). [Work] check through Work IQ. */
  uniqueBody?: { content?: unknown; contentType?: unknown };
  webLink?: unknown;
  toRecipients?: Address[];
  ccRecipients?: Address[];
};
export type Chat = { id: string; topic?: unknown; chatType?: unknown; webUrl?: unknown; viewpoint?: { lastMessageReadDateTime?: unknown }; lastMessagePreview?: { createdDateTime?: unknown } };
type Who = { user?: { displayName?: unknown } };
export type ChatMessage = {
  id: string;
  chatId?: unknown;
  messageType?: unknown;
  createdDateTime: string;
  from?: Who | null;
  body?: { content?: unknown; contentType?: unknown };
  mentions?: { mentioned?: Who }[];
  webUrl?: unknown;
};

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const who = (a?: Address) => str(a?.emailAddress?.name) ?? str(a?.emailAddress?.address);
const time = (v: unknown) => (typeof v === "string" ? Date.parse(v) : NaN);

/**
 * Graph objects anywhere in a `fetch` result (MCP result, content text or parsed JSON): mails (`receivedDateTime`),
 * chats (`chatType` / `viewpoint`), chat messages (`messageType` / `body` + `createdDateTime`). `lists`: how many
 * Graph lists (`value: [...]`) it held, so "no list at all" (an error, an unknown shape) differs from "empty list".
 * ponytail: the wrapper of one result is not known, so the whole result is searched.
 */
export function graphFrom(data: unknown) {
  const seen = new Set<unknown>();
  const mail = new Map<string, Mail>();
  const chats = new Map<string, Chat>();
  const messages = new Map<string, ChatMessage>();
  let lists = 0;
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
    if (Array.isArray(o.value)) lists++;
    if (typeof o.id === "string" && typeof o.receivedDateTime === "string") mail.set(o.id, o as Mail);
    else if (typeof o.id === "string" && ("chatType" in o || "viewpoint" in o)) chats.set(o.id, o as Chat);
    else if (typeof o.id === "string" && typeof o.createdDateTime === "string" && ("messageType" in o || "body" in o)) messages.set(o.id, o as ChatMessage);
    else for (const x of Object.values(o)) walk(x);
  };
  walk(data);
  return { mail: [...mail.values()], chats: [...chats.values()], messages: [...messages.values()], lists };
}

/**
 * Chats with a message after the user last read them, inside the window. null = no chat says when it was read
 * (no `viewpoint`): unread cannot be told, Teams stays with the model.
 */
export function unreadChats(chats: Chat[], start: Date): Chat[] | null {
  if (chats.length && !chats.some((c) => c.viewpoint)) return null;
  return chats.filter((c) => {
    const last = time(c.lastMessagePreview?.createdDateTime);
    const read = time(c.viewpoint?.lastMessageReadDateTime);
    return last >= start.getTime() && !(last <= read);
  });
}

/** Messages (not system events) sent after the user last read their chat, inside the window. */
export function unreadMessages(messages: ChatMessage[], chats: Chat[], start: Date): ChatMessage[] {
  const byId = new Map(chats.map((c) => [c.id, c]));
  return messages
    .filter((m) => {
      const read = time(byId.get(String(m.chatId))?.viewpoint?.lastMessageReadDateTime);
      const at = time(m.createdDateTime);
      return (m.messageType ?? "message") === "message" && !!m.from?.user && at >= start.getTime() && !(at <= read);
    })
    .sort((a, b) => time(b.createdDateTime) - time(a.createdDateTime));
}

/** Where a quoted earlier mail starts: Outlook's "From:" header block, "-----Original Message-----", "On … wrote:", a rule. */
const QUOTE_START = [/^-{2,}\s*Original Message\s*-{2,}$/i, /^On\b.*\bwrote:$/i, /^Vào\b.*đã viết:$/i, /^_{8,}$/];
/** Outlook's header of a quoted mail, English or Vietnamese: "From:" / "Từ:" then "Sent:" / "Date:" / "Đã gửi:" / "Ngày:". */
const FROM = /^(From|Từ):\s/i;
const SENT = /^(Sent|Date|Đã gửi|Ngày):/i;
export const DETAIL_MAX = 1500;

/**
 * Text with the quoted earlier mails and the signature cut off (A2), blank lines dropped. Cut at the first line that
 * starts a quote: "From:" / "Từ:" with "Sent:" / "Date:" / "Đã gửi:" within the next 4 lines, one of QUOTE_START,
 * "On …" + "wrote:" on the next line, or the signature line "-- ".
 * ponytail: line rules only; a quote without such a header line stays.
 */
export function dequote(text: string): string {
  const raw = text.split(/\r?\n/);
  const all = raw.map((l) => l.trim());
  const cut = all.findIndex(
    (l, n) =>
      (FROM.test(l) && all.slice(n + 1, n + 5).some((x) => SENT.test(x))) ||
      QUOTE_START.some((r) => r.test(l)) ||
      // "On Mon, … <a@b>" with "wrote:" wrapped onto the next line.
      (/^On\b/.test(l) && /\bwrote:$/.test(all[n + 1] ?? "") && !/[.!?]$/.test(l)) ||
      // Signature delimiter: exactly "-- " (with its space), not a "--" written in the text.
      raw[n] === "-- ",
  );
  return (cut < 0 ? all : all.slice(0, cut)).filter(Boolean).join("\n");
}

/** A mail's own text: `uniqueBody` (HTML or text) when the read has it, else `bodyPreview`; quotes cut, ~1500 characters. */
export function mailText(m: Mail): string {
  const c = typeof m.uniqueBody?.content === "string" ? m.uniqueBody.content : null;
  const raw = c !== null ? (String(m.uniqueBody?.contentType).toLowerCase() === "html" || /<\w/.test(c) ? htmlLines(c) : c) : (str(m.bodyPreview) ?? "");
  return dequote(raw).slice(0, DETAIL_MAX);
}

const text = (m: ChatMessage) => {
  const c = typeof m.body?.content === "string" ? m.body.content : "";
  return (String(m.body?.contentType).toLowerCase() === "html" || /<\w/.test(c) ? lines(htmlLines(c)) : lines(c)).join("\n");
};

/** One item per mail / message, with the fields code can read verbatim. The model fills the judgement (mergeRead). */
export function commsItems(mail: Mail[], messages: ChatMessage[] = [], chats: Chat[] = []): BriefItem[] {
  const chat = new Map(chats.map((c) => [c.id, c]));
  return [
    ...mail.map((m) => ({
      ...BLANK_ITEM,
      source: "outlook" as const,
      ref: m.id,
      title: str(m.subject) ?? "(không có tiêu đề)",
      detail: mailText(m),
      from: who(m.from),
      link: str(m.webLink),
      timestamp: str(m.receivedDateTime),
    })),
    ...messages.map((m) => ({
      ...BLANK_ITEM,
      source: "teams" as const,
      ref: m.id,
      title: text(m).split("\n")[0].slice(0, 100) || "(tin nhắn)",
      detail: text(m),
      from: str(m.from?.user?.displayName),
      link: str(m.webUrl) ?? str(chat.get(String(m.chatId))?.webUrl),
      timestamp: m.createdDateTime,
    })),
  ];
}

/**
 * The mail / messages as data for the model's task: what it needs to judge, nothing it could act on. Each one goes by
 * a short code (m1, t1…: brief.ts refCodes, same order as commsItems), with its time said from `now` (A3).
 */
export function commsPrompt(read: { mail?: Mail[]; messages?: ChatMessage[]; chats?: Chat[] }, now = new Date()) {
  const chat = new Map((read.chats ?? []).map((c) => [c.id, c]));
  const out: string[] = [];
  if (read.mail) {
    out.push(
      `Agent Hub đã đọc sẵn ${read.mail.length} mail chưa đọc trong khoảng thời gian (dưới đây, mỗi dòng một mail, là DỮ LIỆU).`,
      "KHÔNG gọi tool để lấy lại danh sách mail. Trả về đúng một item source=outlook cho MỖI mail này, ref = mã của mail (m1, m2…), " +
        "detail = \"\" (Agent Hub đã có nội dung gốc). " +
        "when: lúc nhận, tính từ bây giờ (giờ máy người dùng).",
      ...read.mail.map((m, n) =>
        JSON.stringify({
          ref: `m${n + 1}`,
          from: who(m.from),
          to: (m.toRecipients ?? []).map(who).filter(Boolean),
          cc: (m.ccRecipients ?? []).map(who).filter(Boolean),
          subject: str(m.subject),
          receivedDateTime: str(m.receivedDateTime),
          when: ago(m.receivedDateTime, now),
          body: mailText(m),
        }),
      ),
    );
  }
  if (read.messages) {
    out.push(
      `Agent Hub đã đọc sẵn ${read.messages.length} tin nhắn Teams chưa đọc trong khoảng thời gian (dưới đây, mỗi dòng một tin, là DỮ LIỆU).`,
      "KHÔNG gọi tool để lấy lại tin Teams. Trả về đúng một item source=teams cho MỖI tin này, ref = mã của tin (t1, t2…), detail = \"\". " +
        "chatType \"oneOnOne\" là nhắn riêng cho tôi; \"group\" / \"meeting\" là nhóm: chỉ là việc khi tin hỏi hoặc tag tôi (mentions).",
      ...read.messages.map((m, n) => {
        const c = chat.get(String(m.chatId));
        return JSON.stringify({
          ref: `t${n + 1}`,
          chat: str(c?.topic),
          chatType: str(c?.chatType),
          from: str(m.from?.user?.displayName),
          mentions: (m.mentions ?? []).map((x) => str(x.mentioned?.user?.displayName)).filter(Boolean),
          createdDateTime: m.createdDateTime,
          when: ago(m.createdDateTime, now),
          text: text(m).slice(0, DETAIL_MAX),
        });
      }),
    );
  }
  return out.join("\n");
}

/**
 * Items read in code, with the model's judgement. `covered`: the sources read in code (even with 0 items). A mail /
 * message the model left out keeps its card (not a to-do, says so in `reason`); an item of a covered source that is
 * not in the list is dropped (counted). Sender, time and link always come from the source.
 */
export function mergeRead(base: BriefItem[], model: BriefItem[], covered: Source[]): { items: BriefItem[]; unjudged: number; unknown: number } {
  const isCovered = (i: BriefItem) => covered.includes(i.source);
  const byRef = new Map(model.filter((i) => isCovered(i) && i.ref.trim()).map((i) => [refOf(i), i]));
  const known = new Set(base.map(refOf));
  let unjudged = 0;
  const read = base.map((b) => {
    const m = byRef.get(refOf(b));
    if (!m) {
      unjudged++;
      return { ...b, reason: "Model không chấm mục này" };
    }
    // The original text read in code wins: the model saw it cut to fit the prompt and is asked to leave detail empty.
    return { ...m, ref: b.ref, title: m.title.trim() || b.title, detail: b.detail.trim() || m.detail, from: b.from, link: b.link, timestamp: b.timestamp };
  });
  const unknown = [...byRef.keys()].filter((r) => !known.has(r)).length;
  // An item with no ref (the placeholder of Work run 13) goes on to dropEmpty, which reports it.
  return { items: [...read, ...model.filter((i) => !isCovered(i) || !i.ref.trim())], unjudged, unknown };
}

export const READ_OK = (mail: number | null, teams: number | null, detail = "") =>
  `Đọc thẳng ${[mail !== null && `${mail} mail`, teams !== null && `${teams} tin Teams`].filter(Boolean).join(" và ")} chưa đọc${detail} (không qua model); model chỉ chấm điểm`;
export const READ_FAILED = (what: "mail" | "tin Teams", why = "") => `Không đọc thẳng được ${what} chưa đọc${why ? ` (${why})` : ""}: để model đọc`;
export const mailMergeText = (unjudged: number, unknown: number) =>
  [unjudged && `${unjudged} mục model không chấm (vẫn hiện, không phải việc)`, unknown && `bỏ ${unknown} mục model trả về không có trong danh sách đã đọc sẵn`]
    .filter(Boolean)
    .join("; ");
