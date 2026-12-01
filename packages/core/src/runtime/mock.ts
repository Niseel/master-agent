import { readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { windowDays } from "../agents.ts";
import { AgentResult, dropEmpty, droppedText, fromCodes, refCodes } from "../brief.ts";
import type { HubConfig } from "../config.ts";
import { clipResult, type HubEvent } from "../events.ts";
import { LINKER } from "../links.ts";
import { CHATS_URL, commsItems, mailMergeText, mergeRead, READ_OK, unreadMailUrls } from "../comms.ts";
import { audit, DENIED_PREFIX, decide, denyHint } from "../security.ts";
import {
  BOARD_READ_OK, boardItems, boardWiql, boardWorkItems, DIRECT_READ_OK, ENRICH_OK, enrichFromWorkItems, isClosed, sprintFilter, sprintsFrom, WORK_ITEM_FIELDS,
  WorkItem, workItemFrom, workItemIds, workItemsFrom,
} from "../wit.ts";
import type { AgentRuntime, RunInput } from "./index.ts";

/** Mail and Teams messages in fixtures/data/workiq.json (and in eval Tasks). */
type FixtureMail = { id: string; from: string; subject: string; receivedAt: string; body: string; webLink?: string; isRead?: boolean };
type FixtureTeams = { id: string; chat: string; from: string; sentAt: string; text: string; webLink?: string; isRead?: boolean };

/** One line of fixtures/scenarios/*.jsonl */
interface Step {
  delayMs?: number;
  event: HubEvent;
  /** On a tool.completed step: the tool's result. Used for wit-reader's direct read, like the SDK runtime. */
  result?: unknown;
}

/**
 * Replays a scenario file. Still runs the real tool gate and the real result validation, so tests exercise the same
 * rules as the SDK runtime.
 */
export class MockRuntime implements AgentRuntime {
  private stopped = false;
  constructor(private cfg: HubConfig) {}

  async *run({ agents, scenario, window }: RunInput): AsyncIterable<HubEvent> {
    const file = path.join(this.cfg.root, "fixtures/scenarios", `${scenario ?? this.cfg.scenario}.jsonl`);
    const steps: Step[] = readFileSync(file, "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l));

    const byName = new Map(agents.map((a) => [a.name, a]));
    for (const a of agents) if (a.missingConfig) yield { type: "agent.failed", agent: a.name, error: a.missingConfig };
    const active = (name: string) => byName.has(name) && !byName.get(name)!.missingConfig;
    const callAgent = new Map<string, string>();
    // Like sdk.ts: an agent ends with agent.failed OR agent.completed, never both.
    const failed = new Set<string>();
    // wit-reader agents whose work item came from the tool result (directRead): the scenario's model answer is skipped.
    const direct = new Set<string>();

    for (const { delayMs = 0, event: ev, result } of steps) {
      if (this.stopped) return;
      if (delayMs) await sleep(delayMs);

      // The Orchestrator's own events ("Liên quan" step) are not an agent's.
      if ("agent" in ev && ev.agent && ev.agent !== LINKER && !active(ev.agent)) continue;

      if (ev.type === "tool.started") {
        const agent = byName.get(ev.agent)!;
        // A tool no server offers (model guessed the name) arrives as server "builtin" with the full name.
        const runtimeName = ev.server === "builtin" ? ev.tool : `${ev.server}-${ev.tool}`;
        const { decision, reason } = decide(agent, runtimeName);
        audit(this.cfg.root, { agent: agent.name, tool: runtimeName, args: ev.args ?? {}, decision, reason });
        yield ev;
        if (decision === "deny") {
          // Same error the real runtime reports for a denied call; the scenario's own completion is skipped.
          yield { type: "tool.completed", callId: ev.callId, ok: false, error: DENIED_PREFIX + reason + denyHint(agent) };
          yield { type: "message", agent: agent.name, text: `Bị chặn: ${reason}` };
        } else callAgent.set(ev.callId, agent.name);
        continue;
      }
      if (ev.type === "tool.completed") {
        const name = callAgent.get(ev.callId);
        if (!name) continue;
        callAgent.delete(ev.callId);
        if (result !== undefined) (ev as { result?: string }).result = clipResult(result);
        const item = result !== undefined && byName.get(name)?.directRead ? workItemFrom(result) : null;
        if (item) {
          yield ev;
          yield { type: "message", agent: name, text: DIRECT_READ_OK };
          yield { type: "workitem.result", agent: name, item };
          direct.add(name);
          continue;
        }
      }
      if (ev.type === "workitem.result") {
        if (direct.has(ev.agent)) continue;
        if (!WorkItem.safeParse(ev.item).success) {
          failed.add(ev.agent);
          yield { type: "agent.failed", agent: ev.agent, error: "Work item sai schema" };
          continue;
        }
      }

      if (ev.type === "agent.result") {
        const parsed = AgentResult.safeParse({ items: ev.items });
        if (!parsed.success) {
          failed.add(ev.agent);
          yield { type: "agent.failed", agent: ev.agent, error: `Kết quả sai schema: ${z.prettifyError(parsed.error).replaceAll("\n", "; ")}` };
          continue;
        }
        const agent = byName.get(ev.agent)!;
        // Like sdk.ts: comms-reader's unread mail, read directly. The mock reads the Work IQ fixture; its dates are
        // fixed, so the window is not applied here (packages/mock-mcp applies it in byok / eval).
        let answer = parsed.data.items;
        const data = agent.prefetchMail ? (this.fixture("workiq") as { mail?: FixtureMail[]; teams?: FixtureTeams[] } | null) : null;
        if (data) {
          const server = agent.prefetchMail!;
          const { decision, reason } = decide(agent, `${server}-fetch`);
          if (decision === "allow") {
            for (const [n, url] of [unreadMailUrls(new Date())[0], CHATS_URL].entries()) {
              const args = { entityUrls: [url] };
              audit(this.cfg.root, { agent: agent.name, tool: `${server}-fetch`, args, decision, reason });
              yield { type: "tool.started", agent: agent.name, server, tool: "fetch", callId: `read-${n}-${ev.agent}`, args };
              yield { type: "tool.completed", callId: `read-${n}-${ev.agent}`, ok: true };
            }
            const mail = (data.mail ?? []).filter((m) => !m.isRead);
            const teams = (data.teams ?? []).filter((t) => !t.isRead);
            const base = commsItems(
              mail.map((m) => ({
                id: m.id,
                subject: m.subject,
                from: { emailAddress: { name: m.from } },
                receivedDateTime: m.receivedAt,
                bodyPreview: m.body.slice(0, 255),
                uniqueBody: { contentType: "text", content: m.body },
                webLink: m.webLink,
              })),
              teams.map((t) => ({ id: t.id, createdDateTime: t.sentAt, from: { user: { displayName: t.from } }, body: { content: t.text }, webUrl: t.webLink })),
            );
            yield { type: "message", agent: agent.name, text: READ_OK(mail.length, teams.length) };
            // The scenario answers with real ids; a short code (m1, t1) maps back the same way as in sdk.ts.
            const merged = mergeRead(base, fromCodes(answer, refCodes(base)), ["outlook", "teams"]);
            const note = mailMergeText(merged.unjudged, merged.unknown);
            if (note) yield { type: "message", agent: agent.name, text: note };
            answer = merged.items;
          }
        }
        // Like sdk.ts: board-reader's work items, read with fixed WIQL. The mock ADO answers every fixture work item to any
        // WIQL, so the mock reads them all; the window only sets the WIQL text.
        const ado = agent.prefetchBoard ? (this.fixture("ado") as { workItems?: unknown; iterations?: unknown } | null) : null;
        const read = boardWorkItems(ado?.workItems);
        if (read.length) {
          const server = agent.prefetchBoard!;
          const wiql = boardWiql(windowDays(window ?? "24h"));
          const calls = [
            ["wit_query", { action: "wiql", wiql: wiql.assigned }],
            ["wit_query", { action: "wiql", wiql: wiql.mentioned }],
            ["wit_work_item", { action: "get_batch", ids: read.map((w) => w.id), fields: WORK_ITEM_FIELDS }],
            ["work", { action: "list_iterations" }],
          ] as const;
          if (calls.every(([tool]) => decide(agent, `${server}-${tool}`).decision === "allow")) {
            for (const [n, [tool, args]] of calls.entries()) {
              audit(this.cfg.root, { agent: agent.name, tool: `${server}-${tool}`, args, decision: "allow", reason: "Trong allowlist" });
              yield { type: "tool.started", agent: agent.name, server, tool, callId: `board-${n}-${ev.agent}`, args };
              yield { type: "tool.completed", callId: `board-${n}-${ev.agent}`, ok: true };
            }
            // No mentions in the fixture; its sprint list may not hold the work items' sprints (then no filter, as in sdk.ts).
            const open = read.filter((w) => !isClosed(w.state));
            const f = sprintFilter(open, new Set(), sprintsFrom(ado?.iterations), new Date());
            const board = f?.kept ?? open;
            yield { type: "message", agent: agent.name, text: BOARD_READ_OK(board.length, 0, f ? (f.dropped ? [`bỏ ${f.dropped} ở backlog hoặc sprint sau`] : []) : ["không lọc được theo sprint"]) };
            const base = boardItems(board);
            const merged = mergeRead(base, fromCodes(answer, refCodes(base)), ["ado"]);
            const note = mailMergeText(merged.unjudged, merged.unknown);
            if (note) yield { type: "message", agent: agent.name, text: note };
            const { items, dropped, sources } = dropEmpty(merged.items);
            if (dropped) yield { type: "message", agent: ev.agent, text: droppedText(dropped, sources) };
            yield { ...ev, items: enrichFromWorkItems(items, board) };
            continue;
          }
        }
        const { items, dropped, sources } = dropEmpty(answer);
        if (dropped) yield { type: "message", agent: ev.agent, text: droppedText(dropped, sources) };
        // Like sdk.ts: the board agent's work items, read directly. The mock reads the ADO fixture the mock MCP serves.
        const ids = agent.enrichWorkItems ? workItemIds(items) : [];
        if (ids.length) {
          const server = agent.enrichWorkItems!;
          const { decision, reason } = decide(agent, `${server}-wit_work_item`);
          const args = { action: "get_batch", ids };
          audit(this.cfg.root, { agent: agent.name, tool: `${server}-wit_work_item`, args, decision, reason });
          if (decision === "allow") {
            const callId = `enrich-${ev.agent}`;
            yield { type: "tool.started", agent: agent.name, server, tool: "wit_work_item", callId, args };
            const found = workItemsFrom(this.fixture("ado")).filter((w) => w.id !== null && ids.includes(w.id));
            yield { type: "tool.completed", callId, ok: true };
            yield { type: "message", agent: agent.name, text: ENRICH_OK(found.length) };
            yield { ...ev, items: enrichFromWorkItems(items, found) };
            continue;
          }
        }
        yield { ...ev, items };
        continue;
      }

      if (ev.type === "agent.failed") failed.add(ev.agent);
      if (ev.type === "agent.completed" && failed.has(ev.agent)) continue;
      yield ev;
    }
  }

  /** fixtures/data/<name>.json, or the Task's data in an eval (AGENTHUB_FIXTURE_DIR), like packages/mock-mcp. */
  private fixture(name: "ado" | "workiq"): unknown {
    const dir = process.env.AGENTHUB_FIXTURE_DIR || path.join(this.cfg.root, "fixtures/data");
    try {
      return JSON.parse(readFileSync(path.join(dir, `${name}.json`), "utf8"));
    } catch {
      return null;
    }
  }

  async stop() {
    this.stopped = true;
  }
}
