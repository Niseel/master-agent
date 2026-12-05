import { appendFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import type { AgentSpec } from "./agents.ts";

export type Decision = "allow" | "deny";

// Words that mark a tool as a write. Matched per name segment, so "list_workflow_runs" stays a read.
const WRITE_WORDS = new Set(
  ("create update delete remove send post reply forward write merge close reopen assign add edit patch " +
    "set move approve dismiss run rerun trigger cancel push upload comment star fork transfer lock " +
    "restart start stop deploy scale invoke execute mark resolve action").split(" "),
);

/** Split `ado-wit_updateWorkItem` into [ado, wit, update, work, item]. */
const segments = (name: string) =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);

/**
 * Reads whose names look like writes ("run"), checked at Work from their descriptions (docs/mcp-tools.md, work-feedback
 * run 13): only made tickable on the gate form, never added to a default allowlist. `run_secret_scanning` stays locked:
 * it sends content out to be scanned.
 */
const KNOWN_READS = ["pipelines_run", "testplan_test_run"];

/**
 * Tools of a browser-session MCP (an optional gate on a logged-in browser) that act as the user or reach anything the
 * browser can: run script, click / type, confirm, call any API, open a URL, read any page, list tabs. Locked by exact
 * name (server-relative, or after the `<server>-` prefix), so `pull_request_read` or `issue_read` stay reads. Every
 * `browser_*` tool too (Playwright-style MCPs: `browser_click`, `browser_navigate`, `browser_evaluate`, and
 * `browser_snapshot`, which reads whatever page the signed-in browser shows). ponytail: names only; another browser MCP
 * with other names is not caught.
 */
const LOCKED = new Set(["eval", "do", "confirm", "api", "open", "read", "tabs"]);
export const lockedByName = (tool: string) => {
  const bare = tool.slice(tool.indexOf("-") + 1);
  return LOCKED.has(tool) || LOCKED.has(bare) || tool.startsWith("browser_") || bare.startsWith("browser_");
};

/** A write by its name (WRITE_WORDS), or a locked browser tool: never tickable, never allowed to a reader. */
export const looksLikeWrite = (tool: string) =>
  lockedByName(tool) || (!KNOWN_READS.some((r) => tool === r || tool.endsWith(`-${r}`)) && segments(tool).some((s) => WRITE_WORDS.has(s)));

/**
 * Runtime name `<server>-<tool>` of an MCP tool. Found at Work run 13 (SDK 2.0.4): a permission request for a call the
 * runtime made itself (`rpc.mcp.callTool`) already carries `<server>-<tool>` as `toolName`, so adding the prefix again
 * gave `ado-ado-wit_work_item`, which the gate denied.
 */
export const wireName = (server: string, tool: string) => (tool.startsWith(`${server}-`) ? tool : `${server}-${tool}`);

/**
 * The tool gate. `tool` is the runtime name `<server-key>-<tool>`. Agents only read: allow their own servers' listed
 * read tools, deny everything else. There is no approval queue: a write is always denied.
 */
export function decide(agent: AgentSpec, tool: string): { decision: Decision; reason: string } {
  if (agent.customTools?.includes(tool)) return { decision: "allow", reason: "Tool đọc của Agent Hub" };
  const own = Object.keys(agent.mcpServers).some((k) => tool.startsWith(`${k}-`));
  if (!own) return { decision: "deny", reason: `Tool ${tool} không thuộc MCP server của ${agent.name}` };
  if (agent.readTools !== "*") {
    return agent.readTools.includes(tool)
      ? { decision: "allow", reason: "Trong allowlist" }
      : { decision: "deny", reason: `Tool ${tool} không có trong allowlist của ${agent.name}` };
  }
  return looksLikeWrite(tool)
    ? { decision: "deny", reason: `Agent đọc không được gọi tool ghi (${tool})` }
    : { decision: "allow", reason: "Tool đọc (heuristic, chưa có allowlist)" };
}

export { DENIED_PREFIX } from "./hints.ts";

/** An item id from a source: never a path separator, query or space (the id comes through the model). */
export const ITEM_ID = /^[A-Za-z0-9._=+-]{1,400}$/;
const READ_PATH = /^\/me\/messages\/([^/]+)$/;

/**
 * The only write Agent Hub makes, and never through a model: mark one mail read in Outlook when the signed-in user
 * opens its card (Thành, 2026-11-29). Exactly Work IQ `update_entity` { entityUrl: "/me/messages/<id>", jsonBody:
 * { isRead: true } } (jsonBody also as that JSON text); anything else is denied. Work run 14: `do_action` needs an
 * `actionUrl` and its description says fields change through `update_entity`. `tool` is the server-relative name.
 */
export function decideHubWrite(tool: string, args: unknown): { decision: Decision; reason: string } {
  const a = (args ?? {}) as Record<string, unknown>;
  const body = (() => {
    try {
      return (typeof a.jsonBody === "string" ? JSON.parse(a.jsonBody) : a.jsonBody) as Record<string, unknown> | undefined;
    } catch {
      return undefined;
    }
  })();
  const id = typeof a.entityUrl === "string" ? a.entityUrl.match(READ_PATH)?.[1] : undefined;
  const ok =
    tool === "update_entity" &&
    Object.keys(a).sort().join() === "entityUrl,jsonBody" &&
    !!body && typeof body === "object" && Object.keys(body).join() === "isRead" && body.isRead === true &&
    !!id && ITEM_ID.test(id);
  return ok ? { decision: "allow", reason: "Đánh dấu đã đọc khi người dùng mở card" } : { decision: "deny", reason: `Hub chỉ được đánh dấu mail đã đọc (${tool})` };
}

/**
 * Extra text for the model when a call is denied: the tools it may call. The model sees this reason and fixes a
 * guessed tool name on its next try (found at Work: `github-list`, `github-list_workflow_runs_placeholder`).
 * Kept out of the audit/report reason so those stay short.
 */
export const denyHint = (agent: AgentSpec) =>
  agent.readTools === "*" ? "" : ` Chỉ dùng các tool: ${agent.readTools.join(", ")}.`;

const SECRET_KEY = /token|secret|password|passwd|api[-_]?key|authorization|cookie|credential/i;

/** Deep-copy `value`, replacing secret-looking fields with "***". */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, SECRET_KEY.test(k) ? "***" : redact(v)]),
    );
  }
  return value;
}

/** Append one line to <AGENTHUB_LOG_DIR or root/logs>/audit-YYYY-MM-DD.jsonl. Tests set AGENTHUB_LOG_DIR to a temp dir. */
export function audit(root: string, entry: { agent: string; tool: string; args: unknown; decision: string; reason?: string }) {
  const dir = process.env.AGENTHUB_LOG_DIR || path.join(root, "logs");
  mkdirSync(dir, { recursive: true });
  const now = new Date();
  const line = JSON.stringify({ at: now.toISOString(), ...entry, args: redact(entry.args) });
  appendFileSync(path.join(dir, `audit-${now.toISOString().slice(0, 10)}.jsonl`), line + "\n");
}
