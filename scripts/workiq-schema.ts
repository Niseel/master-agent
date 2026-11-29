/**
 * [Work] How does Work IQ mark a mail / Teams message read? Prints the `do_action` input schema and what `get_schema`
 * says for a message path, so Home can fix `markReadArgs` (packages/core/src/gate-client.ts). Structure only, no data.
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
  const doAction = (await gate.listTools()).find((t) => t.name === "do_action");
  show("do_action (mô tả + inputSchema)", doAction ?? "Không có tool do_action");
  for (const [path, operation] of [
    ["/me/messages/{id}", "PATCH"],
    ["/me/chats/{chat-id}/markChatReadForUser", "POST"],
    ["/me/chats/messages/{id}", "PATCH"],
  ]) {
    try {
      show(`get_schema ${operation} ${path}`, (await gate.callTool("get_schema", { path, operation })).content);
    } catch (e) {
      show(`get_schema ${operation} ${path}`, `Lỗi: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
} finally {
  await gate.close();
}
