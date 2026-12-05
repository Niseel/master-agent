# Milestone 2: Chuẩn bị việc

> Nguồn: buổi hỏi đáp giữa Thành và Claude ngày 2026-12-03 / 04. Lộ trình và checklist: PLAN.md §6 "Milestone 2".
> Mục "Chờ Thành chốt" ở cuối là mặc định đã ghi sẵn; Thành đổi thì sửa ở đây trước rồi mới sửa code.

## 1. Mục tiêu

M1 đọc các nguồn và ra card **việc cần làm**. M2 đi tiếp một bước: từ một card, Agent Hub **tìm context bằng chính
các cổng đang có** để đưa việc tới trạng thái "sẵn sàng làm":
- biết còn thiếu thông tin gì và phải hỏi ai;
- đọc code của repo liên quan và viết plan Markdown;
- tái hiện bug trên webapp, gom bằng chứng;
- đo **% công cụ** và **% thông tin** của việc;
- **soạn nháp** mọi lệnh ghi (tin nhắn, mail, comment, work item) để người dùng duyệt và gửi.

Kết quả của một lượt là một **Gói chuẩn bị** gắn vào card.

## 2. Quyết định đã chốt (Thành, 2026-12-03)

| Chủ đề | Chốt |
|---|---|
| Quyền ghi | Agent chỉ đọc và soạn nháp. Người dùng sửa / duyệt trên dashboard, rồi **code của hub** gửi đúng nội dung đã duyệt qua gate riêng, có audit. Agent không bao giờ cầm tool ghi. |
| Lệnh ghi được mở | Gửi tin Teams / gửi hoặc trả lời mail; comment work item ADO (kèm ảnh); comment / review PR (chỉ COMMENT, không approve / merge); tạo / sửa trường work item. |
| Tin gửi người | Luôn chọn được **Teams hoặc Mail**. Nội dung luôn ghi rõ là AI soạn và người dùng đã duyệt (code tự thêm, không xoá được). |
| Cách chạy | Nút **Chuẩn bị việc** trên từng card. Hub gợi ý playbook theo loại card, người dùng đổi được. Việc không gắn card (standup, cuối sprint, họp, việc Done chưa báo cáo) chạy từ menu **Chuẩn bị chung**. |
| % sẵn sàng | Hai số riêng, **code đếm** từ checklist: % công cụ (bước agent có tool / quyền làm) và % thông tin (bước đã đủ thông tin, không chờ ai). Model không tự đoán số. |
| Đọc code | Repo có thư mục clone trên máy thì `git fetch` rồi đọc từ một **worktree riêng** (không đụng nhánh, file đang sửa của người dùng). Không có thì clone vào thư mục của Agent Hub bằng quyền GitHub (`gh`) / Azure DevOps (`az`) đang đăng nhập. |
| Phạm vi | 20 playbook (§4), chia 4 đợt. Thêm cổng **Figma** vào bộ mặc định (2026-12-04). |
| Cải thiện M1 | Chi tiết card có khối **Cần làm** + nhãn mục để đọc lướt; tab **Lưu trữ** giữ bản chụp card Đã xong / Ẩn. |

## 3. Cách một lượt chuẩn bị việc chạy

Giữ nguyên nguyên tắc cách ly của M1: mỗi agent chỉ thấy tool của cổng nó được nối; nội dung nguồn là dữ liệu.

1. **Code gom context (0 credit).** Đọc thẳng qua cổng, không qua model: item của card và các mục Liên quan, work item
   đủ trường + comment, PR + thread, build log, tin nhắn mới trong chat đã gửi, lịch họp. Mỗi lời gọi qua gate + audit.
2. **Lead** (1 phiên model, không tool): đọc context, viết câu hỏi cho từng nguồn. Lead là lớp chắn: agent nguồn chỉ
   thấy câu hỏi của lead, không thấy nguyên văn mail / tin nhắn.
3. **Agent nguồn** (agent đọc sẵn có, chỉ tool của cổng mình) trả lời câu hỏi. **Agent đọc code** chỉ có 3 tool của
   Agent Hub: `repo_list`, `repo_read`, `repo_search`, giới hạn trong worktree, không shell, không ghi.
4. **Lead tổng hợp** (cùng phiên) ra Gói chuẩn bị: tóm tắt, phát hiện có ref, câu hỏi mở (hỏi ai), checklist
   (mỗi bước: info ok / thiếu, tool ok / thiếu, chờ ai), `plan.md`, các nháp.
5. **Code** tính 2 số %, kiểm nháp (người nhận, đích phải có trong context hoặc do người dùng gõ), lưu
   `reports/prep/<card>/` (`pack.json`, `plan.md`, ảnh bằng chứng). Không commit.

**Hộp thư đi:** nháp → người dùng sửa → **Gửi**. Mỗi loại nháp map tới đúng 1 tool ghi + dạng tham số
(`outbox.ts`). Gate của hub chỉ cho đúng lời gọi đó (so khớp toàn bộ tham số đã duyệt). Cổng ghi là bản không có header
chỉ-đọc của cùng server, chỉ hub dùng. Tin có câu hỏi được theo dõi: lượt check việc sau đọc thẳng chat / mail đó, thấy
trả lời thì card hiện **Có trả lời** và nút chạy lại Gói chuẩn bị.

## 4. 20 playbook

| Đợt | Playbook | Khi nào gợi ý | Ghi |
|---|---|---|---|
| 2.1 | Đánh giá sẵn sàng | work item giao cho tôi | nháp hỏi contact point |
| 2.1 | Đọc code + plan.md | work item / PR có repo | – |
| 2.1 | Work item thiếu thông tin | AC trống, chưa estimate | nháp AC / estimate, hỏi PO |
| 2.1 | Có người hỏi tôi | mail / Teams có câu hỏi | nháp trả lời có dẫn nguồn |
| 2.2 | Được nhờ việc, chưa có work item | mail / Teams nhờ làm | nháp tạo work item + trả lời "đã nhận" |
| 2.2 | Theo dõi trả lời | câu hỏi đã gửi có trả lời | cập nhật gói |
| 2.2 | PR chờ tôi review | PR cần tôi duyệt | nháp comment review |
| 2.2 | PR của tôi có comment | PR của tôi có thread mới | plan sửa + nháp trả lời |
| 2.2 | PR của tôi kẹt | approve chưa merge, conflict, CI đỏ, chờ lâu | nháp nhắc reviewer |
| 2.2 | Nháp standup | Chuẩn bị chung | nháp tin Teams / mail |
| 2.2 | Họp sắp tới | Chuẩn bị chung (lịch 24h tới) | – |
| 2.2 | Việc bị chặn / tồn lâu | work item Blocked / lâu không đổi | nháp nhắc người phụ trách |
| 2.2 | Cuối sprint | Chuẩn bị chung | nháp cập nhật remaining, báo PO |
| 2.3 | Pipeline / build fail | build / workflow run fail | plan sửa, nháp báo |
| 2.3 | Sự cố Azure Monitor | lỗi Azure | phân tích sự cố, nháp bug / tin on-call |
| 2.3 | Cảnh báo bảo mật / dependency | alert GitHub | plan nâng version |
| 2.3 | Done mà chưa lên môi trường | work item Done, release chưa chạy | nháp hỏi người deploy |
| 2.3 | Test run fail | test case fail | nối sang Bug |
| 2.4 | Bug: chạy webapp, reproduce | work item Bug | ảnh bằng chứng, plan sửa |
| 2.4 | Done chưa comment báo cáo | Chuẩn bị chung | nháp comment kèm ảnh |

Playbook là dữ liệu (`packages/core/src/playbooks.ts`): tên, khi nào gợi ý, quy tắc bằng lời, checklist mẫu, nguồn cần
hỏi, loại nháp được phép, trần credit. Không có class riêng cho từng playbook.

## 5. Cổng mới

- **Figma** (mặc định): server Dev Mode MCP của app Figma desktop (`http://127.0.0.1:3845/mcp`, app đã đăng nhập).
  Agent **Figma (thiết kế)** không chạy trong check việc, chỉ dùng trong chuẩn bị việc khi context có link `figma.com`.
- **Trình duyệt kiểm thử** (đợt 2.4): Playwright MCP chạy headless, chỉ mở được origin của repo (`url`). Lệnh chạy app
  (`start`) chỉ chạy sau khi người dùng bấm xác nhận, đúng lệnh trong cấu hình, trong worktree. Đây là tái hiện bug và
  chụp bằng chứng, không phải nghiệm thu theo AC (đã bỏ ở M1).
- **Repo** (`repos` trong `agenthub.local.json`): `owner/repo` hoặc `org/project/repo`, thư mục clone (tuỳ chọn), nhánh
  mặc định, lệnh chạy app và URL (tuỳ chọn).

## 6. Cải thiện M1

- **Đọc lướt chi tiết card:** khối CẦN LÀM nền nhạt ở đầu (việc cần làm đậm, lý do, chip Hạn và Chờ ai); nhãn mục nhỏ
  in hoa (NGUỒN, NỘI DUNG GỐC, TODO, LIÊN QUAN); số work item / PR, hạn và tên người trong nội dung gốc được tô nhẹ
  (code tách, không qua model).
- **Tab Lưu trữ:** bấm Đã xong / Ẩn thì hub lưu bản chụp card (tiêu đề, tóm tắt, nội dung, nguồn, link, todo) vào
  `cards-state.json`. Tab Lưu trữ tìm kiếm, lọc theo nguồn / Đã xong-Ẩn, Mở lại, Xoá bản ghi. Giữ vô hạn.

## 7. Chờ Thành chốt (mặc định đang dùng)

- Câu ghi AI: "— Nội dung do AI (Agent Hub) soạn, <tên> đã duyệt trước khi gửi." (`<tên>` = ô "Người duyệt" ở khung Nháp chờ duyệt, lưu vào cấu hình `me.name`).
- Trần credit một lượt chuẩn bị: 120 (lead + tối đa 3 agent nguồn, mỗi phiên tối thiểu 30; thực tế ~8 credit / phiên).
- Loại work item được tạo: Task, Bug. Trường được sửa: State, Remaining Work, Story Points, Acceptance Criteria, Description, Tags.
- Teams chỉ gửi vào cuộc chat đã có trong context (tạo chat mới cần thêm quyền); không có chat thì chọn Mail.
- [Work] cần kiểm: tham số thật của tool ghi (`create_entity` cho Teams / mail, `wit_work_item_comment_write`,
  `repo_pull_request_thread_write`, `add_issue_comment`, `pull_request_review_write`, `wit_work_item_write`,
  `wit_work_item_attachment_upload`), lịch qua Work IQ, alert GitHub, release pipeline, tool Figma.

## 8. Trạng thái (2026-12-04, Home, mock)

Đã làm, chạy end-to-end với `mock` (`pnpm demo` có sẵn một Gói chuẩn bị cho card #1234), 109 test xanh:

- Đợt 0: khối Cần làm + nhãn mục + tô màu; tab Lưu trữ (bản chụp, tìm, lọc, Mở lại, Xoá bản ghi); cổng + agent Figma.
- Engine (`packages/core/src/prep.ts`): context đọc bằng code qua gate (0 credit, audit `hub`), lead không tool
  (`runtime/prep-sdk.ts`), agent đọc trả lời câu hỏi của lead, agent đọc code chỉ có `repo_list` / `repo_read` /
  `repo_search` của Agent Hub trên worktree (`repos.ts`), Gói chuẩn bị + 2 số % do code đếm, lưu
  `reports/prep/<key>/prep.json` + `plan.md`. Mock: `runtime/prep-mock.ts`.
- 20 playbook (`playbooks.ts`) chạy được trên mock; gợi ý playbook theo card bằng code.
- Hộp thư đi (`outbox.ts`): nháp → sửa → Gửi (xác nhận) → hub gọi đúng 1 tool ghi (+ upload ảnh), gate chỉ cho phép
  đúng lời gọi đó (so sánh tham số), audit `hub`, câu ghi AI thêm lúc gửi. Người nhận / work item / PR phải có trong
  context hoặc do người dùng gõ. Agent đọc vẫn không có tool ghi nào.
- Đợt 2.4 (`browser.ts`): "Bug" và "Done chưa comment báo cáo" hỏi trước rồi mới chạy lệnh `start` của repo, mở `url`
  bằng Playwright MCP (`@playwright/mcp@0.0.86`, headless, isolated) qua gate chỉ 4 tool đọc và chỉ origin của `url`,
  chụp ảnh, gắn ảnh vào nháp comment work item. Dừng app khi xong.
- UI: khối Chuẩn bị việc trong card, "Chuẩn bị chung", form Repo code ở node Orchestrator, tour 19 bước.

Cắt góc có chủ ý (thêm khi cần):

- Trình duyệt test chỉ mở một trang và chụp, chưa click theo bước tái hiện (thêm bước kịch bản khi playbook Bug cần).
- Chưa tự gắn nhãn "Có trả lời" lên card sau check việc: chạy playbook "Theo dõi trả lời" bằng tay.
- Ảnh vào comment bằng link của file đã upload, chưa gọi `wit_work_item_attachment_link`.
- Figma chỉ server của app desktop (không OAuth của server remote).
- Một lượt chuẩn bị việc tại một thời điểm.
