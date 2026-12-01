/**
 * The three blocks (Thành, 2026-12-01): left column = graph over the Chi tiết / Cấu hình / Đăng nhập tabs, right column =
 * the to-do output. Both dividers drag (mouse, touch, arrow keys) and carry buttons that fold one side away; sizes are
 * remembered in this browser only.
 */
import { useRef, useState, type ReactNode } from "react";

const KEY = "agenthub.layout";
type Sizes = { cols: number; rows: number };
type Fold = "left" | "right" | "top" | "bottom" | null;
const DEFAULT: Sizes = { cols: 56, rows: 56 };
const clamp = (n: number) => Math.min(85, Math.max(15, n));

function load(): Sizes {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<Sizes> | null;
    return { cols: clamp(Number(s?.cols) || DEFAULT.cols), rows: clamp(Number(s?.rows) || DEFAULT.rows) };
  } catch {
    return DEFAULT;
  }
}
function save(s: Sizes) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {}
}

/** One divider. `dir` "v" splits columns (drag left/right), "h" splits rows. */
function Divider({ dir, value, onChange, fold, onFold, labels }: {
  dir: "v" | "h";
  value: number;
  onChange: (n: number) => void;
  fold: Fold;
  onFold: (f: Fold) => void;
  labels: [string, string];
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [a, b] = dir === "v" ? (["left", "right"] as const) : (["top", "bottom"] as const);
  const move = (e: React.PointerEvent) => {
    const box = ref.current?.parentElement?.getBoundingClientRect();
    if (!box || !(e.buttons & 1)) return;
    onChange(clamp(dir === "v" ? ((e.clientX - box.left) / box.width) * 100 : ((e.clientY - box.top) / box.height) * 100));
  };
  return (
    <div
      ref={ref}
      className={`divider ${dir}`}
      role="separator"
      aria-orientation={dir === "v" ? "vertical" : "horizontal"}
      aria-valuenow={Math.round(value)}
      aria-valuemin={15}
      aria-valuemax={85}
      tabIndex={0}
      title="Kéo để đổi kích thước"
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        if (fold) onFold(null);
      }}
      onPointerMove={move}
      onKeyDown={(e) => {
        const step = e.key === (dir === "v" ? "ArrowLeft" : "ArrowUp") ? -5 : e.key === (dir === "v" ? "ArrowRight" : "ArrowDown") ? 5 : 0;
        if (step) (e.preventDefault(), onFold(null), onChange(clamp(value + step)));
      }}
    >
      <button type="button" className="fold" aria-pressed={fold === a} title={fold === a ? `Hiện lại ${labels[0]}` : `Thu gọn ${labels[0]}`} onClick={() => onFold(fold === a ? null : a)}>
        {dir === "v" ? (fold === a ? "▶" : "◀") : fold === a ? "▼" : "▲"}
      </button>
      <button type="button" className="fold" aria-pressed={fold === b} title={fold === b ? `Hiện lại ${labels[1]}` : `Thu gọn ${labels[1]}`} onClick={() => onFold(fold === b ? null : b)}>
        {dir === "v" ? (fold === b ? "◀" : "▶") : fold === b ? "▲" : "▼"}
      </button>
    </div>
  );
}

export function Workspace({ graph, panel, output }: { graph: ReactNode; panel: ReactNode; output: ReactNode }) {
  const [sizes, setSizes] = useState(load);
  const [colFold, setColFold] = useState<Fold>(null);
  const [rowFold, setRowFold] = useState<Fold>(null);
  const set = (next: Partial<Sizes>) => setSizes((s) => {
    const v = { ...s, ...next };
    save(v);
    return v;
  });
  const cols = colFold === "left" ? "0px 10px minmax(0, 1fr)" : colFold === "right" ? "minmax(0, 1fr) 10px 0px" : `minmax(0, ${sizes.cols}fr) 10px minmax(0, ${100 - sizes.cols}fr)`;
  const rows = rowFold === "top" ? "0px 10px minmax(0, 1fr)" : rowFold === "bottom" ? "minmax(0, 1fr) 10px 0px" : `minmax(0, ${sizes.rows}fr) 10px minmax(0, ${100 - sizes.rows}fr)`;
  return (
    <div className="workspace" style={{ gridTemplateColumns: cols }}>
      <div className="left" style={{ gridTemplateRows: rows }}>
        <div className={`block${rowFold === "top" ? " folded" : ""}`}>{graph}</div>
        <Divider dir="h" value={sizes.rows} onChange={(rows) => set({ rows })} fold={rowFold} onFold={setRowFold} labels={["sơ đồ", "tab chi tiết"]} />
        <div className={`block${rowFold === "bottom" ? " folded" : ""}`}>{panel}</div>
      </div>
      <Divider dir="v" value={sizes.cols} onChange={(cols) => set({ cols })} fold={colFold} onFold={setColFold} labels={["sơ đồ và tab", "việc cần làm"]} />
      <div className={`block${colFold === "right" ? " folded" : ""}`}>{output}</div>
    </div>
  );
}
