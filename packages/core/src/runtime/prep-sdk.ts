/**
 * The model side of a prep run on the Copilot SDK (prep.ts PrepModel):
 * - the lead: one session with no tool at all (every tool call denied), two turns (asks, then the pack);
 * - a reader agent: one session with only its own gates and ticked read tools, the same gate + audit as check việc,
 *   asked the lead's question in a Q&A prompt (not the brief's JSON items);
 * - the code reader: one session whose only tools are Agent Hub's repo_list / repo_read / repo_search on the worktree.
 * Each session has its own credit cap (the runtime minimum, MIN_SESSION_CREDITS); the run caps how many are opened.
 */
import type { CopilotClient, CopilotSession, CreateSessionOptions } from "@microsoft/copilot-sdk";
import { MIN_SESSION_CREDITS, UNTRUSTED_RULE, type AgentSpec } from "../agents.ts";
import type { HubConfig } from "../config.ts";
import { mapSdkEvent } from "../events.ts";
import type { PrepModel } from "../prep.ts";
import { REPO_TOOL_DOCS, REPO_TOOL_NAMES, type repoTools } from "../repos.ts";
import { audit, decide, denyHint, wireName } from "../security.ts";
import { byokOptions, mcpAuth, newClient, sessionTools, waitForMcp, withEffort } from "./sdk.ts";

export const QA_RULE =
  "Trả lời câu hỏi bằng tiếng Việt, ngắn gọn, có dẫn nguồn: ref (<source>:<ref>), link, hoặc file:dòng lấy từ kết quả tool. " +
  "Chỉ dùng tool chỉ-đọc được cấp. Không tìm thấy thì nói rõ đã tìm ở đâu. Không đoán.";

export class SdkPrepModel implements PrepModel {
  private client: CopilotClient | null = null;
  private leadSession: CopilotSession | null = null;
  private spent = new Map<string, number>();
  private sessions = new Set<CopilotSession>();

  constructor(
    private cfg: HubConfig,
    private opts: { model?: string; effort?: string; repo?: { dir: string; tools: ReturnType<typeof repoTools> } | null; onCall?: (agent: string, tool: string, ok: boolean, args: unknown) => void },
    private makeClient: () => CopilotClient = newClient,
  ) {}

  used() {
    return [...this.spent.values()].reduce((a, b) => a + b, 0);
  }

  private async start() {
    if (!this.client) {
      this.client = this.makeClient();
      await this.client.start();
    }
    return this.client;
  }

  private track(name: string, s: CopilotSession) {
    this.sessions.add(s);
    s.on((ev) => {
      const h = mapSdkEvent(name, ev);
      if (h?.type === "usage") this.spent.set(`${name}#${[...this.sessions].indexOf(s)}`, h.usedAiCredits);
      if (h?.type === "tool.started") this.opts.onCall?.(name, `${h.server === "builtin" ? "" : `${h.server}-`}${h.tool}`, true, h.args);
      if (ev.type === "session_limits_exhausted.requested") void s.abort();
    });
  }

  private base(): Partial<CreateSessionOptions> {
    return {
      clientName: "agent-hub",
      model: this.opts.model ?? this.cfg.model ?? undefined,
      ...withEffort(byokOptions(this.cfg), this.opts.effort),
      agents: { includedBuiltinAgents: [] },
      instructions: { skipCustomInstructions: true },
      execution: { limits: { maxAiCredits: MIN_SESSION_CREDITS } },
    };
  }

  async lead(prompt: string): Promise<string> {
    const client = await this.start();
    if (!this.leadSession) {
      const deny = { permissionDecision: "deny" as const, permissionDecisionReason: "Lead của chuẩn bị việc không dùng tool" };
      this.leadSession = await client.createSession({
        ...this.base(),
        tools: { availableTools: [] },
        hooks: { handlers: { onPreToolUse: () => deny } },
        permissions: { onRequest: () => ({ kind: "reject", feedback: deny.permissionDecisionReason }) },
      } as CreateSessionOptions);
      this.track("prep-lead", this.leadSession);
    }
    return (await this.leadSession.sendAndWait({ prompt }, this.cfg.timeoutMs))?.data.content ?? "";
  }

  async ask(agent: AgentSpec | "repo", question: string): Promise<string> {
    const client = await this.start();
    const repo = agent === "repo" ? this.opts.repo : null;
    if (agent === "repo" && !repo) return "Chưa có repo cho việc này";
    const spec: AgentSpec =
      agent === "repo"
        ? {
            name: "repo-reader",
            displayName: "Đọc code",
            description: "",
            todoRule: "",
            role: "Bạn là agent đọc code của một repo (chỉ đọc).",
            prompt: "",
            task: "",
            mcpServers: {},
            readTools: [],
            customTools: [...REPO_TOOL_NAMES],
          }
        : agent;
    const name = spec.name;
    const gate = (tool: string, args: unknown) => {
      const { decision, reason } = decide(spec, tool);
      audit(this.cfg.root, { agent: name, tool, args, decision, reason: `chuẩn bị việc: ${reason}` });
      this.opts.onCall?.(name, tool, decision === "allow", args);
      return decision === "allow"
        ? { permissionDecision: "allow" as const, permissionDecisionReason: reason }
        : { permissionDecision: "deny" as const, permissionDecisionReason: reason + denyHint(spec) };
    };
    const session = await client.createSession({
      ...this.base(),
      systemMessage: { mode: "append", content: `${spec.role}\n\n${UNTRUSTED_RULE}\n\n${QA_RULE}` },
      ...(repo
        ? {
            tools: {
              availableTools: REPO_TOOL_NAMES.map((t) => `custom:${t}`),
              definitions: REPO_TOOL_NAMES.map((t) => ({
                name: t,
                description: REPO_TOOL_DOCS[t].description,
                parameters: REPO_TOOL_DOCS[t].parameters,
                skipPermission: true,
                handler: (args: unknown) => JSON.stringify((repo.tools[t] as (a: unknown) => unknown)(args ?? {})),
              })),
            },
          }
        : { mcp: { servers: spec.mcpServers, onAuthRequest: mcpAuth }, tools: { availableTools: sessionTools(spec) } }),
      hooks: { handlers: { onPreToolUse: (h) => gate(h.toolName, h.toolArgs) } },
      permissions: {
        onRequest: (req) => {
          const tool = req.kind === "mcp" ? wireName(req.serverName, req.toolName) : `(${req.kind})`;
          const ok = req.kind === "mcp" && decide(spec, tool).decision === "allow";
          if (!ok) audit(this.cfg.root, { agent: name, tool, args: req.kind === "mcp" ? req.args : undefined, decision: "deny", reason: "permissions: chuẩn bị việc chỉ dùng tool đọc được cấp" });
          return ok ? { kind: "approve-once" } : { kind: "reject", feedback: "Chỉ dùng tool đọc được cấp" };
        },
      },
    } as CreateSessionOptions);
    this.track(name, session);
    try {
      if (!repo) await waitForMcp(session, Object.keys(spec.mcpServers));
      return (await session.sendAndWait({ prompt: question }, this.cfg.timeoutMs))?.data.content ?? "";
    } finally {
      this.sessions.delete(session);
      await session.disconnect().catch(() => {});
    }
  }

  async close() {
    await Promise.allSettled([...this.sessions].map((s) => s.disconnect()));
    await this.client?.stop().catch(() => {});
    this.client = null;
  }
}
