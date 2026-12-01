/**
 * pnpm demo — the Milestone 1 MVP on synthetic data, for showing it to someone: runtime mock (fixtures/, no real
 * service, no AI Credits), a fresh temporary setup (no agenthub.local.json, reports or logs of yours are read or
 * written), made-up org / project / repos, and one "check việc" already run so the cards are there on first load.
 * Values in .env are ignored: the demo never shows a real name.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = mkdtempSync(path.join(tmpdir(), "agenthub-demo-"));
Object.assign(process.env, {
  AGENTHUB_RUNTIME: "mock",
  AGENTHUB_SCENARIO: "brief-ok",
  AGENTHUB_HUB_FILE: path.join(dir, "agenthub.local.json"),
  AGENTHUB_REPORT_DIR: path.join(dir, "reports"),
  AGENTHUB_LOG_DIR: path.join(dir, "logs"),
  ADO_ORG: "contoso",
  ADO_PROJECT: "Orders",
  GITHUB_REPOS: "contoso/orders",
  AZURE_SUBSCRIPTION: "00000000-0000-0000-0000-000000000001",
  AZURE_LOG_WORKSPACE: "orders-law",
});
// main.ts loads .env without overriding what is set above; keep it from adding anything else.
process.loadEnvFile = () => {};

await import("./dashboard.ts");
const port = process.env.AGENTHUB_PORT ?? "4317";
const run = () =>
  fetch(`http://127.0.0.1:${port}/api/run`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ prompt: "check việc", window: "24h" }) });
// The server may still be binding its port.
const res = await run().catch(() => new Promise((r) => setTimeout(r, 500)).then(run));
console.log(res.ok ? `Demo sẵn sàng: http://127.0.0.1:${port} (dữ liệu tự tạo, thư mục tạm ${dir}). Bấm "Hướng dẫn" để xem tour.` : `Không chạy được check việc: HTTP ${res.status}`);
