import './style.css';
import {
  Card, Doc, INK, Link, LinkKind, NEXT_LABEL, PALETTE, SIZES, SIZE_SPEC, Size, StyleId,
  applyStyle, darkOf, defaultRules, mix, newDoc, ruleKind, tintOf, uid,
} from './model';
import { FONT, Measured, kindOf, labelOf, measure, routes } from './geometry';
import { tidy, TidyLevel } from './tidy';
import { fileName, openDoc, readDropped, saveDoc } from './io';

// ---------- 状態 ----------
let doc: Doc = newDoc();
let path: string | null = null;
let dirty = false;
let sel = new Set<string>();
let selLink: string | null = null;
let curLabel = 'problem';
let zoom = 1, panX = 0, panY = 0;
let boxes = new Map<string, Measured>();
let history: string[] = [];
let future: string[] = [];
let clipboard: { cards: Card[]; links: Link[] } | null = null;
let editing: string | null = null;
let editingNew = false;
let editSnap = '';
let spaceDown = false;
let tidyLevel: TidyLevel = (() => {
  try {
    const v = localStorage.getItem('zukai.tidyLevel');
    return v === 'weak' || v === 'strong' ? v : 'mid';
  } catch {
    return 'mid';
  }
})();
const TIDY_NAME: Record<TidyLevel, string> = { weak: '弱', mid: '中', strong: '強' };
const TIDY_DESC: Record<TidyLevel, string> = { weak: 'グリッドに吸い寄せるだけ', mid: '行と列をそろえる', strong: 'つながりで段を決めて並べ直す' };

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const viewport = $('#viewport');
const world = $('#world');
const cardsEl = $('#cards');
const linksEl = document.querySelector('#links') as SVGSVGElement;
const inspector = $('#inspector');
const palette = $('#palette');
const menuEl = $('#menu');
const isTauri = '__TAURI_INTERNALS__' in window;

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
const snap8 = (v: number) => Math.round(v / 8) * 8;
const cardById = (id: string) => doc.cards.find((c) => c.id === id);
const PROBLEMS = ['critical', 'problem', 'newproblem'];
const KIND_NAME: Record<LinkKind, string> = { arrow: '矢印', double: '二重線', plus: '＋', dot: '点線' };
const CURVE_NAME = { straight: '直線', elbow: '直角', bezier: 'ベジェ' } as const;

// ---------- 履歴（元に戻す） ----------
const snapshot = () => JSON.stringify(doc);
function begin() {
  history.push(snapshot());
  if (history.length > 300) history.shift();
  future = [];
}
function touched(opts: { skipInspector?: boolean } = {}) {
  dirty = true;
  scheduleAutosave();
  render(opts);
}
function change(fn: () => void) {
  begin();
  fn();
  touched();
}
function restore(json: string) {
  doc = JSON.parse(json);
  sel = new Set([...sel].filter((id) => cardById(id)));
  if (selLink && !doc.links.some((l) => l.id === selLink)) selLink = null;
  touched();
}
function undo() {
  if (!history.length) return;
  future.push(snapshot());
  restore(history.pop()!);
}
function redo() {
  if (!future.length) return;
  history.push(snapshot());
  restore(future.pop()!);
}

// ---------- 自動保存 ----------
let autosaveTimer = 0;
let autosavedAt: Date | null = null;
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = window.setTimeout(() => {
    try {
      localStorage.setItem('zukai.autosave', JSON.stringify({ doc, path, dirty }));
      autosavedAt = new Date();
      renderStatus();
    } catch {
      /* 容量不足などは無視 */
    }
  }, 800);
}

// ---------- 表示 ----------
function render(opts: { skipInspector?: boolean } = {}) {
  boxes = new Map(doc.cards.map((c) => [c.id, measure(doc, c)]));
  renderCards();
  renderLinks();
  if (!opts.skipInspector) renderInspector();
  renderPalette();
  renderStatus();
  applyView();
  positionEditor();
  const title = `${dirty ? '● ' : ''}${fileName(path)} — ZUKAI`;
  document.title = title;
  $('#filename').textContent = `${fileName(path)}${dirty ? '（未保存）' : ''}`;
  if (isTauri) import('@tauri-apps/api/window').then((w) => w.getCurrentWindow().setTitle(title)).catch(() => {});
  ($('#style-select') as HTMLSelectElement).value = doc.style;
  $('#tidy-run').textContent = `ととのえる・${TIDY_NAME[tidyLevel]}`;
  $('#mono-btn').classList.toggle('on', doc.mono);
  $('#empty-hint').classList.toggle('hidden', doc.cards.length > 0);
}

function lineColor() {
  if (doc.style === 'chip') return '#8f8d85';
  if (doc.style === 'band') return '#5f5e58';
  return INK;
}

function cardHTML(c: Card, m: Measured): string {
  const lab = labelOf(doc, c.label);
  const col = doc.mono ? INK : lab.color;
  const tint = doc.mono ? '#ecebe7' : tintOf(col);
  const dark = doc.mono ? INK : darkOf(col);
  const sp = SIZE_SPEC[m.size];
  const radius = lab.shape === 'pill' ? `${m.h / 2}px` : lab.shape === 'round' ? '12px' : '0';
  const border = { solid: `2px solid ${col}`, double: `5px double ${col}`, dashed: `2px dashed ${col}`, none: '2px solid transparent' }[lab.line];
  const bg = { white: '#fff', tint, solid: col }[lab.fill];
  const fg = lab.fill === 'solid' ? '#fff' : INK;
  const shadow = {
    none: 'none',
    offset: `${sp.shadow}px ${sp.shadow}px 0 ${doc.mono ? '#3a3a3a' : mix(col, '#ffffff', 0.55)}`,
    soft: '0 1px 2px rgba(0,0,0,0.06), 0 8px 20px rgba(0,0,0,0.08)',
  }[lab.shadow];
  const body = `<div class="body" style="font-size:${sp.fs}px;line-height:${sp.lh}px;font-weight:${lab.bold ? 700 : 500}">${esc(m.lines.join('\n'))}</div>`;
  let inner = '';
  if (lab.tag === 'overlap') {
    const tagBg = lab.fill === 'solid' ? '#fff' : col;
    const tagFg = lab.fill === 'solid' ? col : '#fff';
    inner = `<span class="tag" style="background:${tagBg};color:${tagFg};border-radius:${lab.shape === 'pill' ? '999px' : '2px'}">${esc(lab.name)}</span><div style="flex:1 1 auto;display:flex;padding:${sp.pv}px ${sp.ph}px">${body}</div>`;
  } else if (lab.tag === 'chip') {
    inner = `<div style="flex:1 1 auto;display:flex;flex-direction:column;padding:${sp.pv}px ${sp.ph}px"><span class="chiptag" style="background:${lab.fill === 'tint' ? '#fff' : tint};color:${dark}"><i style="background:${col}"></i>${esc(lab.name)}</span>${body}</div>`;
  } else {
    const r = lab.shape === 'rect' ? '0' : '9px';
    inner = `<div class="band" style="background:${col};border-radius:${r} ${r} 0 0">${esc(lab.name)}</div><div style="flex:1 1 auto;display:flex;padding:${sp.pv}px ${sp.ph}px">${body}</div>`;
  }
  const note = c.note ? `<span class="note" style="top:${m.h + 8}px">${esc(c.note)}</span>` : '';
  const handles = (['top', 'right', 'bottom', 'left'] as const)
    .map((s) => {
      const [x, y] = s === 'top' ? [m.w / 2, 0] : s === 'bottom' ? [m.w / 2, m.h] : s === 'left' ? [0, m.h / 2] : [m.w, m.h / 2];
      return `<span class="handle" data-side="${s}" style="left:${x}px;top:${y}px"></span>`;
    })
    .join('');
  const cls = ['card', lab.tag === 'chip' ? 'chip' : '', sel.has(c.id) ? 'sel' : '', editing === c.id ? 'editing' : ''].join(' ');
  const overflow = lab.tag === 'band' ? 'clip' : 'visible';
  return `<div class="${cls}" data-id="${c.id}" style="left:${c.x}px;top:${c.y}px;width:${m.w}px;height:${m.h}px;background:${bg};color:${fg};border:${border};border-radius:${radius};box-shadow:${shadow};overflow:${overflow}">${inner}${note}${handles}</div>`;
}

function renderCards() {
  cardsEl.innerHTML = doc.cards.map((c) => cardHTML(c, boxes.get(c.id)!)).join('');
  // 帯スタイルではハンドルと補足がはみ出せるように外側へ出す
  cardsEl.querySelectorAll<HTMLElement>('.card').forEach((el) => {
    if (el.style.overflow === 'clip') {
      el.style.overflow = 'visible';
      const band = el.querySelector<HTMLElement>('.band');
      if (band) band.style.margin = '0';
    }
  });
}

function renderLinks() {
  const lc = lineColor();
  const bgc = '#f4f3ef';
  let svg = '';
  for (const r of routes(doc, boxes)) {
    const selected = r.link.id === selLink;
    const col = selected ? '#2f5bea' : r.kind === 'dot' ? '#8a8880' : lc;
    if (r.plus) {
      svg += `<circle cx="${r.plus.x}" cy="${r.plus.y}" r="15" fill="${selected ? '#eaf0fe' : 'transparent'}" stroke="${selected ? '#2f5bea' : 'none'}" class="plus-hit" data-link="${r.link.id}"></circle>`;
      svg += `<text x="${r.plus.x}" y="${r.plus.y + 1}" text-anchor="middle" dominant-baseline="central" font-size="26" font-weight="900" fill="${selected ? '#2f5bea' : lc}" font-family='${FONT}' style="pointer-events:none">＋</text>`;
      if (r.link.kind) svg += `<circle cx="${r.plus.x + 14}" cy="${r.plus.y - 14}" r="4" fill="#c2570c"></circle>`;
      continue;
    }
    if (r.stubs) svg += `<path d="${r.stubs}" stroke="${col}" stroke-width="2.5" fill="none" stroke-linejoin="round"></path>`;
    if (r.kind === 'double') {
      svg += `<path d="${r.main}" stroke="${col}" stroke-width="8" fill="none"></path><path d="${r.main}" stroke="${bgc}" stroke-width="3" fill="none"></path>`;
    } else if (r.kind === 'dot') {
      svg += `<path d="${r.main}" stroke="${col}" stroke-width="2.5" fill="none" stroke-dasharray="2 6" stroke-linecap="round"></path>`;
    } else {
      svg += `<path d="${r.main}" stroke="${col}" stroke-width="2.5" fill="none" stroke-linejoin="round"></path>`;
    }
    if (r.head) svg += `<path d="${r.head}" fill="${col}"></path>`;
    svg += `<path d="${r.main} ${r.stubs}" stroke="transparent" stroke-width="16" fill="none" class="hit" data-link="${r.link.id}"></path>`;
    if (r.label && r.link.text) {
      const w = r.link.text.length * 13 + 14;
      svg += `<rect x="${r.label.x - w / 2}" y="${r.label.y - 11}" width="${w}" height="22" rx="4" fill="#fff" stroke="${col}" stroke-width="1.5"></rect><text x="${r.label.x}" y="${r.label.y + 1}" text-anchor="middle" dominant-baseline="central" font-size="12" font-weight="700" fill="${INK}" font-family='${FONT}'>${esc(r.link.text)}</text>`;
    }
    if (r.label && r.link.kind) svg += `<circle cx="${r.label.x}" cy="${r.label.y - (r.link.text ? 18 : 0)}" r="4.5" fill="#c2570c" stroke="#fff" stroke-width="1.5"></circle>`;
  }
  svg += `<path id="temp" d="" stroke="#2f5bea" stroke-width="2.5" stroke-dasharray="6 5" fill="none"></path>`;
  linksEl.innerHTML = svg;
}

function applyView() {
  world.style.transform = `translate(${panX}px, ${panY}px) scale(${zoom})`;
  viewport.style.backgroundSize = `${16 * zoom}px ${16 * zoom}px`;
  viewport.style.backgroundPosition = `${panX}px ${panY}px`;
  $('#zoom-label').textContent = `${Math.round(zoom * 100)}%`;
}

function renderStatus() {
  const saved = dirty ? (autosavedAt ? `未保存（自動保存 ${autosavedAt.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}）` : '未保存') : '保存済み';
  $('#status').innerHTML = `<span>カード ${doc.cards.length}</span><span>つなぎ ${doc.links.length}</span><span>${Math.round(zoom * 100)}%</span><span>${saved}</span><span style="margin-left:auto">⌘＋スクロール／ピンチで拡大縮小・スペース＋ドラッグで移動</span>`;
}

function renderPalette() {
  const selCards = [...sel].map(cardById).filter(Boolean) as Card[];
  const activeLabel = selCards.length ? (selCards.every((c) => c.label === selCards[0].label) ? selCards[0].label : '') : curLabel;
  const activeSize = selCards.length && selCards.every((c) => c.size === selCards[0].size) ? selCards[0].size : selCards.length ? 'mixed' : null;
  const labels = doc.labels
    .map((l, i) => `<button class="lab-row ${l.id === activeLabel ? 'cur' : ''}" data-label="${l.id}"><span class="key">${i < 9 ? i + 1 : ''}</span><span class="sw" style="background:${doc.mono ? INK : l.color}"></span>${esc(l.name)}</button>`)
    .join('');
  const sizes = ['auto', ...SIZES].map((s) => `<button data-size="${s}" class="${(s === 'auto' ? activeSize === null && selCards.length > 0 : activeSize === s) ? 'on' : ''}">${s === 'auto' ? '既定' : s}</button>`).join('');
  palette.innerHTML = `
    <div><div class="ptitle">ラベル（数字キー）</div>${labels}</div>
    <div><div class="ptitle">文字サイズ（[ ] キー）</div><div class="seg">${sizes}</div></div>
    <div class="help">
      <b>クリック</b> カードの文字を編集<br>
      <b>ダブルクリック</b> 空白にカード作成<br>
      <b>Esc</b> 編集を終える<br>
      <b>Tab</b> 下につないで作成<br>
      <b>⇧Tab</b> 右につないで作成<br>
      <b>青い点をドラッグ</b> 線を引く<br>
      <b>線を右クリック</b> 種類を変える<br>
      <b>T</b> ととのえる（強さはボタン右の▼）<br>
      <b>⌘Z / ⇧⌘Z</b> 戻す / やり直す<br>
      <b>⇧1</b> 全体を表示
    </div>`;
}

// ---------- 右パネル ----------
function seg(name: string, items: [string, string][], current: string | null) {
  return `<div class="seg" data-seg="${name}">${items.map(([v, t]) => `<button data-v="${v}" class="${v === current ? 'on' : ''}">${t}</button>`).join('')}</div>`;
}

function renderInspector() {
  const selCards = [...sel].map(cardById).filter(Boolean) as Card[];
  const link = selLink ? doc.links.find((l) => l.id === selLink) : null;
  if (link) {
    const from = cardById(link.from), to = cardById(link.to);
    const def = from && to ? ruleKind(doc, from.label, to.label) : 'arrow';
    const kind = kindOf(doc, link);
    inspector.innerHTML = `
      <div style="font-size:13px;font-weight:700">選択中の線</div>
      <div class="info">${esc(from ? labelOf(doc, from.label).name : '?')} → ${esc(to ? labelOf(doc, to.label).name : '?')}</div>
      <div class="field"><div class="flabel">種類 ${link.kind ? '<span class="badge man">手動</span>' : '<span class="badge def">デフォルト</span>'}</div>
        ${seg('kind', [['default', `デフォルト（${KIND_NAME[def]}）`]], link.kind ? null : 'default')}
        ${seg('kind', (['arrow', 'double', 'plus', 'dot'] as LinkKind[]).map((k) => [k, KIND_NAME[k]]), link.kind ? kind : null)}
      </div>
      <div class="field"><div class="flabel">曲げ方（線をダブルクリックでも切替）</div>${seg('curve', Object.entries(CURVE_NAME), link.curve)}</div>
      <div class="field"><label for="i-ltext">線の文字</label><input type="text" id="i-ltext" value="${esc(link.text)}" placeholder="例：NG"></div>
      <div class="row"><button class="btn" data-act="flip">向きを入れかえる</button><button class="btn danger" data-act="del-link">削除</button></div>`;
    bindSeg('kind', (v) => change(() => (link.kind = v === 'default' ? null : (v as LinkKind))));
    bindSeg('curve', (v) => change(() => (link.curve = v as Link['curve'])));
    bindText('#i-ltext', (v) => (link.text = v));
    inspector.querySelector('[data-act=flip]')!.addEventListener('click', () => change(() => ([link.from, link.to] = [link.to, link.from])));
    inspector.querySelector('[data-act=del-link]')!.addEventListener('click', deleteSelection);
    return;
  }
  if (selCards.length === 1) {
    const c = selCards[0];
    const m = boxes.get(c.id)!;
    const sp = SIZE_SPEC[m.size];
    inspector.innerHTML = `
      <div style="font-size:13px;font-weight:700">選択中のカード</div>
      <div class="field"><label for="i-label">ラベル</label><select id="i-label">${doc.labels.map((l) => `<option value="${l.id}" ${l.id === c.label ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</select></div>
      <div class="field"><label for="i-text">本文</label><textarea id="i-text" rows="3">${esc(c.text)}</textarea></div>
      <div class="field"><label for="i-note">補足（吹き出し）</label><input type="text" id="i-note" value="${esc(c.note)}" placeholder="例：解決不充分！"></div>
      <div class="field"><div class="flabel">文字サイズ</div>${seg('size', [['auto', '既定'], ...SIZES.map((s) => [s, s] as [string, string])], c.size ?? 'auto')}</div>
      <div class="field"><div class="flabel">幅</div>${seg('width', [['auto', '自動'], ['fixed', '固定']], c.fixedWidth ? 'fixed' : 'auto')}</div>
      <div class="info">文字 ${m.size}（${sp.fs}px）・${m.lines.length}行<br>幅 ${m.w} × 高さ ${m.h}（8pxの倍数）</div>
      <div class="row"><button class="btn danger" data-act="del">削除</button></div>`;
    (inspector.querySelector('#i-label') as HTMLSelectElement).addEventListener('change', (e) => setLabel((e.target as HTMLSelectElement).value));
    bindText('#i-text', (v) => (c.text = v));
    bindText('#i-note', (v) => (c.note = v));
    bindSeg('size', (v) => change(() => (c.size = v === 'auto' ? null : (v as Size))));
    bindSeg('width', (v) => change(() => (c.fixedWidth = v === 'fixed' ? m.w : null)));
    inspector.querySelector('[data-act=del]')!.addEventListener('click', deleteSelection);
    return;
  }
  if (selCards.length > 1) {
    inspector.innerHTML = `
      <div style="font-size:13px;font-weight:700">${selCards.length}枚のカード</div>
      <div class="field"><label for="i-label">ラベル</label><select id="i-label"><option value="">（まとめて変更）</option>${doc.labels.map((l) => `<option value="${l.id}">${esc(l.name)}</option>`).join('')}</select></div>
      <div class="field"><div class="flabel">文字サイズ</div>${seg('size', [['auto', '既定'], ...SIZES.map((s) => [s, s] as [string, string])], null)}</div>
      <div class="row"><button class="btn" data-act="same-w">幅をそろえる</button><button class="btn" data-act="auto-w">幅を自動に</button></div>
      <div class="row"><button class="btn primary" data-act="tidy">選択範囲をととのえる</button></div>
      <div class="row"><button class="btn danger" data-act="del">削除</button></div>`;
    (inspector.querySelector('#i-label') as HTMLSelectElement).addEventListener('change', (e) => {
      const v = (e.target as HTMLSelectElement).value;
      if (v) setLabel(v);
    });
    bindSeg('size', (v) => change(() => selCards.forEach((c) => (c.size = v === 'auto' ? null : (v as Size)))));
    inspector.querySelector('[data-act=same-w]')!.addEventListener('click', () => {
      const w = Math.max(...selCards.map((c) => boxes.get(c.id)!.w));
      change(() => selCards.forEach((c) => (c.fixedWidth = w)));
    });
    inspector.querySelector('[data-act=auto-w]')!.addEventListener('click', () => change(() => selCards.forEach((c) => (c.fixedWidth = null))));
    inspector.querySelector('[data-act=tidy]')!.addEventListener('click', () => runTidy());
    inspector.querySelector('[data-act=del]')!.addEventListener('click', deleteSelection);
    return;
  }
  inspector.innerHTML = `
    <div style="font-size:13px;font-weight:700">ファイル</div>
    <div class="info">${esc(fileName(path))}<br>カード ${doc.cards.length} 枚・つなぎ ${doc.links.length} 本</div>
    <div class="info" style="background:#fff;border:1px solid var(--line)">
      新しいカードのラベル：<b>${esc(labelOf(doc, curLabel).name)}</b><br>
      つなぐ線の種類は、ラベルの組み合わせで自動で決まります（ツールバーの「接続ルール」）。
    </div>`;
}

function bindSeg(name: string, on: (v: string) => void) {
  inspector.querySelectorAll<HTMLElement>(`[data-seg="${name}"] button`).forEach((b) => b.addEventListener('click', () => on(b.dataset.v!)));
}
function bindText(sel_: string, set: (v: string) => void) {
  const el = inspector.querySelector(sel_) as HTMLInputElement | HTMLTextAreaElement;
  let snap = '';
  el.addEventListener('focus', () => (snap = snapshot()));
  el.addEventListener('input', () => {
    set(el.value);
    dirty = true;
    scheduleAutosave();
    render({ skipInspector: true });
  });
  el.addEventListener('change', () => {
    if (snap && snap !== snapshot()) {
      history.push(snap);
      future = [];
    }
    snap = snapshot();
  });
}

// ---------- 編集操作 ----------
function setLabel(id: string) {
  const targets = [...sel].map(cardById).filter(Boolean) as Card[];
  if (!targets.length) {
    curLabel = id;
    render();
    return;
  }
  change(() => targets.forEach((c) => (c.label = id)));
}

function setSize(s: string) {
  const targets = [...sel].map(cardById).filter(Boolean) as Card[];
  if (!targets.length) return;
  change(() => targets.forEach((c) => (c.size = s === 'auto' ? null : (s as Size))));
}

function stepSize(d: number) {
  const targets = [...sel].map(cardById).filter(Boolean) as Card[];
  if (!targets.length) return;
  change(() =>
    targets.forEach((c) => {
      const i = SIZES.indexOf(boxes.get(c.id)!.size);
      c.size = SIZES[Math.max(0, Math.min(SIZES.length - 1, i + d))];
    }),
  );
}

function overlaps(x: number, y: number, w: number, h: number, ignore?: string) {
  return doc.cards.some((c) => {
    if (c.id === ignore) return false;
    const b = boxes.get(c.id);
    return b && x < b.x + b.w + 16 && x + w + 16 > b.x && y < b.y + b.h + 16 && y + h + 16 > b.y;
  });
}

function createCard(cx: number, cy: number, label: string): Card {
  const c: Card = { id: uid('c'), label, text: '', note: '', size: null, x: 0, y: 0, fixedWidth: null };
  const m = measure(doc, c);
  c.x = snap8(cx - m.w / 2);
  c.y = snap8(cy - m.h / 2);
  doc.cards.push(c);
  return c;
}

function addLink(from: string, to: string): Link | null {
  if (from === to) return null;
  if (doc.links.some((l) => (l.from === from && l.to === to) || (l.from === to && l.to === from))) return null;
  const a = cardById(from)!, b = cardById(to)!;
  // 解決策 → 問題 と逆向きにつないだときは向きを直す
  if (a.label === 'solution' && PROBLEMS.includes(b.label)) [from, to] = [to, from];
  const l: Link = { id: uid('l'), from, to, kind: null, curve: 'straight', text: '' };
  doc.links.push(l);
  return l;
}

function createConnected(dir: 'down' | 'right') {
  if (sel.size !== 1) return;
  const src = cardById([...sel][0])!;
  const m = boxes.get(src.id)!;
  begin();
  const label = NEXT_LABEL[src.label] ?? src.label;
  const probe = measure(doc, { id: '', label, text: '', note: '', size: null, x: 0, y: 0, fixedWidth: null });
  let cx: number, cy: number;
  if (dir === 'down') {
    cx = m.x + m.w / 2;
    cy = m.y + m.h + 80 + probe.h / 2;
    while (overlaps(cx - probe.w / 2, cy - probe.h / 2, probe.w, probe.h)) cx += probe.w + 48;
  } else {
    cx = m.x + m.w + 96 + probe.w / 2;
    cy = m.y + m.h / 2;
    while (overlaps(cx - probe.w / 2, cy - probe.h / 2, probe.w, probe.h)) cy += probe.h + 48;
  }
  const c = createCard(cx, cy, label);
  addLink(src.id, c.id);
  sel = new Set([c.id]);
  selLink = null;
  touched();
  startEdit(c.id, true, false);
}

function deleteSelection() {
  if (selLink) {
    const id = selLink;
    change(() => (doc.links = doc.links.filter((l) => l.id !== id)));
    selLink = null;
    render();
    return;
  }
  if (!sel.size) return;
  const ids = new Set(sel);
  change(() => {
    doc.cards = doc.cards.filter((c) => !ids.has(c.id));
    doc.links = doc.links.filter((l) => !ids.has(l.from) && !ids.has(l.to));
  });
  sel.clear();
  render();
}

function copySelection() {
  if (!sel.size) return;
  const ids = new Set(sel);
  clipboard = {
    cards: JSON.parse(JSON.stringify(doc.cards.filter((c) => ids.has(c.id)))),
    links: JSON.parse(JSON.stringify(doc.links.filter((l) => ids.has(l.from) && ids.has(l.to)))),
  };
}
function paste(offset = 32) {
  if (!clipboard) return;
  const map = new Map<string, string>();
  begin();
  const added: string[] = [];
  for (const c of clipboard.cards) {
    const n = { ...c, id: uid('c'), x: c.x + offset, y: c.y + offset };
    map.set(c.id, n.id);
    doc.cards.push(n);
    added.push(n.id);
  }
  for (const l of clipboard.links) doc.links.push({ ...l, id: uid('l'), from: map.get(l.from)!, to: map.get(l.to)! });
  clipboard = { cards: clipboard.cards.map((c) => ({ ...c, x: c.x + offset, y: c.y + offset })), links: clipboard.links };
  sel = new Set(added);
  selLink = null;
  touched();
}

function runTidy(level: TidyLevel = tidyLevel) {
  const ids = sel.size > 1 ? [...sel] : doc.cards.map((c) => c.id);
  if (!ids.length) return;
  const pos = tidy(doc, boxes, ids, level);
  world.classList.add('animating');
  change(() => {
    for (const [id, p] of pos) {
      const c = cardById(id);
      if (c) {
        c.x = p.x;
        c.y = p.y;
      }
    }
  });
  setTimeout(() => world.classList.remove('animating'), 500);
}

// ---------- 文字の編集 ----------
function startEdit(id: string, isNew = false, selectAll = true) {
  commitEdit();
  editing = id;
  editingNew = isNew;
  editSnap = isNew ? history[history.length - 1] ?? snapshot() : snapshot();
  let ta = document.getElementById('editor') as HTMLTextAreaElement | null;
  if (!ta) {
    ta = document.createElement('textarea');
    ta.id = 'editor';
    ta.spellcheck = false;
    world.appendChild(ta);
    ta.addEventListener('input', () => {
      const c = editing ? cardById(editing) : null;
      if (!c) return;
      c.text = ta!.value;
      dirty = true;
      render();
    });
    ta.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.isComposing || e.keyCode === 229) return;
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        commitEdit();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        commitEdit();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        commitEdit();
        createConnected(e.shiftKey ? 'right' : 'down');
      }
    });
    ta.addEventListener('blur', () => setTimeout(() => { if (document.activeElement !== ta) commitEdit(); }, 0));
  }
  const c = cardById(id)!;
  ta.value = c.text;
  ta.classList.remove('hidden');
  render();
  ta.focus();
  if (selectAll) ta.select();
  else ta.selectionStart = ta.selectionEnd = ta.value.length;
}

function positionEditor() {
  const ta = document.getElementById('editor') as HTMLTextAreaElement | null;
  if (!ta) return;
  if (!editing || !boxes.get(editing)) {
    ta.classList.add('hidden');
    return;
  }
  const c = cardById(editing)!;
  const m = boxes.get(editing)!;
  const lab = labelOf(doc, c.label);
  const sp = SIZE_SPEC[m.size];
  const textH = m.lines.length * sp.lh;
  const areaTop = m.y + 2 + (lab.tag === 'band' ? 24 : 0) + (lab.tag === 'chip' ? sp.pv + 24 : 0);
  const areaH = m.h - 4 - (lab.tag === 'band' ? 24 : 0) - (lab.tag === 'chip' ? sp.pv + 24 : 0);
  const top = lab.tag === 'chip' ? areaTop : areaTop + (areaH - textH) / 2;
  Object.assign(ta.style, {
    left: `${m.x + sp.ph}px`,
    top: `${top}px`,
    width: `${m.w - sp.ph * 2}px`,
    height: `${textH + 4}px`,
    fontSize: `${sp.fs}px`,
    lineHeight: `${sp.lh}px`,
    fontWeight: lab.bold ? '700' : '500',
    fontFamily: FONT,
    textAlign: lab.tag === 'chip' ? 'left' : 'center',
    color: lab.fill === 'solid' ? '#fff' : INK,
  });
}

function commitEdit() {
  if (!editing) return;
  const id = editing;
  editing = null;
  const c = cardById(id);
  if (c && editingNew && !c.text.trim()) {
    // 何も書かずに確定した新しいカードは消す
    doc.cards = doc.cards.filter((x) => x.id !== id);
    doc.links = doc.links.filter((l) => l.from !== id && l.to !== id);
    sel.delete(id);
  }
  if (editSnap && editSnap !== snapshot()) {
    history.push(editSnap);
    future = [];
    dirty = true;
    scheduleAutosave();
  }
  editSnap = '';
  render();
  viewport.focus();
}


// ---------- 表示範囲（拡大縮小・移動） ----------
const ZOOMS = [0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 2, 3, 4];
function zoomAt(z: number, sx?: number, sy?: number) {
  const r = viewport.getBoundingClientRect();
  const cx = sx ?? r.width / 2, cy = sy ?? r.height / 2;
  z = Math.max(0.1, Math.min(4, z));
  const wx = (cx - panX) / zoom, wy = (cy - panY) / zoom;
  zoom = z;
  panX = cx - wx * z;
  panY = cy - wy * z;
  applyView();
  renderStatus();
}
function zoomStep(d: number) {
  const next = d > 0 ? ZOOMS.find((z) => z > zoom + 0.001) : [...ZOOMS].reverse().find((z) => z < zoom - 0.001);
  zoomAt(next ?? zoom);
}
function fit(onlySel = false) {
  const ids = onlySel && sel.size ? [...sel] : doc.cards.map((c) => c.id);
  const bs = ids.map((id) => boxes.get(id)).filter(Boolean) as Measured[];
  const r = viewport.getBoundingClientRect();
  if (!bs.length) {
    zoom = 1;
    panX = r.width / 2;
    panY = r.height / 2;
    applyView();
    return;
  }
  const x0 = Math.min(...bs.map((b) => b.x)), y0 = Math.min(...bs.map((b) => b.y));
  const x1 = Math.max(...bs.map((b) => b.x + b.w)), y1 = Math.max(...bs.map((b) => b.y + b.h + 30));
  zoom = Math.max(0.1, Math.min(2, Math.min(r.width / (x1 - x0 + 160), r.height / (y1 - y0 + 160))));
  panX = r.width / 2 - ((x0 + x1) / 2) * zoom;
  panY = r.height / 2 - ((y0 + y1) / 2) * zoom;
  applyView();
  renderStatus();
}
function toWorld(e: { clientX: number; clientY: number }) {
  const r = viewport.getBoundingClientRect();
  return { x: (e.clientX - r.left - panX) / zoom, y: (e.clientY - r.top - panY) / zoom };
}

// ---------- マウス操作 ----------
type Drag =
  | { mode: 'move'; start: { x: number; y: number }; orig: Map<string, { x: number; y: number }>; snap: string; moved: boolean; clickId: string; additive: boolean }
  | { mode: 'link'; from: string; side: string }
  | { mode: 'marquee'; sx: number; sy: number; base: Set<string> }
  | { mode: 'pan'; lx: number; ly: number };
let drag: Drag | null = null;

viewport.addEventListener('pointerdown', (e) => {
  hideMenu();
  const t = e.target as HTMLElement;
  if (t.id === 'editor') return;
  if (editing) commitEdit();
  viewport.focus();
  if (e.button === 1 || (e.button === 0 && spaceDown)) {
    drag = { mode: 'pan', lx: e.clientX, ly: e.clientY };
    viewport.classList.add('panning');
    viewport.setPointerCapture(e.pointerId);
    return;
  }
  if (e.button !== 0) return;
  const handle = t.closest('.handle') as HTMLElement | null;
  const cardEl = t.closest('.card') as HTMLElement | null;
  const linkId = (t.closest('[data-link]') as Element | null)?.getAttribute('data-link');
  if (handle && cardEl) {
    drag = { mode: 'link', from: cardEl.dataset.id!, side: handle.dataset.side! };
  } else if (cardEl) {
    const id = cardEl.dataset.id!;
    if (e.shiftKey || e.metaKey) {
      if (sel.has(id)) sel.delete(id);
      else sel.add(id);
    } else if (!sel.has(id)) sel = new Set([id]);
    selLink = null;
    const orig = new Map([...sel].map((sid) => [sid, { x: cardById(sid)!.x, y: cardById(sid)!.y }]));
    drag = { mode: 'move', start: toWorld(e), orig, snap: snapshot(), moved: false, clickId: id, additive: e.shiftKey || e.metaKey };
    render();
  } else if (linkId) {
    selLink = linkId;
    sel.clear();
    render();
    return;
  } else {
    if (!e.shiftKey) sel.clear();
    selLink = null;
    const r = viewport.getBoundingClientRect();
    drag = { mode: 'marquee', sx: e.clientX - r.left, sy: e.clientY - r.top, base: new Set(sel) };
    render();
  }
  viewport.setPointerCapture(e.pointerId);
});

viewport.addEventListener('pointermove', (e) => {
  if (!drag) return;
  if (drag.mode === 'pan') {
    panX += e.clientX - drag.lx;
    panY += e.clientY - drag.ly;
    drag.lx = e.clientX;
    drag.ly = e.clientY;
    applyView();
  } else if (drag.mode === 'move') {
    const p = toWorld(e);
    const dx = p.x - drag.start.x, dy = p.y - drag.start.y;
    if (!drag.moved && Math.hypot(dx, dy) * zoom < 3) return;
    drag.moved = true;
    for (const [id, o] of drag.orig) {
      const c = cardById(id);
      if (c) {
        c.x = snap8(o.x + dx);
        c.y = snap8(o.y + dy);
      }
    }
    render({ skipInspector: true });
  } else if (drag.mode === 'link') {
    const m = boxes.get(drag.from)!;
    const s = drag.side;
    const sx = s === 'left' ? m.x : s === 'right' ? m.x + m.w : m.x + m.w / 2;
    const sy = s === 'top' ? m.y : s === 'bottom' ? m.y + m.h : m.y + m.h / 2;
    const p = toWorld(e);
    linksEl.querySelector('#temp')?.setAttribute('d', `M ${sx} ${sy} L ${p.x} ${p.y}`);
    cardsEl.querySelectorAll('.card').forEach((el) => el.classList.remove('sel'));
    const over = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('.card') as HTMLElement | null;
    if (over && over.dataset.id !== drag.from) over.classList.add('sel');
  } else if (drag.mode === 'marquee') {
    const r = viewport.getBoundingClientRect();
    const x = e.clientX - r.left, y = e.clientY - r.top;
    const mq = $('#marquee');
    const l = Math.min(x, drag.sx), tp = Math.min(y, drag.sy), w = Math.abs(x - drag.sx), h = Math.abs(y - drag.sy);
    Object.assign(mq.style, { left: `${l}px`, top: `${tp}px`, width: `${w}px`, height: `${h}px` });
    mq.classList.toggle('hidden', w + h < 4);
    const a = { x: (l - panX) / zoom, y: (tp - panY) / zoom, w: w / zoom, h: h / zoom };
    sel = new Set(drag.base);
    for (const [id, b] of boxes) if (b.x < a.x + a.w && b.x + b.w > a.x && b.y < a.y + a.h && b.y + b.h > a.y) sel.add(id);
    cardsEl.querySelectorAll<HTMLElement>('.card').forEach((el) => el.classList.toggle('sel', sel.has(el.dataset.id!)));
  }
});

viewport.addEventListener('pointerup', (e) => {
  if (!drag) return;
  const d = drag;
  drag = null;
  viewport.classList.remove('panning');
  if (d.mode === 'move') {
    if (d.moved) {
      history.push(d.snap);
      future = [];
      dirty = true;
      scheduleAutosave();
      render();
    } else if (!d.additive && cardById(d.clickId)) {
      // 動かさずにクリックしたら、そのまま文字を書ける
      sel = new Set([d.clickId]);
      startEdit(d.clickId, false, false);
    } else render();
  } else if (d.mode === 'link') {
    const over = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest('.card') as HTMLElement | null;
    const p = toWorld(e);
    const m = boxes.get(d.from)!;
    if (over && over.dataset.id && over.dataset.id !== d.from) {
      begin();
      if (addLink(d.from, over.dataset.id)) touched();
      else {
        history.pop();
        render();
      }
    } else if (!over && Math.hypot(p.x - (m.x + m.w / 2), p.y - (m.y + m.h / 2)) > 60) {
      // 何もないところで離したら、そこに新しいカードを作ってつなぐ
      begin();
      const src = cardById(d.from)!;
      const c = createCard(p.x, p.y, NEXT_LABEL[src.label] ?? src.label);
      addLink(d.from, c.id);
      sel = new Set([c.id]);
      touched();
      startEdit(c.id, true, false);
    } else render();
  } else if (d.mode === 'marquee') {
    $('#marquee').classList.add('hidden');
    render();
  }
});

viewport.addEventListener('dblclick', (e) => {
  const t = e.target as HTMLElement;
  if (t.id === 'editor') return;
  const cardEl = t.closest('.card') as HTMLElement | null;
  const linkId = (t.closest('[data-link]') as Element | null)?.getAttribute('data-link');
  if (cardEl) {
    startEdit(cardEl.dataset.id!);
  } else if (linkId) {
    const l = doc.links.find((x) => x.id === linkId);
    if (l) change(() => (l.curve = l.curve === 'straight' ? 'elbow' : l.curve === 'elbow' ? 'bezier' : 'straight'));
  } else {
    const p = toWorld(e);
    begin();
    const c = createCard(p.x, p.y, curLabel);
    sel = new Set([c.id]);
    selLink = null;
    touched();
    startEdit(c.id, true, false);
  }
});

viewport.addEventListener(
  'wheel',
  (e) => {
    e.preventDefault();
    const r = viewport.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(zoom * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    else {
      panX -= e.deltaX;
      panY -= e.deltaY;
      applyView();
    }
  },
  { passive: false },
);

// Safari / Mac アプリのトラックパッドのピンチ
let gestureBase = 1;
viewport.addEventListener('gesturestart', ((e: Event) => {
  e.preventDefault();
  gestureBase = zoom;
}) as EventListener);
viewport.addEventListener('gesturechange', ((e: Event & { scale: number; clientX: number; clientY: number }) => {
  e.preventDefault();
  const r = viewport.getBoundingClientRect();
  zoomAt(gestureBase * e.scale, e.clientX - r.left, e.clientY - r.top);
}) as EventListener);

// ---------- 右クリックメニュー ----------
function showMenu(x: number, y: number, html: string, bind: (el: HTMLElement) => void) {
  menuEl.innerHTML = html;
  menuEl.classList.remove('hidden');
  const w = menuEl.offsetWidth, h = menuEl.offsetHeight;
  menuEl.style.left = `${Math.min(x, window.innerWidth - w - 8)}px`;
  menuEl.style.top = `${Math.min(y, window.innerHeight - h - 8)}px`;
  bind(menuEl);
}
function hideMenu() {
  menuEl.classList.add('hidden');
}
viewport.addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const t = e.target as HTMLElement;
  const linkId = (t.closest('[data-link]') as Element | null)?.getAttribute('data-link');
  const cardEl = t.closest('.card') as HTMLElement | null;
  if (linkId) {
    const l = doc.links.find((x) => x.id === linkId)!;
    selLink = linkId;
    sel.clear();
    render();
    const a = cardById(l.from)!, b = cardById(l.to)!;
    const def = ruleKind(doc, a.label, b.label);
    const kind = kindOf(doc, l);
    const kinds = (['arrow', 'double', 'plus', 'dot'] as LinkKind[])
      .map((k) => `<button data-kind="${k}" class="${k === kind ? 'cur' : ''}"><span>${KIND_NAME[k]}</span>${k === def ? `<span class="badge ${l.kind ? 'man' : 'def'}">${l.kind ? '' : 'デフォルト'}</span>` : ''}</button>`)
      .join('');
    const curves = Object.entries(CURVE_NAME).map(([k, n]) => `<button data-curve="${k}" class="${k === l.curve ? 'cur' : ''}">${n}</button>`).join('');
    showMenu(e.clientX, e.clientY, `<div class="mt">線の種類</div>${kinds}<hr><div class="mt">曲げ方</div>${curves}<hr>${l.kind ? '<button data-act="reset">デフォルトに戻す</button>' : ''}<button data-act="flip">向きを入れかえる</button><button data-act="del">削除</button>`, (m) => {
      m.querySelectorAll<HTMLElement>('[data-kind]').forEach((b) =>
        b.addEventListener('click', () => {
          const k = b.dataset.kind as LinkKind;
          change(() => (l.kind = k === def ? null : k));
          hideMenu();
        }),
      );
      m.querySelectorAll<HTMLElement>('[data-curve]').forEach((b) =>
        b.addEventListener('click', () => {
          change(() => (l.curve = b.dataset.curve as Link['curve']));
          hideMenu();
        }),
      );
      m.querySelector('[data-act=reset]')?.addEventListener('click', () => {
        change(() => (l.kind = null));
        hideMenu();
      });
      m.querySelector('[data-act=flip]')!.addEventListener('click', () => {
        change(() => ([l.from, l.to] = [l.to, l.from]));
        hideMenu();
      });
      m.querySelector('[data-act=del]')!.addEventListener('click', () => {
        deleteSelection();
        hideMenu();
      });
    });
  } else if (cardEl) {
    const id = cardEl.dataset.id!;
    if (!sel.has(id)) sel = new Set([id]);
    selLink = null;
    render();
    const labels = doc.labels.map((l) => `<button data-label="${l.id}"><span>${esc(l.name)}</span></button>`).join('');
    showMenu(e.clientX, e.clientY, `<div class="mt">ラベル</div>${labels}<hr><button data-act="edit">文字を編集</button><button data-act="dup">複製</button><button data-act="del">削除</button>`, (m) => {
      m.querySelectorAll<HTMLElement>('[data-label]').forEach((b) =>
        b.addEventListener('click', () => {
          setLabel(b.dataset.label!);
          hideMenu();
        }),
      );
      m.querySelector('[data-act=edit]')!.addEventListener('click', () => {
        hideMenu();
        startEdit(id);
      });
      m.querySelector('[data-act=dup]')!.addEventListener('click', () => {
        copySelection();
        paste();
        hideMenu();
      });
      m.querySelector('[data-act=del]')!.addEventListener('click', () => {
        deleteSelection();
        hideMenu();
      });
    });
  } else {
    const p = toWorld(e);
    showMenu(e.clientX, e.clientY, `<button data-act="new">ここにカードを作成</button>${clipboard ? '<button data-act="paste">貼り付け</button>' : ''}<button data-act="tidy">ととのえる</button><button data-act="fit">全体を表示</button>`, (m) => {
      m.querySelector('[data-act=new]')!.addEventListener('click', () => {
        hideMenu();
        begin();
        const c = createCard(p.x, p.y, curLabel);
        sel = new Set([c.id]);
        touched();
        startEdit(c.id, true, false);
      });
      m.querySelector('[data-act=paste]')?.addEventListener('click', () => {
        hideMenu();
        paste();
      });
      m.querySelector('[data-act=tidy]')!.addEventListener('click', () => {
        hideMenu();
        runTidy();
      });
      m.querySelector('[data-act=fit]')!.addEventListener('click', () => {
        hideMenu();
        fit();
      });
    });
  }
});
document.addEventListener('pointerdown', (e) => {
  const t = e.target as HTMLElement;
  if (!menuEl.contains(t) && !viewport.contains(t) && !t.closest('#tidy-level')) hideMenu();
});

// ---------- 左パネル ----------
palette.addEventListener('click', (e) => {
  const t = e.target as HTMLElement;
  const lab = t.closest('[data-label]') as HTMLElement | null;
  if (lab) setLabel(lab.dataset.label!);
  const sz = t.closest('[data-size]') as HTMLElement | null;
  if (sz) setSize(sz.dataset.size!);
});

// ---------- キーボード ----------
window.addEventListener('keydown', (e) => {
  if (!$('#modal-back').classList.contains('hidden')) {
    if (e.key === 'Escape') closeModal();
    return;
  }
  const t = e.target as HTMLElement;
  const inField = ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) && t.id !== 'editor';
  const mod = e.metaKey || e.ctrlKey;
  if (mod) {
    const code = e.code;
    if (code === 'KeyS') { e.preventDefault(); doSave(e.shiftKey); return; }
    if (code === 'KeyO') { e.preventDefault(); doOpen(); return; }
    if (code === 'KeyN') { e.preventDefault(); doNew(); return; }
    if (code === 'Equal' || code === 'Semicolon' || code === 'NumpadAdd' || e.key === '+') { e.preventDefault(); zoomStep(1); return; }
    if (code === 'Minus' || code === 'NumpadSubtract') { e.preventDefault(); zoomStep(-1); return; }
    if (code === 'Digit0' || code === 'Numpad0') { e.preventDefault(); zoomAt(1); return; }
    if (inField) return;
    if (code === 'KeyZ') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return; }
    if (code === 'KeyY') { e.preventDefault(); redo(); return; }
    if (code === 'KeyA') { e.preventDefault(); sel = new Set(doc.cards.map((c) => c.id)); selLink = null; render(); return; }
    if (code === 'KeyC') { copySelection(); return; }
    if (code === 'KeyX') { copySelection(); deleteSelection(); return; }
    if (code === 'KeyV') { e.preventDefault(); paste(); return; }
    if (code === 'KeyD') { e.preventDefault(); copySelection(); paste(); return; }
    return;
  }
  if (inField) return;
  if (e.code === 'Space') {
    spaceDown = true;
    viewport.classList.add('space');
    e.preventDefault();
    return;
  }
  if (e.shiftKey && e.code === 'Digit1') { e.preventDefault(); fit(); return; }
  if (e.shiftKey && e.code === 'Digit2') { e.preventDefault(); fit(true); return; }
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit && !e.shiftKey) {
    const l = doc.labels[Number(digit[1]) - 1];
    if (l) setLabel(l.id);
    return;
  }
  switch (e.code) {
    case 'BracketLeft': stepSize(-1); return;
    case 'BracketRight': stepSize(1); return;
    case 'Backslash': case 'IntlRo': return;
    case 'KeyT': runTidy(); return;
    case 'Enter':
      if (sel.size === 1) { e.preventDefault(); startEdit([...sel][0]); }
      return;
    case 'Tab':
      e.preventDefault();
      createConnected(e.shiftKey ? 'right' : 'down');
      return;
    case 'Delete':
    case 'Backspace':
      e.preventDefault();
      deleteSelection();
      return;
    case 'Escape':
      sel.clear();
      selLink = null;
      hideMenu();
      render();
      return;
    case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown': {
      if (!sel.size) return;
      e.preventDefault();
      const s = e.shiftKey ? 32 : 8;
      const dx = e.code === 'ArrowLeft' ? -s : e.code === 'ArrowRight' ? s : 0;
      const dy = e.code === 'ArrowUp' ? -s : e.code === 'ArrowDown' ? s : 0;
      change(() => [...sel].forEach((id) => { const c = cardById(id)!; c.x += dx; c.y += dy; }));
    }
  }
});
window.addEventListener('keyup', (e) => {
  if (e.code === 'Space') {
    spaceDown = false;
    viewport.classList.remove('space');
  }
});

// ---------- ファイル ----------
async function askUser(message: string): Promise<boolean> {
  if (isTauri) {
    const { ask } = await import('@tauri-apps/plugin-dialog');
    return ask(message, { title: 'ZUKAI', kind: 'warning', okLabel: 'はい', cancelLabel: 'キャンセル' });
  }
  return window.confirm(message);
}
function toast(msg: string) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout((t as HTMLElement & { _t?: number })._t);
  (t as HTMLElement & { _t?: number })._t = window.setTimeout(() => t.classList.add('hidden'), 2600);
}
async function doSave(saveAs = false) {
  commitEdit();
  try {
    const p = await saveDoc(doc, saveAs ? null : isTauri ? path : null, fileName(path));
    if (!p) return;
    path = p;
    dirty = false;
    scheduleAutosave();
    render();
    toast(`保存しました：${fileName(p)}.json`);
  } catch (err) {
    toast(`保存できませんでした：${(err as Error).message}`);
  }
}
function loadDoc(d: Doc, p: string | null) {
  doc = d;
  path = p;
  dirty = false;
  sel.clear();
  selLink = null;
  history = [];
  future = [];
  render();
  fit();
  scheduleAutosave();
}
async function doOpen(p?: string) {
  if (dirty && !(await askUser('保存していない変更があります。破棄して開きますか？'))) return;
  try {
    const r = await openDoc(p);
    if (r) {
      loadDoc(r.doc, r.path);
      toast(`開きました：${fileName(r.path)}`);
    }
  } catch (err) {
    toast(`開けませんでした：${(err as Error).message}`);
  }
}
async function doNew() {
  if (dirty && !(await askUser('保存していない変更があります。破棄して新規作成しますか？'))) return;
  const d = newDoc();
  d.style = doc.style;
  applyStyle(d, doc.style);
  d.labels = JSON.parse(JSON.stringify(doc.labels));
  d.rules = JSON.parse(JSON.stringify(doc.rules));
  loadDoc(d, null);
}

window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  const f = e.dataTransfer?.files?.[0];
  if (!f) return;
  if (dirty && !(await askUser('保存していない変更があります。破棄して開きますか？'))) return;
  try {
    loadDoc(await readDropped(f), isTauri ? null : f.name);
    toast(`開きました：${f.name}`);
  } catch (err) {
    toast(`開けませんでした：${(err as Error).message}`);
  }
});

// ---------- ツールバー ----------
$('#toolbar').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('[data-cmd]') as HTMLElement | null;
  if (!b) return;
  switch (b.dataset.cmd) {
    case 'new': doNew(); break;
    case 'open': doOpen(); break;
    case 'save': doSave(); break;
    case 'mono': change(() => (doc.mono = !doc.mono)); break;
    case 'tidy': runTidy(); break;
    case 'tidy-level': {
      const r = b.getBoundingClientRect();
      const items = (['weak', 'mid', 'strong'] as TidyLevel[])
        .map((lv) => `<button data-lv="${lv}" class="${lv === tidyLevel ? 'cur' : ''}"><span>${TIDY_NAME[lv]}<span class="desc">${TIDY_DESC[lv]}</span></span>${lv === tidyLevel ? '✓' : ''}</button>`)
        .join('');
      showMenu(r.right - 220, r.bottom + 6, `<div class="mt">ととのえる強さ</div>${items}`, (m) => {
        m.querySelectorAll<HTMLElement>('[data-lv]').forEach((x) =>
          x.addEventListener('click', () => {
            tidyLevel = x.dataset.lv as TidyLevel;
            try { localStorage.setItem('zukai.tidyLevel', tidyLevel); } catch { /* 無視 */ }
            hideMenu();
            render();
          }),
        );
      });
      break;
    }
    case 'labels': openLabelEditor(); break;
    case 'rules': openRules(); break;
    case 'zoom-in': zoomStep(1); break;
    case 'zoom-out': zoomStep(-1); break;
    case 'zoom-reset': zoomAt(1); break;
    case 'zoom-fit': fit(); break;
  }
});
($('#style-select') as HTMLSelectElement).addEventListener('change', (e) => {
  const v = (e.target as HTMLSelectElement).value as StyleId;
  change(() => applyStyle(doc, v));
  viewport.focus();
});

// ---------- ダイアログ ----------
function openModal(html: string) {
  $('#modal').innerHTML = html;
  $('#modal-back').classList.remove('hidden');
}
function closeModal() {
  $('#modal-back').classList.add('hidden');
  viewport.focus();
  render();
}
$('#modal-back').addEventListener('pointerdown', (e) => {
  if (e.target === $('#modal-back')) closeModal();
});

let editLabelId = 'problem';
function openLabelEditor() {
  const snap = snapshot();
  let changed = false;
  const draw = () => {
    const l = labelOf(doc, editLabelId);
    const opt = (key: string, items: [string, string][]) =>
      `<div class="seg" data-key="${key}">${items.map(([v, t]) => `<button data-v="${v}" class="${String((l as unknown as Record<string, unknown>)[key]) === v ? 'on' : ''}">${t}</button>`).join('')}</div>`;
    const sample: Card = { id: '__preview', label: l.id, text: '敵の動きが\n読みやすすぎる', note: '', size: null, x: 0, y: 0, fixedWidth: null };
    const m = measure(doc, sample);
    openModal(`
      <h2>ラベルの書式設定</h2>
      <div class="labels-ed">
        <div>
          ${doc.labels.map((x) => `<button class="lab-row ${x.id === l.id ? 'cur' : ''}" data-pick="${x.id}"><span class="sw" style="background:${x.color}"></span>${esc(x.name)}</button>`).join('')}
          <div class="row" style="margin-top:10px"><button class="btn" data-act="add">＋ 追加</button><button class="btn danger" data-act="remove">削除</button></div>
        </div>
        <div style="display:flex;flex-direction:column;gap:14px">
          <div class="field"><label for="m-name">名前</label><input type="text" id="m-name" value="${esc(l.name)}"></div>
          <div class="field"><div class="flabel">色</div><div class="swatches">${PALETTE.map((p) => `<button data-color="${p.color}" class="${p.color === l.color ? 'on' : ''}" style="background:${p.color}" aria-label="${p.name}"></button>`).join('')}<input type="color" id="m-color" value="${l.color}" aria-label="色を自由に選ぶ"></div></div>
          <div class="field"><div class="flabel">形</div>${opt('shape', [['rect', '四角'], ['round', '角丸'], ['pill', 'カプセル']])}</div>
          <div class="field"><div class="flabel">枠線</div>${opt('line', [['solid', '実線'], ['double', '二重'], ['dashed', '点線'], ['none', 'なし']])}</div>
          <div class="field"><div class="flabel">塗り</div>${opt('fill', [['white', '白'], ['tint', '薄い色'], ['solid', '濃い色']])}</div>
          <div class="field"><div class="flabel">影</div>${opt('shadow', [['none', 'なし'], ['offset', 'ずらし影'], ['soft', 'ふんわり']])}</div>
          <div class="field"><div class="flabel">ラベル札</div>${opt('tag', [['overlap', '枠に重ねる'], ['chip', '中にチップ'], ['band', '上の帯']])}</div>
          <div class="field"><div class="flabel">既定の文字サイズ</div>${opt('size', SIZES.map((s) => [s, s]))}</div>
          <div class="field"><div class="flabel">文字の太さ</div>${opt('bold', [['false', '普通'], ['true', '太字']])}</div>
        </div>
        <div>
          <div class="flabel" style="font-size:11.5px;font-weight:700;color:var(--muted);margin-bottom:8px">プレビュー</div>
          <div class="preview"><div style="position:relative;width:${m.w}px;height:${m.h + 24}px"><div id="pv-host" style="position:absolute;left:0;top:0"></div></div></div>
          <div class="info" style="margin-top:12px">ここでの設定は、このラベルの全カードに反映されます。ツールバーのスタイル（A/B/C）を切り替えると、形・影・札がまとめて変わります（色はそのまま）。</div>
        </div>
      </div>
      <div class="mfoot"><button class="btn" data-act="cancel">キャンセル</button><button class="btn primary" data-act="ok">完了</button></div>`);
    const host = document.getElementById('pv-host')!;
    host.innerHTML = cardHTML(sample, { ...m, x: 0, y: 0 });
    const card = host.firstElementChild as HTMLElement;
    card.style.left = '0';
    card.style.top = '0';
    card.querySelectorAll('.handle').forEach((h) => h.remove());
    const modal = $('#modal');
    modal.querySelectorAll<HTMLElement>('[data-pick]').forEach((b) => b.addEventListener('click', () => { editLabelId = b.dataset.pick!; draw(); }));
    const upd = (fn: () => void) => { fn(); changed = true; draw(); };
    modal.querySelectorAll<HTMLElement>('[data-key] button').forEach((b) =>
      b.addEventListener('click', () => {
        const key = (b.parentElement as HTMLElement).dataset.key!;
        const v = b.dataset.v!;
        upd(() => ((l as unknown as Record<string, unknown>)[key] = key === 'bold' ? v === 'true' : v));
      }),
    );
    modal.querySelectorAll<HTMLElement>('[data-color]').forEach((b) => b.addEventListener('click', () => upd(() => (l.color = b.dataset.color!))));
    (modal.querySelector('#m-color') as HTMLInputElement).addEventListener('change', (e) => upd(() => (l.color = (e.target as HTMLInputElement).value)));
    (modal.querySelector('#m-name') as HTMLInputElement).addEventListener('change', (e) => upd(() => (l.name = (e.target as HTMLInputElement).value || l.name)));
    modal.querySelector('[data-act=add]')!.addEventListener('click', () =>
      upd(() => {
        const id = uid('lab');
        doc.labels.push({ ...l, id, name: '新しいラベル', color: PALETTE[doc.labels.length % PALETTE.length].color });
        doc.rules[id] = {};
        for (const o of doc.labels) {
          doc.rules[id][o.id] = 'arrow';
          doc.rules[o.id] = doc.rules[o.id] ?? {};
          doc.rules[o.id][id] = 'arrow';
        }
        editLabelId = id;
      }),
    );
    modal.querySelector('[data-act=remove]')!.addEventListener('click', async () => {
      if (doc.labels.length <= 1) return;
      const used = doc.cards.filter((c) => c.label === l.id).length;
      const fallback = doc.labels.find((x) => x.id !== l.id)!;
      if (used && !(await askUser(`「${l.name}」のカードが${used}枚あります。「${fallback.name}」に変えて削除しますか？`))) return;
      upd(() => {
        doc.cards.forEach((c) => { if (c.label === l.id) c.label = fallback.id; });
        doc.labels = doc.labels.filter((x) => x.id !== l.id);
        delete doc.rules[l.id];
        if (curLabel === l.id) curLabel = fallback.id;
        editLabelId = fallback.id;
      });
    });
    modal.querySelector('[data-act=cancel]')!.addEventListener('click', () => { doc = JSON.parse(snap); closeModal(); });
    modal.querySelector('[data-act=ok]')!.addEventListener('click', () => {
      if (changed && snap !== snapshot()) { history.push(snap); future = []; dirty = true; scheduleAutosave(); }
      closeModal();
    });
  };
  draw();
}

function openRules() {
  const snap = snapshot();
  const draw = () => {
    const head = doc.labels.map((l) => `<th style="color:${darkOf(l.color)}">${esc(l.name)}</th>`).join('');
    const rows = doc.labels
      .map((a) => `<tr><th style="color:${darkOf(a.color)};text-align:left">${esc(a.name)}</th>${doc.labels.map((b) => `<td><select data-a="${a.id}" data-b="${b.id}">${(['arrow', 'double', 'plus', 'dot'] as LinkKind[]).map((k) => `<option value="${k}" ${ruleKind(doc, a.id, b.id) === k ? 'selected' : ''}>${KIND_NAME[k]}</option>`).join('')}</select></td>`).join('')}</tr>`)
      .join('');
    openModal(`
      <h2>接続ルール</h2>
      <div style="font-size:13px;color:var(--muted);margin-bottom:12px">行＝つなぐ元、列＝つなぐ先。ここで決めた線が「デフォルト」になります。手動で変えた線はそのまま残ります。</div>
      <div style="overflow-x:auto"><table class="rules"><tr><th>元 ＼ 先</th>${head}</tr>${rows}</table></div>
      <div class="mfoot"><button class="btn" data-act="reset" style="margin-right:auto">標準のルールに戻す</button><button class="btn" data-act="cancel">キャンセル</button><button class="btn primary" data-act="ok">完了</button></div>`);
    const modal = $('#modal');
    modal.querySelectorAll<HTMLSelectElement>('select[data-a]').forEach((s) =>
      s.addEventListener('change', () => {
        doc.rules[s.dataset.a!] = doc.rules[s.dataset.a!] ?? {};
        doc.rules[s.dataset.a!][s.dataset.b!] = s.value as LinkKind;
        render();
      }),
    );
    modal.querySelector('[data-act=reset]')!.addEventListener('click', () => {
      const def = defaultRules();
      for (const a of Object.keys(def)) doc.rules[a] = { ...(doc.rules[a] ?? {}), ...def[a] };
      draw();
      render();
    });
    modal.querySelector('[data-act=cancel]')!.addEventListener('click', () => { doc = JSON.parse(snap); closeModal(); });
    modal.querySelector('[data-act=ok]')!.addEventListener('click', () => {
      if (snap !== snapshot()) { history.push(snap); future = []; dirty = true; scheduleAutosave(); }
      closeModal();
    });
  };
  draw();
}

// ---------- 起動 ----------
function sampleDoc(): Doc {
  const d = newDoc();
  const mk = (id: string, label: string, text: string, x: number, y: number, note = ''): Card => ({ id, label, text, note, size: null, x, y, fixedWidth: null });
  d.cards = [
    mk('a', 'critical', '1：毎回同じ展開になる', 120, 40),
    mk('b', 'problem', '2：上級者がすぐ飽きる', 520, 40),
    mk('s', 'solution', 'ランダムな天候イベントを入れる', 250, 200, 'バランス調整が必要'),
    mk('r', 'result', '遊ぶたびに\n違う作戦が必要になる', 290, 360),
  ];
  d.links = [
    { id: 'l1', from: 'a', to: 'b', kind: null, curve: 'straight', text: '' },
    { id: 'l2', from: 'a', to: 's', kind: null, curve: 'straight', text: '' },
    { id: 'l3', from: 's', to: 'r', kind: null, curve: 'straight', text: '' },
  ];
  return d;
}

function start() {
  let restored = false;
  try {
    const saved = localStorage.getItem('zukai.autosave');
    if (saved) {
      const s = JSON.parse(saved);
      if (s?.doc?.cards) {
        doc = s.doc;
        // 以前の例の文章がそのまま残っていたら、新しい例に置きかえる
        const fresh = new Map(sampleDoc().cards.map((c) => [c.id, c]));
        const OLD: Record<string, string> = { a: '1：スクロール方向が反発する', b: '2：激変する移動速度', s: 'スクロール基準を片方のプレイヤーにしぼる', r: '2人のプレイヤーは\n別物にする必要がある' };
        for (const c of doc.cards) {
          if (OLD[c.id] && c.text === OLD[c.id]) {
            c.text = fresh.get(c.id)!.text;
            if (c.note === '解決不充分！') c.note = fresh.get(c.id)!.note;
          }
        }
        path = s.path ?? null;
        dirty = !!s.dirty;
        restored = true;
      }
    }
  } catch {
    /* 壊れた自動保存は無視 */
  }
  if (!restored) doc = sampleDoc();
  render();
  requestAnimationFrame(() => {
    fit();
    if (restored) toast('前回の続きを開きました');
  });
}
window.addEventListener('resize', () => applyView());
start();
