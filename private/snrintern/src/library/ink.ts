import { type Mark } from "./store.ts";
import { line, width } from "./pages.ts";

export type Stroke = Extract<Mark, { kind: "ink" }>;
export type TextNote = Extract<Mark, { kind: "text" }>;
type Box = { left: number; top: number; right: number; bottom: number };
const paths = new WeakMap<Stroke, { path: Path2D; box: Box }>();
const font = "21px -apple-system, system-ui, sans-serif";
const ink = getComputedStyle(document.documentElement).getPropertyValue("--ink").trim();
export function style(ctx: CanvasRenderingContext2D) {
  ctx.lineCap = ctx.lineJoin = "round";
  ctx.lineWidth = 1.95;
  ctx.strokeStyle = ctx.fillStyle = ink;
  ctx.font = font;
  ctx.textBaseline = "top";
}
export function segment(ctx: CanvasRenderingContext2D, points: number[], at: number) {
  ctx.beginPath();
  ctx.moveTo(points[at], points[at + 1]);
  if (points.length === 2) ctx.lineTo(points[0] + 0.01, points[1]);
  for (let i = at + 2; i < points.length; i += 2) ctx.lineTo(points[i], points[i + 1]);
  ctx.stroke();
}

function geometry(mark: Stroke) {
  const cached = paths.get(mark);
  if (cached) return cached;
  const p = mark.points;
  const box = { left: p[0], top: p[1], right: p[0], bottom: p[1] };
  const path = new Path2D();
  path.moveTo(p[0], p[1]);
  if (p.length === 2) path.lineTo(p[0] + 0.01, p[1]);
  for (let i = 2; i < p.length; i += 2) {
    path.lineTo(p[i], p[i + 1]);
    box.left = Math.min(box.left, p[i]);
    box.right = Math.max(box.right, p[i]);
    box.top = Math.min(box.top, p[i + 1]);
    box.bottom = Math.max(box.bottom, p[i + 1]);
  }
  const result = { path, box };
  paths.set(mark, result);
  return result;
}
const wrapped = new WeakMap<TextNote, string[]>();
function lines(m: TextNote, ctx: CanvasRenderingContext2D) {
  const saved = wrapped.get(m);
  if (saved) return saved;
  const rows: string[] = [],
    max = Math.max(120, width - m.x - 16);
  for (const paragraph of m.text.split("\n")) {
    let row = "";
    for (const part of paragraph.split(/(\s+)/)) {
      if (row && ctx.measureText(row + part).width > max) {
        rows.push(row.trimEnd());
        row = "";
      }
      if (ctx.measureText(part).width > max) {
        for (const letter of part) {
          if (ctx.measureText(row + letter).width > max) {
            rows.push(row);
            row = "";
          }
          row += letter;
        }
      } else row += part;
    }
    rows.push(row);
  }
  wrapped.set(m, rows);
  return rows;
}

export function paint(ctx: CanvasRenderingContext2D, marks: Mark[], area?: Box, skip?: string) {
  style(ctx);
  for (const m of marks) {
    if (m.id === skip) continue;
    if (m.kind === "text") {
      lines(m, ctx).forEach((row, i) => ctx.fillText(row, m.x, m.y + line * i + 5));
    } else {
      const { path, box } = geometry(m);
      if (area && (box.right < area.left || box.bottom < area.top || box.left > area.right || box.top > area.bottom))
        continue;
      ctx.stroke(path);
    }
  }
}

export function hit(m: Mark, x: number, y: number, radius: number, ctx: CanvasRenderingContext2D) {
  if (m.kind === "text") {
    ctx.font = font;
    const rows = lines(m, ctx);
    const row = rows[Math.floor((y - m.y) / line)];
    return row !== undefined && x >= m.x - radius && x <= m.x + ctx.measureText(row).width + radius;
  }
  const { box } = geometry(m);
  if (box.left > x + radius || box.right < x - radius || box.top > y + radius || box.bottom < y - radius) return false;
  const p = m.points;
  if (Math.hypot(x - p[0], y - p[1]) <= radius) return true;
  for (let i = 2; i < p.length; i += 2) {
    const a = x - p[i - 2],
      b = y - p[i - 1],
      dx = p[i] - p[i - 2],
      dy = p[i + 1] - p[i - 1];
    const t = Math.max(0, Math.min(1, (a * dx + b * dy) / (dx * dx + dy * dy || 1)));
    if ((a - t * dx) ** 2 + (b - t * dy) ** 2 <= radius ** 2) return true;
  }
  return false;
}
