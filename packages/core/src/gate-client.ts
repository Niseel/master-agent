/**
 * Calls Agent Hub makes on one gate by itself, outside any agent run, with no prompt (no AI Credits):
 * "Lấy danh sách tool" (tool-list.ts) and "đã đọc" when the signed-in user opens a mail / Teams card.
 * Runtime mock: the built-in gate's mock server over plain MCP (no real service is contacted). Otherwise: a Copilot SDK
 * session that only holds this gate (Entra sign-in through mcpAuth), with every call checked again by `allow`.
 */
import type { MCPServerConfig } from "@microsoft/copilot-sdk";
import type { BriefItem } from "./brief.ts";
import type { HubConfig } from "./config.ts";
import { audit, decideHubWrite, ITEM_ID, wireName } from "./security.ts";

export interface GateClient {
  listTools(): Promise<{ name: string; description?: string; inputSchema?: unknown }[]>;
  callTool(tool: string, args: Record<string, unknown>): Promise<{ isError?: boolean; content?: unknown }>;
  close(): Promise<void>;
}

/**
 * `allow`: the only calls the session may make (server-relative tool name + args); none when omitted. Every call is
 * audited (agent "hub"), and so is a call the runtime itself refuses (found at Work run 13: `get_schema` denied ×3,
 * no audit line).
 */
export async function openGate(
  cfg: HubConfig,
  key: string,
  server: MCPServerConfig,
  opts: { mockPreset?: string; allow?: (tool: string, args: unknown) => boolean } = {},
): Promise<GateClient> {
  const allowed = opts.allow ?? (() => false);
  const log = (tool: string, args: unknown, ok: boolean, where = "") =>
    audit(cfg.root, { agent: "hub", tool: wireName(key, tool), args, decision: ok ? "allow" : "deny", reason: `${where}${ok ? "Agent Hub gọi thẳng" : "Không được gọi tool này"}` });
  const allow = (tool: string, args: unknown) => {
    const ok = allowed(tool, args);
    log(tool, args, ok);
    return ok;
  };
  if (cfg.runtime === "mock") {
    if (!opts.mockPreset) throw new Error("Runtime mock không kết nối cổng thật: chạy với AGENTHUB_RUNTIME=copilot để dùng cổng này");
    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = await import("@modelcontextprotocol/sdk/client/stdio.js");
    const s = server as { command: string; args?: string[]; env?: Record<string, string> };
    const client = new Client({ name: "agent-hub", version: "0" });
    await client.connect(new StdioClientTransport({ command: s.command, args: s.args ?? [], cwd: cfg.root, ...(s.env ? { env: { ...(process.env as Record<string, string>), ...s.env } } : {}) }));
    return {
      listTools: async () => (await client.listTools()).tools,
      callTool: async (tool, args) => {
        if (!allow(tool, args)) throw new Error(`Không được gọi ${tool}`);
        return (await client.callTool({ name: tool, arguments: args })) as { isError?: boolean; content?: unknown };
      },
      close: () => client.close(),
    };
  }
  const { mcpAuth, newClient, waitForMcp } = await import("./runtime/sdk.ts");
  const client = newClient();
  await client.start();
  // Hook and permission names may or may not carry the `<key>-` prefix (SDK 2.0.4): compare server-relative names.
  const own = (name: string) => (name.startsWith(`${key}-`) ? name.slice(key.length + 1) : name);
  const recheck = (where: string, name: string, args: unknown) => {
    const ok = allowed(own(name), args);
    if (!ok) log(own(name), args, false, where);
    return ok;
  };
  try {
    const session = await client.createSession({
      clientName: "agent-hub",
      mcp: { servers: { [key]: server }, onAuthRequest: mcpAuth },
      // No prompt is ever sent in this session; nothing is offered to a model.
      tools: { availableTools: [] },
      agents: { includedBuiltinAgents: [] },
      instructions: { skipCustomInstructions: true },
      hooks: {
        handlers: {
          onPreToolUse: (h) =>
            recheck("hook: ", h.toolName, h.toolArgs) ? { permissionDecision: "allow", permissionDecisionReason: "Agent Hub" } : { permissionDecision: "deny", permissionDecisionReason: "Không được gọi tool này" },
        },
      },
      permissions: {
        onRequest: (req) =>
          req.kind === "mcp" && req.serverName === key && recheck("permissions: ", req.toolName, req.args) ? { kind: "approve-once" } : { kind: "reject", feedback: "Không được gọi tool này" },
      },
    });
    await waitForMcp(session, [key], 90_000, 2000);
    const st = (await session.rpc.mcp.list()).servers.find((x) => x.name === key);
    if (st?.status !== "connected") throw new Error(`Cổng ${key}: ${st?.status ?? "không thấy"}${st?.error ? ` — ${st.error}` : ""}`);
    return {
      listTools: async () => (await session.rpc.mcp.listTools({ serverName: key })).tools,
      callTool: async (tool, args) => {
        if (!allow(tool, args)) throw new Error(`Không được gọi ${tool}`);
        return (await session.rpc.mcp.callTool({ serverName: key, toolName: tool, arguments: args as never })) ?? { isError: true, content: "Không có kết quả" };
      },
      close: async () => {
        await session.disconnect().catch(() => {});
        await client.stop();
      },
    };
  } catch (e) {
    await client.stop();
    throw e;
  }
}

/**
 * Work IQ call that marks one mail read, or null (other source, or an id that is not a plain id).
 * ponytail: `update_entity` params by analogy with `create_entity` {parentUrl, jsonBody} seen at Work run 11; [Work]
 * check (`pnpm workiq-schema`). Teams: Graph marks a whole chat read (`markChatReadForUser`, needs the chat and user
 * ids), not one message: not done.
 */
export function markReadArgs(i: Pick<BriefItem, "source" | "ref">): Record<string, unknown> | null {
  const id = i.ref.trim();
  return i.source === "outlook" && ITEM_ID.test(id) ? { entityUrl: `/me/messages/${id}`, jsonBody: { isRead: true } } : null;
}

const text = (content: unknown) => (Array.isArray(content) ? content.map((c) => (c as { text?: string }).text ?? "").join(" ") : String(content ?? "")).slice(0, 300);

const NOT_MARKABLE = (source: string) =>
  source === "teams" ? "Teams chưa đánh dấu đã đọc được từng tin (Graph chỉ đánh dấu cả cuộc chat)" : "Không đánh dấu được nguồn / id này";

/** Mark `items` read through the Work IQ gate `key`. One result per item; every call is in the audit log (openGate). */
export async function markRead(cfg: HubConfig, key: string, server: MCPServerConfig, items: Pick<BriefItem, "source" | "ref">[], mockPreset?: string) {
  const out: { ref: string; ok: boolean; error?: string }[] = [];
  const calls = items.map((i) => ({ ref: `${i.source}:${i.ref}`, source: i.source, args: markReadArgs(i) }));
  for (const c of calls.filter((c) => !c.args)) out.push({ ref: c.ref, ok: false, error: NOT_MARKABLE(c.source) });
  const todo = calls.filter((c) => c.args);
  if (!todo.length) return out;
  const gate = await openGate(cfg, key, server, { mockPreset, allow: (tool, args) => decideHubWrite(tool, args).decision === "allow" });
  try {
    for (const c of todo) {
      try {
        let r = await gate.callTool("update_entity", c.args!);
        // ponytail: jsonBody may have to be JSON text, as its name says; one retry in that form.
        if (r.isError && /jsonBody/i.test(text(r.content))) r = await gate.callTool("update_entity", { ...c.args!, jsonBody: JSON.stringify(c.args!.jsonBody) });
        out.push(r.isError ? { ref: c.ref, ok: false, error: text(r.content) } : { ref: c.ref, ok: true });
      } catch (e) {
        out.push({ ref: c.ref, ok: false, error: e instanceof Error ? e.message : String(e) });
      }
    }
  } finally {
    await gate.close();
  }
  return out;
}
