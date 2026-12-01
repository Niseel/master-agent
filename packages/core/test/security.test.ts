import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { adoConfigDirProblem, readerAgents, type AgentSpec } from "../src/agents.ts";
import { loadConfig, normalizeRepo } from "../src/config.ts";
import { byokOptions, mcpAuth, sessionTools, waitForMcp } from "../src/runtime/sdk.ts";
import { audit, decide, decideHubWrite, denyHint, lockedByName, looksLikeWrite, redact } from "../src/security.ts";
import { markReadArgs } from "../src/gate-client.ts";

const root = path.resolve(import.meta.dirname, "../../..");

const reader: AgentSpec = {
  name: "comms-reader",
  displayName: "x",
  description: "",
  todoRule: "",
  role: "",
  prompt: "",
  task: "",
  mcpServers: { workiq: { command: "x" } },
  readTools: "*",
};

test("reader: write tools are always denied", () => {
  for (const t of ["workiq-mail_send", "workiq-sendMessage", "workiq-reply_to_chat", "workiq-delete_mail"]) {
    assert.equal(decide(reader, t).decision, "deny", t);
  }
});

test("reader: read tools of own server are allowed", () => {
  assert.equal(decide(reader, "workiq-mail_list_unread").decision, "allow");
  assert.equal(looksLikeWrite("github-list_workflow_runs"), false);
  // Reads named like writes, checked at Work (run 13): tickable. Not run_secret_scanning (sends content out).
  assert.equal(looksLikeWrite("ado-pipelines_run"), false);
  assert.equal(looksLikeWrite("testplan_test_run"), false);
  assert.equal(looksLikeWrite("github-run_secret_scanning"), true);
  assert.equal(looksLikeWrite("ado-pipelines_run_pipeline"), true, "only the exact names");
});

test("reader: tools of another server are denied", () => {
  assert.equal(decide(reader, "github-list_pull_requests").decision, "deny");
  assert.equal(decide(reader, "github-mcp-server-get_me").decision, "deny");
});

test("reader: explicit allowlist wins over heuristic", () => {
  const a = { ...reader, readTools: ["workiq-mail_list_unread"] };
  assert.equal(decide(a, "workiq-mail_list_unread").decision, "allow");
  assert.equal(decide(a, "workiq-teams_list_unread").decision, "deny");
});

test("copilot allowlists: built-in and write/state tools are denied", async () => {
  const cfg = { ...(await loadConfig(root)), runtime: "copilot" as const, ado: { org: "o", project: "p" } };
  const agent = (n: string) => readerAgents(cfg).find((a) => a.name === n)!;
  const cases: [string, string, "allow" | "deny"][] = [
    ["code-reader", "github-search_pull_requests", "allow"],
    ["code-reader", "github-mcp-server-list_copilot_spaces", "deny"],
    ["code-reader", "github-run_secret_scanning", "deny"],
    ["code-reader", "github-get_copilot_job_status", "deny"],
    ["comms-reader", "workiq-retrieve", "allow"],
    ["comms-reader", "workiq-do_action", "deny"],
    ["comms-reader", "workiq-accept_eula", "deny"],
    ["comms-reader", "workiq-create_entity", "deny"],
    ["board-reader", "ado-wit_query", "allow"],
    ["board-reader", "github-mcp-server-get_me", "deny"],
    ["cloud-reader", "azure-monitor", "allow"],
    ["cloud-reader", "azure-monitor_alert_dismiss", "deny"],
  ];
  for (const [n, t, want] of cases) assert.equal(decide(agent(n), t).decision, want, `${n} ${t}`);
  // azure-monitor sub-commands are only kept read-only by the server flag.
  const azure = agent("cloud-reader").mcpServers.azure as { args: string[]; env?: Record<string, string> };
  assert.ok(azure.args.includes("--read-only"));
  assert.ok(azure.args.some((a) => /^@azure\/mcp@\d+\.\d+\.\d+/.test(a)), "@azure/mcp must be pinned, not @latest");
  // Azure MCP must use the `az login` identity, not whatever DefaultAzureCredential finds first.
  assert.equal(azure.env?.AZURE_TOKEN_CREDENTIALS, "AzureCliCredential");
});

test("mcpAuth only hands out tokens for known origins", async () => {
  const req = { serverName: "x", serverUrl: "https://example.com/mcp" } as Parameters<typeof mcpAuth>[0];
  const r = await mcpAuth(req, { sessionId: "s" });
  assert.deepEqual(r, { kind: "cancelled" });
});

test("no agent can write: read lists hold no write tool; writes and built-in tools are denied", async () => {
  for (const runtime of ["mock", "copilot"] as const) {
    for (const a of readerAgents({ ...(await loadConfig(root)), runtime })) {
      for (const t of a.readTools as string[]) assert.equal(looksLikeWrite(t), false, `${a.name} read list holds a write: ${t}`);
      const own = Object.keys(a.mcpServers)[0];
      for (const t of [`${own}-create_entity`, `${own}-wit_work_item_write`, `${own}-add_issue_comment`, "bash", "shell", "gh", "github-mcp-server-create_issue"]) {
        assert.equal(decide(a, t).decision, "deny", `${a.name} ${t}`);
      }
    }
  }
});

test("redact hides secrets at any depth", () => {
  assert.deepEqual(redact({ a: 1, headers: { Authorization: "Bearer x" }, list: [{ apiKey: "k" }] }), {
    a: 1,
    headers: { Authorization: "***" },
    list: [{ apiKey: "***" }],
  });
});

test("waitForMcp: stops once servers connect, or when time runs out", async () => {
  const fake = (statuses: string[]) => {
    let i = 0;
    const session = {
      rpc: { mcp: { list: async () => ({ servers: [{ name: "ado", status: statuses[Math.min(i++, statuses.length - 1)] }] }) } },
    } as unknown as Parameters<typeof waitForMcp>[0];
    return { session, calls: () => i };
  };
  const ok = fake(["pending", "needs-auth", "connected"]);
  assert.deepEqual(await waitForMcp(ok.session, ["ado"], 1000, 1), []);
  assert.equal(ok.calls(), 3);
  const stuck = fake(["needs-auth"]);
  assert.deepEqual(await waitForMcp(stuck.session, ["ado"], 20, 5), ["ado"]);
  assert.deepEqual(await waitForMcp(fake(["failed"]).session, ["ado"], 1000, 1), []); // failed = settled, not connecting
});

test("adoConfigDirProblem: relative or missing dir is reported", () => {
  assert.equal(adoConfigDirProblem(undefined), undefined);
  assert.match(adoConfigDirProblem(".azure-ado")!, /tuyệt đối/);
  assert.match(adoConfigDirProblem(path.join(root, "no-such-dir"))!, /không tồn tại/);
  assert.equal(adoConfigDirProblem(root), undefined);
});

test("normalizeRepo: URL, .git and slashes become owner/repo", () => {
  for (const s of ["https://github.com/o/r", "https://github.com/o/r.git", "http://www.github.com/o/r/", " o/r ", "o/r.git"]) {
    assert.equal(normalizeRepo(s), "o/r", s);
  }
});

test("azure: comma-separated subscriptions pair with workspaces by index; one subscription applies to all", async () => {
  const saved = { s: process.env.AZURE_SUBSCRIPTION, w: process.env.AZURE_LOG_WORKSPACE };
  try {
    process.env.AZURE_SUBSCRIPTION = " s1 , s2 ,";
    process.env.AZURE_LOG_WORKSPACE = "w1,w2";
    assert.deepEqual((await loadConfig(root)).azure, { subscriptions: ["s1", "s2"], workspaces: ["w1", "w2"] });
  } finally {
    for (const [k, v] of [["AZURE_SUBSCRIPTION", saved.s], ["AZURE_LOG_WORKSPACE", saved.w]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  const base = { ...(await loadConfig(root)), runtime: "copilot" as const };
  const cloud = (subscriptions: string[], workspaces: string[]) =>
    readerAgents({ ...base, azure: { subscriptions, workspaces } }).find((a) => a.name === "cloud-reader")!;
  assert.match(cloud(["s1", "s2"], ["w1", "w2"]).task, /"w1" \(subscription s1\), "w2" \(subscription s2\)\./);
  assert.match(cloud(["s1"], ["w1", "w2"]).task, /"w1" \(subscription s1\), "w2" \(subscription s1\)\./);
  assert.equal(cloud(["s1"], ["w1", "w2"]).missingConfig, undefined);
  assert.match(cloud(["s1", "s2"], ["w1"]).missingConfig!, /^Chưa cấu hình đúng AZURE_SUBSCRIPTION/);
  assert.match(cloud([], ["w1"]).missingConfig!, /^Chưa cấu hình AZURE_SUBSCRIPTION \/ AZURE_LOG_WORKSPACE/);
});

test("audit goes to AGENTHUB_LOG_DIR (temp dir under pnpm test), never logs/", () => {
  const dir = process.env.AGENTHUB_LOG_DIR;
  assert.ok(dir && !path.resolve(dir).startsWith(path.join(root, "logs")), "scripts/test-setup.ts sets a temp dir");
  audit(root, { agent: "test", tool: "x-y", args: { token: "s" }, decision: "deny" });
  const file = path.join(dir, `audit-${new Date().toISOString().slice(0, 10)}.jsonl`);
  assert.match(readFileSync(file, "utf8"), /"token":"\*\*\*"/);
});

test("sessionTools: the model sees only allowlisted MCP tools, never the built-in github-mcp-server-*", async () => {
  assert.deepEqual(sessionTools({ readTools: "*" }), ["mcp:*"]);
  for (const a of readerAgents(await loadConfig())) {
    assert.ok(Array.isArray(a.readTools), `${a.name} must keep an explicit allowlist`);
    const tools = sessionTools(a);
    assert.deepEqual(tools, (a.readTools as string[]).map((t) => `mcp:${t}`));
    assert.ok(!tools.some((t) => t === "mcp:*" || t.startsWith("mcp:github-mcp-server")), a.name);
    // ToolSet.addMcp() accepts only these characters.
    for (const t of tools) assert.match(t, /^mcp:[a-zA-Z0-9_-]+$/);
  }
});

test("byokOptions: Anthropic key routes every model call to one default provider, CAPI off; otherwise nothing", async () => {
  const cfg = await loadConfig();
  assert.deepEqual(byokOptions({ ...cfg, runtime: "copilot", byok: { baseUrl: "u", apiKey: "k" } }), {});
  assert.deepEqual(byokOptions({ ...cfg, runtime: "byok", byok: { baseUrl: "u", apiKey: "" } }), {});
  assert.deepEqual(byokOptions({ ...cfg, runtime: "byok", byok: { baseUrl: "u", apiKey: "k" } }), {
    inference: { providers: [{ name: "anthropic", type: "anthropic", baseUrl: "u", apiKey: "k" }], defaultProvider: "anthropic" },
    github: { capi: { enabled: false } },
  });
});

test("code-reader task names workflow runs via actions_list, a tool it may call", async () => {
  const a = readerAgents(await loadConfig(root)).find((x) => x.name === "code-reader")!;
  assert.match(a.task, /`actions_list` với `method: "list_workflow_runs"`/);
  assert.ok((a.readTools as string[]).includes("github-actions_list"));
  assert.ok(!(a.readTools as string[]).includes("github-list_workflow_runs"));
});

test("denyHint: a denied agent learns its allowed tools; '*' gets nothing extra", async () => {
  const code = readerAgents(await loadConfig(root)).find((x) => x.name === "code-reader")!;
  assert.match(denyHint(code), /^ Chỉ dùng các tool: github-get_me, .*github-actions_list/);
  assert.equal(denyHint(reader), "", "readTools '*' has no list");
  // The audit/report reason stays short; only the model gets the list.
  assert.ok(!decide(code, "github-list").reason.includes("Chỉ dùng"));
});

test("hub write: only 'mark one mail read' through update_entity, never anything else, never a model's tool", () => {
  const ok = markReadArgs({ source: "outlook", ref: "AAMkAGI2=" })!;
  assert.deepEqual(ok, { entityUrl: "/me/messages/AAMkAGI2=", jsonBody: { isRead: true } });
  assert.equal(decideHubWrite("update_entity", ok).decision, "allow");
  assert.equal(decideHubWrite("update_entity", { ...ok, jsonBody: '{"isRead":true}' }).decision, "allow", "jsonBody as JSON text");
  assert.equal(markReadArgs({ source: "teams", ref: "t1" }), null, "Teams marks a whole chat: not done");
  assert.equal(markReadArgs({ source: "ado", ref: "1" }), null);
  assert.equal(markReadArgs({ source: "outlook", ref: "../../me/sendMail" }), null, "an id from the model is never a path");
  for (const bad of [
    { ...ok, jsonBody: { isRead: false } },
    { ...ok, jsonBody: { isRead: true, flag: "x" } },
    { ...ok, jsonBody: '{"isRead":true,"categories":["x"]}' },
    { ...ok, jsonBody: "not json" },
    { ...ok, to: "x@example.com" },
    { ...ok, entityUrl: "/me/sendMail" },
    { ...ok, entityUrl: "/me/messages/a/forward" },
    { ...ok, entityUrl: "/me/chats/messages/t1" },
  ]) {
    assert.equal(decideHubWrite("update_entity", bad).decision, "deny", JSON.stringify(bad));
  }
  assert.equal(decideHubWrite("do_action", ok).decision, "deny", "do_action is no longer used");
  assert.equal(decideHubWrite("fetch", ok).decision, "deny");
  assert.ok(looksLikeWrite("workiq-update_entity"), "a reader never gets update_entity");
  assert.ok(looksLikeWrite("workiq-do_action"), "do_action runs any action: a reader never gets it");
  assert.ok(!looksLikeWrite("github-actions_list"));
});

test("browser-session MCP: tools that act as the user are locked by exact name, never tickable or allowed", async () => {
  const { gateTools, GATE_TEMPLATES } = await import("../src/hub-config.ts");
  for (const t of ["eval", "do", "confirm", "api", "open", "read", "tabs"]) {
    assert.ok(lockedByName(t) && looksLikeWrite(t), t);
    assert.ok(looksLikeWrite(`browser-${t}`), `browser-${t}`);
    assert.equal(decide({ ...reader, mcpServers: { browser: { command: "x" } } }, `browser-${t}`).decision, "deny", t);
  }
  // Only the whole name after the server prefix: existing reads stay reads.
  for (const t of ["pull_request_read", "github-pull_request_read", "issue_read", "github-issue_read", "mail_read", "browser-mail_read", "chats", "chat", "status", "mail", "do_nothing_read", "workiq-retrieve", "github-mcp-server-get_me"]) {
    assert.equal(lockedByName(t), false, t);
  }
  assert.ok(looksLikeWrite("browser-mail_send") && looksLikeWrite("chat_send"), "sends stay writes");
  // Playwright-style browser MCPs (review of run 16): every browser_* tool, server-relative or prefixed.
  for (const t of ["browser_click", "browser_type", "browser_navigate", "browser_evaluate", "browser_fill_form", "browser_press_key", "browser_snapshot", "pw-browser_click"]) {
    assert.ok(lockedByName(t), t);
  }
  assert.equal(lockedByName("wit_get_work_item_type"), false);
  const browser = GATE_TEMPLATES.find((t) => t.id === "browser")!.gate;
  assert.deepEqual(gateTools(browser), ["mail", "mail_read", "chats", "chat", "status"]);
  assert.deepEqual(gateTools({ ...browser, tools: [...browser.tools!, "eval", "open", "read", "tabs", "api", "do", "confirm", "chat_send"] }), ["mail", "mail_read", "chats", "chat", "status"], "a hand-edited file cannot tick them");
  assert.equal(browser.healthTool, "status");
});
