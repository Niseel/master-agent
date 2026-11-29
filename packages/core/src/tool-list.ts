/**
 * "Lấy danh sách tool" of one gate, for the user to tick read tools (milestone-1 §4). No prompt is sent: no AI Credits.
 * The connection (mock server, or a Copilot SDK session holding only this gate) is gate-client.ts.
 */
import type { MCPServerConfig } from "@microsoft/copilot-sdk";
import type { HubConfig } from "./config.ts";
import { openGate } from "./gate-client.ts";
import { looksLikeWrite } from "./security.ts";

export interface ToolInfo {
  name: string;
  description: string;
  /** Looks like a write by its name: locked, never tickable. */
  write: boolean;
}

const info = (tools: { name: string; description?: string }[]): ToolInfo[] =>
  tools.map((t) => ({ name: t.name, description: (t.description ?? "").split(/\r?\n/)[0].slice(0, 200), write: looksLikeWrite(t.name) })).sort((a, b) => a.name.localeCompare(b.name));

export async function listGateTools(cfg: HubConfig, key: string, server: MCPServerConfig, mockPreset?: string): Promise<ToolInfo[]> {
  const gate = await openGate(cfg, key, server, { mockPreset });
  try {
    return info(await gate.listTools());
  } finally {
    await gate.close();
  }
}
