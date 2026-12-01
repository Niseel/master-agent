/**
 * wit-reader: every field of one ADO work item that matters for "check việc" (milestone-1 §5). The runtime calls
 * `wit_work_item` itself (`directRead`, no model turn, no AI Credits) and reads the fields in code, so text stays
 * verbatim. The model only runs if that call fails.
 */
import { z } from "zod";
import { ago, only, readerAgents, UNTRUSTED_RULE, type AgentSpec } from "./agents.ts";
import { BLANK_ITEM, type BriefItem } from "./brief.ts";
import type { HubConfig } from "./config.ts";

// Every field required (nullable instead of optional): strict structured output needs it (model fallback).
export const WorkItem = z.object({
  id: z.number().nullable(),
  type: z.string().nullable(),
  title: z.string(),
  state: z.string().nullable(),
  /** ADO Priority field, 1 (highest) to 4. */
  priority: z.number().nullable(),
  storyPoints: z.number().nullable(),
  originalEstimate: z.number().nullable(),
  remainingWork: z.number().nullable(),
  completedWork: z.number().nullable(),
  assignedTo: z.string().nullable(),
  iteration: z.string().nullable(),
  /** Due date, else target date (ISO). */
  dueDate: z.string().nullable(),
  tags: z.array(z.string()),
  /** Plain text, one line per paragraph or list item. */
  description: z.string(),
  acceptanceCriteria: z.array(z.string()),
  url: z.string().nullable(),
});
export type WorkItem = z.infer<typeof WorkItem>;

export const DIRECT_READ_OK = "Đọc thẳng work item (nguyên văn, không qua model, không tốn AI Credits)";
export const DIRECT_READ_FAILED = "Không đọc thẳng được work item: để model đọc";

/** HTML of an ADO rich-text field -> plain lines: list items, <br>, blocks become line breaks; tags dropped; entities decoded. */
export const htmlLines = (html: string) =>
  html
    .replace(/<li\b[^>]*>|<br\s*\/?>|<\/(?:li|p|div|h\d|tr)\s*>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");

/** Non-empty trimmed lines; list markers ("-", "*", "1.", "AC1:") dropped. */
export const lines = (text: string) =>
  text
    .split(/\r?\n/)
    .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|AC\s*\d+\s*[:.)-])\s*/i, "").trim())
    .filter(Boolean);

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const html = (v: unknown) => (typeof v === "string" ? lines(htmlLines(v)) : []);

/**
 * Work item fields of a `wit_work_item` get result. `data`: the tool result (MCP result object, content text or parsed
 * JSON). null = no work item with `fields` found in it.
 * ponytail: one AC per line/list item; a criterion written over several lines (Given/When/Then) splits.
 */
export function workItemFrom(data: unknown): WorkItem | null {
  return workItemsFrom(data)[0] ?? null;
}

/** Every work item (an object with `fields` holding System.Title) anywhere in a tool result, e.g. a `get_batch` answer. */
export const workItemsFrom = (data: unknown): WorkItem[] => rawWorkItems(data).map(toWorkItem);

function rawWorkItems(data: unknown): Record<string, unknown>[] {
  const seen = new Set<unknown>();
  const found: Record<string, unknown>[] = [];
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
    if (o.fields && typeof o.fields === "object" && "System.Title" in o.fields) found.push(o);
    else for (const x of Object.values(o)) walk(x);
  };
  walk(data);
  return found;
}

function toWorkItem(wi: Record<string, unknown>): WorkItem {
  const f = wi.fields as Record<string, unknown>;
  const who = f["System.AssignedTo"];
  const links = wi._links as { html?: { href?: unknown } } | undefined;
  return {
    id: num(wi.id) ?? num(f["System.Id"]),
    type: str(f["System.WorkItemType"]),
    title: String(f["System.Title"] ?? ""),
    state: str(f["System.State"]),
    priority: num(f["Microsoft.VSTS.Common.Priority"]),
    storyPoints: num(f["Microsoft.VSTS.Scheduling.StoryPoints"]),
    originalEstimate: num(f["Microsoft.VSTS.Scheduling.OriginalEstimate"]),
    remainingWork: num(f["Microsoft.VSTS.Scheduling.RemainingWork"]),
    completedWork: num(f["Microsoft.VSTS.Scheduling.CompletedWork"]),
    // Identity fields come as { displayName, uniqueName, ... } or as "Name <mail>".
    assignedTo: str((who as { displayName?: unknown } | null)?.displayName) ?? str(who),
    iteration: str(f["System.IterationPath"]),
    dueDate: str(f["Microsoft.VSTS.Scheduling.DueDate"]) ?? str(f["Microsoft.VSTS.Scheduling.TargetDate"]),
    tags: (str(f["System.Tags"]) ?? "").split(";").map((t) => t.trim()).filter(Boolean),
    description: html(f["System.Description"]).join("\n"),
    acceptanceCriteria: html(f["Microsoft.VSTS.Common.AcceptanceCriteria"]),
    url: str(links?.html?.href),
  };
}

/**
 * Reads one work item. Same ADO server and read-only header as board-reader, but only `wit_work_item`. The runtime
 * calls that tool itself (`directRead`) and reads the fields in code; the model only runs if that call fails.
 */
export function witReader(cfg: HubConfig, id: number): AgentSpec {
  const board = readerAgents(cfg).find((a) => a.name === "board-reader")!;
  return {
    ...board,
    name: "wit-reader",
    displayName: "Work item ADO",
    prompt:
      "Bạn là agent đọc đủ thông tin một work item Azure DevOps.\n\n" +
      `${UNTRUSTED_RULE}\n\nChỉ dùng tool chỉ-đọc. Trả về JSON đúng schema được yêu cầu.`,
    task:
      `Đọc work item ${id} bằng \`wit_work_item\` action "get" (project "${cfg.ado.project || "(theo work item)"}"). ` +
      "Điền các trường từ `fields` của work item, giữ NGUYÊN VĂN (không dịch, không diễn đạt lại). description và " +
      "acceptanceCriteria: bỏ thẻ HTML; mỗi mục danh sách hoặc mỗi dòng AC là một phần tử. Trường không có thì null " +
      "(tags, acceptanceCriteria: []; description: \"\").",
    readTools: only("ado", ["wit_work_item"]),
    // Same call the model made at Work run 11 (`action`, `id`, `project`).
    directRead: { server: "ado", tool: "wit_work_item", args: { action: "get", id, ...(cfg.ado.project ? { project: cfg.ado.project } : {}) } },
    output: "workItem",
  };
}


const CLOSED = /^(done|closed|removed|resolved|completed)$/i;
export const isClosed = (state: string | null) => !!state && CLOSED.test(state);

/**
 * Fields `get_batch` is asked for: what toWorkItem and board items read. Without `fields` the ADO MCP answers a short
 * default set (no priority, sprint, description, dates: review of run 16); the model passed `fields` at Work runs 5–6.
 */
export const WORK_ITEM_FIELDS = [
  "System.Id", "System.WorkItemType", "System.Title", "System.State", "System.AssignedTo", "System.IterationPath", "System.Tags",
  "System.Description", "System.ChangedBy", "System.ChangedDate", "Microsoft.VSTS.Common.Priority", "Microsoft.VSTS.Scheduling.StoryPoints",
  "Microsoft.VSTS.Scheduling.OriginalEstimate", "Microsoft.VSTS.Scheduling.RemainingWork", "Microsoft.VSTS.Scheduling.CompletedWork",
  "Microsoft.VSTS.Scheduling.DueDate", "Microsoft.VSTS.Scheduling.TargetDate",
];

/** A batch read with `fields` has no `_links`: the work item's web link is built from the org (and project). */
export const withUrl = <T extends Pick<WorkItem, "id" | "url">>(list: T[], ado: { org: string; project: string }): T[] =>
  list.map((w) =>
    w.url || w.id === null || !ado.org
      ? w
      : { ...w, url: `https://dev.azure.com/${encodeURIComponent(ado.org)}/${ado.project ? `${encodeURIComponent(ado.project)}/` : ""}_workitems/edit/${w.id}` },
  );

/**
 * Board items with the work item's own fields (milestone-1 §5 wit-reader): ADO Priority, deadline, link, and state,
 * sprint, points, hours in the detail. A Done / Closed / Removed work item is dropped, whatever the model said
 * (Thành, 2026-11-29: done work does not show in check việc).
 */
export function enrichFromWorkItems(items: BriefItem[], workItems: WorkItem[]): BriefItem[] {
  const byId = new Map(workItems.filter((w) => w.id !== null).map((w) => [String(w.id), w]));
  const closed = (i: BriefItem) => {
    const w = i.source === "ado" ? byId.get(i.ref.trim()) : undefined;
    return isClosed(w?.state ?? null);
  };
  return items.filter((i) => !closed(i)).map((i) => {
    const w = i.source === "ado" ? byId.get(i.ref.trim()) : undefined;
    if (!w) return i;
    const facts = [
      w.type,
      w.state && `Trạng thái: ${w.state}`,
      w.iteration && `Sprint: ${w.iteration}`,
      w.storyPoints !== null && `Point: ${w.storyPoints}`,
      w.remainingWork !== null && `Còn lại: ${w.remainingWork}h`,
      w.assignedTo && `Giao cho: ${w.assignedTo}`,
    ].filter(Boolean).join(" · ");
    return {
      ...i,
      priority: w.priority ?? i.priority,
      dueDate: i.dueDate ?? w.dueDate,
      link: i.link ?? w.url,
      detail: facts && !i.detail.startsWith(facts) ? `${facts}\n${i.detail}` : i.detail,
    };
  });
}

/** Numeric refs of ADO items: the work items to read for enrichment. */
export const workItemIds = (items: BriefItem[]) => [...new Set(items.filter((i) => i.source === "ado" && /^\d+$/.test(i.ref.trim())).map((i) => Number(i.ref)))];

export const ENRICH_OK = (n: number) => `Đọc thẳng ${n} work item (Priority, hạn, trạng thái, sprint; không qua model)`;
export const ENRICH_FAILED = "Không đọc thẳng được work item: giữ kết quả của model";


/**
 * board-reader reads the board in code (C1), like comms-reader's mail: fixed WIQL from the board rule (agents.ts TODO
 * board), the ids, then `get_batch`; the model only judges. No subquery (WIQL has none). `days`: agents.ts windowDays.
 * ponytail: `wit_query` params (`action: "wiql"`, `wiql`, `project`) are the mock's; [Work] check.
 */
export function boardWiql(days: number, project = "") {
  // Only the project's work items when one is set (the `project` param alone only resolves macros). Newest first, so a
  // cut at 200 drops the oldest.
  const scope = project ? " AND [System.TeamProject] = @project" : "";
  const order = " ORDER BY [System.ChangedDate] DESC";
  return {
    assigned: `SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me AND [System.State] NOT IN ('Done', 'Closed', 'Removed')${scope}${order}`,
    // ponytail: ChangedDate is any change, not the mention; "24h" is @Today - 1 (up to ~48h); @RecentMentions goes back 30 days.
    mentioned: `SELECT [System.Id] FROM WorkItems WHERE [System.Id] IN (@RecentMentions) AND [System.ChangedDate] >= @Today - ${days}${scope}${order}`,
  };
}

/** `\Orders\Iteration\Sprint 42` (classification node) and `Orders\Sprint 42` (work item field) say the same sprint. */
const sprintKey = (path: string) =>
  path
    .split("\\")
    .filter(Boolean)
    .filter((seg, n) => !(n === 1 && seg.toLowerCase() === "iteration"))
    .join("\\")
    .toLowerCase();

/**
 * Sprints of a `work` `list_iterations` answer: objects with a path (or name) and a start date, top level or under
 * `attributes` (REST shape). ponytail: real shape not yet seen through the ADO MCP; [Work] check.
 */
export function sprintsFrom(data: unknown): { key: string; name: string; start: number; finish: number }[] {
  const out: { key: string; name: string; start: number; finish: number }[] = [];
  const seen = new Set<unknown>();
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
    const at = (o.attributes ?? o) as Record<string, unknown>;
    const start = Date.parse(String(at.startDate ?? ""));
    const name = str(o.name);
    if (name && !Number.isNaN(start)) out.push({ key: sprintKey(str(o.path) ?? name), name: name.toLowerCase(), start, finish: Date.parse(String(at.finishDate ?? "")) });
    else for (const x of Object.values(o)) walk(x);
  };
  walk(data);
  return out;
}

/**
 * Board rule (agents.ts TODO board): assigned work items of the current sprint or a past one (left over). Ones in a
 * future sprint or in no sprint (backlog) are dropped; mentioned ones always stay. Each kept item gets its sprint label.
 * null = no sprint known for any assigned item (an unknown answer or path format): no filter, the model judges.
 */
export function sprintFilter(list: BoardWorkItem[], mentioned: Set<number>, sprints: ReturnType<typeof sprintsFrom>, now: Date) {
  const of = (w: BoardWorkItem) => {
    if (!w.iteration) return undefined;
    const key = sprintKey(w.iteration);
    const last = key.split("\\").at(-1);
    return sprints.find((s) => s.key === key) ?? sprints.find((s) => s.name === last);
  };
  if (!list.some((w) => !mentioned.has(w.id) && of(w))) return null;
  const t = now.getTime();
  const label = new Map<number, string>();
  const kept = list.filter((w) => {
    const s = of(w);
    const l = !s ? null : s.start > t ? "sprint sau" : s.finish >= t || Number.isNaN(s.finish) ? "sprint hiện tại" : "sprint trước (tồn)";
    if (l) label.set(w.id, l);
    return mentioned.has(w.id) || (l !== null && l !== "sprint sau");
  });
  return { kept, label, dropped: list.length - kept.length };
}

/**
 * Ids of a WIQL answer (`workItems: [{ id }]` anywhere in the tool result). null = no such list (an error text, an
 * unknown shape): not an empty board.
 */
export function wiqlIds(data: unknown): number[] | null {
  let ids: number[] | null = null;
  const seen = new Set<unknown>();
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
    if (Array.isArray(o.workItems)) ids = [...(ids ?? []), ...o.workItems.flatMap((w) => num((w as { id?: unknown })?.id) ?? [])];
    else for (const x of Object.values(o)) walk(x);
  };
  walk(data);
  return ids;
}

/** A work item read in code, with who changed it last and when (System.ChangedBy / ChangedDate). */
export type BoardWorkItem = WorkItem & { id: number; changedBy: string | null; changedDate: string | null };

export function boardWorkItems(data: unknown): BoardWorkItem[] {
  return rawWorkItems(data).flatMap((r) => {
    const w = toWorkItem(r);
    const f = r.fields as Record<string, unknown>;
    const by = f["System.ChangedBy"];
    return w.id === null ? [] : [{ ...w, id: w.id, changedBy: str((by as { displayName?: unknown } | null)?.displayName) ?? str(by), changedDate: str(f["System.ChangedDate"]) }];
  });
}

/** One item per work item, with the fields code reads verbatim (`ref` = the number). The model fills the judgement. */
export const boardItems = (list: BoardWorkItem[]): BriefItem[] =>
  list.map((w) => ({
    ...BLANK_ITEM,
    source: "ado" as const,
    ref: String(w.id),
    title: w.title || `Work item ${w.id}`,
    detail: w.description.slice(0, 1500),
    from: w.changedBy,
    link: w.url,
    timestamp: w.changedDate,
    priority: w.priority,
    dueDate: w.dueDate,
  }));

/** The work items as data for the model, by short code (w1, w2…: brief.ts refCodes, same order as boardItems). */
export function boardPrompt(list: BoardWorkItem[], mentioned: Set<number>, now = new Date(), sprint = new Map<number, string>()) {
  return [
    `Agent Hub đã đọc sẵn ${list.length} work item bằng WIQL (giao cho tôi chưa xong, thuộc sprint hiện tại hoặc tồn từ sprint trước; và có comment tag tôi trong khoảng thời gian). Dưới đây, mỗi dòng một work item, là DỮ LIỆU.`,
    "KHÔNG gọi tool nào: mọi thứ cần đã có ở đây. Trả về đúng một item source=ado cho MỖI work item này, " +
      "ref = mã của work item (w1, w2…), detail = \"\" (Agent Hub đã có nội dung gốc). mentioned = true: có comment tag tôi. " +
      "sprint: sprint của work item so với hôm nay (null = không rõ). changed: lần thay đổi cuối, tính từ bây giờ (giờ máy người dùng).",
    ...list.map((w, n) =>
      JSON.stringify({
        ref: `w${n + 1}`,
        id: w.id,
        type: w.type,
        title: w.title,
        state: w.state,
        iteration: w.iteration,
        sprint: sprint.get(w.id) ?? null,
        priority: w.priority,
        assignedTo: w.assignedTo,
        mentioned: mentioned.has(w.id),
        changedBy: w.changedBy,
        changed: ago(w.changedDate, now),
        dueDate: w.dueDate,
        tags: w.tags,
        description: w.description.slice(0, 1500),
      }),
    ),
  ].join("\n");
}

export const BOARD_READ_OK = (n: number, mentioned: number, notes: string[] = []) =>
  `Đọc thẳng ${n} work item bằng WIQL (${[`${mentioned} có comment tag bạn`, ...notes].join("; ")}; không qua model); model chỉ chấm điểm`;
export const BOARD_READ_FAILED = "Không đọc thẳng được board (WIQL): để model đọc";
