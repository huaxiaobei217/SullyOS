/**
 * 书影架 · 随读配图与「插图排进正文」（个人二改，参考 MoRead 1.6.0）
 *
 * - 先检查 NovelAI Key 是否配好，没配直接提示，不白花聊天模型额度。
 * - 用 neutralCall 从当前章节挑出最有画面感的段落，转成英文 book-illustration prompt + 一句中文图注。
 * - 调现有 utils/nai.ts 的 generateNaiImage（复用用户已配的画风与 Key），图片存 IndexedDB（blobref），
 *   localStorage 只存极小的元数据。
 * - 记下今日已画 / 失败次数；每章上限 1–4 张；按书开关「插图排进正文」。
 */
import type { APIConfig } from '../types';
import { putImageBlob, deleteBlobRef } from './blobRef';
import { isNaiReady, generateNaiImage } from './nai';
import { neutralCall, type ShelfBook } from './shelf';

const LS_ILLUST = 'sully_shelf_illust_v1';
const LS_INLINE_PREF = 'sully_shelf_illust_inline_v1';
const LS_CAP_PREF = 'sully_shelf_illust_cap_v1';
const LS_STATS = 'sully_shelf_illust_stats_v1';
export const SHELF_ILLUST_EVENT = 'sully:shelf-illust-changed';

export interface ShelfIllust {
  id: string;
  bookId: string;
  ch: number;
  para: number;
  token: string;
  caption: string;
  prompt: string;
  createdAt: number;
}

export interface IllustDailyStats {
  date: string;
  ok: number;
  failed: number;
}

const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

const emit = () => {
  try { window.dispatchEvent(new Event(SHELF_ILLUST_EVENT)); } catch { /* ignore */ }
};

export function loadAllIllusts(): ShelfIllust[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_ILLUST) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}

function saveAllIllusts(list: ShelfIllust[]) {
  try { localStorage.setItem(LS_ILLUST, JSON.stringify(list)); } catch { /* ignore */ }
  emit();
}

export function getChapterIllusts(bookId: string, ch: number): ShelfIllust[] {
  return loadAllIllusts()
    .filter(x => x.bookId === bookId && x.ch === ch)
    .sort((a, b) => a.para - b.para || a.createdAt - b.createdAt);
}

export async function deleteIllust(id: string): Promise<void> {
  const all = loadAllIllusts();
  const target = all.find(x => x.id === id);
  saveAllIllusts(all.filter(x => x.id !== id));
  if (target?.token) {
    try { await deleteBlobRef(target.token); } catch { /* ignore */ }
  }
}

export function isInlineIllustOn(bookId: string): boolean {
  try {
    const map = JSON.parse(localStorage.getItem(LS_INLINE_PREF) || '{}') || {};
    return map[bookId] !== false;
  } catch { return true; }
}

export function setInlineIllustOn(bookId: string, on: boolean): void {
  try {
    const map = JSON.parse(localStorage.getItem(LS_INLINE_PREF) || '{}') || {};
    map[bookId] = on;
    localStorage.setItem(LS_INLINE_PREF, JSON.stringify(map));
  } catch { /* ignore */ }
  emit();
}

export function getIllustCapPerChapter(): number {
  try {
    const n = Number(localStorage.getItem(LS_CAP_PREF) || '2');
    return Number.isFinite(n) ? Math.max(1, Math.min(4, Math.round(n))) : 2;
  } catch { return 2; }
}

export function setIllustCapPerChapter(cap: number): void {
  try { localStorage.setItem(LS_CAP_PREF, String(Math.max(1, Math.min(4, Math.round(cap))))); } catch { /* ignore */ }
  emit();
}

export function getIllustDailyStats(): IllustDailyStats {
  const date = todayKey();
  try {
    const raw = JSON.parse(localStorage.getItem(LS_STATS) || 'null');
    if (raw?.date === date) return { date, ok: Number(raw.ok) || 0, failed: Number(raw.failed) || 0 };
  } catch { /* ignore */ }
  return { date, ok: 0, failed: 0 };
}

function bumpStat(kind: 'ok' | 'failed') {
  const cur = getIllustDailyStats();
  cur[kind] += 1;
  try { localStorage.setItem(LS_STATS, JSON.stringify(cur)); } catch { /* ignore */ }
  emit();
}

interface PickedScene {
  para: number;
  caption: string;
  prompt: string;
}

export async function generateChapterIllustrations(
  api: APIConfig,
  book: ShelfBook,
  ch: number,
  paras: string[],
  onProgress?: (msg: string) => void,
): Promise<{ created: number; failed: number }> {
  if (!isNaiReady()) {
    throw new Error('还没填 NovelAI 的 Key（先去「设置 → NovelAI 生图」配置，不浪费额度）');
  }
  const existing = getChapterIllusts(book.id, ch);
  const cap = getIllustCapPerChapter();
  const remaining = cap - existing.length;
  if (remaining <= 0) {
    throw new Error(`这一章已经画满 ${cap} 张了（可在上面调高上限或删掉旧图）`);
  }

  const usedParas = new Set(existing.map(x => x.para));
  const candidates = paras
    .map((text, idx) => ({ idx, text: text.trim() }))
    .filter(x => x.text.length >= 25 && !usedParas.has(x.idx));
  if (!candidates.length) {
    throw new Error('这一章没有合适的长段落可以配图');
  }

  // 控制喂给模型的长度（均匀采样最多 60 段）
  const step = Math.max(1, Math.floor(candidates.length / 60));
  const sampled = candidates.filter((_, i) => i % step === 0).slice(0, 60);
  const chapterSnippet = sampled
    .map(x => `[#${x.idx}] ${x.text.slice(0, 220)}`)
    .join('\n');

  onProgress?.('正在挑最有画面感的段落…');
  const rawPick = await neutralCall(
    api,
    `你是出版级插画编辑。从下面带 [#段号] 的小说正文里，挑出最适合画成插画的 1～${remaining} 个画面（段落之间尽量拉开距离）。
只输出 JSON 数组，不要解释，格式：
[{"para":段号数字,"caption":"不超过16个字的中文图注","prompt":"english danbooru-style literary book illustration prompt, scenic composition, lighting, mood, no text, no speech bubble, no watermark"}]
要求：
- prompt 只用英文词组/短句，描写人物外形动作（若出现人物）、环境、光线、构图、氛围，不写画师名和质量词。
- 如果这一章实在没什么画面感，只挑 1 个最有氛围的场景。`,
    `书名：《${book.title}》\n章节：${book.chapterTitles[ch] || `第 ${ch + 1} 章`}\n\n${chapterSnippet}`,
    '书影架·挑配图段落',
    900,
  );

  const match = String(rawPick || '').replace(/```(?:json)?/gi, '').match(/\[[\s\S]*\]/);
  let picks: PickedScene[] = [];
  if (match) {
    try {
      const arr = JSON.parse(match[0]);
      if (Array.isArray(arr)) {
        picks = arr
          .map((x: any) => ({
            para: Math.max(0, Math.min(paras.length - 1, Math.round(Number(x?.para)))),
            caption: String(x?.caption || '').trim().slice(0, 24) || '章节插图',
            prompt: String(x?.prompt || '').trim(),
          }))
          .filter(x => Number.isFinite(x.para) && x.prompt && !usedParas.has(x.para))
          .slice(0, remaining);
      }
    } catch { picks = []; }
  }
  if (!picks.length) throw new Error('没挑出合适的配图段落，再试一次看看');

  let created = 0;
  let failed = 0;
  for (let i = 0; i < picks.length; i++) {
    const p = picks[i];
    try {
      onProgress?.(`正在画第 ${i + 1}/${picks.length} 张…`);
      const blob = await generateNaiImage(p.prompt, {
        orient: 'landscape',
        allowPeople: true,
        onProgress: m => onProgress?.(`第 ${i + 1}/${picks.length} 张 · ${m}`),
      });
      const token = await putImageBlob(blob);
      const item: ShelfIllust = {
        id: `ill_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        bookId: book.id,
        ch,
        para: p.para,
        token,
        caption: p.caption,
        prompt: p.prompt,
        createdAt: Date.now(),
      };
      saveAllIllusts([...loadAllIllusts(), item]);
      bumpStat('ok');
      created++;
    } catch (e: any) {
      bumpStat('failed');
      failed++;
      console.warn('[shelfIllust] generate failed:', e?.message || e);
      if (picks.length === 1) throw e;
    }
  }
  return { created, failed };
}
