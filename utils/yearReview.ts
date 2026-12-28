/**
 * 2026 年度报告（个人二改 · 轻量无冲突版）
 * - 纯本机读取：聊天记录(IndexedDB)、音乐统计、书影架+插图、页脚(纸条/问答/电台/胶囊)、
 *   番外小剧场、身体/小米手环、绘图记录
 * - 支持一键让角色按真实统计写一封 2026 年终寄语（手动触发，缓存到 localStorage）
 * - 支持 Canvas 2D 导出暖金夜色 PNG 年度明信片海报（不联网、不耗 token）
 */
import type { APIConfig, CharacterProfile, Message } from '../types';
import { DB } from './db';
import { loadMusicStats, fmtDur as fmtMusicDur } from './music/musicStats';
import { loadShelf, loadStats as loadShelfStats } from './shelf';
import { loadFootnote, callAsChar } from './footnote';
import { loadBody } from './bodyLog';
import { shareOrDownloadBlob } from './shareExport';

export const YEAR_REVIEW_TARGET = 2026;
const LS_LETTERS = 'sully_year_review_letter_v1';

export interface TopSongItem {
  name: string;
  artists: string;
  plays: number;
  sec: number;
}

export interface YearReviewData {
  year: number;
  charId: string;
  charName: string;
  userName: string;
  isFallbackAllTime: boolean; // 若 2026 年内无聊天记录但有历史记录，回退展示全量
  generatedAt: number;

  chat: {
    totalMsgs: number;
    userMsgs: number;
    charMsgs: number;
    totalChars: number;
    userChars: number;
    charChars: number;
    activeDays: number;
    longestStreak: number;
    lateNightMsgs: number; // 00:00 - 04:59
    peakMonth: number; // 1..12, 0 if none
    peakMonthCount: number;
    monthlyCounts: number[]; // length 12
    peakHour: number; // 0..23
    peakPeriodLabel: string;
    hourlyCounts: number[]; // length 24
    busiestDay: string; // YYYY-MM-DD
    busiestDayCount: number;
    firstAt?: number;
    allTimeFirstAt?: number;
    daysSinceFirst: number;
  };

  music: {
    totalSec: number;
    togetherSec: number;
    listenDays: number;
    topSongs: TopSongItem[];
    topArtist: string;
    charPicksCount: number;
  };

  shelf: {
    totalBooks: number;
    finishedInYear: number;
    readingSec: number;
    notesCount: number;
    chatsCount: number;
    illustCount: number;
    topBookTitle: string;
  };

  footnote: {
    cardsCount: number;
    qaCount: number;
    radioCount: number;
    asmrCount: number;
    capsulesSealed: number;
    capsulesOpened: number;
  };

  sideStory: {
    count: number;
    totalChars: number;
  };

  draw: {
    count: number;
  };

  body: {
    loggedDays: number;
    totalSteps: number;
    avgSleepMin: number;
    avgRestingHr: number;
    exerciseDays: number;
  };
}

export interface YearReviewLetter {
  charId: string;
  year: number;
  text: string;
  createdAt: number;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const dateKeyLocal = (ts: number) => {
  const d = new Date(ts);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};

const inYear = (ts: number | undefined, year: number): boolean => {
  if (!ts || !Number.isFinite(ts)) return false;
  return new Date(ts).getFullYear() === year;
};

const keyInYear = (key: string, year: number): boolean => key.startsWith(`${year}-`);

const periodLabelOfHour = (h: number): string => {
  if (h < 5) return '深夜';
  if (h < 8) return '清晨';
  if (h < 12) return '上午';
  if (h < 14) return '午间';
  if (h < 18) return '午后';
  if (h < 22) return '夜晚';
  return '入夜';
};

const cleanMsgText = (content: string): string =>
  String(content || '')
    .replace(/\[\[[A-Z_]+:[^\]]*\]\]/g, '')
    .replace(/<[^>]+>/g, '')
    .trim();

const computeLongestStreak = (sortedDays: string[]): number => {
  if (!sortedDays.length) return 0;
  let best = 1;
  let cur = 1;
  for (let i = 1; i < sortedDays.length; i++) {
    const prev = new Date(`${sortedDays[i - 1]}T00:00:00`).getTime();
    const curr = new Date(`${sortedDays[i]}T00:00:00`).getTime();
    const diffDays = Math.round((curr - prev) / 86400000);
    if (diffDays === 1) {
      cur++;
      if (cur > best) best = cur;
    } else if (diffDays > 1) {
      cur = 1;
    }
  }
  return best;
};

const safeReadJson = <T,>(key: string, fallback: T): T => {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
};

/**
 * 纯函数：从消息数组汇总年度聊天统计（方便 Node 单元测试）
 */
export function aggregateChatMessages(
  rawMessages: Pick<Message, 'role' | 'content' | 'timestamp' | 'groupId' | 'type'>[],
  year = YEAR_REVIEW_TARGET,
  now = Date.now(),
): { chat: YearReviewData['chat']; isFallbackAllTime: boolean } {
  const privateMsgs = (rawMessages || []).filter(
    m => !m.groupId && (m.role === 'user' || m.role === 'assistant') && m.type !== 'system',
  );
  const allTimeFirstAt = privateMsgs.reduce<number | undefined>(
    (min, m) => (m.timestamp && (!min || m.timestamp < min) ? m.timestamp : min),
    undefined,
  );

  const inYearMsgs = privateMsgs.filter(m => inYear(m.timestamp, year));
  const isFallbackAllTime = inYearMsgs.length === 0 && privateMsgs.length > 0;
  const targetMsgs = isFallbackAllTime ? privateMsgs : inYearMsgs;

  let userMsgs = 0;
  let charMsgs = 0;
  let userChars = 0;
  let charChars = 0;
  let lateNightMsgs = 0;
  const monthlyCounts = Array(12).fill(0);
  const hourlyCounts = Array(24).fill(0);
  const dayCounts = new Map<string, number>();
  let firstAt: number | undefined;

  for (const m of targetMsgs) {
    const len = cleanMsgText(m.content).length;
    if (m.role === 'user') {
      userMsgs++;
      userChars += len;
    } else {
      charMsgs++;
      charChars += len;
    }
    if (!m.timestamp) continue;
    if (!firstAt || m.timestamp < firstAt) firstAt = m.timestamp;
    const d = new Date(m.timestamp);
    monthlyCounts[d.getMonth()]++;
    const h = d.getHours();
    hourlyCounts[h]++;
    if (h >= 0 && h < 5) lateNightMsgs++;
    const dk = dateKeyLocal(m.timestamp);
    dayCounts.set(dk, (dayCounts.get(dk) || 0) + 1);
  }

  let peakMonth = 0;
  let peakMonthCount = 0;
  for (let i = 0; i < 12; i++) {
    if (monthlyCounts[i] > peakMonthCount) {
      peakMonthCount = monthlyCounts[i];
      peakMonth = i + 1;
    }
  }

  let peakHour = 22;
  let peakHourCount = -1;
  for (let i = 0; i < 24; i++) {
    if (hourlyCounts[i] > peakHourCount) {
      peakHourCount = hourlyCounts[i];
      peakHour = i;
    }
  }

  let busiestDay = '';
  let busiestDayCount = 0;
  const sortedDays = [...dayCounts.keys()].sort();
  for (const [dk, cnt] of dayCounts.entries()) {
    if (cnt > busiestDayCount) {
      busiestDay = dk;
      busiestDayCount = cnt;
    }
  }

  const refFirst = allTimeFirstAt || firstAt;
  const daysSinceFirst = refFirst ? Math.max(1, Math.floor((now - refFirst) / 86400000) + 1) : 0;

  return {
    isFallbackAllTime,
    chat: {
      totalMsgs: userMsgs + charMsgs,
      userMsgs,
      charMsgs,
      totalChars: userChars + charChars,
      userChars,
      charChars,
      activeDays: sortedDays.length,
      longestStreak: computeLongestStreak(sortedDays),
      lateNightMsgs,
      peakMonth,
      peakMonthCount,
      monthlyCounts,
      peakHour,
      peakPeriodLabel: periodLabelOfHour(peakHour),
      hourlyCounts,
      busiestDay,
      busiestDayCount,
      firstAt,
      allTimeFirstAt,
      daysSinceFirst,
    },
  };
}

export async function collectYearReviewData(
  char: CharacterProfile,
  userName: string,
  year = YEAR_REVIEW_TARGET,
): Promise<YearReviewData> {
  const charId = char.id;
  let messages: Message[] = [];
  try {
    messages = await DB.getMessagesByCharId(charId, true);
  } catch {
    messages = [];
  }
  const { chat, isFallbackAllTime } = aggregateChatMessages(messages, year);

  // 音乐统计
  const ms = loadMusicStats();
  const songs = Object.values(ms.songs || {});
  const yearListenDays = Object.entries(ms.days || {}).filter(([k, v]) => keyInYear(k, year) && v > 0);
  const useAllMusic = yearListenDays.length === 0 && songs.length > 0;
  const musicTotalSec = useAllMusic
    ? songs.reduce((a, x) => a + (x.sec || 0), 0)
    : yearListenDays.reduce((a, [, v]) => a + v, 0);
  const yearTogetherEntries = Object.entries(ms.togetherDays || {}).filter(([k]) => keyInYear(k, year));
  const togetherFromDays = yearTogetherEntries.reduce((a, [, rec]) => a + (rec?.[charId] || 0), 0);
  const togetherFromSongs = songs.reduce((a, x) => a + (x.together?.[charId] || 0), 0);
  const togetherSec = useAllMusic ? togetherFromSongs : Math.max(togetherFromDays, togetherFromSongs);

  const artistMap = new Map<string, number>();
  for (const s of songs) {
    for (const a of String(s.artists || '').split(/\s*[/、,&]\s*/).filter(Boolean)) {
      artistMap.set(a, (artistMap.get(a) || 0) + (s.sec || 0));
    }
  }
  const topArtist = [...artistMap.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  const topSongs: TopSongItem[] = songs
    .slice()
    .sort((a, b) => b.plays - a.plays || b.sec - a.sec)
    .slice(0, 3)
    .map(s => ({ name: s.name, artists: s.artists, plays: s.plays, sec: s.sec }));

  const songPicksAll = safeReadJson<Record<string, { log?: { at?: number }[] }>>('sully_char_song_picks_v1', {});
  const charPicksCount = (songPicksAll?.[charId]?.log || []).filter(p => !p.at || inYear(p.at, year)).length;

  // 书影架
  const shelf = loadShelf();
  const sStats = loadShelfStats();
  const shelfDayEntries = Object.entries(sStats.days || {}).filter(([k]) => keyInYear(k, year));
  const readingSec = shelfDayEntries.reduce((a, [, v]) => a + v, 0);
  const finishedInYear = Object.values(sStats.finished || {}).filter(ts => inYear(ts, year)).length;
  const notesCount = (shelf.notes || []).filter(n => (!charId || n.charId === charId) && inYear(n.at, year)).length;
  const chatsCount = (shelf.chat || []).filter(c => (!charId || c.charId === charId) && inYear(c.at, year)).length;
  const illustList = safeReadJson<{ createdAt?: number; charId?: string }[]>('sully_shelf_illust_v1', []);
  const illustCount = Array.isArray(illustList)
    ? illustList.filter(i => (!i.createdAt || inYear(i.createdAt, year))).length
    : 0;
  let topBookTitle = '';
  let topBookSec = 0;
  for (const b of shelf.books || []) {
    const sec = sStats.books?.[b.id] || 0;
    if (sec > topBookSec) {
      topBookSec = sec;
      topBookTitle = b.title;
    }
  }

  // 页脚
  const fn = loadFootnote();
  const cardsCount = (fn.cards || []).filter(c => c.charId === charId && inYear(c.createdAt, year)).length;
  const qaCount = (fn.qa || []).filter(q => q.charId === charId && inYear(q.createdAt, year)).length;
  const radioYear = (fn.radio || []).filter(r => r.charId === charId && inYear(r.createdAt, year));
  const asmrCount = radioYear.filter(r => r.channel === 'asmr').length;
  const capsulesYear = (fn.capsules || []).filter(c => c.charId === charId && inYear(c.createdAt, year));
  const capsulesOpened = (fn.capsules || []).filter(c => c.charId === charId && c.opened && inYear(c.openedAt || c.createdAt, year)).length;

  // 番外小剧场
  const sideStories = safeReadJson<{ charId?: string; createdAt?: number; turns?: { text?: string }[] }[]>('sully_side_stories_v1', []);
  const yearStories = Array.isArray(sideStories)
    ? sideStories.filter(s => (!s.createdAt || inYear(s.createdAt, year)) && (!s.charId || s.charId === charId))
    : [];
  const sideStoryChars = yearStories.reduce(
    (sum, s) => sum + (s.turns || []).reduce((tSum, t) => tSum + String(t.text || '').length, 0),
    0,
  );

  // 绘图
  const draws = safeReadJson<{ at?: number }[]>('sully_draw_history_v1', []);
  const drawCount = Array.isArray(draws) ? draws.filter(d => !d.at || inYear(d.at, year)).length : 0;

  // 身体 / 手环
  const bodyAll = loadBody();
  const bodyDays = Object.values(bodyAll || {}).filter(d => keyInYear(d.date, year));
  const totalSteps = bodyDays.reduce((a, d) => a + (d.steps || 0), 0);
  const sleepList = bodyDays.map(d => d.sleepMin).filter((v): v is number => typeof v === 'number' && v > 0);
  const hrList = bodyDays.map(d => d.restingHr).filter((v): v is number => typeof v === 'number' && v > 0);
  const exerciseDays = bodyDays.filter(d => (d.exerciseMin || 0) > 0).length;

  return {
    year,
    charId,
    charName: char.name,
    userName: userName || '你',
    isFallbackAllTime,
    generatedAt: Date.now(),
    chat,
    music: {
      totalSec: musicTotalSec,
      togetherSec,
      listenDays: useAllMusic ? Object.keys(ms.days || {}).length : yearListenDays.length,
      topSongs,
      topArtist,
      charPicksCount,
    },
    shelf: {
      totalBooks: (shelf.books || []).length,
      finishedInYear,
      readingSec,
      notesCount,
      chatsCount,
      illustCount,
      topBookTitle,
    },
    footnote: {
      cardsCount,
      qaCount,
      radioCount: radioYear.length,
      asmrCount,
      capsulesSealed: capsulesYear.length,
      capsulesOpened,
    },
    sideStory: {
      count: yearStories.length,
      totalChars: sideStoryChars,
    },
    draw: {
      count: drawCount,
    },
    body: {
      loggedDays: bodyDays.length,
      totalSteps,
      avgSleepMin: sleepList.length ? Math.round(sleepList.reduce((a, b) => a + b, 0) / sleepList.length) : 0,
      avgRestingHr: hrList.length ? Math.round(hrList.reduce((a, b) => a + b, 0) / hrList.length) : 0,
      exerciseDays,
    },
  };
}

/* ───────── 角色年终寄语 ───────── */

const letterKey = (charId: string, year: number) => `${charId}:${year}`;

export function loadSavedYearLetter(charId: string, year = YEAR_REVIEW_TARGET): YearReviewLetter | null {
  const map = safeReadJson<Record<string, YearReviewLetter>>(LS_LETTERS, {});
  const hit = map[letterKey(charId, year)];
  return hit?.text ? hit : null;
}

export function saveYearLetter(letter: YearReviewLetter) {
  const map = safeReadJson<Record<string, YearReviewLetter>>(LS_LETTERS, {});
  map[letterKey(letter.charId, letter.year)] = letter;
  try { localStorage.setItem(LS_LETTERS, JSON.stringify(map)); } catch { /* ignore */ }
}

const fmtHours = (sec: number) => {
  if (sec < 60) return '不到 1 分钟';
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h > 0 ? `${h} 小时${m ? ` ${m} 分` : ''}` : `${m} 分钟`;
};

export async function generateYearReviewLetter(
  char: CharacterProfile,
  apiConfig: APIConfig,
  data: YearReviewData,
): Promise<YearReviewLetter> {
  const facts: string[] = [];
  if (data.chat.totalMsgs > 0) {
    facts.push(`一共聊了 ${data.chat.totalMsgs} 条消息，写了约 ${data.chat.totalChars.toLocaleString('en-US')} 个字，活跃了 ${data.chat.activeDays} 天`);
    if (data.chat.longestStreak >= 2) facts.push(`最长连续聊了 ${data.chat.longestStreak} 天`);
    if (data.chat.peakMonth) facts.push(`聊得最热烈的月份是 ${data.chat.peakMonth} 月（${data.chat.peakMonthCount} 条）`);
    facts.push(`最常聊天的时段是 ${data.chat.peakPeriodLabel}（${data.chat.peakHour}:00 左右）`);
    if (data.chat.lateNightMsgs >= 10) facts.push(`零点到五点之间发了 ${data.chat.lateNightMsgs} 条深夜消息`);
    if (data.chat.busiestDay) facts.push(`最多话的一天是 ${data.chat.busiestDay}，聊了 ${data.chat.busiestDayCount} 条`);
  }
  if (data.music.togetherSec >= 60) {
    facts.push(`一起听了 ${fmtHours(data.music.togetherSec)}的歌${data.music.topSongs[0] ? `，她最常循环《${data.music.topSongs[0].name}》` : ''}`);
  } else if (data.music.totalSec >= 60) {
    facts.push(`她在手机上听了 ${fmtHours(data.music.totalSec)}的歌${data.music.topSongs[0] ? `，最常听《${data.music.topSongs[0].name}》` : ''}`);
  }
  if (data.shelf.readingSec >= 60 || data.shelf.notesCount > 0) {
    facts.push(`书影架共读 ${fmtHours(data.shelf.readingSec)}${data.shelf.topBookTitle ? `，读得最久的是《${data.shelf.topBookTitle}》` : ''}，写了 ${data.shelf.notesCount} 条批注`);
  }
  if (data.footnote.cardsCount + data.footnote.radioCount + data.footnote.capsulesSealed > 0) {
    facts.push(`页脚留下了 ${data.footnote.cardsCount} 张纸条、${data.footnote.radioCount} 期电台${data.footnote.asmrCount ? `（含 ${data.footnote.asmrCount} 期 ASMR）` : ''}、封存了 ${data.footnote.capsulesSealed} 个时间胶囊`);
  }
  if (data.sideStory.count > 0) {
    facts.push(`番外小剧场写了 ${data.sideStory.count} 篇，约 ${data.sideStory.totalChars.toLocaleString('en-US')} 字`);
  }
  if (data.body.loggedDays > 0) {
    facts.push(`记录了 ${data.body.loggedDays} 天身体状态${data.body.totalSteps ? `，走了 ${data.body.totalSteps.toLocaleString('en-US')} 步` : ''}`);
  }

  const instructions = `你正在以 {{char}} 的第一人称，写一封 ${data.year} 年终寄语给 {{user}}。
要求：
- 保持 {{char}} 原本的说话口气和你们之间的熟稔感，别变成念报告的 AI 客服，别逐条复读所有数字；
- 挑两三个最让你有感触的细节自然带出来，像深夜靠在窗边翻完一年的旧账本后对她说的话；
- 写 2 到 4 个自然段，总字数 220～380 字左右，结尾轻轻留一句给 ${data.year + 1} 年的话；
- 直接输出正文，不要标题、不要引号、不要解释。`;

  const task = `这是你们 ${data.year} 年的真实记录片段（供你心里有数，不用全部报出来）：\n${facts.length ? facts.map(f => `- ${f}`).join('\n') : '- 这一年的记录还在慢慢攒着，但我们终于坐下来一起翻开了第一页。'}\n\n写一封属于你的 ${data.year} 年终信吧。`;

  const { text } = await callAsChar(char, apiConfig, instructions, task, `${data.year} 年度报告寄语`, 1200);
  const letter: YearReviewLetter = {
    charId: char.id,
    year: data.year,
    text: text.trim(),
    createdAt: Date.now(),
  };
  saveYearLetter(letter);
  return letter;
}

/* ───────── 导出 PNG 年度明信片 ───────── */

const wrapLines = (ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] => {
  const out: string[] = [];
  for (const para of String(text || '').replace(/\r/g, '').split('\n')) {
    if (!para.trim()) { out.push(''); continue; }
    let line = '';
    for (const ch of Array.from(para)) {
      const test = line + ch;
      if (line && ctx.measureText(test).width > maxWidth) {
        out.push(line);
        line = ch;
      } else {
        line = test;
      }
    }
    if (line) out.push(line);
  }
  return out;
};

export async function exportYearReviewPosterPng(
  data: YearReviewData,
  letter?: YearReviewLetter | null,
): Promise<void> {
  const W = 1080;
  const padX = 84;
  const contentW = W - padX * 2;
  const fontSerif = '"Noto Serif SC","Songti SC","Source Han Serif SC",Georgia,serif';
  const fontSans = '-apple-system,"PingFang SC","Noto Sans SC","Microsoft YaHei",sans-serif';

  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = `400 25px ${fontSerif}`;
  const letterLines = letter?.text?.trim()
    ? wrapLines(measure, letter.text.trim(), contentW - 64).slice(0, 12)
    : [];

  const H = letterLines.length ? Math.min(2000, 1280 + letterLines.length * 42 + 80) : 1380;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d')!;

  // 暖夜金渐变背景
  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#181310');
  grad.addColorStop(0.5, '#251c16');
  grad.addColorStop(1, '#120f0d');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // 柔和光晕
  const glow = ctx.createRadialGradient(W * 0.82, 160, 20, W * 0.82, 160, 420);
  glow.addColorStop(0, 'rgba(229,190,120,0.16)');
  glow.addColorStop(1, 'rgba(229,190,120,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, 620);

  // 细金边框
  ctx.strokeStyle = 'rgba(229,190,120,0.28)';
  ctx.lineWidth = 2;
  ctx.strokeRect(40, 40, W - 80, H - 80);

  // 顶部眉标
  ctx.fillStyle = '#e5be78';
  ctx.font = `600 20px ${fontSans}`;
  ctx.fillText(`ANNUAL REVIEW · ${data.year}`, padX, 126);

  // 大标题
  ctx.fillStyle = '#f8f1e4';
  ctx.font = `700 66px ${fontSerif}`;
  ctx.fillText(`${data.year} 年度记忆`, padX, 212);

  ctx.fillStyle = 'rgba(248,241,228,0.68)';
  ctx.font = `400 26px ${fontSans}`;
  ctx.fillText(`${data.charName} × ${data.userName}${data.chat.daysSinceFirst ? ` · 相识第 ${data.chat.daysSinceFirst} 天` : ''}`, padX, 266);

  // 分隔线
  ctx.strokeStyle = 'rgba(229,190,120,0.24)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(padX, 308);
  ctx.lineTo(W - padX, 308);
  ctx.stroke();

  // 核心指标 2x3 网格
  const tiles: { label: string; value: string; sub: string }[] = [
    {
      label: '聊天消息',
      value: `${data.chat.totalMsgs.toLocaleString('en-US')} 条`,
      sub: `${(data.chat.totalChars / 1000).toFixed(data.chat.totalChars >= 10000 ? 0 : 1)}k 字 · ${data.chat.activeDays} 天`,
    },
    {
      label: '一起听歌',
      value: fmtMusicDur(data.music.togetherSec || data.music.totalSec),
      sub: data.music.topSongs[0] ? `最常听《${data.music.topSongs[0].name.slice(0, 10)}》` : '期待下一首歌',
    },
    {
      label: '深夜陪聊',
      value: `${data.chat.lateNightMsgs} 条`,
      sub: `最常在 ${data.chat.peakPeriodLabel} ${data.chat.peakHour}:00`,
    },
    {
      label: '书影共读',
      value: data.shelf.readingSec >= 60 ? fmtHours(data.shelf.readingSec) : `${data.shelf.notesCount} 条批注`,
      sub: `${data.shelf.totalBooks} 本书 · ${data.shelf.illustCount} 张插图`,
    },
    {
      label: '页脚与胶囊',
      value: `${data.footnote.cardsCount + data.footnote.radioCount} 份`,
      sub: `${data.footnote.capsulesSealed} 个胶囊 · ${data.footnote.asmrCount} 期 ASMR`,
    },
    {
      label: '番外与身体',
      value: `${data.sideStory.count} 篇剧场`,
      sub: data.body.loggedDays > 0 ? `手环 ${data.body.loggedDays} 天 · ${(data.body.totalSteps / 1000).toFixed(1)}k 步` : `${data.draw.count} 张绘图`,
    },
  ];

  const colGap = 28;
  const rowGap = 24;
  const tileW = (contentW - colGap) / 2;
  const tileH = 158;
  let y = 352;
  tiles.forEach((t, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const tx = padX + col * (tileW + colGap);
    const ty = y + row * (tileH + rowGap);
    ctx.fillStyle = 'rgba(255,248,236,0.05)';
    ctx.fillRect(tx, ty, tileW, tileH);
    ctx.strokeStyle = 'rgba(229,190,120,0.16)';
    ctx.lineWidth = 1;
    ctx.strokeRect(tx, ty, tileW, tileH);

    ctx.fillStyle = 'rgba(229,190,120,0.82)';
    ctx.font = `500 20px ${fontSans}`;
    ctx.fillText(t.label, tx + 28, ty + 46);

    ctx.fillStyle = '#f8f1e4';
    ctx.font = `700 40px ${fontSerif}`;
    ctx.fillText(t.value, tx + 28, ty + 102);

    ctx.fillStyle = 'rgba(248,241,228,0.56)';
    ctx.font = `400 18px ${fontSans}`;
    ctx.fillText(t.sub, tx + 28, ty + 136);
  });

  y += 3 * tileH + 2 * rowGap + 56;

  // 12 个月聊天节律柱状图
  ctx.fillStyle = 'rgba(229,190,120,0.88)';
  ctx.font = `600 20px ${fontSans}`;
  ctx.fillText('月度对话节律', padX, y);
  const chartY = y + 30;
  const chartH = 136;
  const maxM = Math.max(1, ...data.chat.monthlyCounts);
  const barGap = 14;
  const barW = (contentW - barGap * 11) / 12;
  data.chat.monthlyCounts.forEach((cnt, idx) => {
    const bh = cnt > 0 ? Math.max(10, Math.round((cnt / maxM) * chartH)) : 4;
    const bx = padX + idx * (barW + barGap);
    const by = chartY + chartH - bh;
    const isPeak = idx + 1 === data.chat.peakMonth && cnt > 0;
    ctx.fillStyle = isPeak ? '#e5be78' : 'rgba(248,241,228,0.28)';
    ctx.fillRect(bx, by, barW, bh);
    ctx.fillStyle = isPeak ? '#e5be78' : 'rgba(248,241,228,0.48)';
    ctx.font = `400 17px ${fontSans}`;
    ctx.fillText(`${idx + 1}`, bx + barW / 2 - (idx + 1 >= 10 ? 9 : 4), chartY + chartH + 28);
  });
  y = chartY + chartH + 74;

  // 角色年终寄语节选
  if (letterLines.length) {
    const boxH = letterLines.length * 42 + 86;
    ctx.fillStyle = 'rgba(229,190,120,0.08)';
    ctx.fillRect(padX, y, contentW, boxH);
    ctx.strokeStyle = 'rgba(229,190,120,0.28)';
    ctx.strokeRect(padX, y, contentW, boxH);

    ctx.fillStyle = '#e5be78';
    ctx.font = `500 20px ${fontSans}`;
    ctx.fillText(`${data.charName} 写给你的话`, padX + 32, y + 44);

    ctx.fillStyle = '#f5ead6';
    ctx.font = `400 25px ${fontSerif}`;
    let ly = y + 88;
    for (const line of letterLines) {
      if (line) ctx.fillText(line, padX + 32, ly);
      ly += 42;
    }
  }

  // 页脚
  ctx.fillStyle = 'rgba(248,241,228,0.42)';
  ctx.font = `400 18px ${fontSans}`;
  ctx.fillText(
    `SullyOS · ${data.year} 年度明信片 · 生成于 ${new Date().toLocaleDateString('zh-CN')}`,
    padX,
    H - 68,
  );

  const blob: Blob = await new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('生成图片失败'))), 'image/png');
  });
  const safeChar = (data.charName || 'TA').replace(/[\\/:*?"<>|]/g, '_');
  await shareOrDownloadBlob({
    blob,
    fileName: `${data.year}-年度报告-${safeChar}.png`,
    shareTitle: `${data.year} 年度记忆：${data.charName} × ${data.userName}`,
    preferDownloadOnWeb: true,
  });
}
