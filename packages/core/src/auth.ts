/**
 * Sign-in state of each source, for the dashboard's auth panel. Never returns a token: `az` is asked only for
 * the expiry time, `gh` only for its exit code.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { gateProblem, type AgentSpec } from "./agents.ts";
import type { HubConfig } from "./config.ts";
import { openGate } from "./gate-client.ts";
import { effectiveConfig, GATE_KINDS, gateConfig, gateTools, type Gate, type HubFile } from "./hub-config.ts";
import type { SignIn } from "./login.ts";
import { resolveInputs, type SecretStore } from "./secrets.ts";
import { looksLikeWrite } from "./security.ts";

const exec = promisify(execFile);

/** Run `az` and return trimmed stdout. az is a .cmd shim on Windows; args are constants, so cmd /c is safe. */
export async function az(args: string[], configDir?: string, timeout = 60_000) {
  const [cmd, argv]: [string, string[]] = process.platform === "win32" ? ["cmd", ["/c", "az", ...args]] : ["az", args];
  const env = configDir ? { ...process.env, AZURE_CONFIG_DIR: configDir } : process.env;
  return (await exec(cmd, argv, { timeout, env })).stdout.trim();
}

export interface AuthStatus {
  /** Gate (MCP server) key. */
  source: string;
  agent: string;
  status: "ok" | "error" | "mock" | "unknown";
  detail: string;
  /** How to sign in from the dashboard; "token" = fill the gate's secrets on its form. */
  signIn?: SignIn | "token" | null;
}

/** First useful line of a failed command, short. */
const firstLine = (e: unknown) => {
  const err = e as { stderr?: string; message?: string; code?: string; path?: string };
  if (err.code === "ENOENT") return `Chưa cài lệnh \`${err.path}\` (hoặc không có trong PATH)`;
  const text = (err.stderr || err.message || String(e)).split(/\r?\n/).find((l) => l.trim()) ?? "";
  return text.trim().slice(0, 240);
};

const isMock = (a: AgentSpec) =>
  Object.values(a.mcpServers).some((s) => "args" in s && s.args?.some((x) => x.includes("mock-mcp")));

/**
 * Work IQ has no sign-in check without a model call. Work run 13: once its CLI is set up (EULA accepted), it keeps
 * `~/.work-iq-cli/.workiq.json`. Only whether the file exists is read, never its content. [Work] consent and the
 * account are still only known in a run.
 */
export function workiqState(home = homedir()): Pick<AuthStatus, "status" | "detail"> {
  return existsSync(path.join(home, ".work-iq-cli", ".workiq.json"))
    ? { status: "ok", detail: "Work IQ CLI đã thiết lập (~/.work-iq-cli/.workiq.json). Admin consent và tài khoản kiểm khi chạy" }
    : { status: "unknown", detail: "Chưa thấy ~/.work-iq-cli/.workiq.json: bấm Đăng nhập (chấp nhận EULA) nếu lượt chạy báo lỗi Work IQ" };
}

/** Cheap checks, no AI Credits. Work IQ has no check without a model call: its EULA/consent errors show up in a run. */
export async function checkAuth(agents: AgentSpec[], runtime: string): Promise<AuthStatus[]> {
  const token = (scope: string[], configDir?: string) =>
    az(["account", "get-access-token", ...scope, "--query", "expiresOn", "-o", "tsv"], configDir, 30_000).then(
      (exp) => ({ status: "ok" as const, detail: `Token còn hạn tới ${exp}` }),
    );
  const checks: Record<string, () => Promise<Pick<AuthStatus, "status" | "detail">>> = {
    github: () => exec("gh", ["auth", "status", "--hostname", "github.com"], { timeout: 30_000 }).then(() => ({ status: "ok", detail: "gh đã đăng nhập" })),
    ado: () => token(["--scope", "https://mcp.dev.azure.com/.default"], process.env.ADO_AZURE_CONFIG_DIR),
    azure: () => token([]),
    workiq: async () => workiqState(),
  };
  // One row per server: two agents may share one (board-reader and adorepo-reader both use `ado`).
  const seen = new Set<string>();
  return Promise.all(
    agents.flatMap((a) =>
      Object.keys(a.mcpServers).filter((k) => !seen.has(k) && seen.add(k)).map(async (source): Promise<AuthStatus> => {
        const base = { source, agent: a.name };
        if (runtime === "mock") return { ...base, status: "mock", detail: "Runtime mock: phát lại kịch bản, không gọi dịch vụ thật" };
        if (isMock(a)) return { ...base, status: "mock", detail: "MCP giả (packages/mock-mcp), không cần đăng nhập" };
        if (a.missingConfig) return { ...base, status: "error", detail: a.missingConfig };
        const check = checks[source];
        if (!check) return { ...base, status: "unknown", detail: "Không có cách kiểm" };
        try {
          return { ...base, ...(await check()) };
        } catch (e) {
          return { ...base, status: "error", detail: firstLine(e) };
        }
      }),
    ),
  );
}

const resultText = (content: unknown) =>
  (Array.isArray(content) ? content.map((c) => (c as { text?: string }).text ?? "").join(" ") : String(content ?? "")).replace(/\s+/g, " ").trim();

/**
 * C2: a custom gate's `healthTool` (a read tool, no parameters) called directly, no model turn. It must be one of the
 * gate's ticked read tools (gateTools: write-looking and locked names never are), and the session may call only that
 * tool (openGate `allow`, audited). ok / error with the answer cut to 200 characters.
 */
export async function gateHealth(cfg: HubConfig, key: string, g: Gate, file: HubFile, secrets: SecretStore, open = openGate): Promise<Pick<AuthStatus, "status" | "detail">> {
  const tool = g.healthTool!;
  if (looksLikeWrite(tool)) return { status: "error", detail: `Tool kiểm sức khoẻ ${tool} trông như tool ghi hoặc bị khoá: chọn tool đọc khác` };
  if (!gateTools(g).includes(tool)) return { status: "error", detail: `Tool kiểm sức khoẻ ${tool} chưa được tick ở cổng này: tick nó trong danh sách tool, hoặc để trống ô` };
  const { server, problem } = gateConfig(cfg, key, g);
  if (!server) return { status: "error", detail: problem ?? "Cổng chưa đủ cấu hình" };
  const gate = await open(cfg, key, resolveInputs(server, file, secrets).value, { allow: (t) => t === tool });
  try {
    const r = await gate.callTool(tool, {});
    const text = resultText(r.content).slice(0, 200) || "(không có nội dung)";
    return { status: r.isError ? "error" : "ok", detail: `${tool}: ${text}` };
  } finally {
    await gate.close();
  }
}

/**
 * Sign-in state of every gate in the config (milestone-1 §4). Built-in gates: the CLI check above, with the gate's own
 * az profile when set. Custom gates: ok once every secret it needs is in the keychain (the server is only reached in a run).
 */
export async function checkGates(cfg: HubConfig, file: HubFile, secrets: SecretStore, open = openGate): Promise<AuthStatus[]> {
  const eff = effectiveConfig(cfg, file);
  const token = (scope: string[], configDir?: string) =>
    az(["account", "get-access-token", ...scope, "--query", "expiresOn", "-o", "tsv"], configDir, 30_000).then(
      (exp) => ({ status: "ok" as const, detail: `Token còn hạn tới ${exp}` }),
    );
  return Promise.all(
    Object.entries(file.servers).map(async ([key, g]): Promise<AuthStatus> => {
      const kind = g.preset ? GATE_KINDS.find((k) => k.preset === g.preset)!.signIn : "token";
      const signIn: AuthStatus["signIn"] = kind === "app" ? null : kind;
      const base = { source: key, agent: "", signIn };
      if (cfg.runtime === "mock") return { ...base, status: "mock", detail: "Runtime mock: phát lại kịch bản, không gọi dịch vụ thật" };
      if (!g.preset) {
        const ids = [...JSON.stringify(g).matchAll(/\$\{input:([A-Za-z0-9_.-]+)\}/g)].map((m) => m[1]);
        const missing = ids.filter((id) => file.inputs.find((i) => i.id === id)?.password && !secrets.get(id));
        if (missing.length) return { ...base, status: "error", detail: `Thiếu giá trị bí mật: ${missing.join(", ")}. Nhập ở form của cổng (tab Cấu hình).` };
        if (g.healthTool) {
          const health = await gateHealth(eff, key, g, file, secrets, open).catch((e: unknown) => ({ status: "error" as const, detail: firstLine(e) }));
          return { ...base, signIn: ids.length ? "token" : null, ...health };
        }
        return { ...base, signIn: ids.length ? "token" : null, status: "unknown", detail: ids.length ? "Đã có bí mật; cổng được kiểm khi chạy" : "Không cần đăng nhập, hoặc cổng tự xử lý; kiểm khi chạy" };
      }
      if (g.preset === "figma") return { ...base, signIn: null, status: "unknown", detail: "Dùng app Figma desktop đã đăng nhập (bật Dev Mode MCP Server); kiểm khi chuẩn bị việc" };
      const problem = gateProblem(g.preset, eff);
      if (problem && g.preset !== "ado") return { ...base, status: "error", detail: problem };
      try {
        if (g.preset === "github") {
          await exec("gh", ["auth", "status", "--hostname", "github.com"], { timeout: 30_000 });
          return { ...base, status: "ok", detail: "gh đã đăng nhập" };
        }
        if (g.preset === "ado") return { ...base, ...(await token(["--scope", "https://mcp.dev.azure.com/.default"], g.account || process.env.ADO_AZURE_CONFIG_DIR)) };
        if (g.preset === "azure") return { ...base, ...(await token([], g.account)) };
        return { ...base, ...workiqState() };
      } catch (e) {
        return { ...base, status: "error", detail: firstLine(e) };
      }
    }),
  );
}

