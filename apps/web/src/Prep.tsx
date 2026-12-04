/**
 * Milestone 2 "Chuẩn bị việc" on the dashboard: the panel inside a card (run a playbook, the Gói chuẩn bị, drafts to
 * edit and send) and the "Chuẩn bị chung" menu for playbooks with no card. The server does every read and write; this
 * file only shows and edits.
 */
import { useEffect, useState } from "react";
import type { Card } from "@agenthub/core/cards";
import type { Draft } from "@agenthub/core/outbox";
import { aiNote, DRAFT_LABEL, suggest, type DraftKind } from "@agenthub/core/playbooks";
import * as api from "./api.ts";
import { Copy } from "./Copy.tsx";
import { Marked } from "./Cards.tsx";
import type { PlaybookInfo, PrepRecord } from "./state.ts";

type Act = (fn: () => Promise<unknown>) => Promise<void>;
const STATUS: Record<PrepRecord["status"], string> = { running: "Đang chuẩn bị", done: "Xong", failed: "Lỗi", stopped: "Đã dừng" };

function Bar({ label, pct, title }: { label: string; pct: number; title: string }) {
  return (
    <div className="bar" title={title}>
      <span className="bar-label">{label}</span>
      <span className="bar-track">
        <span className="bar-fill" style={{ width: `${pct}%` }} />
      </span>
      <b>{pct}%</b>
    </div>
  );
}

/** Pick a playbook and run it. Suggested ones first (in code, from the card). */
function RunPicker({ list, first, busy, label, onRun }: { list: PlaybookInfo[]; first: string[]; busy: boolean; label: string; onRun: (id: string) => void }) {
  const ordered = [...first.map((id) => list.find((p) => p.id === id)).filter((p): p is PlaybookInfo => !!p), ...list.filter((p) => !first.includes(p.id))];
  const [id, setId] = useState(ordered[0]?.id ?? "");
  const pb = ordered.find((p) => p.id === id);
  return (
    <div className="prep-run">
      <select value={id} onChange={(e) => setId(e.target.value)} aria-label="Playbook">
        {first.length > 0 && (
          <optgroup label="Gợi ý cho việc này">
            {ordered.slice(0, first.length).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </optgroup>
        )}
        <optgroup label={first.length ? "Playbook khác" : "Playbook"}>
          {ordered.slice(first.length).map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </optgroup>
      </select>
      <button type="button" className="primary" disabled={busy || !id} onClick={() => onRun(id)}>
        {label}
      </button>
      {pb && (
        <span className="muted">
          Khi nào: {pb.when}. {pb.writes.length ? `Soạn nháp: ${pb.writes.map((k) => DRAFT_LABEL[k]).join(", ")}.` : "Không soạn nháp."}
          {pb.browser ? " Cần chạy app + trình duyệt test (xác nhận trước)." : ""}
        </span>
      )}
    </div>
  );
}

/** The panel inside a card (Cards.tsx `prep` slot). */
export function PrepPanel({ card, prepKey, snap, act }: { card: Card | null; prepKey: string; snap: { preps: Record<string, PrepRecord>; playbooks: PlaybookInfo[]; me: string }; act: Act }) {
  const r = snap.preps[prepKey];
  const busy = Object.values(snap.preps).some((x) => x.status === "running");
  const list = snap.playbooks.filter((p) => p.card === !!card);
  const first = card ? suggest(card) : [];
  // Batch 2.4: a playbook that starts the app asks first; the server says the exact command.
  const run = (id: string) =>
    act(async () => {
      try {
        await api.startPrep(prepKey, id);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (!msg.startsWith("Cần xác nhận")) throw e;
        if (confirm(msg.replace(/^Cần xác nhận: /, ""))) await api.startPrep(prepKey, id, true);
      }
    });
  return (
    <section className="prep" aria-label="Chuẩn bị việc" data-tour="prep">
      <div className="row">
        <span className="sec-label">Chuẩn bị việc</span>
        {r && <span className={`chip prep-${r.status}`}>{STATUS[r.status]}</span>}
        {r && r.status !== "running" && <span className="muted">{snap.playbooks.find((p) => p.id === r.playbook)?.name} · {new Date(r.at).toLocaleString("vi-VN")} · {r.usedAiCredits.toFixed(1)} credit</span>}
      </div>
      {(!r || r.status !== "running") && <RunPicker list={list} first={r ? [r.playbook, ...first.filter((x) => x !== r.playbook)] : first} busy={busy} label={r ? "Chạy lại" : "Chuẩn bị việc"} onRun={run} />}
      {busy && r?.status !== "running" && <p className="muted">Đang chuẩn bị một việc khác: chờ xong.</p>}
      {r?.status === "running" && (
        <div className="prep-live">
          <ul className="prep-log">
            {r.log.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          <button type="button" onClick={() => act(() => api.stopPrep())}>
            Dừng
          </button>
        </div>
      )}
      {r?.error && r.status !== "running" && <p className="error">{r.error}</p>}
      {r?.pack && r.status !== "running" && <Pack r={r} me={snap.me} act={act} />}
      {r && r.status !== "running" && (
        <details className="prep-trace">
          <summary>
            Nhật ký ({r.log.length}) · lời gọi tool của hub ({r.calls.filter((c) => c.ok).length}/{r.calls.length}) · context ({r.context.length} khối)
          </summary>
          <ul className="prep-log">
            {r.log.map((l, i) => (
              <li key={i}>{l}</li>
            ))}
          </ul>
          <ul className="prep-calls">
            {r.calls.map((c, i) => (
              <li key={i}>
                <span className={`call-badge ${c.ok ? "ok" : "err"}`}>{c.ok ? "Xong" : "Lỗi"}</span> <code>{c.tool}</code> {c.error && <span className="muted">{c.error}</span>}
              </li>
            ))}
          </ul>
          {r.context.map((c, i) => (
            <details key={i}>
              <summary>
                [C{i + 1}] {c.title} {!c.ok && <span className="muted">(không có)</span>}
              </summary>
              <pre>{c.text}</pre>
            </details>
          ))}
        </details>
      )}
    </section>
  );
}

function Pack({ r, me, act }: { r: PrepRecord; me: string; act: Act }) {
  const p = r.pack!;
  const people = r.known.people;
  return (
    <div className="pack">
      {r.readiness && (
        <div className="bars">
          <Bar label="Công cụ" pct={r.readiness.tools} title="Bước Agent Hub có tool / quyền làm (code đếm từ checklist)" />
          <Bar label="Thông tin" pct={r.readiness.info} title="Bước đã đủ thông tin và không chờ ai (code đếm từ checklist)" />
        </div>
      )}
      {p.summary && (
        <p className="pack-summary">
          <Marked text={p.summary} people={people} />
        </p>
      )}
      {p.steps.length > 0 && (
        <>
          <span className="sec-label">Checklist</span>
          <ul className="pack-steps">
            {p.steps.map((s, i) => (
              <li key={i}>
                <span>{s.text}</span>
                <span className={`chip ${s.info === "ok" ? "ok" : "miss"}`}>{s.info === "ok" ? "Đủ thông tin" : "Thiếu thông tin"}</span>
                <span className={`chip ${s.tool === "ok" ? "ok" : "miss"}`}>{s.tool === "ok" ? "Có công cụ" : "Chưa có công cụ"}</span>
                {s.waitingOn && <span className="chip who">Chờ {s.waitingOn}</span>}
                {s.note && <span className="muted"> {s.note}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {p.findings.length > 0 && (
        <>
          <span className="sec-label">Phát hiện</span>
          <ul className="pack-list">
            {p.findings.map((f, i) => (
              <li key={i}>
                <Marked text={f.text} people={people} /> {f.ref && <code className="ref">{f.ref}</code>}
              </li>
            ))}
          </ul>
        </>
      )}
      {p.questions.length > 0 && (
        <>
          <span className="sec-label">Câu hỏi còn mở</span>
          <ul className="pack-list">
            {p.questions.map((q, i) => (
              <li key={i}>
                {q.ask} {q.who && <span className="chip who">Hỏi {q.who}</span>} {q.why && <span className="muted">· {q.why}</span>}
              </li>
            ))}
          </ul>
        </>
      )}
      {p.plan && (
        <details className="pack-plan">
          <summary>
            <span className="sec-label">plan.md</span> <Copy text={p.plan} label="Sao chép plan.md" />{" "}
            <a href={api.prepFile(r.key, "plan.md")} download="plan.md" onClick={(e) => e.stopPropagation()}>
              Tải về
            </a>
          </summary>
          <pre>{p.plan}</pre>
        </details>
      )}
      {r.evidence.length > 0 && (
        <div className="evidence">
          {r.evidence.map((f) => (
            <a key={f} href={api.prepFile(r.key, f)} target="_blank" rel="noreferrer">
              <img src={api.prepFile(r.key, f)} alt={f} />
            </a>
          ))}
        </div>
      )}
      {p.drafts.length > 0 && <Outbox r={r} me={me} act={act} />}
    </div>
  );
}

function Outbox({ r, me, act }: { r: PrepRecord; me: string; act: Act }) {
  const [name, setName] = useState(me);
  useEffect(() => setName(me), [me]);
  return (
    <div className="outbox">
      <div className="row">
        <span className="sec-label">Nháp chờ duyệt ({r.pack!.drafts.filter((d) => d.status !== "sent").length})</span>
        <label className="muted">
          Người duyệt <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Tên của bạn" />
        </label>
      </div>
      <p className="muted">Agent không gửi được gì. Bạn sửa, bấm Gửi: code của Agent Hub gửi đúng nội dung này qua cổng ghi riêng, có ghi audit.</p>
      {r.pack!.drafts.map((d) => (
        <DraftCard key={`${d.id}-${d.status}`} r={r} d={d} me={name} act={act} />
      ))}
    </div>
  );
}

const PEOPLE_KINDS: DraftKind[] = ["teams", "mail"];

function DraftCard({ r, d, me, act }: { r: PrepRecord; d: Draft; me: string; act: Act }) {
  const [e, setE] = useState<Draft>(d);
  const [fieldsText, setFieldsText] = useState(JSON.stringify(d.fields, null, 1));
  const set = (patch: Partial<Draft>) => setE((x) => ({ ...x, ...patch }));
  const sent = d.status === "sent";
  const chats = [...new Set([...r.known.chats, ...Object.values(r.chats)])];
  const chatName = (id: string) => Object.entries(r.chats).find(([, c]) => c === id)?.[0];
  const where =
    e.kind === "teams" ? `chat ${chatName(e.chatId ?? "") ?? e.chatId ?? "?"}` : e.kind === "mail" ? (e.replyTo ? `trả lời mail ${e.replyTo}` : (e.to ?? "?")) : e.kind === "wi-create" ? `work item ${e.wiType ?? "?"} mới` : (e.target ?? "?");
  const patch = (): Partial<Draft> | null => {
    if (e.kind !== "wi-create" && e.kind !== "wi-update") return e;
    try {
      return { ...e, fields: JSON.parse(fieldsText || "{}") };
    } catch {
      alert("Trường work item không phải JSON hợp lệ");
      return null;
    }
  };
  const save = (send: boolean) => {
    const p = patch();
    if (!p) return;
    if (send && !confirm(`Gửi ${DRAFT_LABEL[e.kind]} tới ${where}?\nĐã gửi thì không thu hồi được từ Agent Hub.`)) return;
    void act(() => api.outbox(r.key, d.id, p, send, me));
  };
  return (
    <div className={`draft ${d.status}`}>
      <div className="row">
        {PEOPLE_KINDS.includes(d.kind) ? (
          <span className="seg" role="group" aria-label="Gửi bằng">
            {PEOPLE_KINDS.map((k) => (
              <button key={k} type="button" className={e.kind === k ? "on" : ""} disabled={sent} onClick={() => set({ kind: k })}>
                {DRAFT_LABEL[k]}
              </button>
            ))}
          </span>
        ) : (
          <b>{DRAFT_LABEL[d.kind]}</b>
        )}
        <span className={`chip draft-${d.status}`}>{{ draft: "Nháp", sending: "Đang gửi", sent: "Đã gửi", failed: "Gửi lỗi" }[d.status]}</span>
        {d.why && <span className="muted">{d.why}</span>}
      </div>
      <div className="draft-form">
        {e.kind === "teams" && (
          <label>
            Cuộc chat
            <select value={e.chatId ?? ""} disabled={sent} onChange={(x) => set({ chatId: x.target.value || null })}>
              <option value="">(chọn)</option>
              {chats.map((c) => (
                <option key={c} value={c}>
                  {chatName(c) ? `${chatName(c)} (${c})` : c}
                </option>
              ))}
            </select>
          </label>
        )}
        {e.kind === "mail" && (
          <>
            <label>
              Trả lời mail
              <select value={e.replyTo ?? ""} disabled={sent} onChange={(x) => set({ replyTo: x.target.value || null })}>
                <option value="">(mail mới)</option>
                {r.known.mails.map((m) => (
                  <option key={m} value={m}>
                    {m}
                  </option>
                ))}
              </select>
            </label>
            {!e.replyTo && (
              <>
                <label>
                  Tới (địa chỉ mail)
                  <input value={e.to ?? ""} disabled={sent} onChange={(x) => set({ to: x.target.value })} maxLength={200} list={`people-${r.key}`} />
                </label>
                <label>
                  Tiêu đề
                  <input value={e.subject ?? ""} disabled={sent} onChange={(x) => set({ subject: x.target.value })} maxLength={300} />
                </label>
              </>
            )}
          </>
        )}
        {["ado-comment", "wi-update", "pr-comment", "pr-review"].includes(e.kind) && (
          <label>
            {e.kind.startsWith("pr") ? "PR (github:owner/repo#số hoặc ado:repo!số)" : "Số work item"}
            <input value={e.target ?? ""} disabled={sent} onChange={(x) => set({ target: x.target.value })} maxLength={300} />
          </label>
        )}
        {e.kind === "wi-create" && (
          <label>
            Loại
            <select value={e.wiType ?? ""} disabled={sent} onChange={(x) => set({ wiType: (x.target.value || null) as Draft["wiType"] })}>
              <option value="">(chọn)</option>
              <option>Task</option>
              <option>Bug</option>
            </select>
          </label>
        )}
        {(e.kind === "wi-create" || e.kind === "wi-update") && (
          <label className="wide">
            Trường (JSON)
            <textarea rows={3} value={fieldsText} disabled={sent} onChange={(x) => setFieldsText(x.target.value)} />
          </label>
        )}
        {e.kind !== "wi-update" && (
          <label className="wide">
            Nội dung
            <textarea rows={4} value={e.body} disabled={sent} onChange={(x) => set({ body: x.target.value })} maxLength={20000} />
          </label>
        )}
        <datalist id={`people-${r.key}`}>
          {r.known.people.map((p) => (
            <option key={p} value={p} />
          ))}
        </datalist>
      </div>
      {e.kind !== "wi-update" && <p className="ai-note">Agent Hub tự thêm khi gửi: {aiNote(me)}</p>}
      {d.error && <p className="error">{d.error}</p>}
      {sent ? (
        <p className="muted">
          Đã gửi {d.sentAt && new Date(d.sentAt).toLocaleString("vi-VN")} {d.result && `· ${d.result}`}
        </p>
      ) : (
        <div className="row">
          <button type="button" onClick={() => save(false)}>
            Lưu nháp
          </button>
          <button type="button" className="primary" disabled={d.status === "sending"} onClick={() => save(true)}>
            Gửi
          </button>
        </div>
      )}
    </div>
  );
}

/** "Chuẩn bị chung": playbooks with no card (standup, sprint, meetings, Done not reported, releases). */
export function GeneralPrep({ snap, act }: { snap: { preps: Record<string, PrepRecord>; playbooks: PlaybookInfo[]; me: string }; act: Act }) {
  const general = snap.playbooks.filter((p) => !p.card);
  const runs = general.filter((p) => snap.preps[`general:${p.id}`]);
  return (
    <details className="general-prep" data-tour="general-prep">
      <summary>
        Chuẩn bị chung <span className="muted">(không gắn với card: standup, sprint, họp, Done chưa báo cáo…)</span>
      </summary>
      {general.map((p) => (
        <details key={p.id} className="general-item" open={snap.preps[`general:${p.id}`]?.status === "running"}>
          <summary>
            {p.name} <span className="muted">· {p.when}</span> {snap.preps[`general:${p.id}`] && <span className={`chip prep-${snap.preps[`general:${p.id}`].status}`}>{STATUS[snap.preps[`general:${p.id}`].status]}</span>}
          </summary>
          <PrepPanel card={null} prepKey={`general:${p.id}`} snap={{ ...snap, playbooks: [p] }} act={act} />
        </details>
      ))}
      {!runs.length && <p className="muted">Chưa chạy mục nào.</p>}
    </details>
  );
}
