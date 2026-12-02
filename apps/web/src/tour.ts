/**
 * Guided tour of the dashboard (driver.js). A step that explains a tab switches to it (and may select the Orchestrator
 * node) before it is shown. Keep the texts in line with docs/milestone-1.md when the UI or the rules change.
 */
import { driver, type DriveStep } from "driver.js";
import { flushSync } from "react-dom";

export type TourTab = "detail" | "config" | "auth";
/** Node to select before the step: the Orchestrator, or the first agent. */
export type TourSelect = "orchestrator" | "agent";
type Step = { el: string; tab?: TourTab; select?: TourSelect; title: string; text: string };

export const TOUR: Step[] = [
  {
    el: "command",
    title: "Check việc",
    text: "Gõ lệnh rồi bấm Chạy (Ctrl+Enter). \"check việc\" chạy các agent chỉ-đọc song song và ra danh sách việc cần làm của bạn (người đang đăng nhập).",
  },
  {
    el: "window",
    title: "Khoảng thời gian",
    text: "Mail, Teams, PR, build và log: chỉ lấy mục trong khoảng này. Gõ \"7 ngày\", \"3 ngày\", \"hôm nay\" trong lệnh thì ô này tự đổi theo. Work item giao cho bạn ở sprint hiện tại và việc tồn từ sprint trước luôn được lấy đủ.",
  },
  { el: "agents", title: "Agent, trần credit, model", text: "Bỏ chọn agent không cần chạy lần này. Trần credit là mức tối đa, không phải số tiêu; mỗi agent cần tối thiểu 30. Chọn model và effort cho cả lượt (effort chỉ hiện với model hỗ trợ); agent có model riêng ở tab Cấu hình giữ model đó." },
  { el: "runtime", title: "Runtime", text: "mock: phát lại kịch bản trong fixtures/, không tốn credit. copilot: chạy thật qua Copilot SDK." },
  { el: "credits", title: "AI Credits", text: "Credit đã dùng trong lượt so với trần, mỗi đoạn của thanh là một agent (rê chuột để xem số). Hết trần thì agent dừng, không tự tăng." },
  { el: "auth", title: "Đăng nhập cổng", text: "Mỗi chip là một cổng MCP. Xanh: đã đăng nhập hoặc đã gọi tool thành công. Bấm để mở tab Đăng nhập." },
  {
    el: "graph",
    title: "Sơ đồ",
    text: "Orchestrator (nhãn Hub), các Agent và cổng MCP, mỗi node có nhãn và mô tả. Màu cho biết trạng thái; dây nhấp nháy khi đang gọi tool. Bấm một node để xem hoặc sửa nó; kéo node để xếp lại (lưu vào cấu hình, nút \"Sắp xếp tự động\" để về như cũ). Kéo các đường chia giữa sơ đồ, tab và danh sách việc để đổi kích thước; nút mũi tên trên đường chia thu gọn một khối.",
  },
  {
    el: "catalog",
    title: "Thêm cổng và agent",
    text: "Catalog: cổng có sẵn (Outlook + Teams, Azure DevOps, GitHub, Azure, Trình duyệt đã đăng nhập: MCP bạn tự chạy, chỉ tick tool đọc), agent có sẵn, cổng hay agent tự tạo, import từ mcp.json của VS Code. Kéo vào sơ đồ, rồi kéo dây từ agent sang cổng. Chọn dây hoặc node rồi bấm Delete để gỡ.",
  },
  { el: "panel", tab: "detail", title: "Chi tiết", text: "Trạng thái, thời gian, credit, tool đã gọi (nhãn Xong / Lỗi / Gate chặn), thông báo của Agent Hub và (gấp lại) lời của model cho node đang chọn. Bấm một lời gọi tool để xem input và output thật của nó; nút ⧉ ở khắp nơi để sao chép." },
  {
    el: "panel",
    tab: "config",
    select: "orchestrator",
    title: "Quy tắc chung",
    text: "Node Orchestrator → Cấu hình: thế nào là quan trọng, thế nào là gấp (dùng cho mọi agent, mọi vai trò), người gửi luôn quan trọng và người gửi bỏ qua. Lượt check việc sau áp dụng ngay.",
  },
  {
    el: "panel",
    tab: "config",
    select: "agent",
    title: "Cấu hình agent và cổng",
    text: "Bấm một agent: quy tắc \"thế nào là việc cần làm\", cổng được đọc, bật / tắt. Bấm một cổng: điền thông tin (mỗi ô có hướng dẫn lấy ở đâu), Lấy danh sách tool rồi tick tool được dùng; tool ghi luôn bị khoá.",
  },
  { el: "panel", tab: "auth", title: "Đăng nhập", text: "Cấp quyền cho từng cổng: nút Đăng nhập Microsoft / GitHub, mã thiết bị hiện ngay đây. Cổng tự tạo có tool kiểm sức khoẻ (ví dụ status) thì hiện kết quả của tool đó. Kiểm trạng thái không tốn credit, không hiện token." },
  {
    el: "report",
    title: "Việc cần làm",
    text: "Mỗi card là một việc, xếp theo ô Eisenhower (Làm ngay, Lên lịch, Làm nhanh hoặc nhờ người, Để sau) rồi Priority ADO và hạn. Chỉ gộp khi cùng một hành động hoặc cùng work item / PR; mục chỉ nhắc tới việc khác là card riêng, có dòng \"Liên quan\" ở cả hai card, bấm sang được. Liên quan giữa các nguồn (bug ADO ↔ log Azure) do Orchestrator nối sau khi các agent xong.",
  },
  {
    el: "report",
    title: "Mail và Teams chưa đọc",
    text: "Mọi mục chưa đọc đều hiện: mail và tin Teams chưa đọc được Agent Hub đọc thẳng từ Outlook / Teams, model chỉ chấm việc nên không mục nào bị sót. Mục không phải việc nằm trong \"Mail / Teams chưa đọc khác\": Đã xem, Luôn quan trọng, Bỏ qua người gửi (lưu vào quy tắc chung). Mail nghi lừa đảo hiện ở dải đỏ, không bao giờ thành việc.",
  },
  {
    el: "report",
    title: "Làm việc với card",
    text: "Bấm card: card nổi lên, các card khác mờ đi; nội dung gốc, link, todo list (sửa, thêm, sắp xếp, gạch, tick), nút ⧉ sao chép card dạng Markdown, ref, link, nội dung gốc; Đã xong hoặc Ẩn. Mở card mail (hoặc bấm Đã xem) thì mail đó được đánh dấu đã đọc trong Outlook (lỗi thì có nút Thử lại; tin Teams chưa đánh dấu được); card vẫn ở đây tới khi Đã xong hoặc Ẩn. Nguồn đổi sau đó thì card hiện lại với nhãn \"Cập nhật mới\". Bộ lọc Cần làm / Đã xong / Đã ẩn / Mục khác; Xuất Markdown để dán chỗ khác.",
  },
];

/** `nav` switches the side panel tab, and selects a node when the step asks for one. */
export function startTour(nav: (tab: TourTab, select?: TourSelect) => void) {
  const steps: DriveStep[] = TOUR.map((s) => ({ element: `[data-tour="${s.el}"]`, data: { tab: s.tab, select: s.select }, popover: { title: s.title, description: s.text } }));
  // flushSync: the tab is rendered before driver.js measures the next element.
  const go = (by: 1 | -1, move: () => void) => {
    const data = steps[(d.getActiveIndex() ?? 0) + by]?.data;
    if (data?.tab) flushSync(() => nav(data.tab, data.select));
    move();
  };
  const d = driver({
    steps,
    showProgress: true,
    progressText: "{{current}} / {{total}}",
    nextBtnText: "Tiếp",
    prevBtnText: "Trước",
    doneBtnText: "Xong",
    popoverClass: "tour",
    onNextClick: () => go(1, d.moveNext),
    onPrevClick: () => go(-1, d.movePrevious),
  });
  d.drive();
}
