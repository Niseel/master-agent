/**
 * Models the signed-in Copilot offers, for the model / effort pickers (feedback 2026-12-01). No prompt, no AI Credits:
 * the SDK's `listModels`. Runtime mock: a fixed sample list (no real service).
 */
import type { HubConfig } from "./config.ts";

export interface ModelInfo {
  id: string;
  name: string;
  /** Reasoning efforts the model accepts; [] = no effort choice. */
  efforts: string[];
  defaultEffort: string | null;
}

/** Runtime mock only: what the pickers show without a Copilot connection. */
export const MOCK_MODELS: ModelInfo[] = [
  { id: "mock-fast", name: "Mock nhanh (không effort)", efforts: [], defaultEffort: null },
  { id: "mock-reasoning", name: "Mock suy luận", efforts: ["low", "medium", "high"], defaultEffort: "medium" },
];

type SdkModel = { id: string; name?: string; supportedReasoningEfforts?: string[]; defaultReasoningEffort?: string; capabilities?: { supports?: { reasoningEffort?: boolean } } };

export const toModelInfo = (m: SdkModel): ModelInfo => ({
  id: m.id,
  name: m.name || m.id,
  efforts: m.capabilities?.supports?.reasoningEffort === false ? [] : (m.supportedReasoningEfforts ?? []),
  defaultEffort: m.defaultReasoningEffort ?? null,
});

export async function listModels(cfg: HubConfig): Promise<ModelInfo[]> {
  if (cfg.runtime === "mock") return MOCK_MODELS;
  const { newClient } = await import("./runtime/sdk.ts");
  const client = newClient();
  await client.start();
  try {
    return ((await client.listModels()) as SdkModel[]).map(toModelInfo);
  } finally {
    await client.stop();
  }
}

/** An effort only goes to a model that accepts it (an unknown model keeps the choice; the runtime then decides). */
export const effortFor = (model: ModelInfo | undefined, effort: string | undefined) => (effort && (!model || model.efforts.includes(effort)) ? effort : undefined);
