/**
 * The mock model side of a prep run (AGENTHUB_RUNTIME=mock): no model, a deterministic pack built in code from the
 * playbook's checklist, the context the gates returned and the code reader's real repo tools. It walks the same
 * engine path as the SDK one (asks, answers, pack JSON, parsePack), so the dashboard, outbox and tests run end to end.
 */
import type { AgentSpec } from "../agents.ts";
import type { LeadData, PrepModel } from "../prep.ts";
import type { DraftKind } from "../playbooks.ts";
import type { repoTools } from "../repos.ts";

const STOP = new Set(["the", "and", "for", "with", "cho", "của", "và", "các", "một", "những", "được", "khi", "trong", "việc", "cần", "chưa"]);
/** Search words from the card title: the code reader's mock looks for them in the repo. */
export const keywords = (s: string) =>
  [...new Set(s.toLowerCase().split(/[^\p{L}\p{N}_]+/u).filter((w) => w.length >= 4 && !STOP.has(w)))].slice(0, 4);

export class MockPrepModel implements PrepModel {
  private n = 0;
  constructor(private repo: { tools: ReturnType<typeof repoTools> } | null = null) {}

  used() {
    return this.n;
  }

  async lead(_prompt: string, stage: "ask" | "pack", d: LeadData): Promise<string> {
    this.n += 1;
    const title = d.card?.title ?? d.playbook.name;
    if (stage === "ask")
      return JSON.stringify({
        asks: d.playbook.ask.map((agent) => ({
          agent,
          question: agent === "repo" ? `Code nào liên quan tới "${title}"? Nêu file và dòng.` : `Có thông tin gì mới về "${title}" (trạng thái, người liên quan, link)?`,
        })),
      });
    return JSON.stringify(mockPack(d));
  }

  async ask(agent: AgentSpec | "repo", question: string): Promise<string> {
    this.n += 1;
    if (agent !== "repo") return `(mock) ${agent.displayName}: không có gì mới ngoài context đã đọc cho câu hỏi "${question.slice(0, 80)}".`;
    if (!this.repo) return "Chưa có repo cho việc này";
    const title = question.match(/"([^"]+)"/)?.[1] ?? question;
    const hits = keywords(title).flatMap((k) => ((this.repo!.tools.repo_search({ query: k }) as { hits?: { path: string; line: number; text: string }[] }).hits ?? []).slice(0, 3));
    const files = (this.repo.tools.repo_list({}) as { files?: string[] }).files ?? [];
    return hits.length
      ? `Code liên quan:\n${hits.map((h) => `- ${h.path}:${h.line} — ${h.text}`).join("\n")}`
      : `Không thấy chữ khớp tiêu đề. Repo có ${files.length} file: ${files.slice(0, 8).join(", ")}`;
  }

  async close() {}
}

/** A pack from the playbook template + context, every field the SDK lead would write. */
export function mockPack(d: LeadData) {
  // The contact point: someone other than the signed-in user (the fixture writes the user as "… (tôi)").
  const person = d.known.people.find((p) => !/\(tôi\)|^me$/i.test(p)) ?? null;
  const wi = d.known.workItems[0] ?? null;
  const pr = d.known.prs[0] ?? null;
  const title = d.card?.title ?? d.playbook.name;
  const repoAnswer = d.answers.find((a) => a.agent === "repo")?.answer ?? "";
  const files = [...new Set([...repoAnswer.matchAll(/^- ([^:\s]+):(\d+)/gm)].map((m) => `${m[1]}:${m[2]}`))];
  const ask = `Mình đang chuẩn bị "${title}". Bạn xác nhận giúp hướng làm và tiêu chí hoàn thành được không?`;
  const draftFor = (kind: DraftKind) => {
    switch (kind) {
      case "teams":
        return person && d.chats[person] ? { kind, to: person, body: `Chào ${person}, ${ask}`, why: "Hỏi contact point" } : null;
      case "mail":
        return person ? { kind, to: person, replyTo: d.known.mails[0] ?? null, subject: `Về: ${title}`, body: `Chào ${person},\n\n${ask}`, why: "Hỏi bằng mail" } : null;
      case "ado-comment":
        return wi ? { kind, target: wi, body: `Cập nhật: đã đọc context, ${files.length ? `code liên quan ${files.slice(0, 3).join(", ")}` : "chưa thấy code liên quan"}. Câu hỏi mở: ${ask}`, why: "Ghi trạng thái lên work item" } : null;
      case "wi-update":
        return wi ? { kind, target: wi, body: "", fields: { "System.Tags": "agent-hub-prep" }, why: "Gắn tag đã chuẩn bị" } : null;
      case "wi-create":
        return { kind, wiType: "Task", body: `Tạo từ "${title}"`, fields: { "System.Title": title.slice(0, 200) }, why: "Việc chưa có work item" };
      case "pr-comment":
      case "pr-review":
        return pr ? { kind, target: pr, body: `Đã đọc thay đổi. ${files.length ? `Xem thêm ${files[0]}.` : ""} Câu hỏi: phần này đã có test chưa?`, why: "Ý kiến review" } : null;
    }
  };
  const steps = d.playbook.steps.map((s) => ({
    text: s.text,
    info: s.needs === "person" ? "missing" : d.context.some((c) => c.ok) ? "ok" : "missing",
    tool: s.needs === "person" ? "missing" : "ok",
    waitingOn: s.needs === "person" ? person : null,
    needs: s.needs ?? null,
    note: null,
  }));
  return {
    summary: `${title}: đã đọc ${d.context.filter((c) => c.ok).length}/${d.context.length} khối context${d.repo ? " và code" : ""}. ${person ? `Contact point: ${person}.` : "Chưa rõ contact point."}`,
    findings: [
      ...d.context.filter((c) => c.ok).slice(0, 5).map((c) => ({
        text: `${c.title}: ${(c.text.split("\n").find((l) => /\p{L}/u.test(l) && !/^\s*[[{"]/.test(l)) ?? "").slice(0, 200)}`,
        ref: c.gather === "workitem" || c.gather === "done-unreported" ? (wi ? `ado:${wi}` : null) : null,
      })),
      ...files.slice(0, 3).map((f) => ({ text: "Code liên quan", ref: f })),
    ],
    questions: [{ ask, who: person, why: "Chốt hướng trước khi làm" }],
    steps,
    plan: [
      `# ${title}`,
      "## Bối cảnh",
      ...d.context.filter((c) => c.ok).slice(0, 5).map((c) => `- ${c.title}`),
      "## Việc cần làm",
      ...(files.length ? files.map((f) => `- Sửa / kiểm \`${f}\``) : ["- Đọc code liên quan (chưa có repo)"]),
      "## Rủi ro",
      `- Chưa chốt hướng với ${person ?? "contact point"}`,
      "## Cách kiểm",
      "- Chạy test của repo, kiểm lại trên môi trường test",
    ].join("\n"),
    drafts: d.playbook.writes.map(draftFor).filter(Boolean),
  };
}
