/**
 * [Work] How does Work IQ mark a mail read, and read Teams? Prints the `update_entity` / `do_action` tool entries and
 * what `get_schema` says for those paths, so Home can fix `markReadArgs` (packages/core/src/gate-client.ts) and the
 * Teams paths (packages/core/src/comms.ts). Structure only, no data.
 *   $env:AGENTHUB_RUNTIME = "copilot"; corepack pnpm workiq-schema
 * Calls only the read tool `get_schema`: no prompt, no AI Credits, nothing is marked read.
 */
import { gateServer } from "../packages/core/src/agents.ts";
import { loadConfig } from "../packages/core/src/config.ts";
import { openGate } from "../packages/core/src/gate-client.ts";

try {
  process.loadEnvFile();
} catch {}

const cfg = await loadConfig();
if (cfg.runtime === "mock") throw new Error("Đặt AGENTHUB_RUNTIME=copilot để hỏi Work IQ thật");
const gate = await openGate(cfg, "workiq", gateServer("workiq", cfg), { mockPreset: "workiq", allow: (tool) => tool === "get_schema" });
const show = (label: string, value: unknown) => console.log(`\n=== ${label} ===\n${typeof value === "string" ? value : JSON.stringify(value, null, 2)}`);
try {
  const tools = await gate.listTools();
  for (const name of ["update_entity", "do_action"]) show(`${name} (mô tả + inputSchema)`, tools.find((t) => t.name === name) ?? `Không có tool ${name}`);
  // Work run 14: get_schema needs operationType ('fetch', 'create', 'update', 'action' or 'function').
  for (const [path, operationType] of [
    ["/me/messages/{id}", "update"],
    ["/me/chats", "fetch"],
    ["/me/chats/{chat-id}/messages", "fetch"],
    ["/me/chats/{chat-id}/markChatReadForUser", "action"],
  ]) {
    try {
      show(`get_schema ${operationType} ${path}`, (await gate.callTool("get_schema", { path, operationType })).content);
    } catch (e) {
      show(`get_schema ${operationType} ${path}`, `Lỗi: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
} finally {
  await gate.close();
}
