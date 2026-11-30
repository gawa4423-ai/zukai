// ととのえる：位置をなんとなく保ったまま整列する
import { Doc } from './model';
import { Measured, bundles, kindOf } from './geometry';

const GAP_X = 48;
const GAP_Y = 64;
const snap = (v: number, g: number) => Math.round(v / g) * g;

export type TidyLevel = 'weak' | 'mid' | 'strong';

export function tidy(doc: Doc, boxes: Map<string, Measured>, ids: string[], level: TidyLevel): Map<string, { x: number; y: number }> {
  const res = new Map<string, { x: number; y: number }>();
  const items = ids.map((id) => ({ id, b: { ...boxes.get(id)! } })).filter((i) => i.b.w);
  if (!items.length) return res;

  if (level === 'weak') {
    for (const i of items) res.set(i.id, { x: snap(i.b.x, 16), y: snap(i.b.y, 16) });
    return res;
  }
  if (level === 'strong') return tidyStrong(doc, items);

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

// 強：線の向きから段を決めて並べ直す（左右の順番はできるだけ元のまま）
function tidyStrong(doc: Doc, items: { id: string; b: { x: number; y: number; w: number; h: number } }[]): Map<string, { x: number; y: number }> {
  const res = new Map<string, { x: number; y: number }>();
  const index = new Map(items.map((i) => [i.id, i]));
  const bmap = bundles(doc);
  // ＋の束を1つのまとまりとして扱う
  const groupOf = new Map<string, string>();
  const groups = new Map<string, string[]>();
  for (const i of items) {
    const g = (bmap.get(i.id) ?? [i.id]).filter((id) => index.has(id));
    const key = g.slice().sort()[0];
    groupOf.set(i.id, key);
    groups.set(key, g);
  }
  const preds = new Map<string, Set<string>>();
  const linked = new Set<string>();
  for (const l of doc.links) {
    if (kindOf(doc, l) === 'plus') continue;
    const a = groupOf.get(l.from), b = groupOf.get(l.to);
    if (!a || !b || a === b) continue;
    if (!preds.has(b)) preds.set(b, new Set());
    preds.get(b)!.add(a);
    linked.add(a);
    linked.add(b);
  }
  // つながりのないカードは動かさない
  for (const i of items) if (!linked.has(groupOf.get(i.id)!)) res.set(i.id, { x: snap(i.b.x, 8), y: snap(i.b.y, 8) });
  const keys = [...groups.keys()].filter((k) => linked.has(k));
  if (!keys.length) return res;

  const cx0 = keys.reduce((s, k) => s + center(groups.get(k)!, index).x, 0) / keys.length;
  const cy0 = keys.reduce((s, k) => s + center(groups.get(k)!, index).y, 0) / keys.length;

  // 段（いちばん長い経路の長さ）。ループがあっても止まるように回数を区切る
  const layer = new Map(keys.map((k) => [k, 0]));
  for (let n = 0; n < keys.length; n++) {
    let changed = false;
    for (const k of keys) {
      for (const p of preds.get(k) ?? []) {
        const v = (layer.get(p) ?? 0) + 1;
        if (v > layer.get(k)! && v < keys.length) {
          layer.set(k, v);
          changed = true;
        }
      }
    }
    if (!changed) break;
  }
  const rows: string[][] = [];
  for (const k of keys) (rows[layer.get(k)!] ??= []).push(k);

  let y = 0;
  const placed = new Map<string, number>(); // まとまりの中心x
  for (const row of rows.filter(Boolean)) {
    // 上の段からの位置の平均（なければ元の位置）で左右の順番を決める
    const want = (k: string) => {
      const ps = [...(preds.get(k) ?? [])].filter((p) => placed.has(p));
      return ps.length ? ps.reduce((s, p) => s + placed.get(p)!, 0) / ps.length : center(groups.get(k)!, index).x - cx0;
    };
    row.sort((a, b) => want(a) - want(b) || center(groups.get(a)!, index).x - center(groups.get(b)!, index).x);
    const widths = row.map((k) => {
      const cs = groups.get(k)!.map((id) => index.get(id)!.b);
      return cs.reduce((s, c) => s + c.w, 0) + GAP_X * (cs.length - 1);
    });
    const total = widths.reduce((s, w) => s + w, 0) + 80 * (row.length - 1);
    // 段の中心を、上の段から望まれる位置の平均に合わせる
    const wantC = row.reduce((s, k) => s + want(k), 0) / row.length;
    let x = wantC - total / 2;
    const rowH = Math.max(...row.flatMap((k) => groups.get(k)!.map((id) => index.get(id)!.b.h)));
    row.forEach((k, i) => {
      const cards = groups.get(k)!.map((id) => index.get(id)!).sort((a, b) => a.b.x - b.b.x);
      let cxp = x;
      for (const c of cards) {
        c.b.x = cxp;
        c.b.y = y + (rowH - c.b.h) / 2;
        cxp += c.b.w + GAP_X;
      }
      placed.set(k, x + widths[i] / 2);
      x += widths[i] + 80;
    });
    y += rowH + GAP_Y + 16;
  }
  const ks = keys.flatMap((k) => groups.get(k)!);
  const cx1 = ks.reduce((s, id) => s + index.get(id)!.b.x + index.get(id)!.b.w / 2, 0) / ks.length;
  const cy1 = ks.reduce((s, id) => s + index.get(id)!.b.y + index.get(id)!.b.h / 2, 0) / ks.length;
  for (const id of ks) {
    const b = index.get(id)!.b;
    res.set(id, { x: snap(b.x + cx0 - cx1, 8), y: snap(b.y + cy0 - cy1, 8) });
  }
  return res;
}

function center(ids: string[], index: Map<string, { b: { x: number; y: number; w: number; h: number } }>) {
  const bs = ids.map((id) => index.get(id)!.b);
  const l = Math.min(...bs.map((b) => b.x)), r = Math.max(...bs.map((b) => b.x + b.w));
  const t = Math.min(...bs.map((b) => b.y)), btm = Math.max(...bs.map((b) => b.y + b.h));
  return { x: (l + r) / 2, y: (t + btm) / 2 };
}
