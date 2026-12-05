/** Check việc output: to-do cards (milestone-1 §5). Click a card for the original content, links and its todo list. */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Copy } from "./Copy.tsx";
import { refOf } from "@agenthub/core/brief";
import { archived, cardMarkdown, highlight, QUADRANT_LABEL, senderRules, sinceLabel, SOURCE_LABEL, viewCards, type CardView, type TodoStep } from "@agenthub/core/cards";
import type { Reads, Snapshot } from "./state.ts";

type Filter = "todo" | "other" | "archive";
const FILTER_LABEL: Record<Filter, string> = { todo: "Cần làm", other: "Mục khác", archive: "Lưu trữ" };
type MarkChange = { status?: "open" | "done" | "hidden"; todos?: TodoStep[]; forget?: true };
const http = (u: string | null) => (u && /^https?:\/\//i.test(u) ? u : null);
const isMail = (v: CardView) => v.items.some((i) => i.source === "outlook" || i.source === "teams");

export function Cards({
  snap,
  running,
  onMark,
  onRead,
  onExport,
  onSender,
  prep,
}: {
  snap: Snapshot;
  running: boolean;
  onMark: (key: string, change: MarkChange) => void;
  /** Milestone 2: the "Chuẩn bị việc" panel of an open card. */
  prep?: (v: CardView) => ReactNode;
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
  const pick: Record<Exclude<Filter, "archive">, CardView[]> = {
    todo: views.filter((v) => v.isTodo && !v.phishing && (v.state === "open" || v.state === "updated")),
    other: views.filter((v) => !v.isTodo && !v.phishing && v.state === "open"),
  };
  // Lưu trữ (milestone-2 §6): every card marked done / hidden, from its snapshot, also after later runs drop it.
  const archive = archived(snap.cardStates);
  const count: Record<Filter, number> = { todo: pick.todo.length, other: pick.other.length, archive: archive.length };
  const list = filter === "archive" ? [] : pick[filter];
  // Every unread mail / chat is listed (Thành, 2026-11-29); the ones that are not to-dos sit in a compact list.
  const unread = filter === "todo" ? pick.other.filter((v) => v.state === "open" && v.items.some((i) => i.source === "outlook" || i.source === "teams")) : [];

  return (
    <div className="cards">
      <div className="cards-head">
        <b>Việc cần làm</b>
        <nav className="filters" role="tablist">
          {(Object.keys(FILTER_LABEL) as Filter[]).map((f) => (
            <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)}>
              {FILTER_LABEL[f]} <span className="count">{count[f]}</span>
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
      {filter === "archive" && <Archive items={archive} onMark={onMark} />}
      {filter !== "archive" && list.length === 0 && <p className="muted">Không có mục nào.</p>}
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
            prep={prep}
            links={v.related.map((r) => ({ ref: r, card: views.find((x) => x.items.some((i) => refOf(i) === r)) }))}
            onOpen={(key) => {
              const target = views.find((x) => x.key === key);
              if (target) setFilter(target.state === "done" || target.state === "hidden" ? "archive" : target.isTodo ? "todo" : "other");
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
                      title="Ẩn khỏi danh sách này (vào Lưu trữ) và đánh dấu đã đọc trong Outlook / Teams"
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
  prep,
}: {
  v: CardView;
  open: boolean;
  onToggle: () => void;
  onMark: (key: string, change: MarkChange) => void;
  reads: Reads;
  onRead: (key: string) => void;
  /** Items this card is only about (separate cards). */
  links: Link[];
  onOpen: (key: string) => void;
  prep?: (v: CardView) => ReactNode;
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
      {open && <CardDetail v={v} onMark={onMark} reads={reads} onRead={onRead} prep={prep} />}
    </li>
  );
}

/** Text with work item / PR numbers, dates, people and deadline words tinted, for skimming (milestone-2 §6). */
export function Marked({ text, people = [] }: { text: string; people?: string[] }) {
  return (
    <>
      {highlight(text, people).map((p, i) => (p.mark ? <mark key={i} className={`hl ${p.mark}`}>{p.text}</mark> : p.text))}
    </>
  );
}

function CardDetail({
  v,
  onMark,
  reads,
  onRead,
  prep,
}: {
  v: CardView;
  onMark: (key: string, change: MarkChange) => void;
  reads: Reads;
  onRead: (key: string) => void;
  prep?: (v: CardView) => ReactNode;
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
  const people = [...new Set(v.items.map((i) => i.from).filter((f): f is string => !!f))];
  return (
    <div className="card-detail">
      {/* Skim first: what to do, why, by when, who waits (Thành, 2026-12-03). */}
      <section className="need" aria-label="Cần làm">
        <div className="row">
          <span className="sec-label">Cần làm</span>
          <Copy text={() => cardMarkdown(v)} label="Sao chép card (Markdown)" />
        </div>
        <p className="need-title">{v.title}</p>
        {v.reason && <p className="need-why">{v.reason}</p>}
        <div className="need-chips">
          {v.dueDate && <span className="chip due">Hạn {v.dueDate.slice(0, 10)}</span>}
          {people.length > 0 && <span className="chip who">Chờ: {people.join(", ")}</span>}
          {v.priority !== null && <span className="chip">P{v.priority}</span>}
        </div>
      </section>
      <section>
        <span className="sec-label">Todo</span>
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
      </section>
      {prep?.(v)}
      <section>
        <span className="sec-label">Nguồn · nội dung gốc</span>
        {v.items.map((i) => (
          <div key={`${i.source}:${i.ref}`} className="origin">
            <div className="row">
              <b>
                <span className="chip src">{SOURCE_LABEL[i.source]}</span> {i.title}
                {i.from && <span className="muted"> · {i.from}</span>}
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
            <div className="origin-text">
              <Marked text={i.detail || i.summary} people={people} />
            </div>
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
      </section>
      <div className="row actions">
        {v.state === "open" || v.state === "updated" ? (
          <>
            <button className="primary" onClick={() => onMark(v.key, { status: "done" })} title="Chuyển vào Lưu trữ">
              Đã xong
            </button>
            <button onClick={() => onMark(v.key, { status: "hidden" })} title="Chuyển vào Lưu trữ">
              Ẩn
            </button>
          </>
        ) : (
          <button onClick={() => onMark(v.key, { status: "open" })}>Mở lại</button>
        )}
      </div>
    </div>
  );
}

/** Lưu trữ: cards marked done / hidden, from their snapshots; search, filter, open again, forget. */
function Archive({ items, onMark }: { items: ReturnType<typeof archived>; onMark: (key: string, change: MarkChange) => void }) {
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<"all" | "done" | "hidden">("all");
  const [source, setSource] = useState("all");
  const [open, setOpen] = useState<string | null>(null);
  const needle = q.trim().toLowerCase();
  const shown = items.filter(
    (a) =>
      (status === "all" || a.status === status) &&
      (source === "all" || a.snapshot.sources.includes(source as never)) &&
      (!needle || [a.snapshot.title, a.snapshot.summary, ...a.snapshot.refs, ...a.snapshot.items.map((i) => i.detail)].some((t) => t.toLowerCase().includes(needle))),
  );
  const sources = [...new Set(items.flatMap((a) => a.snapshot.sources))];
  return (
    <div className="archive">
      <div className="row archive-filters">
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Tìm trong lưu trữ…" aria-label="Tìm trong lưu trữ" />
        <select value={status} onChange={(e) => setStatus(e.target.value as never)} aria-label="Trạng thái">
          <option value="all">Đã xong + Đã ẩn</option>
          <option value="done">Đã xong</option>
          <option value="hidden">Đã ẩn</option>
        </select>
        <select value={source} onChange={(e) => setSource(e.target.value)} aria-label="Nguồn">
          <option value="all">Mọi nguồn</option>
          {sources.map((x) => (
            <option key={x} value={x}>
              {SOURCE_LABEL[x]}
            </option>
          ))}
        </select>
      </div>
      {shown.length === 0 && <p className="muted">{items.length ? "Không có mục khớp." : "Chưa có card nào. Bấm Đã xong hoặc Ẩn trên một card để lưu vào đây."}</p>}
      <ul className="card-list">
        {shown.map((a) => (
          <li key={a.key} className={`card archived${open === a.key ? " open" : ""}`}>
            <button className="card-sum" aria-expanded={open === a.key} onClick={() => setOpen(open === a.key ? null : a.key)}>
              <div className="labels">
                <span className={`chip state-${a.status}`}>{a.status === "done" ? "Đã xong" : "Đã ẩn"}</span>
                {a.snapshot.sources.map((x) => (
                  <span key={x} className="chip src">
                    {SOURCE_LABEL[x]}
                  </span>
                ))}
                <span className="muted">{new Date(a.at).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}</span>
              </div>
              <div className="card-title">{a.snapshot.title}</div>
              <div className="muted">{a.snapshot.summary}</div>
            </button>
            {open === a.key && (
              <div className="card-detail">
                {a.snapshot.items.map((i) => (
                  <div key={`${i.source}:${i.ref}`} className="origin">
                    <div className="row">
                      <b>
                        <span className="chip src">{SOURCE_LABEL[i.source]}</span> {i.title}
                      </b>
                      <span className="row-tools">
                        <code className="ref">{`${i.source}:${i.ref}`}</code>
                        <Copy text={() => `${i.title}\n\n${i.detail}`} label="Sao chép nội dung gốc" />
                        {http(i.link) && (
                          <a href={http(i.link)!} target="_blank" rel="noopener noreferrer">
                            Mở bản gốc ↗
                          </a>
                        )}
                      </span>
                    </div>
                    <div className="origin-text">
                      <Marked text={i.detail} people={a.snapshot.from} />
                    </div>
                  </div>
                ))}
                {a.todos && a.todos.length > 0 && (
                  <ol className="steps">
                    {a.todos.map((s, k) => (
                      <li key={k} className={s.struck ? "struck" : s.done ? "done" : ""}>
                        {s.done ? "[x]" : "[ ]"} {s.text}
                      </li>
                    ))}
                  </ol>
                )}
                <div className="row actions">
                  <button onClick={() => onMark(a.key, { status: "open" })}>Mở lại</button>
                  <button className="danger" onClick={() => confirm("Xoá bản ghi này khỏi Lưu trữ? Không khôi phục được.") && onMark(a.key, { forget: true })}>
                    Xoá bản ghi
                  </button>
                </div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Whether opening the card marked this mail / message read in its source. */
function ReadMark({ at, error, source, onRetry }: { at?: string; error?: string; source: string; onRetry?: () => void }) {
  if (at) return <div className="read-mark ok">Đã đánh dấu đã đọc trong {source}</div>;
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
