/**
 * Milestone 2 batch 2.4: the test browser for "Bug: chạy webapp, reproduce" and "Done chưa comment báo cáo".
 * - The app starts only with the repo's configured `start` command, in the code folder, after the signed-in user said
 *   yes on the dashboard (server.ts asks first). It is stopped when the capture ends.
 * - The browser is Playwright MCP (version and flags seen at Work run 9, docs/step0-results.md row 7), opened through
 *   Agent Hub's gate: only navigate / snapshot / screenshot / console, and navigate only to the repo's `url` origin.
 * - No model drives the browser: code opens the page, takes the snapshot and screenshot, and hands them to the lead as
 *   context and evidence. ponytail: one page, no clicks; scripted repro steps when a playbook needs them.
 */
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { MCPServerConfig } from "@microsoft/copilot-sdk";
import { mockServer, npx } from "./agents.ts";
import type { HubConfig } from "./config.ts";
import type { GateClient } from "./gate-client.ts";

export const PLAYWRIGHT_MCP = "@playwright/mcp@0.0.86";
export const BROWSER_TOOLS = ["browser_navigate", "browser_snapshot", "browser_take_screenshot", "browser_console_messages"];

export function browserServer(cfg: HubConfig, outDir: string): MCPServerConfig {
  if (cfg.runtime === "mock") return mockServer(cfg, "browser");
  return { type: "stdio", ...npx(["-y", PLAYWRIGHT_MCP, "--headless", "--isolated", "--output-dir", outDir]), tools: ["*"], timeout: 60_000 };
}

/** The gate's rule: the four tools, and navigate only to `url`'s origin. */
export function browserAllow(url: string) {
  const origin = new URL(url).origin;
  return (tool: string, args: unknown) => {
    if (!BROWSER_TOOLS.includes(tool)) return false;
    if (tool !== "browser_navigate") return true;
    try {
      return new URL(String((args as { url?: unknown })?.url)).origin === origin;
    } catch {
      return false;
    }
  };
}

/** Start the app and wait until `url` answers (30 s). `stop` kills the process group. */
export async function startApp(dir: string, command: string, url: string, ms = 30_000): Promise<{ stop: () => void; log: () => string }> {
  // A shell command the user typed in the config and confirmed for this run.
  const child = spawn(command, { cwd: dir, shell: true, detached: process.platform !== "win32", stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  child.stdout.on("data", (b: Buffer) => (out = (out + b.toString("utf8")).slice(-4000)));
  child.stderr.on("data", (b: Buffer) => (out = (out + b.toString("utf8")).slice(-4000)));
  const stop = () => {
    try {
      if (process.platform !== "win32" && child.pid) process.kill(-child.pid);
      else child.kill();
    } catch {
      /* already gone */
    }
  };
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`Lệnh chạy app dừng với mã ${child.exitCode}: ${out.slice(-500)}`);
    const ok = await fetch(url, { signal: AbortSignal.timeout(2000) }).then((r) => r.status < 500, () => false);
    if (ok) return { stop, log: () => out };
    await new Promise((r) => setTimeout(r, 500));
  }
  stop();
  throw new Error(`App không trả lời ở ${url} sau ${ms / 1000}s: ${out.slice(-500)}`);
}

const textOf = (r: { content?: unknown }) =>
  (Array.isArray(r.content) ? r.content : []).map((c) => (c as { text?: string }).text ?? "").filter(Boolean).join("\n");

/**
 * Open `url` in the test browser, save a screenshot as `<dir>/<name>.png`. Returns the page text (snapshot), the
 * console and the image name (null when the browser gave none).
 */
export async function capture(gate: GateClient, url: string, dir: string, name: string) {
  await gate.callTool("browser_navigate", { url });
  const snap = await gate.callTool("browser_snapshot", {});
  const shot = await gate.callTool("browser_take_screenshot", {});
  const consoleRes = await gate.callTool("browser_console_messages", {}).catch(() => ({ content: [] }));
  const img = (Array.isArray(shot.content) ? shot.content : []).find((c) => (c as { type?: string }).type === "image") as { data?: string } | undefined;
  let file: string | null = null;
  if (img?.data) {
    file = `${name}.png`;
    writeFileSync(path.join(dir, file), Buffer.from(img.data, "base64"));
  }
  return { snapshot: textOf(snap).slice(0, 6000), console: textOf(consoleRes).slice(0, 2000), image: file };
}
