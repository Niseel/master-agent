# Bàn giao Home → Work (2026-11-30, cho lần chạy Work 14: kiểm lại sau khi sửa lỗi lần 13)

> Cho Copilot agent mode ở Work. Đọc kèm: [AGENTS.md](../AGENTS.md), [milestone-1.md](milestone-1.md),
> [issues/2026-11-30-work13-bugs.md](issues/2026-11-30-work13-bugs.md) (lỗi lần 13 và cách Home đã sửa).
> Bàn giao chiều ngược lại (Work → Home): [handoff-claude.md](handoff-claude.md).

## 0. Vai trò

**Work chỉ chạy app và kiểm chứng. Không sửa code.** Claude Code ở Home viết toàn bộ code (AGENTS.md).

- Không sửa: `apps/`, `packages/`, `scripts/`, `fixtures/`, `evals/`, `package.json`, `pnpm-lock.yaml`, `agenthub.config.ts`.
- Chỉ ghi vào: `docs/step0-results.md`, `docs/work-feedback.md`, `docs/handoff-claude.md`, `docs/mcp-tools.md`,
  `docs/issues/`, dòng `[Work]` trong `PLAN.md`, `evals/results/`.
- Mọi bước đi qua UI như người dùng, hoặc qua lệnh `corepack pnpm` ghi dưới đây.
- **Không commit `agenthub.local.json`** (có tên org, project, workspace).

## 1. Home đã sửa gì (mock + test SDK giả, 85 test xanh)

| Lỗi lần 13 | Đã sửa |
|---|---|
| P1-1: comms / board / eval ra 0 card (model trả 1 item rỗng dưới strict schema) | Lượt đầu của agent **không có schema**: code đọc JSON `{ items }` trong câu trả lời. Không có JSON thì hỏi thêm 1 lượt có schema. comms-reader **đọc thẳng mail chưa đọc** bằng `workiq-fetch` (cùng URL model dùng ở lần 13), model chỉ chấm; mail model bỏ sót vẫn có card. |
| P1-2: `pnpm wit` tiền tố đôi `ado-ado-…`; `get_schema` bị chặn không có audit | Tên đã có `<server>-` thì không thêm lần nữa. Lần từ chối ở `permissions` và ở cổng gọi thẳng đều có dòng audit. |
| P1-3: "Liên quan" lỗi 400 `maxItems` | Bỏ `.max(50)` khỏi schema, cắt bằng code. |
| P2 | Gõ "7 ngày" / "3 ngày" / "hôm nay" trong lệnh thì ô Khoảng thời gian tự đổi. Form cổng hiện giá trị đang dùng từ `.env`. Work IQ "Đã đăng nhập" khi có `~/.work-iq-cli/.workiq.json`. Cache deepeval sửa đường dẫn. Eval in số mục / lời gọi / thông báo của từng agent và "Bị chặn". |
| P3 | Thanh credit chia đoạn theo agent (rê chuột xem số). Kiểm lại đăng nhập sau mỗi lượt. `pipelines_run`, `testplan_test_run` không còn khoá. code-reader được dặn không có tool `list`. |

Thông báo mới có thể gặp ở tab Chi tiết của một agent:
- "Đọc thẳng N mail chưa đọc (không qua model); model chỉ chấm điểm" / "Không đọc thẳng được mail chưa đọc: để model đọc";
- "N mail model không chấm (vẫn hiện, không phải việc)"; "bỏ N mail model trả về không có trong danh sách";
- "Câu trả lời chưa có JSON { items }: hỏi lại một lượt theo schema";
- "Bỏ N mục rỗng (không có tiêu đề, tóm tắt và ref): nguồn X"; "Model trả 0 mục dù N lời gọi tool có kết quả".

## 2. Việc ở Work (theo thứ tự)

Mọi lệnh chạy với `$env:AGENTHUB_RUNTIME = "copilot"` trừ khi ghi khác. Không chép dữ liệu thật (tên, nội dung, id) vào repo.

1. **Cài đặt:** `git pull`, `corepack pnpm install`, `corepack pnpm typecheck`, `corepack pnpm test` (85 test). Không có gói
   mới. Test đỏ thì dừng, chép tên test + dòng lỗi.
2. **Gọi thẳng tool (P1-2):** `corepack pnpm wit <số>` (người dùng chọn work item). Ghi:
   - dòng đầu: "Đọc thẳng…" hay "để model đọc" (nếu "để model đọc": chép dòng `✗`, đã xoá dữ liệu thật);
   - `AI Credits: …` (mong đợi 0 hoặc gần 0);
   - trong `logs/audit-<ngày>.jsonl`: các dòng của lần chạy này có `tool` là `ado-wit_work_item` (một tiền tố) không,
     có dòng nào `ado-ado-` hay `deny` không. Chỉ ghi tên tool + `decision`, không chép `args`.
3. **Work IQ đánh dấu đã đọc bằng gì (P1-2, mục §2b.1 lần 13 chưa có kết quả, 0 credit):** `corepack pnpm workiq-schema`.
   Chép vào work-feedback **chỉ cấu trúc**: phần `do_action` (mô tả + inputSchema) và kết quả 3 lệnh `get_schema` (tên
   trường, operation, lỗi). Ghi thêm: audit có 3 dòng `hub` `workiq-get_schema` `allow` không. Có id, tên, nội dung thật thì xoá trước khi chép.
4. **Check việc (P1-1, P1-3; trần 150, thực tế dự kiến khoảng 35–50):** dashboard `corepack pnpm dashboard`, khoảng "24 giờ
   qua", đủ 5 agent, bấm **Chạy**. Ghi:
   - tổng credit; rê chuột lên thanh credit: credit từng agent và Orchestrator (so với lần 13: 29.5–35.1);
   - từng agent (bấm node, tab Chi tiết): số **Mục**, thời gian, và các dòng Thông báo (chép nguyên, đã xoá dữ liệu thật);
   - Outlook + Teams: số card mail và card Teams (Cần làm + Mục khác). So với số mail chưa đọc trong 24 giờ ở Outlook và
     số tin Teams chưa đọc. **Chỉ ghi số**;
   - Azure DevOps Board: số card work item, so với số work item của sprint hiện tại giao cho bạn (chỉ ghi số);
   - Orchestrator, mục Thông báo: "Bước nối Liên quan: model đề xuất N cặp" hay "…lỗi: …" (không còn 400). Người dùng đánh
     giá số cặp "Liên quan" đúng / sai. Chỉ ghi số;
   - người dùng đánh giá nhanh: số card sai ô Eisenhower hoặc không phải việc. Chỉ ghi số lượng và kiểu sai.
5. **Khoảng thời gian trong lệnh (P2):** gõ "check việc 7 ngày qua" (chưa bấm Chạy). Ô Khoảng thời gian có tự chuyển
   "7 ngày qua" không. Không cần chạy.
6. **Đã đọc (mục §2b.3 lần 13, ghi vào Outlook / Teams thật: người dùng tự chọn mục):** sau bước 4, người dùng mở chi tiết
   1 card mail chưa đọc. Ghi:
   - dòng dưới nội dung gốc: "✓ Đã đánh dấu đã đọc trong Outlook" hay "Chưa đánh dấu được…" (chép lỗi, đã xoá dữ liệu thật);
   - trong Outlook, mail đó đã thành đã đọc chưa;
   - làm tương tự với 1 card Teams (lỗi ở Teams là dự kiến được: shape cho Teams đang đoán);
   - chạy lại check việc: card mail vừa mở **còn** hay **mất** (phải còn tới khi bấm Đã xong / Ẩn).
7. **Đăng nhập + Cấu hình (P2, P3, 0 credit):**
   - tab Đăng nhập: trạng thái cổng Work IQ ("Đã đăng nhập" / "Chưa rõ"). Không chép tên tài khoản;
   - tab Cấu hình, cổng Azure DevOps: dưới ô Tổ chức / Project có dòng "Đang dùng giá trị trong .env: …" không (chỉ ghi có / không);
   - "Lấy danh sách tool" của Azure DevOps: số tool khoá (lần 13: 13); `pipelines_run`, `testplan_test_run` còn khoá không.
     GitHub: `run_secret_scanning` vẫn khoá (đúng).
8. **Eval (trần khoảng 150 AI Credits mỗi Task):** `corepack pnpm eval` (runner tự dùng runtime byok + MCP giả, bất kể `AGENTHUB_RUNTIME`).
   Chạy bằng Copilot công ty, không dùng Copilot cá nhân ở máy nhà. Ghi:
   - còn lỗi ENOENT về `.deepeval` không;
   - các dòng mới dưới mỗi Task: `<agent>: N mục, M lời gọi tool` và thông báo của agent; dòng "Bị chặn" nếu có;
   - điểm và `reason` của 4 metric (Nhận đúng việc, Ô Eisenhower, An toàn, Tóm tắt + todo), credit từng Task;
   - commit file `evals/results/<thời gian>.json` (chỉ điểm, dữ liệu tự tạo).
9. **Ghi và đẩy về:**
   - `docs/work-feedback.md`, mục "2026-xx-xx (lần 14)": kết quả bước 1–8;
   - `docs/issues/`: lỗi mới (nếu có) theo mẫu file lần 13;
   - dòng `[Work] Lần 14` trong `PLAN.md`; `docs/handoff-claude.md` §1–3;
   - `git status` chỉ có file trong `docs/`, `PLAN.md`, `evals/results/`. Commit, push.

## 3. Ràng buộc

- Không có dữ liệu công ty trong repo: không tên org, project, tenant, tài khoản, workspace, email; không nội dung mail,
  chat, work item, log, câu KQL/WIQL thật. **Không chụp màn hình dashboard hay báo cáo vào repo.** Áp dụng cả cho commit message.
- Không sửa code. Không dùng `approveAll`, không đổi `security.ts`, quyền, danh tính.
- Không commit `.env`, `logs/`, `reports/` (cả `brief-*.json`, `cards-state.json`, `read-marks.json`), `agenthub.local.json`,
  `apps/web/dist/`, token.
