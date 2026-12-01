import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import {
  CopilotClient,
  RuntimeConnection,
  type CopilotSession,
  type CreateSessionOptions,
  type JsonValue,
  type PermissionRequest,
  type PermissionRequestResult,
  type SessionHooks,
} from "@microsoft/copilot-sdk";
import { MIN_SESSION_CREDITS, windowDays, windowPrompt, windowStart, type AgentSpec, type Window } from "../agents.ts";
export { MIN_SESSION_CREDITS };
import { az } from "../auth.ts";
import { badItemsText, dropEmpty, droppedText, fromCodes, parseItems, refCodes, type BriefItem, type Source } from "../brief.ts";
import { CHATS_URL, chatMessagesUrl, commsItems, commsPrompt, graphFrom, mailMergeText, mergeRead, READ_FAILED, READ_OK, unreadChats, unreadMailUrls, unreadMessages, type Mail } from "../comms.ts";
import {
  BOARD_READ_FAILED, BOARD_READ_OK, boardItems, boardPrompt, boardWiql, boardWorkItems, DIRECT_READ_FAILED, DIRECT_READ_OK, ENRICH_FAILED, ENRICH_OK,
  enrichFromWorkItems, isClosed, sprintFilter, sprintsFrom, WORK_ITEM_FIELDS, withUrl, WorkItem, wiqlIds, workItemFrom, workItemIds, workItemsFrom,
  type BoardWorkItem,
} from "../wit.ts";
import type { HubConfig } from "../config.ts";
import { clipResult, mapSdkEvent, type HubEvent } from "../events.ts";
import { LINKER, LinkResult, linkPrompt } from "../links.ts";
import { audit, decide, denyHint, wireName } from "../security.ts";
import { EventQueue, type AgentRuntime, type RunInput } from "./index.ts";

type PreToolUseHookOutput = Exclude<Awaited<ReturnType<NonNullable<SessionHooks["onPreToolUse"]>>>, void>;
/** What a read in code hands the model turn: base items, the data prompt, sources it covers; the board's work items. */
type Read = { items: BriefItem[]; prompt: string; covered: Source[]; workItems?: WorkItem[] };
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));

/**
 * Remote MCP servers that sign in with Entra ID, mapped to the only scope we hand them.
 * Found at Work: ADO MCP answers 401 + needs-auth; scope from its /.well-known/oauth-protected-resource.
 * Remote ADO MCP accepts Entra tokens only (no PAT). configDirEnv names an optional separate
 * `az` profile, for when the ADO account differs from the Azure account.
 */
const ENTRA_MCP: Record<string, { scope: string; configDirEnv: string }> = {
  "https://mcp.dev.azure.com": { scope: "https://mcp.dev.azure.com/.default", configDirEnv: "ADO_AZURE_CONFIG_DIR" },
};

/**
 * SDK v2 client. `coding-agent` is the v1 default mode (v2 makes it explicit); built-in tools stay hidden by each
 * session's `tools.availableTools`. Spawned stdio keeps v1's separate runtime process (v2 defaults to in-process).
 */
/**
 * SDK options with the reasoning effort added (`inference.reasoningEffort`, next to byok's providers). An agent with its
 * own model only takes its own effort: the run's effort was chosen for the run's model.
 */
export function withEffort(opts: Pick<CreateSessionOptions, "inference" | "github">, effort: string | undefined): Pick<CreateSessionOptions, "inference" | "github"> {
  return effort ? { ...opts, inference: { ...opts.inference, reasoningEffort: effort } } : opts;
}

export const newClient = () => new CopilotClient({ mode: "coding-agent", runtime: RuntimeConnection.forSpawnedStdio() });

/**
 * runtime byok with ANTHROPIC_API_KEY: every model call goes to Anthropic (v1 `provider`). v2 has no singular
 * provider: one named connection, set as default, with the Copilot API (CAPI) models off.
 */
export function byokOptions(cfg: HubConfig): Pick<CreateSessionOptions, "inference" | "github"> {
  if (cfg.runtime !== "byok" || !cfg.byok.apiKey) return {};
  return {
    inference: { providers: [{ name: "anthropic", type: "anthropic", baseUrl: cfg.byok.baseUrl, apiKey: cfg.byok.apiKey }], defaultProvider: "anthropic" },
    github: { capi: { enabled: false } },
  };
}

/**
 * mcp.onAuthRequest: get a token from the logged-in `az` CLI. Unlisted servers are cancelled,
 * so no MCP server can obtain a token for another resource.
 */
export const mcpAuth: NonNullable<NonNullable<CreateSessionOptions["mcp"]>["onAuthRequest"]> = async (req) => {
  const srv = ENTRA_MCP[new URL(req.serverUrl).origin];
  if (!srv) return { kind: "cancelled" };
  try {
    const token = await az(["account", "get-access-token", "--scope", srv.scope, "--query", "accessToken", "-o", "tsv"], process.env[srv.configDirEnv]);
    return token ? { kind: "token", accessToken: token } : { kind: "cancelled" };
  } catch {
    return { kind: "cancelled" };
  }
};

/**
 * Found at Work: the first turn can start before an OAuth server (ADO) connects, so the model only
 * sees the built-in tools and ends. Wait (bounded) until none of the agent's servers is still connecting.
 * Returns the names still connecting when time ran out ([] = all settled).
 */
export async function waitForMcp(s: Pick<CopilotSession, "rpc">, names: string[], ms = 60_000, pollMs = 1000) {
  const end = Date.now() + ms;
  for (;;) {
    const { servers } = await s.rpc.mcp.list();
    const connecting = names.filter((n) => {
      const st = servers.find((x) => x.name === n)?.status;
      return !st || st === "pending" || st === "needs-auth";
    });
    if (!connecting.length || Date.now() > end) return connecting;
    await sleep(pollMs);
  }
}

/**
 * Tools the model may see. An explicit allowlist hides everything else, including the SDK's built-in
 * `github-mcp-server-*` MCP tools (found at Work: `mcp:*` matched them, the model called them, the gate denied
 * them, each try cost a model turn). `mcp:<name>` takes the runtime wire name `<server>-<tool>` (toolSet.d.ts).
 * decide() stays the second layer.
 */
export const sessionTools = (a: Pick<AgentSpec, "readTools">) => (a.readTools === "*" ? ["mcp:*"] : a.readTools.map((t) => `mcp:${t}`));

/**
 * Second turn when the first answer had no `{ items }` JSON: same session (the tool results are in its history), still
 * without a response schema. Work runs 13–14: with the strict schema the model answered one placeholder item.
 */
export const FORMAT_PROMPT =
  "Trả lời lại CHỈ bằng một khối JSON { \"items\": [...] } theo đúng các trường đã dặn: một item cho MỖI mục nguồn đã tìm " +
  "thấy, có source, ref, title, summary, detail lấy từ kết quả tool. Không gọi thêm tool. Không có mục nào thì { \"items\": [] }.";

/**
 * Real Copilot SDK runtime. Used for both:
 *  - "copilot": company Copilot license (logged-in `copilot` CLI user), real MCP servers.
 *  - "byok":    same code; model via ANTHROPIC_API_KEY if set (else personal Copilot login),
 *               Work IQ + Azure replaced by packages/mock-mcp.
 * One session per agent: each agent sees only its own MCP servers and its own budget slice.
 */
export class SdkRuntime implements AgentRuntime {
  private client: CopilotClient | null = null;
  private sessions = new Set<CopilotSession>();

  /** `makeClient`: tests pass a fake client; nothing else does. */
  constructor(
    private cfg: HubConfig,
    private makeClient: () => CopilotClient = newClient,
  ) {}

  run(input: RunInput): AsyncIterable<HubEvent> {
    // What the "Liên quan" step needs once the agents are done.
    const results: Record<string, BriefItem[]> = {};
    const used: Record<string, number> = {};
    const failed = new Set<string>();
    const q = new EventQueue<HubEvent>((ev) => {
      if (ev.type === "agent.result") results[ev.agent] = ev.items;
      else if (ev.type === "agent.failed") failed.add(ev.agent);
      else if (ev.type === "usage" && ev.agent) used[ev.agent] = ev.usedAiCredits;
    });
    void (async () => {
      try {
        this.client ??= this.makeClient();
        await this.client.start();
        const live = input.agents.filter((a) => !a.missingConfig).length || 1;
        // The runtime rejects execution.limits.maxAiCredits below MIN_SESSION_CREDITS.
        const perAgent = Math.max(MIN_SESSION_CREDITS, input.budget / live);
        await Promise.allSettled(input.agents.map((a) => this.runAgent(a, input, perAgent, q)));
        const ok = Object.fromEntries(Object.entries(results).filter(([a]) => !failed.has(a)));
        await this.link(ok, input.budget - Object.values(used).reduce((a, b) => a + b, 0), q, input.model);
      } catch (e) {
        q.push({ type: "agent.failed", agent: "orchestrator", error: errMsg(e) });
      } finally {
        q.close();
      }
    })();
    return q;
  }

  private async runAgent(a: AgentSpec, input: RunInput, budget: number, q: EventQueue<HubEvent>) {
    if (a.missingConfig) return q.push({ type: "agent.failed", agent: a.name, error: a.missingConfig });
    const t0 = Date.now();
    q.push({ type: "agent.started", agent: a.name, at: new Date().toISOString() });
    let session: CopilotSession | undefined;
    try {
      session = await this.client!.createSession({
        clientName: "agent-hub",
        model: a.model ?? input.model ?? this.cfg.model ?? undefined,
        ...withEffort(byokOptions(this.cfg), a.model ? a.effort : (a.effort ?? input.effort)),
        systemMessage: { mode: "append", content: a.prompt },
        mcp: { servers: a.mcpServers, onAuthRequest: mcpAuth },
        // No built-in shell/file/web tools: only the agent's allowlisted MCP tools, and no built-in sub-agents.
        tools: { availableTools: sessionTools(a) },
        agents: { includedBuiltinAgents: [] },
        instructions: { skipCustomInstructions: true },
        execution: { limits: { maxAiCredits: budget } },
        hooks: { handlers: { onPreToolUse: (h) => this.gate(a, h.toolName, h.toolArgs, q) } },
        permissions: { onRequest: (req) => this.permission(a, req) },
      });
      this.sessions.add(session);
      const s = session;
      s.on((ev) => {
        const h = mapSdkEvent(a.name, ev);
        if (h?.type === "usage" && !h.maxAiCredits) h.maxAiCredits = budget;
        if (h) q.push(h);
        // Budget hit: stop this agent. Never raise the limit automatically (PLAN §5.8).
        if (ev.type === "session_limits_exhausted.requested") void s.abort();
      });
      const stuck = await waitForMcp(s, Object.keys(a.mcpServers));
      if (stuck.length) q.push({ type: "message", agent: a.name, text: `MCP chưa kết nối sau 60s: ${stuck.join(", ")}` });
      const now = input.now ? new Date(input.now) : new Date();
      // Read in code before the model turn (mail + Teams, or the board); the model only judges what was read.
      const read = !input.window
        ? null
        : a.prefetchMail
          ? await this.prefetchComms(s, a, windowStart(input.window, now), now, q)
          : a.prefetchBoard
            ? await this.prefetchBoard(s, a, input.window, now, q)
            : null;
      // Every source of the agent read in code: its "what to read" task would only ask for the same reads again (review
      // of run 16: board-reader's task asked for WIQL the data prompt says not to run).
      const task = read && a.sources?.every((x) => read.covered.includes(x)) ? "" : a.task;
      const prompt = [input.prompt, input.window ? windowPrompt(input.window, now) : "", task, read?.prompt ?? ""].filter(Boolean).join("\n\n");
      if (a.output === "workItem") {
        const item = (await this.directWorkItem(s, a, q)) ?? (await s.sendAndWait({ prompt }, WorkItem, this.cfg.timeoutMs));
        q.push({ type: "workitem.result", agent: a.name, item });
      } else {
        // The model sees short codes (m1, t1, w1); its refs go back to the real ids before the merge (A1).
        const codes = refCodes(read?.items ?? []);
        const known = new Map<string, Source>([...(read?.items.map((i) => [i.ref, i.source] as const) ?? []), ...[...codes].map(([c, i]) => [c, i.source] as const)]);
        const answer = fromCodes(await this.answer(s, a, prompt, q, known), codes);
        const merged = read?.covered.length ? mergeRead(read.items, answer, read.covered) : null;
        const note = merged && mailMergeText(merged.unjudged, merged.unknown);
        if (note) q.push({ type: "message", agent: a.name, text: note });
        const { items, dropped, sources } = dropEmpty(merged?.items ?? answer);
        if (dropped) q.push({ type: "message", agent: a.name, text: droppedText(dropped, sources) });
        // Work run 14: "0 mục dù N lời gọi tool có kết quả" also showed when 0 was right (an empty board). A broken answer
        // already says so above (re-asked, wrong items, empty items); a clean `{ items: [] }` is taken as it is.
        // Board read in code: its work items are already here, no second read.
        const done = read?.workItems ? enrichFromWorkItems(items, read.workItems) : await this.enrich(s, a, items, q);
        q.push({ type: "agent.result", agent: a.name, items: done });
      }
      q.push({ type: "agent.completed", agent: a.name, durationMs: Date.now() - t0 });
    } catch (e) {
      q.push({ type: "agent.failed", agent: a.name, error: errMsg(e) });
    } finally {
      if (session) {
        this.sessions.delete(session);
        await session.disconnect().catch(() => {});
      }
    }
  }

  /**
   * The reader's items. No turn has a response schema: the model writes `{ items }` as text, read item by item
   * (brief.ts parseItems). Only if the text has no such JSON, one more turn asks for it (FORMAT_PROMPT).
   * `known`: refs read in code, so an item without `source` still gets the right one.
   */
  private async answer(s: CopilotSession, a: AgentSpec, prompt: string, q: EventQueue<HubEvent>, known = new Map<string, Source>()): Promise<BriefItem[]> {
    const sourceOf = (x: Record<string, unknown>) => {
      const ref = String(x.ref ?? "").trim();
      return known.get(ref) ?? known.get(ref.toLowerCase()) ?? (a.sources?.length === 1 ? a.sources[0] : undefined);
    };
    let parsed = parseItems((await s.sendAndWait({ prompt }, this.cfg.timeoutMs))?.data.content ?? "", sourceOf);
    if (!parsed) {
      q.push({ type: "message", agent: a.name, text: "Câu trả lời chưa có JSON { items }: hỏi lại một lượt" });
      parsed = parseItems((await s.sendAndWait({ prompt: FORMAT_PROMPT }, this.cfg.timeoutMs))?.data.content ?? "", sourceOf);
    }
    if (!parsed) {
      q.push({ type: "message", agent: a.name, text: "Hỏi lại vẫn không có JSON { items }: agent không có mục nào" });
      return [];
    }
    if (parsed.bad) q.push({ type: "message", agent: a.name, text: badItemsText(parsed.bad, parsed.badFields) });
    return parsed.items;
  }

  /**
   * comms-reader: the window's unread mail (all folders + Inbox) and Teams messages, read directly (comms.ts), one
   * `fetch` per path so each answer is told apart. A source whose read fails or cannot be told stays with the model.
   */
  private async prefetchComms(s: CopilotSession, a: AgentSpec, start: Date, now: Date, q: EventQueue<HubEvent>): Promise<Read | null> {
    const read = async (url: string) => {
      const res = await this.direct(s, a, a.prefetchMail!, "fetch", { entityUrls: [url] }, q);
      const g = res ? graphFrom(res) : null;
      // No Graph list in the answer (an error text, an unknown shape): not an empty list.
      return g && (g.lists || g.mail.length || g.chats.length || g.messages.length) ? g : null;
    };
    const [all, inbox, chatList] = await Promise.all([...unreadMailUrls(start).map(read), read(CHATS_URL)]);
    const covered: Source[] = [];
    let mail: Mail[] | undefined;
    if (all || inbox) {
      mail = [...new Map([...(all?.mail ?? []), ...(inbox?.mail ?? [])].map((m) => [m.id, m])).values()];
      covered.push("outlook");
    } else q.push({ type: "message", agent: a.name, text: READ_FAILED("mail") });
    const chats = chatList ? unreadChats(chatList.chats, start) : null;
    let messages: ReturnType<typeof unreadMessages> | undefined;
    if (chats) {
      // ponytail: 10 most recent unread chats, 20 newest messages each.
      const got = await Promise.all(chats.slice(0, 10).map(async (c) => (await read(chatMessagesUrl(c.id)))?.messages.map((m) => ({ ...m, chatId: m.chatId ?? c.id })) ?? null));
      if (got.every(Boolean)) {
        messages = unreadMessages(got.flat() as NonNullable<(typeof got)[number]>, chatList!.chats, start);
        covered.push("teams");
      } else q.push({ type: "message", agent: a.name, text: READ_FAILED("tin Teams", "không đọc được tin của một cuộc chat") });
    } else q.push({ type: "message", agent: a.name, text: READ_FAILED("tin Teams", chatList ? "không biết lúc đọc cuối của cuộc chat" : "") });
    if (!covered.length) return null;
    const detail = all && inbox ? ` (Inbox ${inbox.mail.length}, mọi thư mục ${all.mail.length})` : "";
    q.push({ type: "message", agent: a.name, text: READ_OK(mail?.length ?? null, messages?.length ?? null, detail) });
    return { items: commsItems(mail ?? [], messages ?? [], chatList?.chats ?? []), prompt: commsPrompt({ mail, messages, chats: chatList?.chats }, now), covered };
  }

  /**
   * board-reader: the board read directly (wit.ts boardWiql): work items assigned to me not closed, and the ones that
   * tag me in the window, then their fields (`get_batch` with WORK_ITEM_FIELDS), then the sprints (`work`
   * `list_iterations`) to keep the current sprint and left-overs. A failed WIQL or batch read: the board stays with the
   * model, as before. A failed sprint read: no sprint filter, said in the message.
   */
  private async prefetchBoard(s: CopilotSession, a: AgentSpec, w: Window, now: Date, q: EventQueue<HubEvent>): Promise<Read | null> {
    const server = a.prefetchBoard!;
    const project = this.cfg.ado.project ? { project: this.cfg.ado.project } : {};
    const wiql = boardWiql(windowDays(w), this.cfg.ado.project);
    const [assigned, mentioned] = await Promise.all(
      [wiql.assigned, wiql.mentioned].map(async (query) => {
        const res = await this.direct(s, a, server, "wit_query", { action: "wiql", wiql: query, ...project }, q);
        return res ? wiqlIds(res) : null;
      }),
    );
    if (!assigned || !mentioned) {
      q.push({ type: "message", agent: a.name, text: BOARD_READ_FAILED });
      return null;
    }
    // Mentioned first: a cut at the get_batch limit drops the oldest assigned ones (WIQL is newest first).
    const all = [...new Set([...mentioned, ...assigned])];
    const ids = all.slice(0, 200);
    const notes = all.length > ids.length ? [`chỉ đọc ${ids.length}/${all.length} work item mới nhất`] : [];
    let list: BoardWorkItem[] = [];
    if (ids.length) {
      const res = await this.direct(s, a, server, "wit_work_item", { action: "get_batch", ids, fields: WORK_ITEM_FIELDS, ...project }, q);
      list = res ? withUrl(boardWorkItems(res), this.cfg.ado) : [];
      if (!list.length) {
        q.push({ type: "message", agent: a.name, text: BOARD_READ_FAILED });
        return null;
      }
      list = list.filter((x) => !isClosed(x.state));
    }
    const tagged = new Set(mentioned);
    let sprint = new Map<number, string>();
    if (list.some((x) => !tagged.has(x.id))) {
      const res = decide(a, `${server}-work`).decision === "allow" ? await this.direct(s, a, server, "work", { action: "list_iterations", ...project }, q) : null;
      const f = res ? sprintFilter(list, tagged, sprintsFrom(res), now) : null;
      if (f) {
        list = f.kept;
        sprint = f.label;
        if (f.dropped) notes.push(`bỏ ${f.dropped} ở backlog hoặc sprint sau`);
      } else notes.push("không lọc được theo sprint");
    }
    q.push({ type: "message", agent: a.name, text: BOARD_READ_OK(list.length, list.filter((x) => tagged.has(x.id)).length, notes) });
    return { items: boardItems(list), prompt: boardPrompt(list, tagged, now, sprint), covered: ["ado"], workItems: list };
  }

  /**
   * The "Liên quan" step (links.ts): one model turn with no tool at all, inside what the agents left of the run's
   * budget. Never fails the run: a problem is only a message on the Orchestrator node.
   */
  private async link(itemsBy: Record<string, BriefItem[]>, left: number, q: EventQueue<HubEvent>, model?: string) {
    const prompt = linkPrompt(itemsBy);
    if (!prompt || !this.client) return; // under two agents with items, or the run was stopped
    if (left < MIN_SESSION_CREDITS) {
      return q.push({ type: "message", agent: LINKER, text: `Bỏ qua bước nối Liên quan: còn ${left.toFixed(1)} credit, cần ${MIN_SESSION_CREDITS}` });
    }
    let session: CopilotSession | undefined;
    try {
      session = await this.client.createSession({
        clientName: "agent-hub",
        model: model ?? this.cfg.model ?? undefined,
        ...byokOptions(this.cfg),
        tools: { availableTools: [] },
        agents: { includedBuiltinAgents: [] },
        instructions: { skipCustomInstructions: true },
        execution: { limits: { maxAiCredits: MIN_SESSION_CREDITS } },
        hooks: { handlers: { onPreToolUse: () => ({ permissionDecision: "deny", permissionDecisionReason: "Bước nối Liên quan không dùng tool" }) } },
        permissions: { onRequest: () => ({ kind: "reject", feedback: "Bước nối Liên quan không dùng tool" }) },
      });
      this.sessions.add(session);
      const s = session;
      s.on((ev) => {
        const h = mapSdkEvent(LINKER, ev);
        if (h?.type === "usage") q.push({ ...h, maxAiCredits: h.maxAiCredits || MIN_SESSION_CREDITS });
        if (ev.type === "session_limits_exhausted.requested") void s.abort();
      });
      const r = await s.sendAndWait({ prompt }, LinkResult, this.cfg.timeoutMs);
      q.push({ type: "links", pairs: r.links });
      q.push({ type: "message", agent: LINKER, text: `Bước nối Liên quan: model đề xuất ${r.links.length} cặp` });
    } catch (e) {
      q.push({ type: "message", agent: LINKER, text: `Bước nối Liên quan lỗi: ${errMsg(e)}` });
    } finally {
      if (session) {
        this.sessions.delete(session);
        await session.disconnect().catch(() => {});
      }
    }
  }

  /**
   * One tool call the runtime makes itself, without a model turn (SDK `rpc.mcp.callTool`, experimental: [Work]
   * verify). Still goes through decide() and the audit, and shows on the graph like any call. null = failed or denied.
   */
  private async direct(s: CopilotSession, a: AgentSpec, server: string, tool: string, args: Record<string, unknown>, q: EventQueue<HubEvent>): Promise<unknown | null> {
    const { decision, reason } = decide(a, `${server}-${tool}`);
    audit(this.cfg.root, { agent: a.name, tool: `${server}-${tool}`, args, decision, reason });
    if (decision !== "allow") return null;
    const callId = randomUUID();
    q.push({ type: "tool.started", agent: a.name, server, tool, callId, args });
    try {
      const res = await s.rpc.mcp.callTool({ serverName: server, toolName: tool, arguments: args as JsonValue });
      const error = !res ? "Không có kết quả" : res.isError ? JSON.stringify(res.content ?? res).slice(0, 300) : undefined;
      q.push({ type: "tool.completed", callId, ok: !error, ...(error ? { error } : {}), ...(res ? { result: clipResult(res) } : {}) });
      return error ? null : res;
    } catch (e) {
      q.push({ type: "tool.completed", callId, ok: false, error: errMsg(e) });
      return null;
    }
  }

  /** `directRead` of wit-reader: the fields read in code, so the text stays verbatim. null = fall back to the model. */
  private async directWorkItem(s: CopilotSession, a: AgentSpec, q: EventQueue<HubEvent>): Promise<WorkItem | null> {
    if (!a.directRead) return null;
    const res = await this.direct(s, a, a.directRead.server, a.directRead.tool, a.directRead.args, q);
    const r = res ? workItemFrom(res) : null;
    q.push({ type: "message", agent: a.name, text: r ? DIRECT_READ_OK : DIRECT_READ_FAILED });
    return r;
  }

  /** board-reader: its work items' own fields, read directly (no AI Credits). On failure the model's items stay as they are. */
  private async enrich(s: CopilotSession, a: AgentSpec, items: BriefItem[], q: EventQueue<HubEvent>): Promise<BriefItem[]> {
    const ids = a.enrichWorkItems ? workItemIds(items) : [];
    if (!ids.length) return items;
    const res = await this.direct(s, a, a.enrichWorkItems!, "wit_work_item", { action: "get_batch", ids, fields: WORK_ITEM_FIELDS, ...(this.cfg.ado.project ? { project: this.cfg.ado.project } : {}) }, q);
    const found = res ? withUrl(workItemsFrom(res), this.cfg.ado) : [];
    q.push({ type: "message", agent: a.name, text: found.length ? ENRICH_OK(found.length) : ENRICH_FAILED });
    return found.length ? enrichFromWorkItems(items, found) : items;
  }

  /** hooks.handlers.onPreToolUse: the tool gate. Readers only: allow or deny, never wait. */
  private gate(a: AgentSpec, tool: string, args: unknown, q: EventQueue<HubEvent>): PreToolUseHookOutput {
    const { decision, reason } = decide(a, tool);
    audit(this.cfg.root, { agent: a.name, tool, args, decision, reason });
    if (decision === "allow") return { permissionDecision: decision, permissionDecisionReason: reason };
    q.push({ type: "message", agent: a.name, text: `Bị chặn: ${reason}` });
    return { permissionDecision: decision, permissionDecisionReason: reason + denyHint(a) };
  }

  /** Second layer (permissions.onRequest): runtime permission prompts. Only MCP tools the gate allows pass. A deny is audited. */
  private permission(a: AgentSpec, req: PermissionRequest): PermissionRequestResult {
    const tool = req.kind === "mcp" ? wireName(req.serverName, req.toolName) : `(${req.kind})`;
    const { decision, reason } = req.kind === "mcp" ? decide(a, tool) : { decision: "deny" as const, reason: "Agent Hub chỉ cho phép tool MCP" };
    if (decision === "allow") return { kind: "approve-once" };
    audit(this.cfg.root, { agent: a.name, tool, args: req.kind === "mcp" ? req.args : undefined, decision, reason: `permissions: ${reason}` });
    return { kind: "reject", feedback: reason };
  }

  async stop() {
    await Promise.allSettled([...this.sessions].map((s) => s.abort()));
    await this.client?.stop();
    this.client = null;
  }
}
