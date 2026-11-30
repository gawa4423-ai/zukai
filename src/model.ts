// データの形と初期設定

export type Size = 'S' | 'M' | 'L' | 'XL';
export type LinkKind = 'arrow' | 'double' | 'plus' | 'dot';
export type Curve = 'straight' | 'elbow' | 'bezier';
export type Shape = 'rect' | 'round' | 'pill';
export type LineStyle = 'solid' | 'double' | 'dashed' | 'none';
export type Fill = 'white' | 'tint' | 'solid';
export type Shadow = 'none' | 'offset' | 'soft';
export type TagMode = 'overlap' | 'chip' | 'band';
export type StyleId = 'classic' | 'chip' | 'band';

export interface LabelFmt {
  id: string;
  name: string;
  color: string;
  shape: Shape;
  line: LineStyle;
  fill: Fill;
  shadow: Shadow;
  tag: TagMode;
  size: Size;
  bold: boolean;
}

export interface Card {
  id: string;
  label: string;
  text: string;
  note: string;
  size: Size | null; // null ならラベルの既定サイズ
  x: number;
  y: number;
  fixedWidth: number | null;
}

export interface Link {
  id: string;
  from: string;
  to: string;
  kind: LinkKind | null; // null ならルールどおり（デフォルト）
  curve: Curve;
  text: string;
}

export interface Doc {
  app: 'zukai';
  version: 1;
  style: StyleId;
  mono: boolean;
  labels: LabelFmt[];
  rules: Record<string, Record<string, LinkKind>>;
  cards: Card[];
  links: Link[];
}

export const SIZES: Size[] = ['S', 'M', 'L', 'XL'];

export const SIZE_SPEC: Record<Size, { fs: number; lh: number; pv: number; ph: number; shadow: number }> = {
  S: { fs: 14, lh: 22, pv: 8, ph: 16, shadow: 4 },
  M: { fs: 16, lh: 24, pv: 10, ph: 20, shadow: 5 },
  L: { fs: 20, lh: 30, pv: 12, ph: 24, shadow: 6 },
  XL: { fs: 26, lh: 38, pv: 14, ph: 28, shadow: 8 },
};

export const PALETTE: { name: string; color: string }[] = [
  { name: '赤', color: '#b42318' },
  { name: '橙', color: '#c2570c' },
  { name: '黄土', color: '#a16207' },
  { name: '緑', color: '#15803d' },
  { name: '青緑', color: '#0f766e' },
  { name: '青', color: '#2f5bea' },
  { name: '紫', color: '#7a3fc2' },
  { name: '灰', color: '#6b6a64' },
];

export const INK = '#1b1b1b';

let counter = 0;
export function uid(prefix: string): string {
  counter += 1;
  return `${prefix}${Date.now().toString(36)}${counter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}

export function defaultLabels(): LabelFmt[] {
  const base = { line: 'solid' as LineStyle, fill: 'white' as Fill, shadow: 'offset' as Shadow, tag: 'overlap' as TagMode, bold: false };
  return [
    { ...base, id: 'critical', name: '最重要問題', color: '#b42318', shape: 'rect', size: 'M' },
    { ...base, id: 'problem', name: '問題', color: '#c2570c', shape: 'rect', size: 'M' },
    { ...base, id: 'newproblem', name: '新問題', color: '#7a3fc2', shape: 'rect', size: 'M' },
    { ...base, id: 'solution', name: '解決策', color: '#2f5bea', shape: 'pill', size: 'S' },
    { ...base, id: 'result', name: '結果', color: '#0f766e', shape: 'rect', line: 'double', size: 'L', bold: true },
    { ...base, id: 'memo', name: 'メモ', color: '#6b6a64', shape: 'rect', line: 'dashed', shadow: 'none', size: 'S' },
  ];
}

export function defaultRules(): Record<string, Record<string, LinkKind>> {
  const ids = ['critical', 'problem', 'newproblem', 'solution', 'result', 'memo'];
  const table: LinkKind[][] = [
    ['plus', 'plus', 'arrow', 'double', 'arrow', 'dot'],
    ['plus', 'plus', 'arrow', 'double', 'arrow', 'dot'],
    ['plus', 'plus', 'plus', 'double', 'arrow', 'dot'],
    ['double', 'double', 'arrow', 'plus', 'arrow', 'dot'],
    ['arrow', 'arrow', 'arrow', 'double', 'arrow', 'dot'],
    ['dot', 'dot', 'dot', 'dot', 'dot', 'dot'],
  ];
  const r: Record<string, Record<string, LinkKind>> = {};
  ids.forEach((a, i) => {
    r[a] = {};
    ids.forEach((b, j) => (r[a][b] = table[i][j]));
  });
  return r;
}

// つないだ先に新しいカードを作るときのラベル
export const NEXT_LABEL: Record<string, string> = {
  critical: 'solution',
  problem: 'solution',
  newproblem: 'solution',
  solution: 'result',
  result: 'newproblem',
  memo: 'memo',
};

export function newDoc(): Doc {
  return { app: 'zukai', version: 1, style: 'classic', mono: false, labels: defaultLabels(), rules: defaultRules(), cards: [], links: [] };
}

// スタイル（A/B/C）は、全ラベルの形・影・札の出し方を一括で切り替えるプリセット
export function applyStyle(doc: Doc, style: StyleId): void {
  doc.style = style;
  for (const l of doc.labels) {
    if (style === 'classic') {
      l.tag = 'overlap';
      l.fill = 'white';
      if (l.shadow !== 'none') l.shadow = 'offset';
    } else if (style === 'chip') {
      l.tag = 'chip';
      l.fill = l.id === 'result' ? 'tint' : 'white';
      if (l.shadow !== 'none') l.shadow = 'soft';
      if (l.shape === 'rect') l.shape = 'round';
    } else {
      l.tag = 'band';
      l.fill = l.id === 'result' ? 'tint' : 'white';
      if (l.shadow !== 'none') l.shadow = 'soft';
      if (l.shape === 'pill') l.shape = 'round';
    }
  }
}

export function ruleKind(doc: Doc, fromLabel: string, toLabel: string): LinkKind {
  return doc.rules[fromLabel]?.[toLabel] ?? 'arrow';
}

// 読み込んだJSONを検証して足りない項目を補う
export function normalizeDoc(raw: unknown): Doc {
  if (!raw || typeof raw !== 'object') throw new Error('ZUKAIのファイルではありません');
  const d = raw as Partial<Doc>;
  if (!Array.isArray(d.cards) || !Array.isArray(d.links)) throw new Error('ZUKAIのファイルではありません（cards / links がありません）');
  const base = newDoc();
  const labels = Array.isArray(d.labels) && d.labels.length ? d.labels : base.labels;
  const rules = d.rules && typeof d.rules === 'object' ? d.rules : base.rules;
  return {
    app: 'zukai',
    version: 1,
    style: d.style ?? 'classic',
    mono: !!d.mono,
    labels: labels.map((l) => ({ ...base.labels[1], ...l })),
    rules,
    cards: d.cards.map((c) => ({ ...({ note: '', size: null, fixedWidth: null } as Partial<Card>), ...c })) as Card[],
    links: d.links.map((l) => ({ ...({ kind: null, curve: 'straight', text: '' } as Partial<Link>), ...l })) as Link[],
  };
}

// 色の計算
function hexToRgb(h: string): [number, number, number] {
  const s = h.replace('#', '');
  return [parseInt(s.slice(0, 2), 16), parseInt(s.slice(2, 4), 16), parseInt(s.slice(4, 6), 16)];
}
function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
}
export function mix(a: string, b: string, t: number): string {
  const x = hexToRgb(a), y = hexToRgb(b);
  return rgbToHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t);
}
export function tintOf(c: string): string { return mix(c, '#ffffff', 0.9); }
export function darkOf(c: string): string { return mix(c, '#000000', 0.25); }
