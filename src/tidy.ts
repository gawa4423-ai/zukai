// ととのえる：位置をなんとなく保ったまま整列する
import { Doc } from './model';
import { Measured, bundles, kindOf } from './geometry';

const GAP_X = 48;
const GAP_Y = 64;
const snap = (v: number, g: number) => Math.round(v / g) * g;

export type TidyLevel = 'weak' | 'mid';

export function tidy(doc: Doc, boxes: Map<string, Measured>, ids: string[], level: TidyLevel): Map<string, { x: number; y: number }> {
  const res = new Map<string, { x: number; y: number }>();
  const items = ids.map((id) => ({ id, b: { ...boxes.get(id)! } })).filter((i) => i.b.w);
  if (!items.length) return res;

  if (level === 'weak') {
    for (const i of items) res.set(i.id, { x: snap(i.b.x, 16), y: snap(i.b.y, 16) });
    return res;
  }

  const cx0 = items.reduce((s, i) => s + i.b.x + i.b.w / 2, 0) / items.length;
  const cy0 = items.reduce((s, i) => s + i.b.y + i.b.h / 2, 0) / items.length;

  // 1) 縦の中心が近いものを同じ行にまとめる
  const sorted = items.slice().sort((a, b) => a.b.y + a.b.h / 2 - (b.b.y + b.b.h / 2));
  const rows: (typeof items)[] = [];
  for (const it of sorted) {
    const row = rows[rows.length - 1];
    if (row) {
      const avg = row.reduce((s, r) => s + r.b.y + r.b.h / 2, 0) / row.length;
      const avgH = row.reduce((s, r) => s + r.b.h, 0) / row.length;
      if (it.b.y + it.b.h / 2 - avg <= Math.max(avgH, it.b.h) * 0.5) {
        row.push(it);
        continue;
      }
    }
    rows.push([it]);
  }

  // 2) 横の中心が近いものを同じ列とみなし、中心をそろえる
  const byX = items.slice().sort((a, b) => a.b.x + a.b.w / 2 - (b.b.x + b.b.w / 2));
  let col: typeof items = [];
  const flush = () => {
    if (col.length > 1) {
      const avg = col.reduce((s, c) => s + c.b.x + c.b.w / 2, 0) / col.length;
      for (const c of col) c.b.x = avg - c.b.w / 2;
    }
    col = [];
  };
  for (const it of byX) {
    const last = col[col.length - 1];
    if (last && Math.abs(it.b.x + it.b.w / 2 - (last.b.x + last.b.w / 2)) > 40) flush();
    col.push(it);
  }
  flush();

  // 3) 下の段のカードを、上からつながる元の中央に寄せる（1本だけ入っている場合）
  const bmap = bundles(doc);
  const index = new Map(items.map((i) => [i.id, i]));
  const incoming = new Map<string, string[][]>();
  for (const l of doc.links) {
    if (kindOf(doc, l) === 'plus' || !index.has(l.to)) continue;
    const src = bmap.get(l.from) ?? [l.from];
    if (!incoming.has(l.to)) incoming.set(l.to, []);
    const list = incoming.get(l.to)!;
    if (!list.some((g) => g.join() === src.join())) list.push(src);
  }
  for (const [to, srcs] of incoming) {
    if (srcs.length !== 1) continue;
    const parts = srcs[0].map((id) => index.get(id)?.b).filter(Boolean) as { x: number; y: number; w: number; h: number }[];
    const t = index.get(to)!;
    if (!parts.length || Math.min(...parts.map((p) => p.y)) >= t.b.y) continue;
    const l = Math.min(...parts.map((p) => p.x)), r = Math.max(...parts.map((p) => p.x + p.w));
    t.b.x = (l + r) / 2 - t.b.w / 2;
  }

  // 4) 行ごとに中心の高さをそろえ、行と行・行の中の間隔を確保する
  let prevBottom = -Infinity;
  for (const row of rows) {
    row.sort((a, b) => a.b.x - b.b.x);
    const maxH = Math.max(...row.map((r) => r.b.h));
    const avgCy = row.reduce((s, r) => s + r.b.y + r.b.h / 2, 0) / row.length;
    const top = Math.max(avgCy - maxH / 2, prevBottom + GAP_Y);
    const cy = top + maxH / 2;
    for (const r of row) r.b.y = cy - r.b.h / 2;
    for (let i = 1; i < row.length; i++) {
      const min = row[i - 1].b.x + row[i - 1].b.w + GAP_X;
      if (row[i].b.x < min) row[i].b.x = min;
    }
    prevBottom = top + maxH;
  }

  // 5) 全体の中心を元の位置に戻し、8px にそろえる
  const cx1 = items.reduce((s, i) => s + i.b.x + i.b.w / 2, 0) / items.length;
  const cy1 = items.reduce((s, i) => s + i.b.y + i.b.h / 2, 0) / items.length;
  for (const i of items) res.set(i.id, { x: snap(i.b.x + cx0 - cx1, 8), y: snap(i.b.y + cy0 - cy1, 8) });
  return res;
}
