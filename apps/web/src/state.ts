/**
 * Run events -> what the dashboard shows (node states, tool calls, credits). Pure, so node:test covers it.
 */
import type { BriefItem } from "@agenthub/core/brief";
import type { Card, CardStates } from "@agenthub/core/cards";
import type { Gate, GateKind, HubFile } from "@agenthub/core/hub-config";
import type { HubEvent } from "@agenthub/core/events";
import { DENIED_PREFIX, findHint, hint } from "@agenthub/core/hints";
import type { DraftKind } from "@agenthub/core/playbooks";
import type { PrepRecord } from "@agenthub/core/prep";

export interface AgentInfo {
  name: string;
  displayName: string;
  description?: string;
  todoRule?: string;
  servers: string[];
  missingConfig: string | null;
  /** Only used by "Chuẩn bị việc" (Figma), never in check việc. */
  prepOnly?: boolean;
}
export type Timed = { at: number; event: HubEvent };
export type RunStatus = "idle" | "running" | "done" | "stopped";
export interface ReportSummary {
  file: string;
  items: BriefItem[];
  cards: Card[];
  date: string;
  failures: Record<string, string>;
  warnings?: string[];
  blocked?: string[];
  usedAiCredits: number;
  durationMs: number;
  previousDate?: string | null;
  previousAt?: string | null;
  /** Keys of cards with no item in the previous day's brief. */
  newKeys?: string[];
}
export interface Reads {
  marked: Record<string, string>;
  errors: Record<string, string>;
}
export interface Snapshot {
  runtime: string;
  maxAiCredits: number;
  agents: AgentInfo[];
  status: RunStatus;
  prompt: string;
  events: Timed[];
  report: ReportSummary | null;
  /** The user's marks on cards (done / hidden, edited todos). */
  cardStates: CardStates;
  /** Mail / Teams marked read in the source when the user opened their card: ref -> when; failures: ref -> error. */
  reads: Reads;
  minSessionCredits: number;
  windows: Record<string, string>;
  config: ConfigView;
  /** Prep runs (milestone 2) by card key or `general:<playbook>`. */
  preps: Record<string, PrepRecord>;
  playbooks: PlaybookInfo[];
  /** Name of the signed-in user, for the AI note on sent texts. */
  me: string;
}
export type { PrepRecord };
export interface PlaybookInfo {
  id: string;
  name: string;
  batch: string;
  card: boolean;
  when: string;
  writes: DraftKind[];
  browser: boolean;
}

export interface AgentKind {
  preset: string;
  displayName: string;
  description: string;
  todoRule: string;
  /** Gate kinds it reads through. */
  needs: string[];
}
export interface ConfigView {
  file: HubFile;
  /** agenthub.local.json did not parse; the built-in setup runs. */
  error: string | null;
  gateKinds: GateKind[];
  /** Ready-made custom gates (hub-config GATE_TEMPLATES), e.g. a browser-session MCP. */
  gateTemplates?: { id: string; label: string; description: string; gate: Gate }[];
  agentKinds: AgentKind[];
  /** Shared rules used when the user has not written their own. */
  defaultRules: { important: string; urgent: string };
  /** Password inputs: whether the keychain has a value. */
  secrets: Record<string, boolean>;
  /** Field values from .env / agenthub.config.ts: used while the form's field is empty. */
  fromEnv: Record<string, string>;
}

/** A catalog item, dragged onto the graph or added with its button. */
export type CatalogItem =
  | { kind: "gate"; preset: string }
  | { kind: "gate"; catalog: string }
  | { kind: "gate"; template: string; gate: Gate }
  | { kind: "gate"; custom: "stdio" | "http" }
  | { kind: "agent"; preset: string }
  | { kind: "agent"; custom: true };

const freeKey = (taken: object, base: string, sep: string) => {
  if (!(base in taken)) return base;
  for (let i = 2; ; i++) if (!(`${base}${sep}${i}` in taken)) return `${base}${sep}${i}`;
};

/**
 * Add a catalog item to the config. A new preset agent is wired to the first gate of each kind it needs; a new gate
 * from the catalog of imported servers leaves the catalog. Returns the new config and what to select.
 */
export function addToConfig(file: HubFile, item: CatalogItem, agentKinds: AgentKind[]): { file: HubFile; select: { kind: "agent" | "server"; name: string } } {
  const next: HubFile = structuredClone(file);
  if (item.kind === "gate") {
    let gate: Gate;
    let base: string;
    if ("preset" in item) {
      gate = { preset: item.preset as Gate["preset"] };
      base = item.preset;
    } else if ("template" in item) {
      gate = structuredClone(item.gate);
      base = item.template;
    } else if ("catalog" in item) {
      gate = next.catalog[item.catalog];
      base = item.catalog;
      delete next.catalog[item.catalog];
    } else {
      gate = item.custom === "http" ? { type: "http", url: "", label: "Cổng HTTP mới" } : { type: "stdio", command: "", args: [], label: "Cổng mới" };
      base = "custom";
    }
    const key = freeKey(next.servers, base, "");
    next.servers[key] = gate;
    return { file: next, select: { kind: "server", name: key } };
  }
  if ("preset" in item) {
    const kind = agentKinds.find((k) => k.preset === item.preset);
    const name = freeKey(next.agents, item.preset, "-");
    const servers = (kind?.needs ?? []).flatMap((need) => Object.entries(next.servers).find(([, g]) => g.preset === need)?.[0] ?? []);
    next.agents[name] = { preset: item.preset, servers, ...(name !== item.preset ? { displayName: `${kind?.displayName ?? name} (${name})` } : {}) };
    return { file: next, select: { kind: "agent", name } };
  }
  const name = freeKey(next.agents, "agent-moi", "-");
  next.agents[name] = { displayName: "Agent mới", servers: [], role: "", task: "", todoRule: "" };
  return { file: next, select: { kind: "agent", name } };
}

/** needs-action: a known blocking cause (login, EULA, config) the user must fix. warning: a tool error, agent went on. */
export type NodeStatus = "idle" | "running" | "done" | "warning" | "needs-action" | "failed";

export interface Call {
  callId: string;
  agent: string;
  server: string;
  tool: string;
  startedAt: number;
  endedAt?: number;
  ok?: boolean;
  error?: string;
  denied?: boolean;
  hint?: string | null;
  /** What the tool was called with, and its answer (text, cut by the runtime). For opening a call to debug it. */
  args?: unknown;
  result?: string;
}
export interface AgentView {
  status: NodeStatus;
  startedAt?: number;
  durationMs?: number;
  tokens?: number;
  credits?: number;
  items: number;
  error?: string;
  hint?: string | null;
  calls: Call[];
  messages: string[];
  /** What the model wrote besides its JSON (shown folded, apart from Agent Hub's notes). */
  modelTexts: string[];
}
export interface ServerView {
  status: NodeStatus;
  active: number;
  calls: number;
  error?: string;
}
export interface View {
  agents: Record<string, AgentView>;
  servers: Record<string, ServerView>;
  /** In-flight calls and last error per agent->server edge, key `${agent}>${server}`. */
  edges: Record<string, { active: number; error: boolean }>;
  orchestratorError?: string;
  /** The Orchestrator's own "Liên quan" step (links.ts). */
  orchestratorMessages: string[];
  orchestratorCredits: number;
  usedAiCredits: number;
}

export function derive(agents: AgentInfo[], events: Timed[]): View {
  const view: View = { agents: {}, servers: {}, edges: {}, orchestratorMessages: [], orchestratorCredits: 0, usedAiCredits: 0 };
  const blockingBy: Record<string, string> = {};
  const warnedBy = new Set<string>();
  for (const a of agents) {
    view.agents[a.name] = a.missingConfig
      ? { status: "needs-action", items: 0, calls: [], messages: [], modelTexts: [], error: a.missingConfig, hint: hint(a.missingConfig) }
      : { status: "idle", items: 0, calls: [], messages: [], modelTexts: [] };
    for (const s of a.servers) {
      view.servers[s] = { status: "idle", active: 0, calls: 0 };
      view.edges[`${a.name}>${s}`] = { active: 0, error: false };
    }
  }
  const calls = new Map<string, Call>();
  let usedTotal = 0;

  for (const { at, event: ev } of events) {
    const agent = "agent" in ev && ev.agent ? view.agents[ev.agent] : undefined;
    switch (ev.type) {
      case "agent.started":
        if (agent) Object.assign(agent, { status: "running", startedAt: at });
        break;
      case "tool.started": {
        const call: Call = { callId: ev.callId, agent: ev.agent, server: ev.server, tool: ev.tool, startedAt: at, ...(ev.args !== undefined ? { args: ev.args } : {}) };
        calls.set(ev.callId, call);
        agent?.calls.push(call);
        const srv = view.servers[ev.server];
        const edge = view.edges[`${ev.agent}>${ev.server}`];
        if (srv) srv.active++, srv.calls++;
        if (edge) edge.active++;
        break;
      }
      case "tool.completed": {
        const call = calls.get(ev.callId);
        if (!call) break;
        Object.assign(call, { endedAt: at, ok: ev.ok, error: ev.error, ...(ev.result !== undefined ? { result: ev.result } : {}) });
        const srv = view.servers[call.server];
        const edge = view.edges[`${call.agent}>${call.server}`];
        if (srv) srv.active = Math.max(0, srv.active - 1);
        if (edge) edge.active = Math.max(0, edge.active - 1);
        if (!ev.error) break;
        call.denied = ev.error.startsWith(DENIED_PREFIX);
        if (call.denied) break; // listed under "Đã chặn", not an error of the source
        call.hint = hint(ev.error);
        const kind = findHint(ev.error)?.kind;
        if (kind === "retry") break; // model mistake it retries past: kept in the call log, the source is fine
        if (edge) edge.error = true;
        if (srv) srv.error = ev.error;
        if (kind === "blocking") blockingBy[call.agent] ??= ev.error;
        else warnedBy.add(call.agent);
        break;
      }
      case "agent.result":
        if (agent) agent.items += ev.items.length;
        break;
      case "agent.completed":
        if (!agent) break;
        Object.assign(agent, { durationMs: ev.durationMs, tokens: ev.tokens });
        if (blockingBy[ev.agent]) Object.assign(agent, { status: "needs-action", error: blockingBy[ev.agent], hint: hint(blockingBy[ev.agent]) });
        else agent.status = warnedBy.has(ev.agent) ? "warning" : "done";
        break;
      case "agent.failed":
        if (ev.agent === "orchestrator") view.orchestratorError = ev.error;
        if (!agent) break;
        Object.assign(agent, {
          status: findHint(ev.error)?.kind === "blocking" ? "needs-action" : "failed",
          error: ev.error,
          hint: hint(ev.error),
          durationMs: agent.startedAt ? at - agent.startedAt : undefined,
        });
        break;
      case "usage":
        if (agent) agent.credits = ev.usedAiCredits;
        else if (ev.agent === "orchestrator") view.orchestratorCredits = ev.usedAiCredits;
        else if (!ev.agent) usedTotal = ev.usedAiCredits;
        break;
      case "message":
        if (ev.agent === "orchestrator") view.orchestratorMessages.push(ev.text);
        agent?.messages.push(ev.text);
        break;
      case "model.text":
        agent?.modelTexts.push(ev.text);
        break;
    }
  }

  // A server's state: busy while any call is in flight, else the worst thing that happened on it.
  for (const a of agents) {
    for (const s of a.servers) {
      const srv = view.servers[s];
      const blocked = blockingBy[a.name];
      if (srv.active) srv.status = "running";
      else if (blocked && view.agents[a.name].calls.some((c) => c.server === s && c.error === blocked)) srv.status = "needs-action";
      else if (srv.error) srv.status = "warning";
      else if (srv.calls) srv.status = "done";
    }
  }
  view.usedAiCredits = Math.max(usedTotal, agents.reduce((n, a) => n + (view.agents[a.name].credits ?? 0), view.orchestratorCredits));
  return view;
}

/**
 * Sign-in chip: Work IQ only reports its state when used ("unknown" before a run). A successful call on that server
 * in this session shows it signed in (Work run 11: the chip stayed grey after a successful call).
 */
export function authState(status: "ok" | "error" | "mock" | "unknown", view: View, source: string) {
  if (status !== "unknown") return status;
  const srv = view.servers[source];
  const okCall = Object.values(view.agents).some((a) => a.calls.some((c) => c.server === source && c.ok));
  return okCall && srv?.status !== "needs-action" ? "ok" : status;
}

/**
 * The time window a command names ("check việc 7 ngày qua"), or undefined. Work run 13: the typed "7 ngày" did nothing,
 * only the combobox counted; now typing it sets the combobox (which the user can still change).
 */
export function windowFromText(text: string): "today" | "24h" | "3d" | "7d" | undefined {
  const t = text.toLowerCase();
  if (/\b(7|bảy)\s*ngày|\b1\s*tuần|tuần\s*(qua|này|rồi)/.test(t)) return "7d";
  if (/\b(3|ba)\s*ngày/.test(t)) return "3d";
  if (/\b24\s*(giờ|h\b)|\b1\s*ngày|hôm\s*qua/.test(t)) return "24h";
  if (/hôm\s*nay|\btoday\b/.test(t)) return "today";
  return undefined;
}
