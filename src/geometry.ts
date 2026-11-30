// カードの自動サイズと、線の経路の計算
import { Card, Doc, LabelFmt, Link, LinkKind, SIZE_SPEC, Size, ruleKind } from './model';

export const FONT = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic", system-ui, sans-serif';
export const MAX_CHARS = 16;
const GRID = 8;

export interface Box { x: number; y: number; w: number; h: number }
export interface Measured extends Box { lines: string[]; size: Size; tagW: number; head: number }

const ctx = document.createElement('canvas').getContext('2d')!;
function textW(s: string, fs: number, bold: boolean): number {
  ctx.font = `${bold ? 700 : 500} ${fs}px ${FONT}`;
  return ctx.measureText(s).width;
}

const NO_START = '、。，．）」』】〕〉》！？ー〜ぁぃぅぇぉっゃゅょァィゥェォッャュョ…・：；';

function wrap(text: string, maxW: number, fs: number, bold: boolean): string[] {
  const out: string[] = [];
  for (const para of (text || ' ').split('\n')) {
    let line = '';
    for (const ch of Array.from(para)) {
      const next = line + ch;
      if (line && textW(next, fs, bold) > maxW) {
        if (NO_START.includes(ch)) {
          // 行頭禁則：前の行にぶら下げる
          out.push(next);
          line = '';
          continue;
        }
        out.push(line);
        line = ch;
      } else {
        line = next;
      }
    }
    out.push(line);
  }
  return out;
}

const ceilGrid = (v: number) => Math.ceil(v / GRID) * GRID;

export function labelOf(doc: Doc, id: string): LabelFmt {
  return doc.labels.find((l) => l.id === id) ?? doc.labels[0];
}

export function sizeOf(doc: Doc, c: Card): Size {
  return c.size ?? labelOf(doc, c.label).size;
}

export function measure(doc: Doc, c: Card): Measured {
  const lab = labelOf(doc, c.label);
  const size = sizeOf(doc, c);
  const sp = SIZE_SPEC[size];
  const bold = lab.bold;
  const tagW = textW(lab.name, 12, true) + 20;
  const head = lab.tag === 'chip' ? 28 : lab.tag === 'band' ? 26 : 0;
  const maxW = c.fixedWidth ? c.fixedWidth - sp.ph * 2 : sp.fs * MAX_CHARS;
  const lines = wrap(c.text, maxW, sp.fs, bold);
  const widest = Math.max(...lines.map((l) => textW(l, sp.fs, bold)));
  let w = c.fixedWidth ?? ceilGrid(Math.max(widest + sp.ph * 2 + 4, sp.fs * 6 + sp.ph * 2, tagW + 24));
  if (lab.shape === 'pill') w = ceilGrid(w + sp.fs);
  const h = ceilGrid(lines.length * sp.lh + sp.pv * 2 + head + 4);
  return { x: c.x, y: c.y, w, h, lines, size, tagW, head };
}

// ＋でつながったカードのまとまり（束）
export function bundles(doc: Doc): Map<string, string[]> {
  const parent = new Map<string, string>();
  const find = (a: string): string => {
    let p = parent.get(a) ?? a;
    while (p !== (parent.get(p) ?? p)) p = parent.get(p) ?? p;
    return p;
  };
  for (const c of doc.cards) parent.set(c.id, c.id);
  for (const l of doc.links) {
    if (kindOf(doc, l) !== 'plus') continue;
    const a = find(l.from), b = find(l.to);
    if (a !== b) parent.set(a, b);
  }
  const groups = new Map<string, string[]>();
  for (const c of doc.cards) {
    const r = find(c.id);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r)!.push(c.id);
  }
  const byCard = new Map<string, string[]>();
  for (const g of groups.values()) for (const id of g) byCard.set(id, g);
  return byCard;
}

export function kindOf(doc: Doc, l: Link): LinkKind {
  if (l.kind) return l.kind;
  const a = doc.cards.find((c) => c.id === l.from);
  const b = doc.cards.find((c) => c.id === l.to);
  if (!a || !b) return 'arrow';
  return ruleKind(doc, a.label, b.label);
}

function union(boxes: Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x)), y = Math.min(...boxes.map((b) => b.y));
  const r = Math.max(...boxes.map((b) => b.x + b.w)), btm = Math.max(...boxes.map((b) => b.y + b.h));
  return { x, y, w: r - x, h: btm - y };
}

type Side = 'top' | 'bottom' | 'left' | 'right';

export interface Route {
  link: Link;
  kind: LinkKind;
  main: string; // 主線のパス
  stubs: string; // 束のまとめ線
  head: string | null; // 矢印の頭（三角形）
  label: { x: number; y: number } | null;
  plus: { x: number; y: number } | null;
}

function point(b: Box, side: Side, f: number): [number, number] {
  switch (side) {
    case 'top': return [b.x + b.w * f, b.y];
    case 'bottom': return [b.x + b.w * f, b.y + b.h];
    case 'left': return [b.x, b.y + b.h * f];
    case 'right': return [b.x + b.w, b.y + b.h * f];
  }
}
const opposite: Record<Side, Side> = { top: 'bottom', bottom: 'top', left: 'right', right: 'left' };
const normal: Record<Side, [number, number]> = { top: [0, -1], bottom: [0, 1], left: [-1, 0], right: [1, 0] };

export function routes(doc: Doc, boxes: Map<string, Measured>): Route[] {
  const bmap = bundles(doc);
  const out: Route[] = [];
  interface Plan { link: Link; kind: LinkKind; src: Box; srcCards: string[]; dst: Box; sSide: Side; tSide: Side; srcKey: string }
  const plans: Plan[] = [];

  for (const l of doc.links) {
    const a = boxes.get(l.from), b = boxes.get(l.to);
    if (!a || !b) continue;
    const kind = kindOf(doc, l);
    if (kind === 'plus') {
      // ＋は線を引かず、向かい合う辺のあいだに記号を置く
      const ac = [a.x + a.w / 2, a.y + a.h / 2], bc = [b.x + b.w / 2, b.y + b.h / 2];
      const dx = bc[0] - ac[0], dy = bc[1] - ac[1];
      let p: [number, number];
      if (Math.abs(dx) * 0.6 >= Math.abs(dy)) {
        const [l1, l2] = dx > 0 ? [a, b] : [b, a];
        p = [(l1.x + l1.w + l2.x) / 2, (Math.max(l1.y, l2.y) + Math.min(l1.y + l1.h, l2.y + l2.h)) / 2];
        if (Math.min(l1.y + l1.h, l2.y + l2.h) < Math.max(l1.y, l2.y)) p[1] = (ac[1] + bc[1]) / 2;
      } else {
        const [t1, t2] = dy > 0 ? [a, b] : [b, a];
        p = [(ac[0] + bc[0]) / 2, (t1.y + t1.h + t2.y) / 2];
      }
      out.push({ link: l, kind, main: '', stubs: '', head: null, label: null, plus: { x: p[0], y: p[1] } });
      continue;
    }
    const group = bmap.get(l.from) ?? [l.from];
    const srcCards = group.length > 1 ? group : [l.from];
    const src = srcCards.length > 1 ? union(srcCards.map((id) => boxes.get(id)!).filter(Boolean)) : a;
    const sc = [src.x + src.w / 2, src.y + src.h / 2], tc = [b.x + b.w / 2, b.y + b.h / 2];
    const dx = tc[0] - sc[0], dy = tc[1] - sc[1];
    let sSide: Side;
    if (Math.abs(dy) >= Math.abs(dx) * 0.6) sSide = dy > 0 ? 'bottom' : 'top';
    else sSide = dx > 0 ? 'right' : 'left';
    plans.push({ link: l, kind, src, srcCards, dst: b, sSide, tSide: opposite[sSide], srcKey: srcCards.slice().sort().join('|') });
  }

  // 同じ辺に複数の線が出入りするときは、位置を等間隔にずらす
  const fracs = new Map<string, number>();
  const spread = (key: (p: Plan) => string, along: (p: Plan) => number, tag: string) => {
    const groups = new Map<string, Plan[]>();
    for (const p of plans) {
      const k = key(p);
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k)!.push(p);
    }
    for (const g of groups.values()) {
      g.sort((p, q) => along(p) - along(q));
      g.forEach((p, i) => fracs.set(tag + p.link.id, (i + 1) / (g.length + 1)));
    }
  };
  const horiz = (s: Side) => s === 'top' || s === 'bottom';
  spread((p) => p.link.to + ':' + p.tSide, (p) => (horiz(p.tSide) ? p.src.x + p.src.w / 2 : p.src.y + p.src.h / 2), 't');
  spread((p) => p.srcKey + ':' + p.sSide, (p) => (horiz(p.sSide) ? p.dst.x + p.dst.w / 2 : p.dst.y + p.dst.h / 2), 's');

  for (const p of plans) {
    const fs = fracs.get('s' + p.link.id) ?? 0.5, ft = fracs.get('t' + p.link.id) ?? 0.5;
    let stubs = '';
    let s: [number, number];
    if (p.srcCards.length > 1) {
      const cards = p.srcCards.map((id) => boxes.get(id)!);
      if (horiz(p.sSide)) {
        // 各カードから短い線を下ろし、横線でまとめる
        const down = p.sSide === 'bottom';
        const edge = down ? Math.max(...cards.map((c) => c.y + c.h)) + 16 : Math.min(...cards.map((c) => c.y)) - 16;
        const xs = cards.map((c) => c.x + c.w / 2);
        for (const c of cards) stubs += `M ${c.x + c.w / 2} ${down ? c.y + c.h : c.y} L ${c.x + c.w / 2} ${edge} `;
        stubs += `M ${Math.min(...xs)} ${edge} L ${Math.max(...xs)} ${edge}`;
        // 束全体の幅の中で位置を決め、まとめ線の範囲に収める
        s = [Math.max(Math.min(...xs), Math.min(Math.max(...xs), p.src.x + p.src.w * fs)), edge];
      } else {
        // 横に出すときは、その側の一番外のカードから
        const c = p.sSide === 'right' ? cards.reduce((m, c) => (c.x + c.w > m.x + m.w ? c : m)) : cards.reduce((m, c) => (c.x < m.x ? c : m));
        s = point(c, p.sSide, 0.5);
      }
    } else {
      s = point(p.src, p.sSide, fs);
    }
    const t = point(p.dst, p.tSide, ft);
    // ほぼまっすぐなら、まっすぐにそろえる
    if (p.link.curve === 'straight') {
      if (horiz(p.sSide) && Math.abs(s[0] - t[0]) < 14 && t[0] > p.dst.x + 8 && t[0] < p.dst.x + p.dst.w - 8) t[0] = s[0];
      if (!horiz(p.sSide) && Math.abs(s[1] - t[1]) < 14 && t[1] > p.dst.y + 8 && t[1] < p.dst.y + p.dst.h - 8) t[1] = s[1];
    }
    const hasHead = p.kind === 'arrow';
    const [nx, ny] = normal[p.tSide];
    let main = '';
    let dir: [number, number];
    const curve = p.link.curve;
    if (curve === 'elbow') {
      const pts: [number, number][] = [s];
      if (horiz(p.sSide)) {
        const my = (s[1] + t[1]) / 2;
        pts.push([s[0], my], [t[0], my]);
      } else {
        const mx = (s[0] + t[0]) / 2;
        pts.push([mx, s[1]], [mx, t[1]]);
      }
      pts.push(t);
      dir = [-nx, -ny];
      if (hasHead) pts[pts.length - 1] = [t[0] + nx * 12, t[1] + ny * 12];
      main = 'M ' + pts.map((q) => `${q[0]} ${q[1]}`).join(' L ');
    } else if (curve === 'bezier') {
      const d = Math.max(30, Math.hypot(t[0] - s[0], t[1] - s[1]) * 0.4);
      const [sx, sy] = normal[p.sSide];
      const end: [number, number] = hasHead ? [t[0] + nx * 12, t[1] + ny * 12] : t;
      main = `M ${s[0]} ${s[1]} C ${s[0] + sx * d} ${s[1] + sy * d}, ${t[0] + nx * d} ${t[1] + ny * d}, ${end[0]} ${end[1]}`;
      dir = [-nx, -ny];
    } else {
      const len = Math.hypot(t[0] - s[0], t[1] - s[1]) || 1;
      dir = [(t[0] - s[0]) / len, (t[1] - s[1]) / len];
      const end = hasHead ? [t[0] - dir[0] * 12, t[1] - dir[1] * 12] : t;
      main = `M ${s[0]} ${s[1]} L ${end[0]} ${end[1]}`;
    }
    let head: string | null = null;
    if (hasHead) {
      const [ux, uy] = dir, px = -uy, py = ux;
      const bx = t[0] - ux * 15, by = t[1] - uy * 15;
      head = `M ${t[0]} ${t[1]} L ${bx + px * 8} ${by + py * 8} L ${bx - px * 8} ${by - py * 8} Z`;
    }
    out.push({ link: p.link, kind: p.kind, main, stubs, head, label: { x: (s[0] + t[0]) / 2, y: (s[1] + t[1]) / 2 }, plus: null });
  }
  return out;
}
