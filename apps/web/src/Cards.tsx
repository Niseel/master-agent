/** Check việc output: to-do cards (milestone-1 §5). Click a card for the original content, links and its todo list. */
import { useEffect, useRef, useState } from "react";
import { Copy } from "./Copy.tsx";
import { refOf } from "@agenthub/core/brief";
import { cardMarkdown, QUADRANT_LABEL, senderRules, sinceLabel, SOURCE_LABEL, viewCards, type CardView, type TodoStep } from "@agenthub/core/cards";
import type { Reads, Snapshot } from "./state.ts";

type Filter = "todo" | "done" | "hidden" | "other";
const FILTER_LABEL: Record<Filter, string> = { todo: "Cần làm", done: "Đã xong", hidden: "Đã ẩn", other: "Mục khác" };
const http = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);
const isMail = (v: CardView) => v.items.some((i) => i.source === "outlook" || i.source === "teams");

export function Cards({
  snap,
  running,
  onMark,
  onRead,
  onExport,
  onSender,
}: {
  snap: Snapshot;
  running: boolean;
  onMark: (key: string, change: { status?: "open" | "done" | "hidden"; todos?: TodoStep[] }) => void;
  /** The user opened the card (or pressed Đã xem): its mail / Teams get marked read in the source. */
  onRead: (key: string) => void;
  onExport: () => void;
  /** Add a sender to the "always important" (vip) or "ignore" (muted) list of the shared rules. */
  onSender: (list: "vip" | "muted", sender: string) => void;
}) {
  const [filter, setFilter] = useState<Filter>("todo");
  const [open, setOpen] = useState<string | null>(null);
  const r = snap.report;
  if (!r) return <p className="muted">{running ? "Đang chạy… danh sách việc hiện khi mọi agent xong." : "Gõ lệnh rồi bấm Chạy (Ctrl+Enter). Việc cần làm hiện ở đây."}</p>;

  const views = viewCards(r.cards, snap.cardStates, undefined, senderRules(snap.config.file.values)).map((v) => ({ ...v, isNew: !!r.newKeys?.includes(v.key) }));
  const phishing = views.filter((v) => v.phishing);
  const pick: Record<Filter, CardView[]> = {
    todo: views.filter((v) => v.isTodo && !v.phishing && (v.state === "open" || v.state === "updated")),
    done: views.filter((v) => v.isTodo && !v.phishing && v.state === "done"),
    hidden: views.filter((v) => !v.phishing && v.state === "hidden"),
    other: views.filter((v) => !v.isTodo && !v.phishing && v.state !== "hidden"),
  };
  const list = pick[filter];
  // Every unread mail / chat is listed (Thành, 2026-11-29); the ones that are not to-dos sit in a compact list.
  const unread = filter === "todo" ? pick.other.filter((v) => v.state === "open" && v.items.some((i) => i.source === "outlook" || i.source === "teams")) : [];

  return (
    <div className="cards">
      <div className="cards-head">
        <b>Việc cần làm</b>
        <nav className="filters" role="tablist">
          {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => (
            <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
              {FILTER_LABEL[f]} <span className="count">{pick[f].length}</span>
            </button>
          ))}
        </nav>
        <span className="muted">
          {r.previousDate ? `${r.newKeys?.length ?? 0} mới so với ${sinceLabel(r.date, r.previousDate, r.previousAt)} · ` : ""}
          {/* Work run 14: an agent said 3 items, the board showed 2 cards (two were merged). */}
          {r.items.length > r.cards.length ? `${r.items.length} mục gộp thành ${r.cards.length} card · ` : ""}
          {Object.keys(r.failures).length} nguồn lỗi · {r.warnings?.length ?? 0} cảnh báo · {r.usedAiCredits.toFixed(2)} credits
          {snap.status === "stopped" ? " · đã dừng giữa chừng" : ""}
        </span>
        <button onClick={onExport} title="Sao chép danh sách việc dạng Markdown">
          Xuất Markdown
        </button>
        <a href="/report" target="_blank" rel="noopener">
          Báo cáo HTML ↗
        </a>
      </div>
      {phishing.length > 0 && filter === "todo" && (
        <div className="phishing" role="alert">
          <b>Nghi lừa đảo, không làm theo:</b> {phishing.map((v) => v.title).join("; ")}
        </div>
      )}
      {list.length === 0 && <p className="muted">Không có mục nào.</p>}
      <ul className="card-list">
        {list.map((v) => (
          <CardItem
            key={v.key}
            v={v}
            open={open === v.key}
            onToggle={() => {
              if (open !== v.key && isMail(v)) onRead(v.key);
              setOpen(open === v.key ? null : v.key);
            }}
            onMark={onMark}
            reads={snap.reads}
            onRead={onRead}
            links={v.related.map((r) => ({ ref: r, card: views.find((x) => x.items.some((i) => refOf(i) === r)) }))}
            onOpen={(key) => {
              const target = views.find((x) => x.key === key);
              if (target) setFilter(target.isTodo ? (target.state === "done" ? "done" : target.state === "hidden" ? "hidden" : "todo") : "other");
              if (target && isMail(target)) onRead(key);
              setOpen(key);
            }}
          />
        ))}
      </ul>
      {unread.length > 0 && (
        <details className="unread" open>
          <summary>
            Mail / Teams chưa đọc khác ({unread.length}): không phải việc cần làm theo quy tắc hiện tại
          </summary>
          <ul>
            {unread.map((v) => {
              const from = v.items.find((i) => i.from)?.from ?? null;
              const link = v.items.find((i) => http(i.link))?.link;
              return (
                <li key={v.key}>
                  <span className="chip src">{SOURCE_LABEL[v.items[0].source]}</span>
                  <b>{from ?? "?"}</b>
                  <span className="unread-title">
                    {link ? (
                      <a href={http(link)!} target="_blank" rel="noopener noreferrer">
                        {v.title}
                      </a>
                    ) : (
                      v.title
                    )}
                  </span>
                  <span className="unread-actions">
                    <button
                      onClick={() => {
                        onMark(v.key, { status: "done" });
                        onRead(v.key);
                      }}
                      title="Ẩn khỏi danh sách này (vào Đã xong) và đánh dấu đã đọc trong Outlook / Teams"
                    >
                      Đã xem
                    </button>
                    {from && (
                      <>
                        <button onClick={() => onSender("vip", from)} title="Mục của người này luôn là quan trọng, áp dụng ngay">
                          Luôn quan trọng
                        </button>
                        <button onClick={() => onSender("muted", from)} title="Mục của người này không bao giờ thành việc cần làm">
                          Bỏ qua người gửi
                        </button>
                      </>
                    )}
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}

type Link = { ref: string; card?: CardView };

function CardItem({
  v,
  open,
  onToggle,
  onMark,
  links,
  onOpen,
  reads,
  onRead,
}: {
  v: CardView;
  open: boolean;
  onToggle: () => void;
  onMark: (key: string, change: { status?: "open" | "done" | "hidden"; todos?: TodoStep[] }) => void;
  reads: Reads;
  onRead: (key: string) => void;
  /** Items this card is only about (separate cards). */
  links: Link[];
  onOpen: (key: string) => void;
}) {
  const sources = [...new Set(v.items.map((i) => SOURCE_LABEL[i.source]))];
  const ref = useRef<HTMLLIElement>(null);
  // An opened card is the output being read: bring it into view (feedback 2026-12-01).
  useEffect(() => {
    if (open) ref.current?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [open]);
  return (
    <li ref={ref} className={`card q${v.quadrant}${open ? " open" : ""}`}>
      <button className="card-sum" aria-expanded={open} onClick={onToggle}>
        <div className="labels">
          <span className={`chip q${v.quadrant}`}>{QUADRANT_LABEL[v.quadrant]}</span>
          {v.priority !== null && <span className="chip">P{v.priority}</span>}
          {sources.map((s) => (
            <span key={s} className="chip src">
              {s}
            </span>
          ))}
          {v.state === "updated" && <span className="chip new">Cập nhật mới</span>}
          {v.isNew && <span className="chip new">Mới</span>}
          {v.dueDate && <span className="muted">hạn {v.dueDate.slice(0, 10)}</span>}
        </div>
        <div className="card-title">{v.title}</div>
        <div className="muted">{v.summary}</div>
      </button>
      {links.length > 0 && (
        <div className="related">
          Liên quan:{" "}
          {links.map((l) =>
            l.card ? (
              <button key={l.ref} className="link" onClick={() => onOpen(l.card!.key)}>
                {l.card.title}
              </button>
            ) : (
              <code key={l.ref}>{l.ref}</code>
            ),
          )}
        </div>
      )}
      {open && <CardDetail v={v} onMark={onMark} reads={reads} onRead={onRead} />}
    </li>
  );
}

function CardDetail({
  v,
  onMark,
  reads,
  onRead,
}: {
  v: CardView;
  onMark: (key: string, change: { status?: "open" | "done" | "hidden"; todos?: TodoStep[] }) => void;
  reads: Reads;
  onRead: (key: string) => void;
}) {
  const [draft, setDraft] = useState("");
  const save = (todos: TodoStep[]) => onMark(v.key, { todos });
  const steps = v.steps;
  const edit = (i: number, patch: Partial<TodoStep>) => save(steps.map((s, k) => (k === i ? { ...s, ...patch } : s)));
  const move = (i: number, by: -1 | 1) => {
    const next = [...steps];
    const j = i + by;
    if (j < 0 || j >= next.length) return;
    [next[i], next[j]] = [next[j], next[i]];
    save(next);
  };
  return (
    <div className="card-detail">
      <div className="row detail-tools">
        {v.reason ? <p className="reason">{v.reason}</p> : <span />}
        <Copy text={() => cardMarkdown(v)} label="Sao chép card (Markdown)" />
      </div>
      <h4>Todo</h4>
      <ol className="steps">
        {steps.map((s, i) => (
          <li key={`${i}-${s.text}`} className={s.struck ? "struck" : s.done ? "done" : ""}>
            <input type="checkbox" checked={s.done} onChange={(e) => edit(i, { done: e.target.checked })} aria-label="Đã làm" />
            <input className="step-text" defaultValue={s.text} maxLength={500} onBlur={(e) => e.target.value !== s.text && edit(i, { text: e.target.value })} aria-label="Nội dung bước" />
            <button type="button" onClick={() => move(i, -1)} disabled={i === 0} aria-label="Lên">
              ↑
            </button>
            <button type="button" onClick={() => move(i, 1)} disabled={i === steps.length - 1} aria-label="Xuống">
              ↓
            </button>
            <button type="button" onClick={() => edit(i, { struck: !s.struck })} title={s.struck ? "Bỏ gạch" : "Gạch bỏ bước này"}>
              {s.struck ? "Bỏ gạch" : "Gạch"}
            </button>
          </li>
        ))}
      </ol>
      <form
        className="add-step"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) save([...steps, { text: draft.trim(), done: false, struck: false }]);
          setDraft("");
        }}
      >
        <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={500} placeholder="Thêm bước…" />
        <button type="submit" disabled={!draft.trim()}>
          Thêm
        </button>
      </form>
      <h4>Nội dung gốc</h4>
      {v.items.map((i) => (
        <div key={`${i.source}:${i.ref}`} className="origin">
          <div className="row">
            <b>
              {SOURCE_LABEL[i.source]} · {i.title}
            </b>
            <span className="row-tools">
              <code className="ref" title="Định danh của mục trong nguồn">{refOf(i)}</code>
              <Copy text={refOf(i)} label="Sao chép ref" />
              {http(i.link) && <Copy text={http(i.link)!} label="Sao chép link" />}
              <Copy text={() => `${i.title}\n\n${i.detail || i.summary}`} label="Sao chép nội dung gốc" />
              {http(i.link) && (
                <a href={http(i.link)!} target="_blank" rel="noopener noreferrer">
                  Mở bản gốc ↗
                </a>
              )}
            </span>
          </div>
          <div className="origin-text">{i.detail || i.summary}</div>
          {(i.source === "outlook" || i.source === "teams") && <ReadMark at={reads.marked[refOf(i)]} error={reads.errors[refOf(i)]} source={SOURCE_LABEL[i.source]} onRetry={i.source === "outlook" ? () => onRead(v.key) : undefined} />}
          {i.images.filter(http).length > 0 && (
            <div className="images">
              {i.images.filter(http).map((u, k) => (
                <a key={u} href={u} target="_blank" rel="noopener noreferrer">
                  Ảnh {k + 1} ↗
                </a>
              ))}
            </div>
          )}
        </div>
      ))}
      <div className="row actions">
        {v.state === "open" || v.state === "updated" ? (
          <>
            <button className="primary" onClick={() => onMark(v.key, { status: "done" })}>
              Đã xong
            </button>
            <button onClick={() => onMark(v.key, { status: "hidden" })}>Ẩn</button>
          </>
        ) : (
          <button onClick={() => onMark(v.key, { status: "open" })}>Mở lại</button>
        )}
      </div>
    </div>
  );
}

/** Whether opening the card marked this mail / message read in its source. */
function ReadMark({ at, error, source, onRetry }: { at?: string; error?: string; source: string; onRetry?: () => void }) {
  if (at) return <div className="read-mark ok">✓ Đã đánh dấu đã đọc trong {source}</div>;
  if (error)
    return (
      <div className="read-mark error">
        Chưa đánh dấu được đã đọc trong {source}: {error}{" "}
        {onRetry && (
          <button type="button" onClick={onRetry}>
            Thử lại
          </button>
        )}
      </div>
    );
  return <div className="read-mark muted">Đang đánh dấu đã đọc trong {source}…</div>;
}
