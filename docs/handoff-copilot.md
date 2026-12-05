# Bàn giao Home → Work (2026-11-30, cho lần chạy Work 15–17; lần 18 Milestone 2 ở §6, 2026-12-04)

> Cho Copilot agent mode ở Work. Đọc kèm: [AGENTS.md](../AGENTS.md), [milestone-1.md](milestone-1.md),
> [issues/2026-11-30-work14-bugs.md](issues/2026-11-30-work14-bugs.md) (lỗi lần 14 và cách Home đã sửa).
> Bàn giao chiều ngược lại (Work → Home): [handoff-claude.md](handoff-claude.md).

## 0. Vai trò

**Work chỉ chạy app và kiểm chứng. Không sửa code.** Claude Code ở Home viết toàn bộ code (AGENTS.md).

- Không sửa: `apps/`, `packages/`, `scripts/`, `fixtures/`, `evals/`, `package.json`, `pnpm-lock.yaml`, `agenthub.config.ts`.
- Chỉ ghi vào: `docs/step0-results.md`, `docs/work-feedback.md`, `docs/handoff-claude.md`, `docs/mcp-tools.md`,
  `docs/issues/`, dòng `[Work]` trong `PLAN.md`, `evals/results/`.
- Mọi bước đi qua UI như người dùng, hoặc qua lệnh `corepack pnpm` ghi dưới đây.
- **Không commit `agenthub.local.json`** (có tên org, project, workspace).

## 1. Home đã sửa gì (mock + test SDK giả, 86 test xanh)

| Lỗi lần 14 | Đã sửa |
|---|---|
| P1-1: item thiếu `source` bị bỏ, hỏi lại theo schema, ra 0 mục | Đọc **từng item**: thiếu `source` thì lấy nguồn của agent; kiểu sai nhỏ được sửa (ref số, priority "2"…). Item còn sai thì chỉ bỏ item đó. **Không lượt nào dùng strict schema nữa.** |
| P1-2: "Đã đọc" lỗi `actionUrl` | Đổi sang Work IQ **`update_entity`** `{ entityUrl: "/me/messages/<id>", jsonBody: { isRead: true } }` (tên tham số đoán theo `create_entity`). Teams không đánh dấu (Graph chỉ đánh dấu cả cuộc chat). Thử lại xoá lỗi cũ; card có nút **Thử lại**. |
| Mail 1 / 2 | Đọc thẳng cả mọi thư mục và Inbox, Thông báo ghi hai con số. |
| Teams 0 / 2 | **Đọc thẳng tin Teams chưa đọc**: `/me/chats` (lúc đọc cuối `viewpoint`) rồi tin của từng cuộc chat. Không đọc được thì model đọc như cũ. |
| Khác | Bỏ "Model trả 0 mục dù …"; lời model ở mục gấp "Lời của model", không ở Thông báo; Liên quan chỉ ghép khi có định danh chung; cloud-reader không dùng `learn`; header "N mục gộp thành M card"; CSS in; eval không lấy org / repo / workspace từ `.env`; mock không còn trả log build cố định. |

Thông báo mới ở tab Chi tiết của Outlook + Teams:
- "Đọc thẳng N mail và M tin Teams chưa đọc (Inbox a, mọi thư mục b) (không qua model); model chỉ chấm điểm";
- "Không đọc thẳng được tin Teams chưa đọc (…): để model đọc" / "Không đọc thẳng được mail chưa đọc: để model đọc";
- "N mục model không chấm (vẫn hiện, không phải việc)"; "Bỏ N mục sai định dạng (trường …)";
- "Câu trả lời chưa có JSON { items }: hỏi lại một lượt".

## 2. Việc ở Work (theo thứ tự)

Mọi lệnh chạy với `$env:AGENTHUB_RUNTIME = "copilot"` trừ khi ghi khác. Không chép dữ liệu thật (tên, nội dung, id) vào repo.

1. **Cài đặt:** `git pull`, `corepack pnpm install`, `corepack pnpm typecheck`, `corepack pnpm test` (86 test). Không có gói
   mới. Test đỏ thì dừng, chép tên test + dòng lỗi.
2. **Work IQ: đánh dấu đã đọc và đường Teams (0 credit, không đánh dấu gì):** `corepack pnpm workiq-schema`. Chép vào
   work-feedback **chỉ cấu trúc**:
   - phần `update_entity` và `do_action` (mô tả + inputSchema, nếu có);
   - kết quả 4 lệnh `get_schema` (`update /me/messages/{id}`, `fetch /me/chats`, `fetch /me/chats/{chat-id}/messages`,
     `action …/markChatReadForUser`): tên tham số, tên trường, lỗi. Có id, tên, nội dung thật thì xoá trước khi chép.
3. **Check việc (trần 150; lần 14: 45.5):** dashboard `corepack pnpm dashboard`, khoảng "24 giờ qua", đủ 5 agent, **Chạy**. Ghi:
   - tổng credit; rê chuột lên thanh credit: credit từng agent và Orchestrator;
   - **Outlook + Teams**, tab Chi tiết: các dòng Thông báo (chép nguyên, đã xoá dữ liệu thật); có dòng "Đọc thẳng … tin
     Teams" không, hay "Không đọc thẳng được tin Teams …" (chép lý do). Ở mục Tool đã gọi: các lời gọi `workiq/fetch`
     ✓ hay ✗ (✗ thì chép dòng lỗi, đã xoá dữ liệu thật);
   - số card mail và card Teams (Cần làm + Mục khác), so với số mail chưa đọc trong 24 giờ ở Outlook và số tin Teams
     chưa đọc. **Chỉ ghi số**. Ghi thêm hai con số "Inbox a, mọi thư mục b";
   - từng agent khác: số **Mục**, credit, các dòng Thông báo; có dòng "Bỏ N mục sai định dạng" hay "hỏi lại một lượt" không;
   - mục gấp "Lời của model" có hiện ở node nào không (chỉ ghi có / không, không chép nội dung);
   - Orchestrator: "Bước nối Liên quan: model đề xuất N cặp"; người dùng chấm số cặp đúng / sai (chỉ số);
   - header khung card: có "N mục gộp thành M card" không (ghi N, M);
   - chạy check việc lần 2 cùng ngày: header ghi "N mới so với lượt HH:MM" (giờ của lượt trước) không, N có đổi theo không;
   - người dùng đánh giá nhanh: số card sai ô Eisenhower hoặc không phải việc (chỉ số và kiểu sai).
4. **Đã đọc (ghi vào Outlook thật: người dùng tự chọn mail):** người dùng mở chi tiết 1 card mail chưa đọc. Ghi:
   - dòng dưới nội dung gốc: "Đã đánh dấu đã đọc trong Outlook" hay "Chưa đánh dấu được…" (chép lỗi, đã xoá dữ liệu thật);
   - trong Outlook, mail đó đã thành đã đọc chưa;
   - nếu lỗi: bấm **Thử lại** một lần, ghi dòng mới; trong `logs/audit-<ngày>.jsonl` dòng `hub` `workiq-update_entity`:
     `decision` và tên các khoá trong `args` (không chép giá trị);
   - mở 1 card Teams: dòng ghi "Teams chưa đánh dấu đã đọc được từng tin…" (đúng, chưa hỗ trợ);
   - chạy lại check việc: card mail vừa mở **còn** hay **mất** (phải còn tới khi bấm Đã xong / Ẩn).
5. **Eval (trần khoảng 150 AI Credits mỗi Task):** `corepack pnpm eval`. Chạy bằng Copilot công ty, không dùng Copilot cá
   nhân ở máy nhà. Ghi:
   - dòng từng agent dưới mỗi Task (`<agent>: N mục, M lời gọi tool` + thông báo), dòng "Bị chặn" nếu có;
   - điểm và `reason` của 4 metric, credit từng Task (lần 14: 0.57 / 0.68 nhận đúng việc, 25.47 / 29.04 credit);
   - commit file `evals/results/<thời gian>.json` (chỉ điểm, dữ liệu tự tạo).
6. **In (tuỳ chọn, 0 credit):** mở báo cáo HTML (nút "Báo cáo HTML ↗"), Ctrl+P xem trước: card có bị cắt giữa trang không.
7. **Ghi và đẩy về:**
   - `docs/work-feedback.md`, mục "2026-xx-xx (lần 15)": kết quả bước 1–6;
   - `docs/issues/`: lỗi mới (nếu có) theo mẫu file lần 14;
   - dòng `[Work] Lần 15` trong `PLAN.md`; `docs/handoff-claude.md` §1–3;
   - `git status` chỉ có file trong `docs/`, `PLAN.md`, `evals/results/`. Commit, push.

## 3. Ràng buộc

- Không có dữ liệu công ty trong repo: không tên org, project, tenant, tài khoản, workspace, email; không nội dung mail,
  chat, work item, log, câu KQL/WIQL thật. **Không chụp màn hình dashboard hay báo cáo vào repo.** Áp dụng cả cho commit message.
- Không sửa code. Không dùng `approveAll`, không đổi `security.ts`, quyền, danh tính.
- Không commit `.env`, `logs/`, `reports/` (cả `brief-*.json`, `cards-state.json`, `read-marks.json`), `agenthub.local.json`,
  `apps/web/dist/`, token.

## 4. Lần 16 (sau lần 15, chạy cùng lượt được): mã ngắn, bỏ trích dẫn, board đọc bằng code

Home đã sửa (mock + test SDK giả, 93 test xanh; không đổi quyền ghi):

- Model thấy mã ngắn (`m1`, `t1`, `w1`) thay cho id dài; code đổi về id thật.
- Mail đọc thẳng xin thêm `uniqueBody` (`$select`); code bỏ phần thư cũ được trích dẫn và chữ ký. Không có `uniqueBody` thì dùng `bodyPreview` như cũ.
- Mỗi mail / tin / work item đưa model có giờ tương đối ("cách 35 phút", "hôm qua 16:10").
- **board-reader đọc board bằng code** trước lượt model: `wit_query` `{action: "wiql", wiql, project}` hai lần (việc giao cho tôi chưa xong;
  `@RecentMentions` trong khoảng) rồi `wit_work_item` `get_batch`. Tham số `wit_query` khớp audit lần 5.
- Tool `eval`, `do`, `confirm`, `api`, `open`, `read`, `tabs` bị khoá theo tên. Catalog có "Trình duyệt đã đăng nhập (MCP)". Cổng tự tạo có ô
  "Tool kiểm sức khoẻ": tab Đăng nhập gọi tool đó (0 credit). Ở Work không cần cắm cổng này.

Sửa thêm theo review lần 16 (work-feedback 2026-12-01; 94 test xanh):

- `get_batch` (đọc board và làm giàu card) luôn truyền `fields` (priority, sprint, mô tả, người đổi, ngày đổi…). Không có `_links` thì
  link card dựng từ org + project + id.
- WIQL thêm `[System.TeamProject] = @project` (khi có project) và `ORDER BY [System.ChangedDate] DESC`. Item tag tên bạn đứng trước khi cắt ở 200;
  bị cắt thì Thông báo ghi "chỉ đọc a/b work item mới nhất".
- **Lọc sprint bằng code:** gọi thẳng `work` `{action: "list_iterations", project}`. Item giao cho bạn ở backlog hoặc sprint sau bị bỏ; item tag tên
  bạn luôn giữ. Không đọc được sprint thì không lọc, Thông báo ghi "không lọc được theo sprint". Tham số và dạng kết quả `list_iterations` là đoán.
- Item trạng thái Done / Closed / Removed / Resolved / Completed bị bỏ trước khi đưa model và trước khi đếm.
- Board (và mail + Teams) đọc thẳng được hết thì không gửi lại task "cách đọc" cho model; model được dặn không gọi tool và để `detail` trống
  (nội dung gốc do code giữ).
- `dequote` nhận "Từ:" / "Đã gửi:", "On …" + "wrote:" ở dòng sau; chữ ký chỉ cắt ở dòng đúng "-- ".
- Khoá mọi tool `browser_*` (MCP kiểu Playwright). Tool kiểm sức khoẻ phải là tool đã tick ở cổng.

**Bằng chứng bắt buộc cho mỗi bước:** chép lệnh đã chạy và output (dòng tổng kết / dòng lỗi, đã xoá dữ liệu thật) vào
`docs/work-feedback.md`. Bước không có lệnh + output thì ghi "chưa chạy", không ghi "OK". Ảnh chụp chỉ để ở máy Work, không
đưa vào repo; trong feedback chỉ ghi ảnh cho thấy gì.

Lệnh (`$env:AGENTHUB_RUNTIME = "copilot"`):

1. Code ở nhánh `milestone-2` (PR #5, chưa merge): `git fetch`, `git checkout milestone-2`, `git pull`. Ghi `git log --oneline -1`
   (phải là commit mới nhất của nhánh). Rồi `corepack pnpm install`, `corepack pnpm typecheck`, `corepack pnpm test` (94 test). Đỏ thì dừng, chép tên test + dòng lỗi.
2. `corepack pnpm dashboard`, khoảng "24 giờ qua", đủ 5 agent, **Chạy**. Ghi vào work-feedback mục "lần 16":
   - **Azure DevOps Board**, tab Chi tiết, Thông báo: chép nguyên dòng "Đọc thẳng N work item bằng WIQL (…)" (có "bỏ K ở backlog hoặc sprint sau",
     "không lọc được theo sprint", "chỉ đọc a/b" không), hay "Không đọc thẳng được board (WIQL): để model đọc". Mục Tool đã gọi: hai `ado/wit_query`,
     một `ado/wit_work_item`, một `ado/work` ✓ hay ✗ (✗ thì chép dòng lỗi, đã xoá dữ liệu thật). Sau các lời gọi đó model có gọi thêm tool nào
     không (tên tool, số lần). Trong `logs/audit-<ngày>.jsonl`, dòng `board-reader` `ado-wit_query`, `ado-wit_work_item`, `ado-work`: tên các khoá
     trong `args` (không chép giá trị);
   - nếu ghi "không lọc được theo sprint": chạy riêng một lần xem cấu trúc kết quả `work` `list_iterations` (chỉ tên trường: có `name`, `path`,
     `attributes.startDate` / `startDate`, `finishDate` không; không chép tên sprint thật);
   - N so với số work item mở giao cho bạn **trong sprint hiện tại + tồn sprint trước** trên board (chỉ số); số card board;
   - card board: có Priority, dòng "Sprint: …", mô tả, link mở được work item không (có / không, số card thiếu);
   - credit board-reader và comms-reader, so với lần 15 (nội dung mail đưa model nay tới 1500 ký tự thay vì ~255);
   - **Outlook + Teams**: card mail có còn phần thư cũ ("From: … Sent: …", "-----Original Message-----") trong nội dung gốc không (có / không, số card);
     trong `logs/audit-<ngày>.jsonl` dòng `workiq-fetch` thành công: có lỗi nào nhắc `uniqueBody` không;
   - Work IQ có trả `uniqueBody` không: mở chi tiết 1 card mail dài, nội dung gốc dài hơn ~255 ký tự là có (ghi có / không, không chép nội dung);
   - số card mail / Teams / board không có ô Eisenhower đúng hoặc ghi "Model không chấm mục này" (chỉ số).
3. Ghi kết quả vào `docs/work-feedback.md` mục "lần 16", dòng `[Work] Lần 16` trong `PLAN.md`; lỗi mới vào `docs/issues/`. Commit, push (chỉ `docs/`, `PLAN.md`).

## 5. Lần 17 (chạy cùng lượt với lần 15–16 được): giao diện theo góp ý 2026-12-01

Home đã làm (mock, 99 test xanh): bố cục mới (cột trái: sơ đồ trên, tab Chi tiết / Cấu hình / Đăng nhập dưới; cột phải:
việc cần làm; đường chia kéo được, nút mũi tên thu gọn một khối), kéo thả node (lưu vào `agenthub.local.json`, nút
"Sắp xếp tự động"), card đang mở nổi lên, lời gọi tool mở được để xem input / output, nút ⧉ sao chép ở nhiều nơi, chọn
model + effort (thanh trên cho cả lượt, form agent cho riêng từng agent).

Cần kiểm với Copilot công ty (0 credit trừ bước 3):
1. `corepack pnpm dashboard`. Mở popup "Agent": ô Model có danh sách model thật không (ghi số model, có model nào có ô
   Effort không, các mức effort). Lỗi thì chép dòng đỏ dưới ô (đã xoá dữ liệu thật).
2. Kéo một node, tải lại trang: node có giữ chỗ không. Bấm "Sắp xếp tự động": về như cũ không.
3. Chọn một model có effort, chọn effort, Chạy check việc. Ghi: Orchestrator → Thông báo có dòng "Model của lượt: …";
   lượt chạy có lỗi về model / `reasoningEffort` không (chép dòng lỗi); credit so với lượt không chọn model.
4. Bấm một agent → Tool đã gọi → mở một lời gọi: có Input và Output thật không. **Không chép nội dung vào repo**, chỉ
   ghi có / không và cỡ (dài / bị cắt).
5. Ghi vào `docs/work-feedback.md` mục "lần 17", dòng `[Work] Lần 17` trong `PLAN.md`.


## 6. Lần 18: Milestone 2 "Chuẩn bị việc" (chạy sau lần 15–17)

Home đã làm (mock, 109 test xanh), scope và trạng thái: [milestone-2.md](milestone-2.md) §8. Quyền ghi mới, chỉ code của hub
dùng, sau khi người dùng bấm Gửi và xác nhận: Work IQ `create_entity` (tin Teams vào chat đã có, trả lời / gửi mail),
ADO `wit_work_item_comment_write` (add), `wit_work_item_write` (create / update, chỉ Task / Bug, chỉ các trường cho phép),
`repo_pull_request_thread_write` (create), `wit_work_item_attachment_upload`, GitHub `add_issue_comment`,
`pull_request_review_write` (chỉ event COMMENT). Agent đọc vẫn không có tool ghi nào.

**Mọi bước Gửi dưới đây do người dùng tự chọn đích an toàn** (chat với chính mình hoặc chat thử, mail gửi cho chính
mình, work item / PR thử). Không gửi tới người khác trong lần kiểm này.

**Bằng chứng bắt buộc cho mỗi bước:** chép lệnh đã chạy và output (dòng tổng kết / dòng lỗi, đã xoá dữ liệu thật) vào
`docs/work-feedback.md`. Bước không có lệnh + output thì ghi "chưa chạy", không ghi "OK". Ảnh chụp chỉ để ở máy Work, không
đưa vào repo; trong feedback chỉ ghi ảnh cho thấy gì.

Lệnh (`$env:AGENTHUB_RUNTIME = "copilot"`):

1. Code ở nhánh `milestone-2` (PR #5, chưa merge): `git fetch`, `git checkout milestone-2`, `git pull`. Ghi `git log --oneline -1`
   (phải là commit mới nhất của nhánh). Rồi `corepack pnpm install`, `corepack pnpm typecheck`, `corepack pnpm test` (109 test). Đỏ thì dừng, chép tên test + dòng lỗi.
2. `corepack pnpm demo` (mock, 0 credit): mở card #1234, khối CHUẨN BỊ VIỆC có Gói chuẩn bị. Chạy tour "Hướng dẫn" tới hết. Ghi: tour
   có bước nào không trỏ đúng chỗ không (số bước, tên bước).
3. `corepack pnpm dashboard`, chạy check việc như lần 15. Node Orchestrator → Cấu hình → Repo code: thêm 1 repo người dùng có
   quyền đọc (không cần lệnh chạy app). **Không commit `agenthub.local.json`.**
4. Mở 1 card work item giao cho bạn → Chuẩn bị việc → "Đánh giá sẵn sàng". Ghi (không chép nội dung thật):
   - trạng thái cuối (Xong / Lỗi + dòng lỗi đã xoá dữ liệu thật), credit của lượt;
   - mục Nhật ký: các dòng (chỉ dạng câu, xoá tên / id thật); dòng "Code: …" ghi clone hay fetch + worktree;
   - mục lời gọi tool của hub: số Xong / Lỗi, tên tool Lỗi và dòng lỗi;
   - hai số Công cụ / Thông tin; số bước, số câu hỏi, số nháp; người dùng chấm: checklist hợp lý không, câu hỏi đúng người không (có / không);
   - trong `logs/audit-<ngày>.jsonl`: dòng `prep-lead` (không được có, lead không gọi tool); dòng của agent đọc có `chuẩn bị việc:` trong `reason`:
     tên tool, `decision` (không chép `args`);
   - đọc code thật qua SDK: audit có dòng `repo-reader` với tool `repo_list` / `repo_read` / `repo_search`, `decision` allow
     (có / không; không có thì chép dòng lỗi SDK trong Nhật ký, nhất là lỗi về tên tool `custom:repo_*`). Mục Phát hiện có ref
     dạng `file:dòng` không, và file đó có thật trong repo không (mở thử 1 ref);
   - thư mục `~/.agenthub/worktrees/` có worktree trong lúc chạy và **không còn** sau khi xong; nhánh / file trong thư mục clone của người dùng không đổi (`git status`).
5. Gửi thử từng loại nháp **tới đích an toàn** (sửa người nhận / số work item / PR trước khi Gửi; ô Người duyệt điền tên):
   Tin Teams, Mail (trả lời và mail mới), Comment work item, Comment PR (ADO và GitHub nếu có), Tạo work item (Task), Sửa trường (Tags).
   Mỗi loại ghi: Đã gửi / Gửi lỗi (chép dòng lỗi, đã xoá dữ liệu thật); trong audit dòng `hub` của tool ghi: tên tool, `decision`,
   **tên các khoá** trong `args`; ở nguồn thật: nội dung có dòng "Nội dung do AI (Agent Hub) soạn, … đã duyệt trước khi gửi." không.
   Tool ghi lỗi vì sai tham số thì chạy `corepack pnpm list-tools` và chép inputSchema của tool đó vào `docs/mcp-tools.md`.
6. "Chuẩn bị chung" → "Nháp standup", "Họp sắp tới", "Cuối sprint": mỗi mục ghi Xong / Lỗi, credit, khối context nào "(lỗi / không có)"
   (tên khối, dòng lỗi đã xoá dữ liệu thật). Họp sắp tới: Work IQ có trả lịch qua `/me/calendarView` không.
7. Figma (tuỳ chọn): app Figma desktop, bật Dev Mode MCP Server. Tab Đăng nhập, cổng Figma → Lấy danh sách tool: chép tên tool vào
   `docs/mcp-tools.md`. Một card có link `figma.com` → "Đọc code + plan.md": khối context "Figma …" có nội dung không (có / không).
8. Trình duyệt test (tuỳ chọn, repo có app chạy được ở máy): thêm lệnh chạy app + URL vào repo ở bước 3. "Chuẩn bị chung" → "Done chưa
   comment báo cáo" → bấm, đọc câu xác nhận, đồng ý. Ghi: app có chạy và tắt sau khi xong không; có ảnh trong Gói chuẩn bị không
   (không chép ảnh vào repo); lỗi của `@playwright/mcp@0.0.86` nếu có. Gửi nháp comment kèm ảnh tới work item thử: ảnh có hiện trong comment không.
9. Ghi vào `docs/work-feedback.md` mục "lần 18", dòng `[Work] Lần 18` trong `PLAN.md`; lỗi mới vào `docs/issues/`. Commit, push
   (chỉ `docs/`, `PLAN.md`).
