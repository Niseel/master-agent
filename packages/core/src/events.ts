import type { SessionEvent } from "@microsoft/copilot-sdk";
import type { BriefItem } from "./brief.ts";
import type { WorkItem } from "./wit.ts";

/** Internal event stream. Every runtime (mock / byok / copilot) emits only these. */
export type HubEvent =
  | { type: "agent.started"; agent: string; at: string }
  | { type: "agent.completed"; agent: string; durationMs?: number; tokens?: number }
  | { type: "agent.failed"; agent: string; error: string }
  | { type: "agent.result"; agent: string; items: BriefItem[] }
  /** wit-reader: every field of one ADO work item. */
  | { type: "workitem.result"; agent: string; item: WorkItem }
  /** `args`: what the tool was called with; `result`: its answer as text, cut at RESULT_MAX (feedback 2026-12-01: open a
   *  call to debug it). Kept in the run's events only (memory, the live stream), never written to disk. */
  | { type: "tool.started"; agent: string; server: string; tool: string; callId: string; args?: unknown }
  | { type: "tool.completed"; callId: string; ok: boolean; error?: string; result?: string }
  | { type: "usage"; agent?: string; usedAiCredits: number; maxAiCredits: number }
  /** Agent Hub's own notes on an agent (the "Thông báo" list). */
  | { type: "message"; agent: string; text: string }
  /** What the model wrote besides its JSON, kept apart from Agent Hub's notes (Work run 14: English text and raw JSON under "Thông báo"). */
  | { type: "model.text"; agent: string; text: string }
  /** The "Liên quan" step (links.ts): pairs of refs about the same work, checked in summarize(). */
  | { type: "links"; pairs: { a: string; b: string }[] };

/**
 * Map one Copilot SDK session event to a HubEvent (or null = ignore).
 * One session per agent, so `agent` comes from the caller, not the event.
 */
export function mapSdkEvent(agent: string, ev: SessionEvent): HubEvent | null {
  switch (ev.type) {
    case "tool.execution_start": {
      const d = ev.data;
      return {
        type: "tool.started",
        agent,
        server: d.mcpServerName ?? "builtin",
        tool: d.mcpToolName ?? d.toolName,
        callId: d.toolCallId,
        ...(d.arguments !== undefined ? { args: d.arguments } : {}),
      };
    }
    case "tool.execution_complete":
      return {
        type: "tool.completed",
        callId: ev.data.toolCallId,
        ok: ev.data.success,
        ...(ev.data.error ? { error: ev.data.error.message } : {}),
        ...(ev.data.result?.content ? { result: clipResult(ev.data.result.content) } : {}),
      };
    case "session.error":
      return { type: "agent.failed", agent, error: ev.data.message };
    case "session_limits_exhausted.requested":
      return {
        type: "usage",
        agent,
        usedAiCredits: ev.data.usedAiCredits,
        maxAiCredits: ev.data.maxAiCredits,
      };
    case "session.usage_checkpoint":
      // ponytail: assumes 1 AI Credit = 1e9 nano-AIU. [Work] verify against the GitHub billing page.
      return { type: "usage", agent, usedAiCredits: ev.data.totalNanoAiu / 1e9, maxAiCredits: 0 };
    case "assistant.message": {
      // The answer's JSON ({"items":...}) is shown from its own event (agent.result, workitem.result); only the words
      // around it are kept. Found at Work runs 11 and 14: raw JSON under "Thông báo".
      const text = proseOf(ev.data.content ?? "");
      return text ? { type: "model.text", agent, text } : null;
    }
    default:
      return null;
  }
}

export const RESULT_MAX = 20_000;
/** A tool answer as text (an MCP result object, JSON or text), at most RESULT_MAX characters. */
export function clipResult(v: unknown): string {
  const t = typeof v === "string" ? v : JSON.stringify(v, null, 2) ?? "";
  return t.length > RESULT_MAX ? `${t.slice(0, RESULT_MAX)}\n… (cắt, còn ${t.length - RESULT_MAX} ký tự)` : t;
}

/** A model message without its ``` blocks and without a JSON object or list that makes up the rest of it. */
export function proseOf(text: string) {
  const t = text.replace(/```[\s\S]*?(```|$)/g, "").trim();
  if (/^[[{]/.test(t)) {
    try {
      JSON.parse(t);
      return "";
    } catch {}
  }
  return t.length > 2000 ? `${t.slice(0, 2000)}…` : t;
}
