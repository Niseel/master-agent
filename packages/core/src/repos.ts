/**
 * Milestone 2: the code of a repo for a prep run (docs/milestone-2.md §2 "Đọc code").
 * - A local clone: `git fetch`, then a separate detached worktree, so the user's branch and files are never touched.
 * - No local clone: a partial clone in Agent Hub's own folder, with the signed-in gh / az credentials passed to git
 *   through env only (never written to a file, never printed).
 * The code reader gets three tools of Agent Hub (`repo_list`, `repo_read`, `repo_search`), confined to that folder:
 * no shell, no write.
 */
import { execFile } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { refOf } from "./brief.ts";
import type { Card } from "./cards.ts";

const exec = promisify(execFile);

export const Repo = z.object({
  /** GitHub "owner/repo" or Azure DevOps "org/project/repo". */
  ref: z.string().regex(/^[\w.-]+\/[\w.-]+(\/[\w. -]+)?$/).max(200),
  /** Absolute path of a local clone (optional). */
  localPath: z.string().max(500).optional(),
  /** Default branch to read (default: the remote's HEAD). */
  branch: z.string().regex(/^[\w./-]{1,100}$/).optional(),
  /** Command that starts the app for a bug repro (batch 2.4); runs in the worktree only after the user confirms. */
  start: z.string().max(300).optional(),
  /** URL of the running app; the test browser may open this origin only. */
  url: z.string().regex(/^https?:\/\/[^\s]+$/).max(300).optional(),
});
export type Repo = z.infer<typeof Repo>;

export const repoHost = (r: Pick<Repo, "ref">) => (r.ref.split("/").length === 3 ? "ado" : "github");
const repoName = (r: Pick<Repo, "ref">) => r.ref.split("/").at(-1)!.toLowerCase();

/**
 * The repo a card is about: a GitHub ref `owner/repo#n` / run, an ADO PR ref `<repo>!n`, a repo name in the text, or the
 * only repo configured. null when none fits.
 */
export function repoFor(c: Pick<Card, "items" | "title" | "summary">, repos: Record<string, Repo>): { id: string; repo: Repo; pr: number | null } | null {
  const list = Object.entries(repos);
  if (!list.length) return null;
  for (const i of c.items) {
    const gh = i.source === "github" ? i.ref.match(/^([\w.-]+\/[\w.-]+)(?:#(\d+)|\/run\/\d+)?$/) : null;
    const hit = gh && list.find(([, r]) => r.ref.toLowerCase() === gh[1].toLowerCase());
    if (hit) return { id: hit[0], repo: hit[1], pr: gh![2] ? Number(gh![2]) : null };
    const ado = i.source === "ado" ? i.ref.match(/^([\w.-]+)!(\d+)$/) : null;
    const hit2 = ado && list.find(([, r]) => repoName(r) === ado[1].toLowerCase());
    if (hit2) return { id: hit2[0], repo: hit2[1], pr: Number(ado![2]) };
  }
  const text = [c.title, c.summary, ...c.items.map((i) => `${refOf(i)} ${i.detail}`)].join(" ").toLowerCase();
  const named = list.find(([, r]) => new RegExp(`\\b${repoName(r).replace(/[.-]/g, "\\$&")}\\b`).test(text));
  if (named) return { id: named[0], repo: named[1], pr: null };
  return list.length === 1 ? { id: list[0][0], repo: list[0][1], pr: null } : null;
}

/** A path as the log shows it: the home folder as ~ (no user name on screen). */
const tilde = (p: string) => (p.startsWith(homedir()) ? `~${p.slice(homedir().length)}` : p);

/** Where Agent Hub keeps its clones and worktrees (outside the repo and outside the user's clones). */
export const hubHome = () => process.env.AGENTHUB_HOME || path.join(homedir(), ".agenthub");

/** Git auth for one command, through env only: `http.extraHeader` with a token from gh / az. */
async function gitAuth(r: Repo): Promise<Record<string, string>> {
  try {
    if (repoHost(r) === "github") {
      const { stdout } = await exec("gh", ["auth", "token", "--hostname", "github.com"], { timeout: 20_000 });
      const basic = Buffer.from(`x-access-token:${stdout.trim()}`).toString("base64");
      return { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}` };
    }
    // Azure DevOps resource id (same for every org).
    const env = process.env.ADO_AZURE_CONFIG_DIR ? { ...process.env, AZURE_CONFIG_DIR: process.env.ADO_AZURE_CONFIG_DIR } : process.env;
    const az = process.platform === "win32" ? ["cmd", ["/c", "az"]] as const : ["az", []] as const;
    const { stdout } = await exec(az[0], [...az[1], "account", "get-access-token", "--resource", "499b84ac-1321-427f-aa17-267ca6975798", "--query", "accessToken", "-o", "tsv"], { timeout: 30_000, env });
    return { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: Bearer ${stdout.trim()}` };
  } catch {
    return {}; // git's own credential helper may still work
  }
}

const remoteUrl = (r: Repo) => {
  const p = r.ref.split("/");
  return p.length === 3 ? `https://dev.azure.com/${p[0]}/${encodeURIComponent(p[1])}/_git/${encodeURIComponent(p[2])}` : `https://github.com/${r.ref}.git`;
};

const git = async (args: string[], env: Record<string, string> = {}) =>
  (await exec("git", args, { timeout: 180_000, maxBuffer: 8 << 20, env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env } })).stdout.trim();

export interface Checkout {
  dir: string;
  /** What was done, for the prep log. */
  note: string;
  cleanup: () => Promise<void>;
}

/**
 * The code to read for `r` (a PR's head when `pr` is set). `plain`: read the folder as it is (mock runtime: synthetic
 * fixtures, no git). Errors are thrown with a sentence for the user.
 */
export async function checkout(id: string, r: Repo, opts: { pr?: number | null; plain?: boolean } = {}): Promise<Checkout> {
  const none = async () => {};
  if (r.localPath && !path.isAbsolute(r.localPath)) throw new Error(`Thư mục clone của ${r.ref} phải là đường dẫn tuyệt đối`);
  if (opts.plain || (r.localPath && existsSync(r.localPath) && !existsSync(path.join(r.localPath, ".git")))) {
    if (!r.localPath || !existsSync(r.localPath)) throw new Error(`Không có thư mục ${r.localPath ?? "(chưa cấu hình)"} cho ${r.ref}`);
    return { dir: r.localPath, note: `Đọc trực tiếp thư mục ${tilde(r.localPath)} (không phải git)`, cleanup: none };
  }
  const auth = await gitAuth(r);
  let base = r.localPath;
  const notes: string[] = [];
  if (!base) {
    base = path.join(hubHome(), "repos", id);
    if (!existsSync(path.join(base, ".git"))) {
      mkdirSync(path.dirname(base), { recursive: true });
      await git(["clone", "--filter=blob:none", "--no-checkout", remoteUrl(r), base], auth);
      notes.push(`clone ${r.ref} vào ${tilde(base)}`);
    }
  }
  const prRef = opts.pr ? (repoHost(r) === "github" ? `pull/${opts.pr}/head` : `pull/${opts.pr}/merge`) : null;
  await git(["-C", base, "fetch", "--quiet", "origin", ...(prRef ? [`+refs/${prRef}:refs/agenthub/pr-${opts.pr}`] : [])], auth);
  notes.push(`git fetch${prRef ? ` (PR ${opts.pr})` : ""}`);
  const target = prRef ? `refs/agenthub/pr-${opts.pr}` : r.branch ? `origin/${r.branch}` : "origin/HEAD";
  const dir = path.join(hubHome(), "worktrees", `${id}-${Date.now()}`);
  mkdirSync(path.dirname(dir), { recursive: true });
  await git(["-C", base, "worktree", "add", "--detach", "--force", dir, target]);
  notes.push(`worktree riêng ${tilde(dir)} tại ${target} (không đụng thư mục đang làm)`);
  return {
    dir,
    note: notes.join("; "),
    cleanup: async () => {
      await git(["-C", base!, "worktree", "remove", "--force", dir]).catch(() => {});
    },
  };
}

const SKIP = new Set([".git", "node_modules", "dist", "build", ".next", "bin", "obj", "target", ".venv", "__pycache__", "coverage"]);
const MAX_FILE = 400_000;

/** `rel` inside `root`, never outside (`..`, absolute paths, symlinks out). null otherwise. */
export function inside(root: string, rel: unknown): string | null {
  if (typeof rel !== "string" || rel.length > 500 || rel.includes("\0")) return null;
  const real = realpathSync(root);
  const p = path.resolve(real, rel.replace(/^\/+/, ""));
  if (p !== real && !p.startsWith(real + path.sep)) return null;
  if (!existsSync(p)) return p;
  const r = realpathSync(p);
  return r === real || r.startsWith(real + path.sep) ? r : null;
}

function* walk(root: string, dir = root, depth = 0): Generator<string> {
  if (depth > 12) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name) || e.isSymbolicLink()) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(root, p, depth + 1);
    else if (e.isFile()) yield path.relative(root, p).split(path.sep).join("/");
  }
}

const textFile = (p: string) => {
  const st = statSync(p);
  if (st.size > MAX_FILE) return null;
  const buf = readFileSync(p);
  return buf.subarray(0, 8000).includes(0) ? null : buf.toString("utf8");
};

/** The three read tools on a checked-out folder. Pure functions of (root, args): the SDK and the mock call the same code. */
export const repoTools = (dir: string) => {
  // Real path once: inside() returns real paths, so relative names must be made against the real root (macOS /var).
  const root = realpathSync(dir);
  return {
    repo_list: (a: { path?: string }) => {
      const p = inside(root, a.path ?? ".");
      if (!p || !existsSync(p) || !lstatSync(p).isDirectory()) return { error: "Không có thư mục này trong repo" };
      const files = [...walk(root, p)].slice(0, 400);
      return { files, more: files.length === 400 };
    },
    repo_read: (a: { path: string; from?: number; to?: number }) => {
      const p = inside(root, a.path);
      if (!p || !existsSync(p) || !statSync(p).isFile()) return { error: "Không có file này trong repo" };
      const text = textFile(p);
      if (text === null) return { error: "File nhị phân hoặc quá lớn" };
      const lines = text.split("\n");
      const from = Math.max(1, Math.floor(a.from ?? 1));
      const to = Math.min(lines.length, Math.floor(a.to ?? from + 299), from + 399);
      return { path: a.path, from, to, total: lines.length, text: lines.slice(from - 1, to).map((l, i) => `${from + i}: ${l}`).join("\n") };
    },
    repo_search: (a: { query: string; path?: string }) => {
      const q = String(a.query ?? "").toLowerCase();
      if (q.length < 2 || q.length > 200) return { error: "query 2–200 ký tự" };
      const p = inside(root, a.path ?? ".");
      if (!p || !existsSync(p)) return { error: "Không có thư mục này trong repo" };
      const hits: { path: string; line: number; text: string }[] = [];
      for (const rel of walk(root, p)) {
        const text = textFile(path.join(root, rel));
        if (!text) continue;
        text.split("\n").forEach((l, i) => {
          if (hits.length < 100 && l.toLowerCase().includes(q)) hits.push({ path: rel, line: i + 1, text: l.trim().slice(0, 200) });
        });
        if (hits.length >= 100) break;
      }
      return { hits, more: hits.length === 100 };
    },
  };
};

export const REPO_TOOL_NAMES = ["repo_list", "repo_read", "repo_search"] as const;
export const REPO_TOOL_DOCS: Record<(typeof REPO_TOOL_NAMES)[number], { description: string; parameters: Record<string, unknown> }> = {
  repo_list: {
    description: "Liệt kê file trong một thư mục của repo (đường dẫn tương đối, mặc định gốc repo).",
    parameters: { type: "object", properties: { path: { type: "string" } } },
  },
  repo_read: {
    description: "Đọc một file của repo theo dòng (from, to; tối đa 400 dòng một lần), có số dòng.",
    parameters: { type: "object", properties: { path: { type: "string" }, from: { type: "number" }, to: { type: "number" } }, required: ["path"] },
  },
  repo_search: {
    description: "Tìm một đoạn chữ (không phân biệt hoa thường) trong mọi file của repo hoặc một thư mục; trả file, dòng, nội dung.",
    parameters: { type: "object", properties: { query: { type: "string" }, path: { type: "string" } }, required: ["query"] },
  },
};
