import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { TOUR } from "../src/tour.ts";

test("every tour step points at an anchor and a tab that exist in App.tsx", () => {
  // Anchors live in App.tsx and the panels it renders (Config.tsx repo form, Prep.tsx general prep).
  const app = ["App.tsx", "Config.tsx", "Prep.tsx"].map((f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")).join("\n");
  for (const s of TOUR) {
    assert.ok(app.includes(`data-tour="${s.el}"`), `thiếu data-tour="${s.el}"`);
    if (s.tab) assert.ok(app.includes(`setTab("${s.tab}")`) || app.includes(`tab === "${s.tab}"`), `thiếu tab ${s.tab}`);
  }
  assert.ok(app.includes("startTour((t, select)"), "the tour can switch tabs and select a node");
  // The tour describes the current rules (milestone-1 §5, Thành 2026-11-29), not the old "merge everything" one.
  const text = TOUR.map((s) => s.text).join(" ");
  for (const must of ["Quy tắc chung", "Liên quan", "chưa đọc", "Bỏ qua người gửi", "Eisenhower", "Xuất Markdown", "đánh dấu đã đọc", "Trình duyệt đã đăng nhập", "kiểm sức khoẻ", "Lưu trữ", "Chuẩn bị việc", "Nháp chờ duyệt", "Nội dung do AI", "worktree", "Figma"]) {
    assert.ok(text.includes(must) || TOUR.some((s) => s.title.includes(must)), `tour thiếu: ${must}`);
  }
  assert.ok(!/gộp trùng giữa các nguồn/.test(text));
});
