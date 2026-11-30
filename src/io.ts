// 保存と読み込み（Macアプリでは標準のダイアログ、ブラウザではダウンロード／ファイル選択）
import { Doc, normalizeDoc } from './model';

const isTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
const FILTERS = [{ name: 'ZUKAI 図（JSON）', extensions: ['json'] }];
const RECENT_KEY = 'zukai.recent';

export function serialize(doc: Doc): string {
  return JSON.stringify(doc, null, 2);
}

export function recentFiles(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
  } catch {
    return [];
  }
}
function pushRecent(path: string) {
  try {
    const list = [path, ...recentFiles().filter((p) => p !== path)].slice(0, 8);
    localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  } catch {
    /* 保存できなくても動作に支障はない */
  }
}

export async function saveDoc(doc: Doc, path: string | null, name: string): Promise<string | null> {
  const text = serialize(doc);
  if (isTauri()) {
    const { save } = await import('@tauri-apps/plugin-dialog');
    const { writeTextFile } = await import('@tauri-apps/plugin-fs');
    let target = path;
    if (!target) {
      target = await save({ filters: FILTERS, defaultPath: `${name}.json` });
      if (!target) return null;
      if (!target.toLowerCase().endsWith('.json')) target += '.json';
    }
    await writeTextFile(target, text);
    pushRecent(target);
    return target;
  }
  const blob = new Blob([text], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${name}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  return `${name}.json`;
}

export async function openDoc(path?: string): Promise<{ doc: Doc; path: string } | null> {
  if (isTauri()) {
    const { open } = await import('@tauri-apps/plugin-dialog');
    const { readTextFile } = await import('@tauri-apps/plugin-fs');
    let target = path ?? null;
    if (!target) {
      const picked = await open({ filters: FILTERS, multiple: false, directory: false });
      if (!picked || Array.isArray(picked)) return null;
      target = picked;
    }
    const doc = normalizeDoc(JSON.parse(await readTextFile(target)));
    pushRecent(target);
    return { doc, path: target };
  }
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return resolve(null);
      try {
        resolve({ doc: normalizeDoc(JSON.parse(await f.text())), path: f.name });
      } catch (e) {
        reject(e);
      }
    };
    input.click();
  });
}

export async function readDropped(file: File): Promise<Doc> {
  return normalizeDoc(JSON.parse(await file.text()));
}

export function fileName(path: string | null): string {
  if (!path) return '名称未設定';
  return path.split(/[\\/]/).pop()!.replace(/\.json$/i, '');
}
