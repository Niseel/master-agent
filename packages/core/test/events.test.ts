import assert from "node:assert/strict";
import test from "node:test";
import type { SessionEvent } from "@microsoft/copilot-sdk";
import { mapSdkEvent } from "../src/events.ts";

const ev = (type: string, data: object) => ({ type, data }) as unknown as SessionEvent;

test("tool start/complete map to tool.* with MCP server and tool name", () => {
  assert.deepEqual(
    mapSdkEvent("code-reader", ev("tool.execution_start", { toolCallId: "1", toolName: "github-list_prs", mcpServerName: "github", mcpToolName: "list_prs" })),
    { type: "tool.started", agent: "code-reader", server: "github", tool: "list_prs", callId: "1" },
  );
  assert.deepEqual(mapSdkEvent("a", ev("tool.execution_complete", { toolCallId: "1", success: false })), {
    type: "tool.completed",
    callId: "1",
    ok: false,
  });
});

test("errors, budget and messages", () => {
  assert.deepEqual(mapSdkEvent("a", ev("session.error", { message: "boom", errorType: "x" })), {
    type: "agent.failed",
    agent: "a",
    error: "boom",
  });
  assert.deepEqual(mapSdkEvent("a", ev("session_limits_exhausted.requested", { requestId: "r", usedAiCredits: 2, maxAiCredits: 2 })), {
    type: "usage",
    agent: "a",
    usedAiCredits: 2,
    maxAiCredits: 2,
  });
  assert.equal(mapSdkEvent("a", ev("assistant.message_delta", { deltaContent: "x" })), null);
  // Work run 11: the structured answer showed as raw JSON under "Thông báo".
  assert.equal(mapSdkEvent("a", ev("assistant.message", { content: '{"link":null,"summary":"x"}' })), null);
  assert.deepEqual(mapSdkEvent("a", ev("assistant.message", { content: "{ chưa xong" })), { type: "model.text", agent: "a", text: "{ chưa xong" });
  // Work run 14: the model's words and its ```json block under "Thông báo". Words are kept apart, the block dropped.
  assert.deepEqual(mapSdkEvent("a", ev("assistant.message", { content: 'Here are the items:\n```json\n{"items":[]}\n```' })), { type: "model.text", agent: "a", text: "Here are the items:" });
  assert.equal(mapSdkEvent("a", ev("assistant.message", { content: '```json\n{"items":[]}\n```' })), null);
  assert.equal(mapSdkEvent("a", ev("assistant.message", { content: '[{"ref":"1"}]' })), null);
});

test("tool events carry the call's arguments and its answer, cut at RESULT_MAX", async () => {
  const { mapSdkEvent, clipResult, RESULT_MAX } = await import("../src/events.ts");
  const ev = (type: string, data: object) => ({ type, data, id: "1", timestamp: "", parentId: null }) as never;
  assert.deepEqual(mapSdkEvent("a", ev("tool.execution_start", { toolCallId: "c1", toolName: "ado-wit_query", mcpServerName: "ado", mcpToolName: "wit_query", arguments: { action: "wiql" } })), {
    type: "tool.started", agent: "a", server: "ado", tool: "wit_query", callId: "c1", args: { action: "wiql" },
  });
  assert.deepEqual(mapSdkEvent("a", ev("tool.execution_complete", { toolCallId: "c1", success: true, result: { content: "[1,2]" } })), { type: "tool.completed", callId: "c1", ok: true, result: "[1,2]" });
  const long = clipResult("x".repeat(RESULT_MAX + 5));
  assert.ok(long.startsWith("x".repeat(RESULT_MAX)) && long.endsWith("(cắt, còn 5 ký tự)"));
  assert.equal(clipResult({ a: 1 }), '{\n  "a": 1\n}');
});
