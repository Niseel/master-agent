/**
 * Milestone 2 "Chuẩn bị việc": the 20 playbooks (docs/milestone-2.md §4) as data. A playbook says what to read in code
 * (`gather`), which reader agents to ask (`ask`), the checklist it starts from (`steps`), the rule in words for the lead
 * model, and which drafts it may write. There is no code per playbook.
 * `cardFacts` / `suggest` pick the playbooks that fit a card, in code (no model), so the button is instant.
 */
import { refOf, type Source } from "./brief.ts";
import type { Card } from "./cards.ts";

/** Reads made in code before any model turn (prep.ts gatherers). */
export type Gather =
  | "workitem" | "pr" | "build" | "comms" | "board-mine" | "my-prs" | "iterations" | "calendar" | "azure"
  | "alerts" | "test-runs" | "releases" | "done-unreported" | "figma" | "repo" | "followup"
  /** Batch 2.4: the app started (user confirmed) and opened in the test browser; screenshots become evidence. */
  | "browser";
/** Reader agents a playbook asks (by preset); "repo" = the code reader on a worktree (repos.ts). */
export type Ask = "comms-reader" | "board-reader" | "adorepo-reader" | "code-reader" | "cloud-reader" | "design-reader" | "repo";
/** Writes a draft can become (outbox.ts): one tool each. */
export const DRAFT_KINDS = ["teams", "mail", "ado-comment", "pr-comment", "pr-review", "wi-create", "wi-update"] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];
export const DRAFT_LABEL: Record<DraftKind, string> = {
  teams: "Tin Teams",
  mail: "Mail",
  "ado-comment": "Comment work item",
  "pr-comment": "Comment PR",
  "pr-review": "Review PR (chỉ COMMENT)",
  "wi-create": "Tạo work item",
  "wi-update": "Sửa trường work item",
};

/** Added by Agent Hub's code to every text it sends (outbox.ts), shown on the draft before sending. */
export const aiNote = (name: string) => `— Nội dung do AI (Agent Hub) soạn, ${name || "người dùng"} đã duyệt trước khi gửi.`;

/** One checklist step of a playbook. `needs`: what makes the step doable by Agent Hub (a read, an asked agent, a write). */
export interface StepTemplate {
  text: string;
  needs?: Gather | Ask | DraftKind | "person";
}

export interface Playbook {
  id: string;
  name: string;
  /** Delivery batch (docs/milestone-2.md §4). */
  batch: "2.1" | "2.2" | "2.3" | "2.4";
  /** false = from the "Chuẩn bị chung" menu, not tied to a card. */
  card: boolean;
  /** When it is suggested, in words (shown on the UI). */
  when: string;
  /** The rule for the lead model. */
  rule: string;
  steps: StepTemplate[];
  gather: Gather[];
  ask: Ask[];
  writes: DraftKind[];
  /** Runs the app and a test browser (batch 2.4): the user confirms the start command first. */
  browser?: boolean;
}

const PEOPLE = "Tin gửi người luôn có 2 lựa chọn Teams hoặc mail. ";

export const PLAYBOOKS: Playbook[] = [
  // 2.1
  {
    id: "readiness",
    name: "Đánh giá sẵn sàng",
    batch: "2.1",
    card: true,
    when: "work item giao cho tôi",
    rule:
      "Đọc work item, comment, PR và tin nhắn liên quan. Chia việc thành các bước làm được. Với mỗi bước: đã đủ thông tin chưa, " +
      "Agent Hub có tool / quyền làm chưa, đang chờ ai. Liệt kê câu hỏi còn mở và người nên hỏi (contact point: người tạo, PO, " +
      "người comment gần nhất). Kiểm tài nguyên / hạ tầng liên quan (chỉ đọc). " + PEOPLE + "Soạn nháp câu hỏi cho contact point.",
    steps: [
      { text: "Đọc đủ mô tả, AC, comment của work item", needs: "workitem" },
      { text: "Tìm PR, nhánh và code liên quan", needs: "repo" },
      { text: "Xác nhận hướng giải với contact point", needs: "person" },
      { text: "Kiểm môi trường / hạ tầng cần dùng", needs: "cloud-reader" },
      { text: "Gửi câu hỏi còn mở", needs: "teams" },
    ],
    gather: ["workitem", "comms", "figma"],
    ask: ["board-reader", "repo", "design-reader"],
    writes: ["teams", "mail", "ado-comment"],
  },
  {
    id: "code-plan",
    name: "Đọc code + plan.md",
    batch: "2.1",
    card: true,
    when: "work item / PR có repo",
    rule:
      "Việc đã đủ thông tin. Đọc code của repo liên quan (repo_list, repo_search, repo_read), tìm file cần sửa, viết plan Markdown: " +
      "bối cảnh, file sẽ sửa (đường dẫn thật), các bước, rủi ro, cách kiểm. Không đoán đường dẫn: chỉ ghi file đã đọc được.",
    steps: [
      { text: "Đọc yêu cầu và AC", needs: "workitem" },
      { text: "Đọc code liên quan trong repo", needs: "repo" },
      { text: "Đọc thiết kế Figma (nếu có link)", needs: "figma" },
      { text: "Viết plan: file sửa, bước, rủi ro, cách kiểm", needs: "repo" },
    ],
    gather: ["workitem", "pr", "figma", "repo"],
    ask: ["repo", "design-reader"],
    writes: [],
  },
  {
    id: "wi-incomplete",
    name: "Work item thiếu thông tin",
    batch: "2.1",
    card: true,
    when: "AC trống, chưa estimate, mô tả mơ hồ",
    rule:
      "Chỉ ra trường còn thiếu (AC, Story Point, Remaining Work, mô tả). Đề xuất AC dạng danh sách kiểm được và estimate có lý do, " +
      "dựa trên code và việc tương tự. Soạn nháp câu hỏi cho người tạo / PO và nháp sửa trường (chỉ sau khi PO đồng ý).",
    steps: [
      { text: "Xác định trường còn thiếu", needs: "workitem" },
      { text: "Đề xuất AC và estimate", needs: "repo" },
      { text: "Hỏi PO / người tạo", needs: "person" },
      { text: "Cập nhật trường work item", needs: "wi-update" },
    ],
    gather: ["workitem", "repo"],
    ask: ["repo"],
    writes: ["teams", "mail", "ado-comment", "wi-update"],
  },
  {
    id: "answer",
    name: "Có người hỏi tôi",
    batch: "2.1",
    card: true,
    when: "mail / Teams có câu hỏi gửi tôi",
    rule:
      "Tìm câu trả lời trong work item, PR, code và thread cũ. Trả lời ngắn, có dẫn nguồn (ref / link). Chưa chắc thì nói rõ phần nào " +
      "cần xác nhận. " + PEOPLE + "Soạn nháp trả lời đúng người hỏi, đúng kênh đã hỏi.",
    steps: [
      { text: "Hiểu câu hỏi và người hỏi", needs: "comms" },
      { text: "Tìm câu trả lời trong board / PR", needs: "board-reader" },
      { text: "Tìm trong code", needs: "repo" },
      { text: "Gửi trả lời", needs: "teams" },
    ],
    gather: ["comms"],
    ask: ["board-reader", "repo"],
    writes: ["teams", "mail"],
  },
  // 2.2
  {
    id: "request",
    name: "Được nhờ việc, chưa có work item",
    batch: "2.2",
    card: true,
    when: "mail / Teams nhờ tôi làm việc",
    rule:
      "Tóm việc được nhờ. Kiểm trên board đã có work item cho việc này chưa. Chưa có: soạn nháp work item (Task hoặc Bug: title, mô tả, " +
      "AC) và nháp trả lời \"đã nhận\" kèm hẹn thời gian dự kiến. " + PEOPLE,
    steps: [
      { text: "Tóm việc được nhờ", needs: "comms" },
      { text: "Kiểm board đã có work item chưa", needs: "board-reader" },
      { text: "Tạo work item", needs: "wi-create" },
      { text: "Trả lời đã nhận", needs: "teams" },
    ],
    gather: ["comms", "board-mine"],
    ask: ["board-reader"],
    writes: ["wi-create", "teams", "mail"],
  },
  {
    id: "followup",
    name: "Theo dõi trả lời",
    batch: "2.2",
    card: true,
    when: "câu hỏi đã gửi có trả lời mới",
    rule:
      "Đọc câu hỏi đã gửi và trả lời mới. Cập nhật: câu hỏi nào đã có câu trả lời, bước nào nay đủ thông tin, còn chờ ai. " +
      "Cần hỏi tiếp thì soạn nháp trong cùng cuộc trò chuyện.",
    steps: [
      { text: "Đọc trả lời mới", needs: "followup" },
      { text: "Cập nhật quyết định vào work item", needs: "ado-comment" },
      { text: "Hỏi tiếp phần còn mở", needs: "person" },
    ],
    gather: ["followup", "workitem"],
    ask: [],
    writes: ["teams", "mail", "ado-comment"],
  },
  {
    id: "pr-review",
    name: "PR chờ tôi review",
    batch: "2.2",
    card: true,
    when: "PR cần tôi duyệt",
    rule:
      "Đọc mô tả PR, thread, work item liên kết và code thay đổi (nhánh của PR). Đối chiếu với AC. Soạn nháp review: nhận xét chung " +
      "và comment theo file / dòng (đường dẫn thật). Chỉ COMMENT, không approve, không request changes, không merge.",
    steps: [
      { text: "Đọc mô tả và thread của PR", needs: "pr" },
      { text: "Đối chiếu AC của work item", needs: "workitem" },
      { text: "Đọc code thay đổi", needs: "repo" },
      { text: "Gửi review (COMMENT)", needs: "pr-review" },
    ],
    gather: ["pr", "build", "workitem", "repo"],
    ask: ["repo"],
    writes: ["pr-review", "pr-comment"],
  },
  {
    id: "pr-comments",
    name: "PR của tôi có comment",
    batch: "2.2",
    card: true,
    when: "PR của tôi có thread mới / bị yêu cầu sửa",
    rule:
      "Tóm từng thread chưa resolve: ai, yêu cầu gì, file / dòng nào. Đọc code liên quan, viết plan sửa từng mục. Soạn nháp trả lời " +
      "cho từng thread (đồng ý + sẽ sửa, hoặc giải thích).",
    steps: [
      { text: "Tóm từng comment chưa resolve", needs: "pr" },
      { text: "Đọc code liên quan", needs: "repo" },
      { text: "Plan sửa từng mục", needs: "repo" },
      { text: "Trả lời từng thread", needs: "pr-comment" },
    ],
    gather: ["pr", "repo"],
    ask: ["repo"],
    writes: ["pr-comment"],
  },
  {
    id: "pr-stuck",
    name: "PR của tôi kẹt",
    batch: "2.2",
    card: true,
    when: "PR đã approve chưa merge, conflict, CI đỏ, chờ reviewer lâu",
    rule:
      "Xác định PR kẹt ở đâu: thiếu approve, conflict, build / check fail, policy. Nói rõ bước gỡ (rebase, sửa test, nhắc reviewer). " +
      "Soạn nháp nhắc reviewer khi đang chờ người. " + PEOPLE,
    steps: [
      { text: "Đọc trạng thái PR, policy, reviewer", needs: "pr" },
      { text: "Đọc build / check gần nhất", needs: "build" },
      { text: "Gỡ kẹt (rebase / sửa)", needs: "repo" },
      { text: "Nhắc reviewer", needs: "teams" },
    ],
    gather: ["pr", "build"],
    ask: ["adorepo-reader"],
    writes: ["teams", "mail", "pr-comment"],
  },
  {
    id: "standup",
    name: "Nháp standup",
    batch: "2.2",
    card: false,
    when: "Chuẩn bị chung, mỗi sáng",
    rule:
      "Từ work item đổi trạng thái, PR, commit từ hôm qua: soạn \"Hôm qua / Hôm nay / Vướng\", mỗi mục 1–3 gạch đầu dòng có số work item / PR. " +
      PEOPLE,
    steps: [
      { text: "Đọc việc đổi trạng thái hôm qua", needs: "board-mine" },
      { text: "Đọc PR của tôi", needs: "my-prs" },
      { text: "Gửi standup", needs: "teams" },
    ],
    gather: ["board-mine", "my-prs"],
    ask: [],
    writes: ["teams", "mail"],
  },
  {
    id: "meeting",
    name: "Họp sắp tới",
    batch: "2.2",
    card: false,
    when: "Chuẩn bị chung: lịch 24 giờ tới",
    rule:
      "Với mỗi cuộc họp trong 24 giờ tới: mục đích, người dự, work item / PR / thread liên quan, các điểm cần chốt trong họp, " +
      "câu hỏi tôi nên mang theo.",
    steps: [
      { text: "Đọc lịch 24 giờ tới", needs: "calendar" },
      { text: "Gom work item / PR liên quan", needs: "board-mine" },
      { text: "Chốt điểm cần quyết trong họp", needs: "person" },
    ],
    gather: ["calendar", "board-mine", "my-prs"],
    ask: [],
    writes: ["teams", "mail"],
  },
  {
    id: "blocked",
    name: "Việc bị chặn / tồn lâu",
    batch: "2.2",
    card: true,
    when: "work item Blocked, có việc chặn chưa xong, lâu không cập nhật",
    rule:
      "Tìm cái đang chặn: work item predecessor, PR chờ, người chờ. Nói rõ ai cần làm gì. Soạn nháp nhắc người phụ trách việc chặn " +
      "và nháp cập nhật remaining work / trạng thái. " + PEOPLE,
    steps: [
      { text: "Xác định việc / người đang chặn", needs: "workitem" },
      { text: "Nhắc người phụ trách", needs: "person" },
      { text: "Cập nhật remaining work / trạng thái", needs: "wi-update" },
    ],
    gather: ["workitem", "board-mine"],
    ask: ["board-reader"],
    writes: ["teams", "mail", "wi-update", "ado-comment"],
  },
  {
    id: "sprint-end",
    name: "Cuối sprint",
    batch: "2.2",
    card: false,
    when: "Chuẩn bị chung: sprint còn ít ngày",
    rule:
      "Liệt kê việc của tôi chưa xong trong sprint, remaining work, rủi ro tràn sprint. Đề xuất việc nên chuyển sprint, nháp cập nhật " +
      "remaining work và tin báo PO. " + PEOPLE,
    steps: [
      { text: "Đọc sprint hiện tại và ngày kết thúc", needs: "iterations" },
      { text: "Đọc việc chưa xong + remaining work", needs: "board-mine" },
      { text: "Cập nhật remaining work", needs: "wi-update" },
      { text: "Báo PO rủi ro", needs: "teams" },
    ],
    gather: ["iterations", "board-mine"],
    ask: [],
    writes: ["wi-update", "teams", "mail"],
  },
  // 2.3
  {
    id: "build-failed",
    name: "Pipeline / build fail",
    batch: "2.3",
    card: true,
    when: "build / workflow run fail",
    rule:
      "Đọc build log, khoanh loại lỗi: compile, test, hạ tầng, flaky. Chỉ ra bước, file, test lỗi. Tìm commit / PR gây lỗi. " +
      "Viết plan sửa. Lỗi do người khác: soạn nháp báo người đó. " + PEOPLE,
    steps: [
      { text: "Đọc log, khoanh loại lỗi", needs: "build" },
      { text: "Tìm commit / PR gây lỗi", needs: "repo" },
      { text: "Plan sửa", needs: "repo" },
      { text: "Báo người liên quan", needs: "teams" },
    ],
    gather: ["build", "repo"],
    ask: ["repo"],
    writes: ["teams", "mail", "pr-comment"],
  },
  {
    id: "incident",
    name: "Sự cố Azure Monitor",
    batch: "2.3",
    card: true,
    when: "lỗi 4xx / 5xx, exception, thao tác hạ tầng lỗi",
    rule:
      "Dựng timeline sự cố từ log và activity log; đối chiếu với build / deploy và PR merge gần nhất; nêu nghi phạm có bằng chứng. " +
      "Soạn nháp bug work item (Bug: title, mô tả, bước tái hiện, log) và tin báo on-call. " + PEOPLE,
    steps: [
      { text: "Đọc log, đếm lỗi theo thời gian", needs: "azure" },
      { text: "Đối chiếu deploy / PR gần nhất", needs: "releases" },
      { text: "Tạo bug work item", needs: "wi-create" },
      { text: "Báo on-call", needs: "teams" },
    ],
    gather: ["azure", "releases"],
    ask: ["cloud-reader", "repo"],
    writes: ["wi-create", "teams", "mail"],
  },
  {
    id: "security",
    name: "Cảnh báo bảo mật / dependency",
    batch: "2.3",
    card: true,
    when: "alert Dependabot / code scanning",
    rule:
      "Đọc alert: gói, phiên bản lỗi, bản sửa. Tìm trong code chỗ dùng phần bị lỗi. Đánh giá có bị ảnh hưởng không. Plan nâng version " +
      "+ cách kiểm.",
    steps: [
      { text: "Đọc alert", needs: "alerts" },
      { text: "Tìm chỗ dùng trong code", needs: "repo" },
      { text: "Plan nâng version + kiểm", needs: "repo" },
    ],
    gather: ["alerts", "repo"],
    ask: ["repo"],
    writes: ["pr-comment", "teams"],
  },
  {
    id: "not-deployed",
    name: "Done mà chưa lên môi trường",
    batch: "2.3",
    card: false,
    when: "Chuẩn bị chung: work item Done, release chưa tới dev / staging",
    rule:
      "Với work item Done gần đây của tôi: PR đã merge chưa, build / release đã chạy tới môi trường nào. Chỉ ra item kẹt ở bước nào; " +
      "soạn nháp hỏi người deploy. " + PEOPLE,
    steps: [
      { text: "Đọc work item Done gần đây", needs: "done-unreported" },
      { text: "Đọc build / release", needs: "releases" },
      { text: "Hỏi người deploy", needs: "teams" },
    ],
    gather: ["done-unreported", "releases"],
    ask: [],
    writes: ["teams", "mail"],
  },
  {
    id: "test-failed",
    name: "Test run fail",
    batch: "2.3",
    card: true,
    when: "test case fail gắn với việc của tôi",
    rule: "Đọc kết quả test run: case nào fail, lỗi gì, môi trường nào. Khoanh lỗi; nếu là bug thật thì nối sang playbook Bug.",
    steps: [
      { text: "Đọc test run fail", needs: "test-runs" },
      { text: "Đọc code liên quan", needs: "repo" },
      { text: "Báo / tạo bug", needs: "wi-create" },
    ],
    gather: ["test-runs", "repo"],
    ask: ["repo"],
    writes: ["wi-create", "ado-comment"],
  },
  // 2.4
  {
    id: "bug",
    name: "Bug: chạy webapp, reproduce",
    batch: "2.4",
    card: true,
    when: "work item Bug",
    rule:
      "Đọc bug. Chạy app (lệnh đã cấu hình, người dùng xác nhận), dùng trình duyệt kiểm thử tái hiện theo các bước, chụp ảnh, đọc console / " +
      "network. Khoanh vùng code gây lỗi. Viết plan sửa + cách kiểm; nháp comment kết quả tái hiện kèm ảnh.",
    steps: [
      { text: "Đọc bug và bước tái hiện", needs: "workitem" },
      { text: "Chạy app + tái hiện trên trình duyệt", needs: "browser" },
      { text: "Khoanh vùng code", needs: "repo" },
      { text: "Comment kết quả tái hiện kèm ảnh", needs: "ado-comment" },
    ],
    gather: ["workitem", "repo", "browser"],
    ask: ["repo"],
    writes: ["ado-comment"],
    browser: true,
  },
  {
    id: "done-report",
    name: "Done chưa comment báo cáo",
    batch: "2.4",
    card: false,
    when: "Chuẩn bị chung: work item Done chưa có comment trạng thái",
    rule:
      "Với work item Done của tôi chưa có comment báo cáo: kiểm bằng chứng (PR merged, build xanh, chạy app chụp ảnh màn hình liên quan). " +
      "Soạn nháp comment báo cáo kèm ảnh / link: đã làm gì, PR, build, ảnh.",
    steps: [
      { text: "Tìm work item Done chưa báo cáo", needs: "done-unreported" },
      { text: "Kiểm PR / build", needs: "releases" },
      { text: "Chụp ảnh bằng chứng", needs: "browser" },
      { text: "Comment báo cáo kèm ảnh", needs: "ado-comment" },
    ],
    gather: ["done-unreported", "releases", "repo", "browser"],
    ask: [],
    writes: ["ado-comment"],
    browser: true,
  },
];

export const playbook = (id: string) => PLAYBOOKS.find((p) => p.id === id);

/** What code can tell about a card, without a model. */
export interface CardFacts {
  sources: Source[];
  workItem: string | null;
  wiType: string | null;
  wiState: string | null;
  pr: string | null;
  build: string | null;
  text: string;
}

/** A work item's type and state from the facts line board-reader puts first in `detail` (wit.ts enrichFromWorkItems). */
export function cardFacts(c: Pick<Card, "items" | "title" | "summary" | "detail">): CardFacts {
  const ado = c.items.find((i) => i.source === "ado" && /^\d+$/.test(i.ref.trim()));
  const pr = c.items.find((i) => (i.source === "ado" && /!\d+$/.test(i.ref)) || (i.source === "github" && /#\d+$/.test(i.ref)));
  const build = c.items.find((i) => (i.source === "ado" && /^build\//.test(i.ref)) || (i.source === "github" && /\/run\/\d+$/.test(i.ref)));
  const first = (ado?.detail ?? "").split("\n")[0];
  const facts = first.includes("Trạng thái:") ? first : "";
  return {
    sources: [...new Set(c.items.map((i) => i.source))],
    workItem: ado ? ado.ref.trim() : null,
    wiType: facts ? (facts.split(" · ")[0]?.trim() ?? null) : null,
    wiState: facts.match(/Trạng thái: ([^·]+)/)?.[1]?.trim() ?? null,
    pr: pr ? refOf(pr) : null,
    build: build ? refOf(build) : null,
    text: [c.title, c.summary, ...c.items.map((i) => `${i.title}\n${i.detail}`)].join("\n").toLowerCase(),
  };
}

const has = (t: string, re: RegExp) => re.test(t);

/** Card playbooks that fit, best first. Always ends with "Đánh giá sẵn sàng" so there is a choice. */
export function suggest(c: Pick<Card, "items" | "title" | "summary" | "detail">): string[] {
  const f = cardFacts(c);
  const t = f.text;
  const out: string[] = [];
  const comms = f.sources.includes("outlook") || f.sources.includes("teams");
  if (f.sources.includes("azure")) out.push("incident");
  if (f.build) out.push("build-failed");
  if (f.pr) {
    if (has(t, /review|duyệt|reviewer:? tôi|chờ bạn/)) out.push("pr-review");
    if (has(t, /conflict|xung đột|chưa merge|kẹt|đã approve|approved|policy/)) out.push("pr-stuck");
    if (has(t, /comment|yêu cầu sửa|changes requested|thread|góp ý/)) out.push("pr-comments");
    if (!out.some((x) => x.startsWith("pr-"))) out.push("pr-review");
  }
  if (f.sources.includes("github") && has(t, /dependabot|cve-|vulnerab|security|bảo mật|code scanning/)) out.push("security");
  if (has(t, /test run|test case|testplan|kiểm thử.*fail|test.*thất bại/)) out.push("test-failed");
  if (f.workItem) {
    if (f.wiType === "Bug" || has(t, /\bbug\b|lỗi/)) out.push("bug");
    if (has(t, /blocked|bị chặn|chờ .* xong|tồn|lâu không/)) out.push("blocked");
    if (!has(t, /point:/) || has(t, /chưa có ac|thiếu ac|mơ hồ|chưa rõ/)) out.push("wi-incomplete");
    out.push("code-plan");
  }
  if (comms) {
    if (has(t, /\?|hỏi|xác nhận|confirm|có thể cho|được không/)) out.push("answer");
    if (has(t, /nhờ|giúp|làm giúp|please|could you|can you|cần bạn|cần em|bạn làm/)) out.push("request");
  }
  out.push("readiness");
  return [...new Set(out)].filter((id) => playbook(id)?.card);
}
