/**
 * Milestone 2 "Hộp thư đi": a draft written in a prep run becomes ONE write call (or an upload + link + comment for
 * images), made by Agent Hub's code after the signed-in user edits and approves it on the dashboard. No model ever holds
 * a write tool (docs/milestone-2.md §2).
 * - `callsFor` builds the exact calls from the approved draft; the hub's gate allows those calls and nothing else
 *   (same tool, deep-equal args), every call audited (gate-client.ts openGate, agent "hub").
 * - The AI note is added here, at send time: the text always says AI drafted it and who approved it.
 * - A target the model wrote must be in the run's context (people, chats, mails, work items, PRs) unless the user typed it.
 * ponytail: write tool params are from the tool descriptions seen at Work run 9–10 (docs/mcp-tools-writers.md in git
 * history); [Work] check each kind once (handoff lần 18).
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { MCPServerConfig } from "@microsoft/copilot-sdk";
import { z } from "zod";
import { gateServer, mockServer, type GatePreset } from "./agents.ts";
import type { HubConfig } from "./config.ts";
import { openGate } from "./gate-client.ts";
import { aiNote, DRAFT_KINDS, type DraftKind } from "./playbooks.ts";
import { ITEM_ID } from "./security.ts";

/** Work item types a draft may create, and fields a draft may set (docs/milestone-2.md §7, defaults). */
export const WI_TYPES = ["Task", "Bug"] as const;
export const WI_FIELDS = [
  "System.Title", "System.Description", "System.State", "System.Tags", "Microsoft.VSTS.Common.AcceptanceCriteria",
  "Microsoft.VSTS.Scheduling.RemainingWork", "Microsoft.VSTS.Scheduling.StoryPoints", "Microsoft.VSTS.TCM.ReproSteps",
] as const;

export const Draft = z.object({
  id: z.string().regex(/^d\d{1,3}$/),
  kind: z.enum(DRAFT_KINDS),
  /** Person: a display name or mail address (mail needs an address). */
  to: z.string().max(200).nullable().default(null),
  /** Teams: the chat to post in (from the context). */
  chatId: z.string().max(300).nullable().default(null),
  /** Mail: the message to reply to (from the context); none = a new mail. */
  replyTo: z.string().max(400).nullable().default(null),
  subject: z.string().max(300).nullable().default(null),
  body: z.string().max(20_000).default(""),
  /** Work item id ("1234") or PR ref ("github:owner/repo#12", "ado:orders!42"). */
  target: z.string().max(300).nullable().default(null),
  /** wi-create: Task or Bug. */
  wiType: z.enum(WI_TYPES).nullable().default(null),
  /** wi-create / wi-update: field values. */
  fields: z.record(z.string(), z.union([z.string().max(20_000), z.number()])).default({}),
  /** ado-comment: images saved in the prep folder (file names). */
  images: z.array(z.string().regex(/^[\w.-]{1,100}\.png$/)).max(10).default([]),
  /** Why this draft (one line, from the model). */
  why: z.string().max(500).default(""),
  status: z.enum(["draft", "sending", "sent", "failed"]).default("draft"),
  /** The user changed the recipient / target: it no longer has to come from the context. */
  edited: z.boolean().default(false),
  sentAt: z.string().nullable().default(null),
  error: z.string().nullable().default(null),
  /** What the write returned (id / link), shortened. */
  result: z.string().nullable().default(null),
});
export type Draft = z.infer<typeof Draft>;

/** Everything a model-written target may point at: read in this prep run. */
export interface Known {
  people: string[];
  chats: string[];
  mails: string[];
  workItems: string[];
  prs: string[];
}

export { aiNote } from "./playbooks.ts";
const withNote = (body: string, name: string) => `${body.trim()}\n\n${aiNote(name)}`;

const PR = /^(github):([\w.-]+)\/([\w.-]+)#(\d+)$|^(ado):([\w.-]+)!(\d+)$/;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Why the draft cannot be sent as it is, or null. */
export function checkDraft(d: Draft, known: Known): string | null {
  const lower = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase()));
  const fromContext = (x: string | null, list: string[]) => !x || d.edited || lower(list).has(x.toLowerCase());
  if (!d.body.trim() && d.kind !== "wi-update") return "Nội dung trống";
  switch (d.kind) {
    case "teams":
      if (!d.chatId) return "Teams chỉ gửi vào cuộc chat đã có trong context: chọn Mail và nhập địa chỉ";
      return fromContext(d.chatId, known.chats) ? null : "Cuộc chat không có trong context: chọn lại hoặc gửi Mail";
    case "mail":
      if (d.replyTo) return ITEM_ID.test(d.replyTo) && fromContext(d.replyTo, known.mails) ? null : "Mail trả lời không có trong context";
      if (!d.to || !EMAIL.test(d.to)) return "Mail mới cần địa chỉ người nhận (nhập địa chỉ mail)";
      return fromContext(d.to, known.people) ? null : "Người nhận không có trong context: nhập lại địa chỉ để xác nhận";
    case "ado-comment":
    case "wi-update":
      if (!d.target || !/^\d{1,9}$/.test(d.target)) return "Cần số work item";
      if (!fromContext(d.target, known.workItems)) return "Work item không có trong context: nhập lại số để xác nhận";
      if (d.kind === "wi-update") {
        const bad = Object.keys(d.fields).filter((f) => !(WI_FIELDS as readonly string[]).includes(f));
        if (!Object.keys(d.fields).length) return "Chưa có trường nào để sửa";
        if (bad.length) return `Không được sửa trường: ${bad.join(", ")}`;
      }
      return null;
    case "pr-comment":
    case "pr-review":
      if (!d.target || !PR.test(d.target)) return "Cần PR dạng github:owner/repo#số hoặc ado:repo!số";
      return fromContext(d.target, known.prs) ? null : "PR không có trong context: nhập lại để xác nhận";
    case "wi-create": {
      if (!d.wiType) return "Chọn loại work item (Task hoặc Bug)";
      if (!String(d.fields["System.Title"] ?? "").trim()) return "Work item mới cần tiêu đề";
      const bad = Object.keys(d.fields).filter((f) => !(WI_FIELDS as readonly string[]).includes(f));
      return bad.length ? `Không được đặt trường: ${bad.join(", ")}` : null;
    }
  }
}

export interface Call {
  preset: Extract<GatePreset, "workiq" | "ado" | "github">;
  tool: string;
  args: Record<string, unknown>;
}

/**
 * The exact write calls of an approved draft. `images`: base64 PNG by file name (ado-comment). Attachment uploads come
 * first; the comment then names the uploaded files (the link step needs the upload's URL, so it is built at send time).
 */
export function callsFor(d: Draft, ctx: { project: string; me: string }): Call[] {
  const project = ctx.project ? { project: ctx.project } : {};
  const text = withNote(d.body, ctx.me);
  switch (d.kind) {
    case "teams":
      return [{ preset: "workiq", tool: "create_entity", args: { parentUrl: `/me/chats/${d.chatId}/messages`, jsonBody: { body: { contentType: "text", content: text } } } }];
    case "mail":
      return d.replyTo
        ? [{ preset: "workiq", tool: "create_entity", args: { parentUrl: `/me/messages/${d.replyTo}/reply`, jsonBody: { comment: text } } }]
        : [
            {
              preset: "workiq",
              tool: "create_entity",
              args: {
                parentUrl: "/me/sendMail",
                jsonBody: { message: { subject: d.subject ?? "", body: { contentType: "text", content: text }, toRecipients: [{ emailAddress: { address: d.to } }] }, saveToSentItems: true },
              },
            },
          ];
    case "ado-comment":
      return [
        ...d.images.map((f) => ({ preset: "ado" as const, tool: "wit_work_item_attachment_upload", args: { ...project, fileName: f, contentType: "image/png", content: `<${f}>` } })),
        { preset: "ado", tool: "wit_work_item_comment_write", args: { action: "add", ...project, workItemId: Number(d.target), comment: text, format: "markdown" } },
      ];
    case "wi-update":
      return [{ preset: "ado", tool: "wit_work_item_write", args: { action: "update", ...project, id: Number(d.target), fields: d.fields } }];
    case "wi-create": {
      const fields = { ...d.fields, "System.Description": withNote(String(d.fields["System.Description"] ?? d.body), ctx.me) };
      return [{ preset: "ado", tool: "wit_work_item_write", args: { action: "create", ...project, workItemType: d.wiType, fields } }];
    }
    case "pr-comment":
    case "pr-review": {
      const m = d.target!.match(PR)!;
      if (m[1])
        return d.kind === "pr-review"
          ? [{ preset: "github", tool: "pull_request_review_write", args: { method: "create", owner: m[2], repo: m[3], pullNumber: Number(m[4]), body: text, event: "COMMENT" } }]
          : [{ preset: "github", tool: "add_issue_comment", args: { owner: m[2], repo: m[3], issue_number: Number(m[4]), body: text } }];
      return [{ preset: "ado", tool: "repo_pull_request_thread_write", args: { action: "create", ...project, repositoryId: m[6], pullRequestId: Number(m[7]), content: text } }];
    }
  }
}

/** The write side of a built-in gate: same server without the read-only header; only the hub's outbox uses it. */
export function writeServer(preset: Call["preset"], cfg: HubConfig): MCPServerConfig {
  if (cfg.runtime !== "copilot") return mockServer(cfg, preset);
  const s = gateServer(preset, cfg);
  if (s.type === "http" && s.headers) {
    const { ["X-MCP-Readonly"]: _ro, ...headers } = s.headers;
    return { ...s, headers: preset === "github" ? { ...headers, "X-MCP-Toolsets": "default" } : headers };
  }
  return s;
}

const short = (content: unknown) =>
  (Array.isArray(content) ? content.map((c) => (c as { text?: string }).text ?? "").join(" ") : String(content ?? "")).replace(/\s+/g, " ").slice(0, 300);

/**
 * Send one approved draft: build its calls, open the write gate that allows exactly those calls, make them in order.
 * `dir`: the prep folder holding the draft's images. Returns the draft with its new status.
 */
export async function sendDraft(cfg: HubConfig, d: Draft, ctx: { project: string; me: string; dir: string }, open = openGate): Promise<Draft> {
  const calls = callsFor(d, ctx);
  const preset = calls[0].preset;
  // Image content goes in at send time (the draft only names the files).
  const real = calls.map((c) =>
    c.tool === "wit_work_item_attachment_upload" ? { ...c, args: { ...c.args, content: readFileSync(path.join(ctx.dir, path.basename(String(c.args.fileName)))).toString("base64") } } : c,
  );
  const allowed: { tool: string; args: unknown }[] = real.map((c) => ({ tool: c.tool, args: c.args }));
  const gate = await open(cfg, preset, writeServer(preset, cfg), {
    mockPreset: preset,
    allow: (tool, args) => allowed.some((a) => a.tool === tool && isDeepStrictEqual(a.args, args)),
  });
  try {
    const urls: string[] = [];
    let last = "";
    for (const c of real) {
      let args = c.args;
      // The comment shows the uploaded images; its args are allowed again with the URLs in.
      if (c.tool === "wit_work_item_comment_write" && urls.length) {
        args = { ...args, comment: `${String(args.comment)}\n\n${urls.map((u, i) => `![Ảnh ${i + 1}](${u})`).join("\n")}` };
        allowed.push({ tool: c.tool, args });
      }
      const r = await gate.callTool(c.tool, args);
      if (r.isError) return { ...d, status: "failed", error: short(r.content) || "Lỗi", sentAt: null };
      last = short(r.content);
      if (c.tool === "wit_work_item_attachment_upload") {
        const url = last.match(/https?:\/\/[^\s"']+/)?.[0];
        if (url) urls.push(url);
      }
    }
    return { ...d, status: "sent", error: null, sentAt: new Date().toISOString(), result: last.slice(0, 200) };
  } catch (e) {
    return { ...d, status: "failed", error: e instanceof Error ? e.message : String(e), sentAt: null };
  } finally {
    await gate.close();
  }
}
