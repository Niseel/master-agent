import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { readerAgents } from "@agenthub/core/agents";
import { loadConfig } from "@agenthub/core/config";
import { MockRuntime } from "@agenthub/core/runtime/mock";
import { addToConfig, authState, derive, type AgentInfo, type Timed } from "../src/state.ts";

const root = path.resolve(import.meta.dirname, "../../..");

/** Replay a mock scenario the way the dashboard receives it. */
async function replay(scenario: string) {
  process.env.AGENTHUB_RUNTIME = "mock";
  process.env.AGENTHUB_SCENARIO = scenario;
  const cfg = await loadConfig(root);
  const specs = readerAgents(cfg);
  const agents: AgentInfo[] = specs.map((a) => ({ ...a, servers: Object.keys(a.mcpServers), missingConfig: a.missingConfig ?? null }));
  const rt = new MockRuntime(cfg);
  const events: Timed[] = [];
  let t = 0;
  for await (const event of rt.run({ prompt: "check việc", agents: specs, budget: 150 })) events.push({ at: (t += 10), event });
  return { agents, events };
}

test("dashboard state: brief-ok ends with every agent done or warned, credits summed, write denied", async () => {
  const { agents, events } = await replay("brief-ok");
  const v = derive(agents, events);
  assert.deepEqual(Object.values(v.servers).map((s) => s.active), [0, 0, 0, 0, 0], "no edge left animated");
  assert.equal(v.agents["comms-reader"].status, "done", "a denied call is not an error of the source");
  assert.equal(v.agents["cloud-reader"].status, "warning", "one workspace 403 is a warning");
  assert.equal(v.servers.azure.status, "warning");
  assert.equal(v.servers.ado.status, "done", "a WIQL error the model retried past does not mark the server");
  assert.ok(v.agents["board-reader"].calls.some((c) => c.hint?.includes("@Follows")), "but the call log keeps it with its hint");
  assert.equal(v.usedAiCredits, 36.5, "agents + the Orchestrator's Liên quan step");
  assert.equal(v.orchestratorCredits, 1);
  assert.deepEqual(v.orchestratorMessages, ["Bước nối Liên quan: model đề xuất 4 cặp"]);
  assert.ok(v.agents["code-reader"].calls.some((c) => c.tool === "add_issue_comment" && c.denied), "a write tool is denied, not queued");
  assert.ok(v.agents["comms-reader"].calls.some((c) => c.denied), "denied call kept in the agent's log");
  assert.equal(Object.values(v.agents).reduce((n, a) => n + a.items, 0), 12);
});

test("dashboard state: login and EULA errors need the user; mid-run state shows running and in-flight calls", async () => {
  const { agents, events } = await replay("brief-auth");
  const v = derive(agents, events);
  for (const name of ["comms-reader", "board-reader", "cloud-reader"]) {
    assert.equal(v.agents[name].status, "needs-action", name);
    assert.ok(v.agents[name].hint, `${name} has a hint`);
  }
  assert.equal(v.servers.azure.status, "needs-action");
  assert.match(v.agents["cloud-reader"].hint!, /az account get-access-token/);
  assert.equal(v.agents["code-reader"].status, "done");

  const firstCall = events.findIndex((e) => e.event.type === "tool.started");
  const mid = derive(agents, events.slice(0, firstCall + 1));
  assert.equal(mid.agents["comms-reader"].status, "running");
  assert.equal(mid.edges["comms-reader>workiq"].active, 1, "edge animates while the call is in flight");
});

test("dashboard state: missing config and failed agents", async () => {
  const { agents, events } = await replay("brief-failures");
  const v = derive(agents, events);
  assert.equal(v.agents["comms-reader"].status, "needs-action", "AADSTS65001 needs IT consent");
  assert.equal(v.agents["board-reader"].status, "failed", "timeout");
  const cfgMissing = derive([{ name: "x", displayName: "X", servers: ["azure"], missingConfig: "Chưa cấu hình AZURE_SUBSCRIPTION" }], []);
  assert.equal(cfgMissing.agents.x.status, "needs-action");
  assert.match(cfgMissing.agents.x.hint!, /\.env/);
});

test("sign-in chip: an unknown source turns ok after a successful call on it", () => {
  const infos: AgentInfo[] = [{ name: "comms-reader", displayName: "x", servers: ["workiq"], missingConfig: null }];
  const ev: Timed[] = [
    { at: 1, event: { type: "agent.started", agent: "comms-reader", at: "" } },
    { at: 2, event: { type: "tool.started", agent: "comms-reader", server: "workiq", tool: "search_paths", callId: "c1" } },
  ];
  assert.equal(authState("unknown", derive(infos, ev), "workiq"), "unknown", "not finished yet");
  ev.push({ at: 3, event: { type: "tool.completed", callId: "c1", ok: true } });
  assert.equal(authState("unknown", derive(infos, ev), "workiq"), "ok");
  assert.equal(authState("error", derive(infos, ev), "workiq"), "error", "a checked state is kept");
});

test("windowFromText: the window a command names sets the combobox (Work run 13)", async () => {
  const { windowFromText } = await import("../src/state.ts");
  assert.equal(windowFromText("Check việc 7 ngày qua"), "7d");
  assert.equal(windowFromText("việc tuần này"), "7d");
  assert.equal(windowFromText("check việc 3 ngày"), "3d");
  assert.equal(windowFromText("check việc 24 giờ qua"), "24h");
  assert.equal(windowFromText("có gì từ hôm qua"), "24h");
  assert.equal(windowFromText("check việc hôm nay"), "today");
  assert.equal(windowFromText("check việc"), undefined);
  assert.equal(windowFromText("PR 17 ngày"), undefined, "17 is not 7");
});

test("catalog: a ready-made gate (browser session) is added as a custom gate with its ticked tools", async () => {
  const { defaultHubFile, GATE_TEMPLATES } = await import("@agenthub/core/hub-config");
  const cfg = await loadConfig(root);
  const t = GATE_TEMPLATES.find((x) => x.id === "browser")!;
  const first = addToConfig(defaultHubFile(cfg), { kind: "gate", template: t.id, gate: t.gate }, []);
  assert.deepEqual(first.select, { kind: "server", name: "browser" });
  assert.deepEqual(first.file.servers.browser, t.gate);
  assert.notEqual(first.file.servers.browser, t.gate, "a copy, not the template itself");
  const second = addToConfig(first.file, { kind: "gate", template: t.id, gate: t.gate }, []);
  assert.equal(second.select.name, "browser2");
});
