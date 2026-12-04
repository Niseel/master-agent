/**
 * Gates (MCP servers) and agents the user manages on the dashboard (milestone-1 §4). Kept in agenthub.local.json
 * (gitignored: org, project and workspace names are company data), shaped like VS Code's mcp.json (`servers`, `inputs`)
 * plus `agents` and `values`. No file = the built-in gates and agents, settings from .env (how Work runs today).
 * Secrets never go in the file: a value written `${input:<id>}` is filled at run time (inputs marked `password` come
 * from the OS keychain, see secrets.ts).
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { MCPServerConfig } from "@microsoft/copilot-sdk";
import { z } from "zod";
import { DEFAULT_RULES, FIGMA_DESKTOP_URL, gateProblem, gateServer, GATE_TOOLS, readerAgents, readerPrompt, type AgentSpec, type GatePreset, type Rules } from "./agents.ts";
import { RULE_KEYS, senderRules } from "./cards.ts";
import { normalizeRepo, type HubConfig } from "./config.ts";
export { RULE_KEYS };
import { Repo } from "./repos.ts";
import { looksLikeWrite } from "./security.ts";

const KEY = /^[a-z][a-z0-9_]{0,30}$/;
const NAME = /^[a-z][a-z0-9-]{0,40}$/;

export const Gate = z.object({
  /** Built-in kind; absent = a server the user added (custom, or imported from mcp.json). */
  preset: z.enum(["workiq", "ado", "github", "azure", "figma"]).optional(),
  label: z.string().max(80).optional(),
  description: z.string().max(300).optional(),
  // VS Code mcp.json fields, for custom gates.
  type: z.enum(["stdio", "http"]).optional(),
  command: z.string().max(500).optional(),
  args: z.array(z.string().max(500)).max(50).optional(),
  env: z.record(z.string(), z.string().max(2000)).optional(),
  url: z.string().max(1000).optional(),
  headers: z.record(z.string(), z.string().max(2000)).optional(),
  /** Read tools the user ticked (server-relative names). Absent = the preset's default list; a custom gate needs a list. */
  tools: z.array(z.string().max(200)).max(300).optional(),
  /** Microsoft gates: own az profile dir (absolute path), when this gate signs in as another account. */
  account: z.string().max(500).optional(),
  /** Custom gates: a read tool with no parameters that tells whether the gate works (C2); called on the sign-in tab, no AI Credits. */
  healthTool: z.string().max(200).optional(),
});
export type Gate = z.infer<typeof Gate>;

export const AgentEntry = z.object({
  /** Built-in agent it starts from (comms-reader, board-reader, …); absent = custom. */
  preset: z.string().max(60).optional(),
  displayName: z.string().max(80).optional(),
  description: z.string().max(300).optional(),
  /** Gate keys this agent reads through. */
  servers: z.array(z.string().regex(KEY)).max(10),
  /** Custom agents: who it is ("Bạn là agent đọc …"). */
  role: z.string().max(2000).optional(),
  /** What to read; replaces the preset's. */
  task: z.string().max(6000).optional(),
  /** When an item is a to-do; replaces the preset's. */
  todoRule: z.string().max(2000).optional(),
  model: z.string().max(100).optional(),
  /** Reasoning effort for this agent's model (e.g. "low"); absent = the run's choice, else the model's default. */
  effort: z.string().regex(/^[a-z][a-z-]{0,19}$/).optional(),
  enabled: z.boolean().optional(),
});
export type AgentEntry = z.infer<typeof AgentEntry>;

export const Input = z.object({
  id: z.string().regex(/^[A-Za-z0-9_.-]{1,60}$/),
  description: z.string().max(300).optional(),
  /** Secret: the value lives in the OS keychain, never in this file. */
  password: z.boolean().optional(),
});

export const HubFile = z.object({
  servers: z.record(z.string().regex(KEY), Gate),
  agents: z.record(z.string().regex(NAME), AgentEntry),
  inputs: z.array(Input).max(100).default([]),
  /** Values of non-secret inputs and of preset fields, e.g. { "ado.org": "contoso" }. */
  values: z.record(z.string(), z.string().max(2000)).default({}),
  /** Servers imported from mcp.json, not on the canvas yet. */
  catalog: z.record(z.string().regex(KEY), Gate).default({}),
  /** Node positions the user dragged on the graph, by node id (`agent:<name>`, `server:<key>`, `orchestrator`). */
  layout: z.record(z.string().max(200), z.object({ x: z.number().finite(), y: z.number().finite() })).default({}),
  /** Code repos a prep run may read (milestone-2 §5), by id. */
  repos: z.record(z.string().regex(KEY), Repo).default({}),
});
export type HubFile = z.infer<typeof HubFile>;

export const hubFilePath = (root: string) => process.env.AGENTHUB_HUB_FILE || path.join(root, "agenthub.local.json");

/** The built-in setup: 4 gates, 5 agents, values from .env (HubConfig). */
export function defaultHubFile(cfg: HubConfig): HubFile {
  return {
    servers: { workiq: { preset: "workiq" }, ado: { preset: "ado" }, github: { preset: "github" }, azure: { preset: "azure" }, figma: { preset: "figma" } },
    agents: Object.fromEntries(
      readerAgents(cfg).map((a) => [a.name, { preset: a.name, servers: Object.keys(a.mcpServers) }]),
    ),
    inputs: [],
    values: {},
    catalog: {},
    layout: {},
    repos: {},
  };
}

export function loadHubFile(cfg: HubConfig): HubFile {
  const file = hubFilePath(cfg.root);
  if (!existsSync(file)) return defaultHubFile(cfg);
  const parsed = HubFile.safeParse(JSON.parse(readFileSync(file, "utf8")));
  if (!parsed.success) throw new Error(`${path.basename(file)} không hợp lệ: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function saveHubFile(cfg: HubConfig, file: HubFile) {
  writeFileSync(hubFilePath(cfg.root), JSON.stringify(file, null, 2) + "\n");
}

/** The shared rules: the user's values over the defaults. */
export function rulesFrom(values: Record<string, string>): Rules {
  return {
    important: values[RULE_KEYS.important]?.trim() || DEFAULT_RULES.important,
    urgent: values[RULE_KEYS.urgent]?.trim() || DEFAULT_RULES.urgent,
    ...senderRules(values),
  };
}

/** HubConfig with the preset gates' values applied (the file wins over .env). */
export function effectiveConfig(cfg: HubConfig, file: HubFile): HubConfig {
  const v = file.values;
  const list = (s: string | undefined) => s?.split(",").map((x) => x.trim()).filter(Boolean);
  return {
    ...cfg,
    ado: { org: v["ado.org"] || cfg.ado.org, project: v["ado.project"] || cfg.ado.project },
    github: { repos: list(v["github.repos"])?.map(normalizeRepo) ?? cfg.github.repos },
    azure: { subscriptions: list(v["azure.subscriptions"]) ?? cfg.azure.subscriptions, workspaces: list(v["azure.workspaces"]) ?? cfg.azure.workspaces },
    figma: { url: v["figma.url"] || cfg.figma?.url || "" },
  };
}

/**
 * Preset field values from .env / agenthub.config.ts, for the gate form: an empty field there still runs with these
 * (effectiveConfig). Work run 13: the form showed only the file, so a value set in .env looked unset. Non-secret only.
 */
export function envValues(cfg: HubConfig): Record<string, string> {
  const v: Record<string, string> = {
    "ado.org": cfg.ado.org,
    "ado.project": cfg.ado.project,
    "github.repos": cfg.github.repos.join(", "),
    "azure.subscriptions": cfg.azure.subscriptions.join(", "),
    "azure.workspaces": cfg.azure.workspaces.join(", "),
    "figma.url": cfg.figma?.url ?? "",
  };
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x));
}

/** Server config of one gate, or a reason it cannot run. */
export function gateConfig(cfg: HubConfig, key: string, g: Gate): { server?: MCPServerConfig; problem?: string } {
  if (g.preset) {
    const server = gateServer(g.preset, cfg);
    // Azure MCP signs in as the az account of this gate's profile (AzureCliCredential reads AZURE_CONFIG_DIR).
    if (g.preset === "azure" && g.account && server.type === "stdio") server.env = { ...server.env, AZURE_CONFIG_DIR: g.account };
    return { server, problem: gateProblem(g.preset, cfg) };
  }
  if (g.type === "stdio" && g.command) return { server: { type: "stdio", command: g.command, args: g.args ?? [], env: g.env, tools: ["*"], timeout: 60_000 } };
  if (g.type === "http" && g.url && /^https?:\/\//.test(g.url)) return { server: { type: "http", url: g.url, headers: g.headers, tools: ["*"], timeout: 60_000 } };
  return { problem: `Cổng ${key} thiếu ${g.type === "http" ? "URL http(s)" : "lệnh chạy (command)"}` };
}

/** Ticked read tools of a gate (server-relative). Write-looking names never pass, whatever the file says. */
export const gateTools = (g: Gate) => (g.tools ?? (g.preset ? GATE_TOOLS[g.preset] : [])).filter((t) => !looksLikeWrite(t));

/**
 * The agents a run uses. A preset agent keeps its prompt and task, with its tools limited to what its gates allow;
 * a custom agent gets every ticked tool of its gates. Gate keys may differ from the preset's (e.g. a second ADO gate).
 */
export function buildAgents(cfg: HubConfig, file: HubFile): AgentSpec[] {
  const eff = effectiveConfig(cfg, file);
  const rules = rulesFrom(file.values);
  const presets = new Map(readerAgents(eff).map((a) => [a.name, a]));
  return Object.entries(file.agents)
    .filter(([, e]) => e.enabled !== false)
    .map(([name, e]) => {
      const base = e.preset ? presets.get(e.preset) : undefined;
      const problems: string[] = [];
      if (e.preset && !base) problems.push(`Không có agent mẫu "${e.preset}"`);
      if (!e.servers.length) problems.push("Chưa nối cổng nào");
      const mcpServers: Record<string, MCPServerConfig> = {};
      const readTools: string[] = [];
      for (const key of e.servers) {
        const g = file.servers[key];
        if (!g) {
          problems.push(`Không có cổng ${key}`);
          continue;
        }
        const { server, problem } = gateConfig(eff, key, g);
        if (problem) problems.push(problem);
        if (server) mcpServers[key] = server;
        const allowed = gateTools(g);
        // A preset agent keeps its own subset (e.g. board-reader: work items, not PRs) of what the gate allows.
        const own = base ? (base.readTools === "*" ? allowed : base.readTools.map((t) => t.slice(t.indexOf("-") + 1))) : allowed;
        const tools = own.filter((t) => allowed.includes(t));
        if (!tools.length) problems.push(`Cổng ${key} chưa chọn tool nào cho agent này`);
        readTools.push(...tools.map((t) => `${key}-${t}`));
      }
      // An empty field on the form means "not set".
      const todoRule = e.todoRule?.trim() || base?.todoRule || "mục cần tôi trả lời, quyết định hoặc làm gì đó.";
      const role = e.role?.trim() || base?.role || `Bạn là agent "${e.displayName ?? name}" đọc dữ liệu qua các tool được cấp.`;
      return {
        ...(base ?? {}),
        name,
        displayName: e.displayName ?? base?.displayName ?? name,
        description: e.description ?? base?.description ?? "",
        todoRule,
        role,
        // A preset's role carries tool hints learned at Work; the shared rules come from the Orchestrator node.
        prompt: readerPrompt(role, todoRule, rules),
        task: e.task?.trim() || base?.task || "Liệt kê các mục trong khoảng thời gian được giao. ref = định danh của mục trong nguồn.",
        mcpServers,
        readTools,
        model: e.model ?? base?.model,
        effort: e.effort ?? base?.effort,
        // Enrich through this agent's own ADO gate (its key may not be "ado").
        enrichWorkItems: base?.enrichWorkItems ? e.servers.find((k) => file.servers[k]?.preset === "ado") : undefined,
        prefetchMail: base?.prefetchMail ? e.servers.find((k) => file.servers[k]?.preset === "workiq") : undefined,
        prefetchBoard: base?.prefetchBoard ? e.servers.find((k) => file.servers[k]?.preset === "ado") : undefined,
        missingConfig: [...new Set([...problems, ...(base?.missingConfig ? [base.missingConfig] : [])])].join("; ") || undefined,
        prepOnly: base?.prepOnly,
      } satisfies AgentSpec;
    });
}

export interface Field {
  /** Key in HubFile.values. */
  key: string;
  label: string;
  /** The four questions every field answers (milestone-1 §4). */
  what: string;
  fill: string;
  where: string;
  why: string;
  placeholder?: string;
  /** URL that shows where to find the value. */
  link?: string;
}

export interface GateKind {
  preset: GatePreset;
  label: string;
  description: string;
  fields: Field[];
  /** How the user signs in (step 4). "app": a desktop app that is signed in already (Figma). */
  signIn: "microsoft" | "github" | "workiq" | "app";
  /** Read tools ticked by default. */
  tools: string[];
}

/** Built-in gates for the catalog, with help on every field. */
const KINDS: Omit<GateKind, "tools">[] = [
  {
    preset: "workiq",
    label: "Outlook + Teams (Work IQ)",
    description: "Đọc mail và tin nhắn Teams của bạn qua Microsoft 365 Copilot (Work IQ).",
    fields: [],
    signIn: "workiq",
  },
  {
    preset: "ado",
    label: "Azure DevOps",
    description: "Work item, board, pull request và pipeline trên Azure DevOps (chỉ đọc).",
    signIn: "microsoft",
    fields: [
      {
        key: "ado.org",
        label: "Tổ chức (organization)",
        what: "Tên tổ chức Azure DevOps của bạn.",
        fill: "Chỉ phần tên, ví dụ contoso (không cần https://).",
        where: "Mở Azure DevOps trên trình duyệt: tên nằm ngay sau dev.azure.com/ trên thanh địa chỉ.",
        why: "Để nối tới đúng MCP server của tổ chức (https://mcp.dev.azure.com/<tên>).",
        placeholder: "contoso",
        link: "https://dev.azure.com",
      },
      {
        key: "ado.project",
        label: "Project",
        what: "Project chứa board và repo bạn làm việc hằng ngày.",
        fill: "Tên project đúng như trên Azure DevOps, ví dụ Orders.",
        where: "Azure DevOps → trang chủ tổ chức → danh sách Projects; hoặc phần sau tên tổ chức trên thanh địa chỉ.",
        why: "Agent chỉ đọc work item, PR và build trong project này, đỡ tốn credit.",
        placeholder: "Orders",
      },
    ],
  },
  {
    preset: "github",
    label: "GitHub",
    description: "Pull request, review và workflow run trên GitHub (chỉ đọc).",
    signIn: "github",
    fields: [
      {
        key: "github.repos",
        label: "Repo",
        what: "Các repo cần theo dõi.",
        fill: "Dạng owner/repo, nhiều repo cách nhau dấu phẩy. Để trống = mọi repo bạn tham gia.",
        where: "Mở repo trên GitHub: owner/repo là phần sau github.com/ trên thanh địa chỉ.",
        why: "Giới hạn phạm vi đọc: nhanh hơn, ít credit hơn, ít mục không liên quan.",
        placeholder: "contoso/orders, contoso/payments",
        link: "https://github.com",
      },
    ],
  },
  {
    preset: "azure",
    label: "Azure Monitor",
    description: "Lỗi production trong Log Analytics và activity log (chỉ đọc).",
    signIn: "microsoft",
    fields: [
      {
        key: "azure.subscriptions",
        label: "Subscription ID",
        what: "ID của subscription chứa các workspace Log Analytics.",
        fill: "Một ID dùng cho mọi workspace, hoặc mỗi workspace một ID theo cùng thứ tự, cách nhau dấu phẩy.",
        where: "Azure Portal → Subscriptions → cột Subscription ID; hoặc trang Overview của workspace.",
        why: "Azure MCP cần subscription để tìm workspace và đọc log.",
        link: "https://portal.azure.com/#view/Microsoft_Azure_Billing/SubscriptionsBlade",
      },
      {
        key: "azure.workspaces",
        label: "Workspace Log Analytics",
        what: "Tên các workspace chứa log của dịch vụ bạn phụ trách.",
        fill: "Tên workspace, nhiều cái cách nhau dấu phẩy.",
        where: "Azure Portal → Log Analytics workspaces → cột Name.",
        why: "Agent chỉ đọc lỗi trong các workspace này.",
        link: "https://portal.azure.com/#browse/Microsoft.OperationalInsights%2Fworkspaces",
      },
    ],
  },
  {
    preset: "figma",
    label: "Figma",
    description: "Thiết kế trên Figma (Dev Mode MCP của app Figma desktop, chỉ đọc). Dùng khi chuẩn bị việc có link figma.com.",
    signIn: "app",
    fields: [
      {
        key: "figma.url",
        label: "URL MCP server",
        what: "Địa chỉ Dev Mode MCP server của Figma.",
        fill: `Để trống = server của app Figma desktop (${FIGMA_DESKTOP_URL}).`,
        where: "App Figma desktop → menu Figma → Preferences → Enable Dev Mode MCP Server (cần đăng nhập app).",
        why: "Agent đọc frame, biến màu / spacing và ảnh của thiết kế được nhắc trong việc.",
        placeholder: FIGMA_DESKTOP_URL,
        link: "https://help.figma.com/hc/en-us/articles/32132100833559",
      },
    ],
  },
];
export const GATE_KINDS: GateKind[] = KINDS.map((k) => ({ ...k, tools: GATE_TOOLS[k.preset] }));

/**
 * Ready-made custom gates for the catalog: the user fills the command, tools are ticked already. "browser": an MCP
 * server the user runs on a browser that is signed in to their mail and chat (kept outside this repo, optional).
 * Only its read tools are ticked; its tools that act as the user are locked by name (security.ts lockedByName).
 */
export const GATE_TEMPLATES: { id: string; label: string; description: string; gate: Gate }[] = [
  {
    id: "browser",
    label: "Trình duyệt đã đăng nhập (MCP)",
    description: "MCP server bạn tự chạy trên trình duyệt đã đăng nhập mail và chat. Điền lệnh chạy; chỉ tool đọc được tick, tool thao tác thay bạn bị khoá.",
    gate: {
      type: "stdio",
      label: "Trình duyệt đã đăng nhập (MCP)",
      command: "",
      args: [],
      tools: ["mail", "mail_read", "chats", "chat", "status"],
      healthTool: "status",
    },
  },
];

/** Built-in agents for the catalog: which gate kinds each needs. */
export function agentKinds(cfg: HubConfig) {
  return readerAgents(cfg).map((a) => ({
    preset: a.name,
    displayName: a.displayName,
    description: a.description,
    todoRule: a.todoRule,
    needs: Object.keys(a.mcpServers) as GatePreset[],
  }));
}

const SECRETISH = /token|secret|password|passwd|api[-_]?key|authorization|cookie|credential|pat\b/i;

/**
 * Servers from a VS Code mcp.json (or settings.json "mcp" block): JSONC comments and trailing commas allowed.
 * Secret-looking env/header values are not imported: they become `${input:<server>_<name>}` (password) for the
 * user to fill through the sign-in screen, so a token never lands in agenthub.local.json.
 */
export function importMcpJson(text: string): { catalog: Record<string, Gate>; inputs: z.infer<typeof Input>[]; skipped: string[] } {
  const clean = text
    .replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? "")
    .replace(/,(\s*[}\]])/g, "$1");
  const json = JSON.parse(clean) as { servers?: Record<string, Record<string, unknown>>; mcp?: { servers?: Record<string, Record<string, unknown>> } };
  const servers = json.servers ?? json.mcp?.servers ?? {};
  const catalog: Record<string, Gate> = {};
  const inputs: z.infer<typeof Input>[] = [];
  const skipped: string[] = [];
  for (const [name, s] of Object.entries(servers)) {
    const key = name.toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^[^a-z]+/, "").slice(0, 30) || "server";
    const type = s.type === "http" || s.type === "sse" || (!s.type && typeof s.url === "string") ? "http" : s.command ? "stdio" : null;
    if (!type) {
      skipped.push(`${name}: không rõ kiểu (cần command hoặc url)`);
      continue;
    }
    const scrub = (rec: unknown) =>
      rec && typeof rec === "object"
        ? Object.fromEntries(
            Object.entries(rec as Record<string, unknown>).map(([k, v]) => {
              const val = String(v);
              if (!SECRETISH.test(k) || /\$\{input:/.test(val)) return [k, val];
              const id = `${key}_${k.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
              inputs.push({ id, description: `${name}: ${k}`, password: true });
              return [k, val.replace(/^(Bearer\s+)?.*$/i, (_m, bearer) => `${bearer ?? ""}\${input:${id}}`)];
            }),
          )
        : undefined;
    catalog[key] = Gate.parse({
      label: name,
      type,
      ...(type === "stdio" ? { command: String(s.command), args: Array.isArray(s.args) ? s.args.map(String) : [], env: scrub(s.env) } : { url: String(s.url), headers: scrub(s.headers) }),
    });
  }
  return { catalog, inputs, skipped };
}
