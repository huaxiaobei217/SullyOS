/**
 * 书影架 · 一起看书
 * 书架 → 阅读（他在你读过的地方画线写批注）→ 伴读小窗（你吐槽，他回；他的话可以用他的声音念外语版）
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useOS } from '../context/OSContext';
import type { CharacterProfile } from '../types';
import {
  loadShelf, SHELF_EVENT, importBook, loadChapters, deleteBook, savePosition, annotateChapter, chatAboutBook, toggleAutoNote,
  summarizeChapter, addReadingSeconds, askChart, mentionChart, pushChartMessage, setNoteStyle, replyToNote, markFinishedIfDone, loadStats, readingStreak, fmtMinutes, dayKeyOf, shareShelfNote, shareShelfTalk,
  type ShelfBook, type ShelfChapter, type ShelfNote, type ShelfChat,
} from '../utils/shelf';
import { synthesizeSpeech, characterHasVoice } from '../utils/ttsRouter';
import { voiceLanguageLabel } from '../utils/voiceLanguage';
import TokenImg from '../components/os/TokenImg';
import { useReadAloud, readAloudSupported } from '../hooks/useReadAloud';
import { curlGeom, poly, FoldStrip, PageSheet, type Pt } from '../components/shelf/pageCurl';
import StageMode from '../components/shelf/StageMode';
import ChartCard from '../components/shelf/ChartCard';
import PeoplePanel from '../components/shelf/PeoplePanel';
import StatsPage from '../components/shelf/StatsPage';
import { loadVocab, VOCAB_EVENT, addVocab, removeVocab, hasVocab, tokenize, isLatinText, lookupWord, sentenceOf, type VocabItem } from '../utils/shelfVocab';
import {
  SHELF_ILLUST_EVENT, getChapterIllusts, deleteIllust, isInlineIllustOn, setInlineIllustOn,
  getIllustCapPerChapter, setIllustCapPerChapter, getIllustDailyStats, generateChapterIllustrations,
  type ShelfIllust,
} from '../utils/shelfIllust';

const T = {
  paper: '#f6f1e7', paperDeep: '#ece4d3', ink: '#2f2a24', muted: '#8a7f70', faint: '#b9ae9c',
  line: '#d9cfbd', accent: '#7a4e3a', pencil: '#5b6b7a', mine: '#4f6b58',
};
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
const FONT_KEY = 'sully_shelf_font_v1';
const FLIP_KEY = 'sully_shelf_flip_v1';
const GAP = 48;
const FAMILY_KEY = 'sully_shelf_family_v1';
const FONTS = {
  serif: '"Noto Serif SC","Source Han Serif SC","Songti SC",STSong,"Noto Serif CJK SC",Georgia,serif',
  sans: '-apple-system,"PingFang SC","Noto Sans SC","Source Han Sans SC","Microsoft YaHei",system-ui,sans-serif',
};

const useShelf = () => {
  const [s, set] = useState(loadShelf());
  useEffect(() => { const h = () => set(loadShelf()); window.addEventListener(SHELF_EVENT, h); return () => window.removeEventListener(SHELF_EVENT, h); }, []);
  return s;
};

/* 三种划线：荧光（被打动 / 金句）、波浪（吐槽 / 疑问）、直线（伏笔 / 细节） */
const markStyle = (st?: ShelfNote['style']): React.CSSProperties =>
  st === 'highlight' ? { background: 'linear-gradient(transparent 52%, rgba(226,190,92,0.5) 52%, rgba(226,190,92,0.5) 92%, transparent 92%)', borderRadius: 2 }
  : st === 'line' ? { textDecoration: 'underline', textDecorationColor: T.accent, textUnderlineOffset: '5px', textDecorationThickness: '1.5px' }
  : { textDecoration: 'underline wavy', textDecorationColor: T.pencil, textUnderlineOffset: '4px', textDecorationThickness: '1px' };
const STYLE_LABEL: Record<NonNullable<ShelfNote['style']>, string> = { highlight: '荧光', wavy: '波浪', line: '直线' };

/* 一段正文：把他画线的那一小段标出来，后面跟编号 */
const Para: React.FC<{ text: string; notes: { n: number; note: ShelfNote }[]; onNote: (n: ShelfNote) => void; onTap: () => void; size: number }> = ({ text, notes, onNote, onTap, size }) => {
  const parts: React.ReactNode[] = [];
  const marks = notes.map(x => ({ ...x, at: x.note.quote ? text.indexOf(x.note.quote) : -1 })).sort((a, b) => a.at - b.at);
  let cur = 0;
  const tail: React.ReactNode[] = [];
  for (const m of marks) {
    const badge = <sup key={`b${m.note.id}`} onClick={e => { e.stopPropagation(); onNote(m.note); }} className="cursor-pointer select-none ml-0.5" style={{ color: T.pencil, fontSize: '0.8em' }}>{CIRCLED[m.n] || `(${m.n + 1})`}</sup>;
    if (m.at >= cur && m.note.quote) {
      parts.push(text.slice(cur, m.at));
      parts.push(<span key={m.note.id} onClick={e => { e.stopPropagation(); onNote(m.note); }} style={markStyle(m.note.style)}>{m.note.quote}</span>);
      parts.push(badge);
      cur = m.at + m.note.quote.length;
    } else tail.push(badge);
  }
  parts.push(text.slice(cur));
  return (
    <p onClick={onTap} className="text-justify" style={{ fontSize: size, lineHeight: 1.85, marginBottom: Math.round(size * 0.7), letterSpacing: '0.02em', textIndent: '2em', color: T.ink, borderLeft: notes.length && marks.every(m => m.at < 0) ? `2px solid ${T.pencil}55` : undefined, paddingLeft: notes.length && marks.every(m => m.at < 0) ? 6 : 0 }}>
      {parts}{tail}
    </p>
  );
};

/** 一章的正文排版（标题 + 段落）。正在读的那页和翻页时的「纸」共用它，保证排版一致 */
const ChapterContent: React.FC<{
  title: string; paras: string[]; size: number;
  notesFor?: (i: number) => { n: number; note: ShelfNote }[]; onNote?: (n: ShelfNote) => void;
  wrap?: (i: number, node: React.ReactNode) => React.ReactNode; tail?: React.ReactNode;
}> = ({ title, paras, size, notesFor, onNote, wrap, tail }) => (
  <>
    <div style={{ breakInside: 'avoid', paddingTop: size * 1.6, paddingBottom: size * 1.8 }}>
      <div style={{ fontSize: Math.round(size * 1.4), fontWeight: 700, lineHeight: 1.45, color: T.ink, letterSpacing: '0.04em' }}>{title}</div>
      <div style={{ width: 26, height: 2, background: T.accent, opacity: 0.45, marginTop: size * 0.9 }} />
    </div>
    {paras.map((p, i) => {
      const node = <Para text={p} size={size} notes={notesFor?.(i) || []} onNote={onNote || (() => {})} onTap={() => {}} />;
      return <React.Fragment key={i}>{wrap ? wrap(i, node) : <div>{node}</div>}</React.Fragment>;
    })}
    {tail}
  </>
);

type SheetSpec = { ch: number; page: number | 'last' };
type CurlState = { dir: 1 | -1; C: Pt; F: Pt; flat: boolean; top: SheetSpec; bottom: SheetSpec };

const ShelfApp: React.FC = () => {
  const { closeApp, characters, activeCharacterId, apiConfig, userProfile, addToast } = useOS() as any;
  const store = useShelf();
  const [charId, setCharId] = useState<string>(() => (characters.find((c: any) => /诺亚|Noah/i.test(c.name)) || characters.find((c: any) => c.id === activeCharacterId) || characters[0])?.id || '');
  const char: CharacterProfile | undefined = characters.find((c: any) => c.id === charId);
  const [bookId, setBookId] = useState<string | null>(null);
  const book = store.books.find(b => b.id === bookId) || null;
  const [chapters, setChapters] = useState<ShelfChapter[]>([]);
  const [ch, setCh] = useState(0);
  const [size, setSize] = useState(() => { try { return Number(localStorage.getItem(FONT_KEY)) || 17; } catch { return 17; } });
  const [showToc, setShowToc] = useState(false);
  const [showChat, setShowChat] = useState(false);
  const [openNote, setOpenNote] = useState<ShelfNote | null>(null);
  const [tapped, setTapped] = useState<number | null>(null);
  const [quote, setQuote] = useState('');
  const [say, setSay] = useState('');
  const [busy, setBusy] = useState('');
  const [importing, setImporting] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const paraRefs = useRef<(HTMLParagraphElement | HTMLDivElement | null)[]>([]);
  /* 翻页模式：书页按屏幕分栏，左右翻 */
  const [flip, setFlip] = useState(() => { try { return localStorage.getItem(FLIP_KEY) !== '0'; } catch { return true; } });
  const [page, setPage] = useState(0);
  const [pages, setPages] = useState(1);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const pageBoxRef = useRef<HTMLDivElement>(null);
  const colRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<'pos' | 'last' | null>('pos');
  const touchRef = useRef<{ x: number; y: number; t: number; lock?: 'h' | 'v'; busy?: boolean } | null>(null);
  /* 沉浸式翻页：手指拖着走、松手吸附；中间点一下呼出菜单 */
  const [bars, setBars] = useState(false);
  const [family, setFamily] = useState<'serif' | 'sans'>(() => { try { return localStorage.getItem(FAMILY_KEY) === 'sans' ? 'sans' : 'serif'; } catch { return 'serif'; } });
  const [sheet, setSheet] = useState({ w: 0, h: 0 });
  const contentRef = useRef<HTMLDivElement>(null);
  const [curl, setCurlState] = useState<CurlState | null>(null);
  const curlRef = useRef<CurlState | null>(null);
  const setCurl = (c: CurlState | null) => { curlRef.current = c; setCurlState(c); };
  const animRef = useRef<number | null>(null);
  const settleRef = useRef(false);
  const queuedTurn = useRef<0 | 1 | -1>(0);
  const turnRef = useRef<(d: 1 | -1) => void>(() => {});
  const [menuAt, setMenuAt] = useState<{ i: number; top: number } | null>(null);
  const suppressClick = useRef(false);
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chatEnd = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const voiceCache = useRef(new Map<string, Promise<string | null>>());
  const [playing, setPlaying] = useState('');
  /* 随读配图（MoRead 1.6.0） */
  const [illustTick, setIllustTick] = useState(0);
  const [showIllust, setShowIllust] = useState(false);
  const [illustZoom, setIllustZoom] = useState<ShelfIllust | null>(null);
  const [illustMsg, setIllustMsg] = useState('');
  useEffect(() => {
    const h = () => setIllustTick(t => t + 1);
    window.addEventListener(SHELF_ILLUST_EVENT, h);
    return () => window.removeEventListener(SHELF_ILLUST_EVENT, h);
  }, []);
  const chapterIllusts = useMemo(
    () => (book ? getChapterIllusts(book.id, ch) : []),
    [book, ch, illustTick],
  );
  const illustsByPara = useMemo(() => {
    const m = new Map<number, ShelfIllust[]>();
    for (const item of chapterIllusts) {
      const arr = m.get(item.para) || [];
      arr.push(item);
      m.set(item.para, arr);
    }
    return m;
  }, [chapterIllusts]);
  const inlineIllust = book ? isInlineIllustOn(book.id) : true;
  const illustCap = getIllustCapPerChapter();
  const illustStats = getIllustDailyStats();
  void illustTick;
  const runChapterIllust = async () => {
    if (!book || !chapter?.paras?.length || busy) return;
    setBusy('准备配图…');
    setIllustMsg('正在挑段落…');
    try {
      const res = await generateChapterIllustrations(apiConfig, book, ch, chapter.paras, m => { setBusy(m); setIllustMsg(m); });
      addToast?.(`这一章画好了 ${res.created} 张${res.failed ? `（失败 ${res.failed} 张）` : ''}`, 'success');
      setIllustMsg('');
    } catch (e: any) {
      const msg = e?.message || '配图失败';
      setIllustMsg(msg);
      addToast?.(msg, 'error');
    } finally {
      setBusy('');
    }
  };
  /* 生词本 */
  const [vocab, setVocab] = useState<VocabItem[]>(loadVocab());
  useEffect(() => { const h = () => setVocab(loadVocab()); window.addEventListener(VOCAB_EVENT, h); return () => window.removeEventListener(VOCAB_EVENT, h); }, []);
  const [vocabPara, setVocabPara] = useState<number | null>(null);
  const [lookup, setLookup] = useState<{ word: string; sentence: string; res?: { phonetic?: string; meaning: string; note?: string }; err?: string } | null>(null);
  const [showVocab, setShowVocab] = useState(false);
  const [showOrig, setShowOrig] = useState<Set<string>>(new Set());
  const [stage, setStage] = useState<{ ch: number; para: number } | null>(null);
  const [tocTab, setTocTab] = useState<'toc' | 'people'>('toc');
  const [noteSay, setNoteSay] = useState('');
  const [showType, setShowType] = useState(false);
  const [showDraw, setShowDraw] = useState(false);
  const [noteBusy, setNoteBusy] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const toggleOrig = (id: string) => setShowOrig(prev => { const n = new Set(prev); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const userName = userProfile?.name || '我';
  const lang = char?.callVoiceLang || 'en';
  const hasVoice = !!char && characterHasVoice(char, apiConfig);

  /* 打开一本书 */
  useEffect(() => {
    if (!bookId) return;
    let alive = true;
    loadChapters(bookId).then(cs => {
      if (!alive) return;
      setChapters(cs);
      const b = loadShelf().books.find(x => x.id === bookId);
      setCh(b?.pos.ch || 0);
      restoreRef.current = 'pos';
      try { if (flip && !localStorage.getItem('sully_shelf_flip_hint_v2')) { localStorage.setItem('sully_shelf_flip_hint_v2', '1'); addToast?.('左右滑或点两边翻页，中间点一下出菜单，长按一段跟他吐槽', 'info'); } } catch { /* ignore */ }
      if (!flip) setTimeout(() => { paraRefs.current[b?.pos.para || 0]?.scrollIntoView({ block: 'start' }); }, 60);
    });
    return () => { alive = false; };
  }, [bookId]);

  /* 读书时长：打开着、最近 90 秒内有翻动或点按，就每 15 秒记一次 */
  const lastActive = useRef(Date.now());
  useEffect(() => {
    if (!bookId) return;
    lastActive.current = Date.now();
    const t = setInterval(() => {
      if (document.visibilityState === 'visible' && Date.now() - lastActive.current < 90_000) addReadingSeconds(bookId, 15);
    }, 15_000);
    return () => clearInterval(t);
  }, [bookId]);

  /* 记进度：最上面那段；读到章末自动请他批注 */
  const lastSaved = useRef(0);
  const onScroll = () => {
    lastActive.current = Date.now();
    if (!book || !scrollRef.current) return;
    const top = scrollRef.current.getBoundingClientRect().top + 60;
    const bottom = scrollRef.current.getBoundingClientRect().bottom;
    let first = 0; let lastVisible = 0;
    paraRefs.current.forEach((el, i) => {
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.top <= top) first = i;
      if (r.top < bottom) lastVisible = i;
    });
    if (Date.now() - lastSaved.current > 800) {
      lastSaved.current = Date.now();
      savePosition(book.id, ch, Math.max(first, Math.min(lastVisible, (chapters[ch]?.paras.length || 1) - 1)));
    }
    const atEnd = lastVisible >= (chapters[ch]?.paras.length || 0);
    if (atEnd) finishChapter();
  };

  /** 读完这章：记进度；开了自动批注、这章还没批注过、篇幅够长，就请他写 */
  const finishChapter = () => {
    if (!book) return;
    savePosition(book.id, ch, Math.max(0, (chapters[ch]?.paras.length || 1) - 1));
    markFinishedIfDone(book.id);
    const long = (chapters[ch]?.paras.join('').length || 0) >= 200;
    if (!long) return;
    if (store.autoNote && char && !book.annotatedChapters?.includes(ch) && !busy) runAnnotate();
    // 没开自动批注：悄悄写一段这章的梗概，伴读时他记得前情（批注那次会顺手写，所以只在不批注时单独写）
    else if (!store.autoNote && !store.outlines[book.id]?.[ch]) summarizeChapter(apiConfig, book, ch).catch(() => {});
  };

  const share = async (fn: () => Promise<void>) => {
    try { await fn(); addToast?.('发到聊天了', 'success'); } catch (e: any) { addToast?.(`没发出去：${e?.message || e}`, 'error'); }
  };

  const runAnnotate = async (upTo?: number) => {
    if (!book || !char) return;
    setBusy(`${char.name}在页边写批注…`);
    try {
      const notes = await annotateChapter(char, apiConfig, userName, book, ch, upTo);
      addToast?.(`${char.name}画了 ${notes.length} 处`, 'success');
    } catch (e: any) { addToast?.(`批注没写成：${e?.message || e}`, 'error'); }
    setBusy('');
  };

  const send = async () => {
    if (!book || !char || !say.trim() || busy) return;
    const text = say.trim(); setSay('');
    setBusy(`${char.name}在想…`);
    try {
      const pos = loadShelf().books.find(b => b.id === book.id)?.pos || { ch, para: 0 };
      await chatAboutBook(char, apiConfig, userName, book, ch, pos.ch === ch ? pos.para : 0, text, quote || undefined);
      setQuote('');
    } catch (e: any) { addToast?.(`没回上：${e?.message || e}`, 'error'); setSay(text); }
    setBusy('');
  };
  useEffect(() => { if (showChat) chatEnd.current?.scrollIntoView({ block: 'end' }); }, [showChat, store.chat.length]);

  /** 伴读图表：人物关系 / 时间线 / 对比请他画；出场次数本地数 */
  const drawChart = async (kind: 'relation' | 'timeline' | 'radar' | 'mentions') => {
    if (!book || !char || busy) return;
    const pos = loadShelf().books.find(b => b.id === book.id)?.pos || { ch, para: 0 };
    const para = pos.ch === ch ? pos.para : (chapters[ch]?.paras.length || 1) - 1;
    if (kind === 'mentions') {
      const spec = await mentionChart(book, ch, para);
      if (!spec) { addToast?.('读过的部分里还认不出几个人名', 'info'); return; }
      pushChartMessage(book, char.id, ch, spec, '数了一下，到你读到的地方为止——');
      return;
    }
    setBusy(`${char.name}在画…`);
    try { await askChart(char, apiConfig, userName, book, ch, para, kind); }
    catch (e: any) { addToast?.(`没画成：${e?.message || e}`, 'error'); }
    setBusy('');
  };

  const play = async (id: string, text: string) => {
    if (!char || !text) return;
    audioRef.current?.pause();
    if (playing === id) { setPlaying(''); return; }
    if (!voiceCache.current.has(id)) {
      voiceCache.current.set(id, synthesizeSpeech(text, char, apiConfig, lang ? { languageBoost: lang } : undefined).catch((e: any) => { addToast?.(`语音没合成出来：${e?.message || e}`, 'error'); return null; }));
    }
    setPlaying(id);
    const url = await voiceCache.current.get(id)!;
    if (!url) { setPlaying(''); return; }
    const a = new Audio(url); audioRef.current = a;
    a.onended = () => setPlaying(''); a.play().catch(() => setPlaying(''));
  };

  const chapterNotes = useMemo(() => {
    if (!book) return [] as ShelfNote[];
    return store.notes.filter(n => n.bookId === book.id && n.ch === ch && n.charId === charId)
      .sort((a, b) => a.para - b.para || (chapters[ch]?.paras[a.para]?.indexOf(a.quote) ?? 0) - (chapters[ch]?.paras[b.para]?.indexOf(b.quote) ?? 0));
  }, [store.notes, book, ch, charId, chapters]);
  const notesByPara = useMemo(() => {
    const m = new Map<number, { n: number; note: ShelfNote }[]>();
    chapterNotes.forEach((note, n) => { const arr = m.get(note.para) || []; arr.push({ n, note }); m.set(note.para, arr); });
    return m;
  }, [chapterNotes]);
  const chat = book ? store.chat.filter(c => c.bookId === book.id && c.charId === charId) : [];

  const doLookup = async (word: string, para: string) => {
    const sentence = sentenceOf(para, word);
    setLookup({ word, sentence });
    try { const res = await lookupWord(apiConfig, word, sentence); setLookup(l => l && l.word === word ? { ...l, res } : l); }
    catch (e: any) { setLookup(l => l && l.word === word ? { ...l, err: e?.message || '没查到' } : l); }
  };

  const goChapter = (i: number) => {
    if (!book || i < 0 || i >= chapters.length) return;
    setCurl(null); setMenuAt(null);
    setCh(i); setShowToc(false); setTapped(null);
    savePosition(book.id, i, 0);
    setTimeout(() => scrollRef.current?.scrollTo({ top: 0 }), 30);
    setPage(0);
  };

  /* ───── 翻页 ───── */
  useEffect(() => {
    const el = contentRef.current; const pb = pageBoxRef.current;
    if (!el || !pb || !flip) return;
    const measure = () => { setBox({ w: el.clientWidth, h: el.clientHeight }); setSheet({ w: pb.clientWidth, h: pb.clientHeight }); };
    measure();
    const ro = new ResizeObserver(measure); ro.observe(el); ro.observe(pb);
    return () => ro.disconnect();
  }, [flip, bookId, chapters.length]);

  const pageOf = (i: number) => { const el = paraRefs.current[i] as HTMLElement | null; return el && box.w ? Math.floor((el.offsetLeft + 4) / (box.w + GAP)) : 0; };

  useEffect(() => {
    if (!flip || !colRef.current || !box.w || !chapters[ch]) return;
    const raf = requestAnimationFrame(() => {
      const n = Math.max(1, Math.round((colRef.current!.scrollWidth + GAP) / (box.w + GAP)));
      setPages(n);
      if (restoreRef.current === 'pos') {
        const b = loadShelf().books.find(x => x.id === bookId);
        setPage(b && b.pos.ch === ch ? Math.min(n - 1, pageOf(b.pos.para)) : 0);
      } else if (restoreRef.current === 'last') setPage(n - 1);
      else setPage(p => Math.min(p, n - 1));
      restoreRef.current = null;
      if (settleRef.current) {
        settleRef.current = false;
        requestAnimationFrame(() => requestAnimationFrame(() => setCurl(null)));
      }
    });
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flip, box.w, box.h, ch, chapters, size, family, store.notes.length, !!stage]);

  const savePagePos = (pg: number) => {
    if (!book) return;
    let first = 0;
    for (let i = 0; i < (chapters[ch]?.paras.length || 0); i++) { if (pageOf(i) <= pg) first = i; else break; }
    savePosition(book.id, ch, first);
  };
  const canTurn = (dir: 1 | -1) => dir > 0 ? (page < pages - 1 || ch < chapters.length - 1) : (page > 0 || ch > 0);

  /* ───── 仿真翻页：从右下 / 右上角卷起 ───── */
  const makeCurl = (dir: 1 | -1, startY: number, flat: boolean): CurlState => {
    const W = sheet.w, H = sheet.h;
    const C = { x: W, y: flat || startY > H / 3 ? H : 0 };
    const top: SheetSpec = dir > 0 ? { ch, page } : (page > 0 ? { ch, page: page - 1 } : { ch: ch - 1, page: 'last' });
    const bottom: SheetSpec = dir > 0 ? (page < pages - 1 ? { ch, page: page + 1 } : { ch: ch + 1, page: 0 }) : { ch, page };
    return { dir, C, F: dir > 0 ? { ...C } : { x: -W, y: C.y }, flat, top, bottom };
  };
  const stopAnim = () => { if (animRef.current) { cancelAnimationFrame(animRef.current); animRef.current = null; } };
  const animate = (path: (t: number) => Pt, ms: number, done: () => void) => {
    stopAnim();
    const t0 = performance.now();
    const step = (now: number) => {
      const c = curlRef.current; if (!c) { animRef.current = null; return; }
      const t = Math.min(1, (now - t0) / ms);
      setCurl({ ...c, F: path(t) });
      if (t < 1) animRef.current = requestAnimationFrame(step); else { animRef.current = null; done(); }
    };
    animRef.current = requestAnimationFrame(step);
  };
  const ease = (t: number) => 1 - Math.pow(1 - t, 3);
  const commitTurn = (dir: 1 | -1) => {
    if (!book) return;
    lastActive.current = Date.now();
    const next = page + dir;
    if (next >= 0 && next < pages) {
      setPage(next); savePagePos(next); setCurl(null);
      if (next === pages - 1) finishChapter();
      return;
    }
    // 换章：新章排好版之前，翻好的那张「纸」先盖着，排完再撤
    settleRef.current = true;
    if (dir > 0) { finishChapter(); restoreRef.current = null; setPage(0); savePosition(book.id, ch + 1, 0); setCh(ch + 1); }
    else { restoreRef.current = 'last'; savePosition(book.id, ch - 1, 0); setCh(ch - 1); }
    setTimeout(() => { if (settleRef.current) { settleRef.current = false; setCurl(null); } }, 900);
  };
  /** 点两边翻页：整页卷过去 */
  const turn = (dir: 1 | -1) => {
    setTapped(null); setMenuAt(null);
    // 动画还没走完又点了：记下来，这页翻完马上接着翻（连点不丢）
    if (animRef.current || settleRef.current) { queuedTurn.current = dir; return; }
    if (!book || !canTurn(dir)) { if (dir > 0 && !canTurn(1)) finishChapter(); return; }
    if (!sheet.w) { commitTurn(dir); return; }
    const c = makeCurl(dir, sheet.h, false); setCurl(c);
    const W = sheet.w, H = sheet.h, lift = H * 0.16;
    const path = dir > 0
      ? (t: number) => { const e = ease(t); return { x: W - 2 * W * e, y: H - lift * Math.sin(Math.PI * e) }; }
      : (t: number) => { const e = ease(t); return { x: -W + 2 * W * e, y: H - lift * Math.sin(Math.PI * e) }; };
    animate(path, 280, () => { commitTurn(dir); flushQueued(); });
  };
  turnRef.current = turn;
  const flushQueued = () => {
    const tryRun = (n: number) => setTimeout(() => {
      const q = queuedTurn.current; if (!q) return;
      if (settleRef.current && n < 20) { tryRun(n + 1); return; }
      queuedTurn.current = 0; turnRef.current(q);
    }, 40);
    tryRun(0);
  };

  const onBoxClick = (e: React.MouseEvent) => {
    if (suppressClick.current) { suppressClick.current = false; return; }
    if (menuAt) { setMenuAt(null); setTapped(null); return; }
    const r = pageBoxRef.current!.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    if (bars) { setBars(false); setShowType(false); return; }
    if (x < 0.36) turn(-1); else if (x > 0.64) turn(1); else setBars(true);
  };
  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0]; const r = pageBoxRef.current!.getBoundingClientRect();
    // 上一页还在卷的时候又滑：不再吞掉，记成「接着翻」（busy）
    touchRef.current = { x: t.clientX, y: t.clientY - r.top, t: Date.now(), busy: !!(animRef.current || settleRef.current) };
  };
  const onTouchMove = (e: React.TouchEvent) => {
    const s0 = touchRef.current; if (!s0) return;
    const r = pageBoxRef.current!.getBoundingClientRect();
    const t = e.touches[0]; const mx = t.clientX - s0.x; const my = (t.clientY - r.top) - s0.y;
    // 斜着滑也算横滑（横向占比 > 0.7 倍纵向就算），起手 6px 就判定
    if (!s0.lock) { if (Math.abs(mx) > 6 || Math.abs(my) > 6) s0.lock = Math.abs(mx) > Math.abs(my) * 0.7 ? 'h' : 'v'; else return; }
    if (s0.lock !== 'h') return;
    if (s0.busy || animRef.current) { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } return; }
    if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; }
    let c = curlRef.current;
    if (!c) {
      const dir: 1 | -1 = mx < 0 ? 1 : -1;
      if (!canTurn(dir) || !sheet.w) return;
      // 从上下三分之一按住：从角上卷；从中间按住：整条边翻
      const flat = s0.y > sheet.h / 3 && s0.y < sheet.h * 2 / 3;
      c = makeCurl(dir, s0.y, flat);
    }
    const W = sheet.w, H = sheet.h;
    const dist = c.dir > 0 ? Math.max(0, -mx) : Math.max(0, mx);
    const fx = c.dir > 0 ? Math.max(-W, W - 2 * dist) : Math.min(W, -W + 2 * dist);
    const fy = c.flat ? c.C.y : Math.max(-H * 0.2, Math.min(H * 1.2, c.C.y + my * 0.8));
    setCurl({ ...c, F: { x: fx, y: fy } });
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const s0 = touchRef.current; touchRef.current = null;
    if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; }
    if (!s0) return;
    if (s0.lock !== 'h') return;
    suppressClick.current = true;
    const t = e.changedTouches[0];
    const mx = t.clientX - s0.x; const dt = Math.max(1, Date.now() - s0.t);
    // 动画中滑的那一下：滑够 16px 就排队接着翻
    if (s0.busy || (animRef.current && !curlRef.current)) { if (Math.abs(mx) > 16) turn(mx < 0 ? 1 : -1); return; }
    const c = curlRef.current; if (!c) return;
    const dist = c.dir > 0 ? -mx : mx;
    // 拖过 12% 页宽，或者轻轻一甩（>12px 且速度够）就翻
    const go = dist > sheet.w * 0.12 || (dist > 12 && Math.abs(mx / dt) > 0.2);
    const W = sheet.w; const F0 = { ...c.F };
    const done = go ? (c.dir > 0 ? { x: -W, y: c.C.y } : { ...c.C }) : (c.dir > 0 ? { ...c.C } : { x: -W, y: c.C.y });
    animate(tt => { const k = ease(tt); return { x: F0.x + (done.x - F0.x) * k, y: F0.y + (done.y - F0.y) * k }; }, go ? 200 : 180,
      () => { if (go) { commitTurn(c.dir); flushQueued(); } else setCurl(null); });
  };
  const openMenu = (i: number) => {
    const el = paraRefs.current[i] as HTMLElement | null; const root = pageBoxRef.current;
    if (!el || !root) { setTapped(i); return; }
    const r = el.getBoundingClientRect(); const rr = root.getBoundingClientRect();
    const top = Math.max(r.top, rr.top) - rr.top;
    setTapped(i); setMenuAt({ i, top: Math.min(Math.max(top + 4, 8), rr.height - 120) });
  };
  const longPress = (i: number) => ({
    onTouchStart: () => { if (pressTimer.current) clearTimeout(pressTimer.current); pressTimer.current = setTimeout(() => { suppressClick.current = true; openMenu(i); try { navigator.vibrate?.(20); } catch { /* ignore */ } }, 480); },
    onTouchMove: () => { if (pressTimer.current) { clearTimeout(pressTimer.current); pressTimer.current = null; } },
    onContextMenu: (e: React.MouseEvent) => { e.preventDefault(); suppressClick.current = true; openMenu(i); },
  });

  /* ───── 演出模式 ───── */
  const openStage = () => {
    if (!book) return;
    ra.stop(); setBars(false); setMenuAt(null); setTapped(null);
    let para = 0;
    if (flip) { for (let i = 0; i < (chapters[ch]?.paras.length || 0); i++) { if (pageOf(i) < page) para = i + 1; else break; } }
    else { const b = loadShelf().books.find(x => x.id === book.id); para = b && b.pos.ch === ch ? b.pos.para : 0; }
    setStage({ ch, para: Math.min(para, Math.max(0, (chapters[ch]?.paras.length || 1) - 1)) });
  };

  /* ───── 听书（系统朗读） ───── */
  const ra = useReadAloud(
    i => chapters[ch]?.paras[i] ?? null,
    i => {
      lastActive.current = Date.now();
      if (flip) { const pg = pageOf(i); if (pg !== page) setPage(pg); }
      else paraRefs.current[i]?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      if (book) savePosition(book.id, ch, i);
    },
    () => { if (ch < chapters.length - 1) { finishChapter(); goChapter(ch + 1); return true; } finishChapter(); return false; },
  );
  const toggleListen = () => {
    if (ra.active) { ra.stop(); return; }
    let from = 0;
    if (flip) { for (let i = 0; i < (chapters[ch]?.paras.length || 0); i++) { if (pageOf(i) < page) from = i + 1; else break; } }
    else { const b = loadShelf().books.find(x => x.id === bookId); from = b && b.pos.ch === ch ? b.pos.para : 0; }
    if (!ra.start(Math.min(from, Math.max(0, (chapters[ch]?.paras.length || 1) - 1)))) addToast?.('这个浏览器不支持朗读', 'error');
  };

  /* ───────── 书架 ───────── */
  if (!book) {
    return (
      <div className="h-full w-full flex flex-col relative" style={{ background: T.paper, color: T.ink }}>
        <div className="shrink-0 px-5 pb-3 flex items-center justify-between" style={{ paddingTop: 'calc(var(--chrome-top) + 0.5rem)' }}>
          <button onClick={closeApp} className="text-sm" style={{ color: T.muted }}>‹ 返回</button>
          <div className="font-serif text-lg tracking-widest">书影架</div>
          <button onClick={() => fileRef.current?.click()} disabled={importing} className="text-sm" style={{ color: T.accent }}>{importing ? '导入中…' : '＋ 书'}</button>
          <input ref={fileRef} type="file" accept=".txt,.epub,.md,.markdown,.html,.htm,text/plain,text/html,text/markdown,application/epub+zip" className="hidden" onChange={async e => {
            const f = e.target.files?.[0]; e.target.value = '';
            if (!f) return;
            setImporting(true);
            try { const b = await importBook(f); addToast?.(`《${b.title}》上架了，${b.chapterTitles.length} 章`, 'success'); }
            catch (err: any) { addToast?.(`导入失败：${err?.message || err}`, 'error'); }
            setImporting(false);
          }} />
        </div>
        <div className="px-5 pb-2 flex items-center gap-3 overflow-x-auto no-scrollbar">
          <span className="text-[11px] shrink-0" style={{ color: T.muted }}>陪你读</span>
          {characters.map((c: any) => (
            <button key={c.id} onClick={() => setCharId(c.id)} className="flex items-center gap-1.5 shrink-0" style={{ opacity: c.id === charId ? 1 : 0.45 }}>
              <TokenImg value={c.avatar} className="w-7 h-7 rounded-full object-cover" />
              <span className="text-[11px]">{c.name}</span>
            </button>
          ))}
        </div>
        <label className="mx-5 mb-3 flex items-center justify-between text-[11px]" style={{ color: T.muted }}>
          <span>读完一章，他自动在页边写批注（每章一次）</span>
          <input type="checkbox" checked={store.autoNote} onChange={e => toggleAutoNote(e.target.checked)} />
        </label>
        {vocab.length > 0 && (
          <button onClick={() => setShowVocab(true)} className="mx-5 mb-3 flex items-center justify-between text-[11.5px] rounded-xl px-3 py-2" style={{ background: '#fffdf8', border: `1px solid ${T.line}`, color: T.mine }}>
            <span>生词本 · {vocab.length} 个词</span><span style={{ color: T.faint }}>›</span>
          </button>
        )}
        {showVocab && (
          <div className="absolute inset-0 z-40 flex flex-col" style={{ background: T.paper }}>
            <div className="shrink-0 px-5 pb-3 flex items-center justify-between" style={{ paddingTop: 'calc(var(--chrome-top) + 0.5rem)' }}>
              <button onClick={() => setShowVocab(false)} className="text-sm" style={{ color: T.muted }}>‹ 书架</button>
              <div className="font-serif">生词本</div><span className="w-10" />
            </div>
            <div className="flex-1 overflow-y-auto px-5 pb-10 space-y-2.5">
              {vocab.map(v => (
                <div key={v.id} className="rounded-xl p-3" style={{ background: '#fffdf8', border: `1px solid ${T.line}` }}>
                  <div className="flex items-baseline justify-between gap-2">
                    <div><span className="font-serif text-[16px] font-semibold">{v.word}</span>{v.phonetic && <span className="ml-2 text-[11px]" style={{ color: T.muted }}>{v.phonetic}</span>}</div>
                    <button onClick={() => removeVocab(v.id)} className="text-[11px]" style={{ color: T.faint }}>删</button>
                  </div>
                  <div className="text-[13px] mt-0.5">{v.meaning}</div>
                  {v.note && <div className="text-[11.5px] mt-0.5" style={{ color: T.muted }}>{v.note}</div>}
                  <div className="text-[11.5px] mt-1.5 font-serif italic leading-relaxed" style={{ color: T.muted }}>{v.sentence}</div>
                  <div className="text-[10px] mt-1" style={{ color: T.faint }}>《{v.bookTitle}》</div>
                </div>
              ))}
            </div>
          </div>
        )}
        {(() => {
          const st = loadStats();
          const now = Date.now();
          const days = Array.from({ length: 14 }, (_, i) => { const t = now - (13 - i) * 86400000; return { k: dayKeyOf(t), sec: st.days[dayKeyOf(t)] || 0, d: new Date(t).getDate() }; });
          const week = days.slice(-7).reduce((a, x) => a + x.sec, 0);
          const total = Object.values(st.days).reduce((a, x) => a + x, 0);
          const max = Math.max(600, ...days.map(x => x.sec));
          if (!total) return null;
          return (
            <div className="mx-5 mb-4 rounded-2xl p-3.5 relative cursor-pointer" onClick={() => setShowStats(true)} style={{ background: '#fffdf8', border: `1px solid ${T.line}` }}>
              <div className="absolute right-3 top-1.5 text-[9.5px]" style={{ color: T.faint }}>更多 ›</div>
              <div className="flex text-center">
                {[['今天', fmtMinutes(days[13].sec)], ['这周', fmtMinutes(week)], ['一共', fmtMinutes(total)], ['读完', `${Object.keys(st.finished).length} 本`], ['连续', `${readingStreak()} 天`]].map(([k, v]) => (
                  <div key={k} className="flex-1"><div className="text-[12.5px] font-serif" style={{ color: T.ink }}>{v}</div><div className="text-[9.5px]" style={{ color: T.faint }}>{k}</div></div>
                ))}
              </div>
              <div className="flex items-end gap-1 h-12 mt-3">
                {days.map(x => (
                  <div key={x.k} className="flex-1 flex flex-col items-center gap-0.5">
                    <div className="w-full rounded-sm" style={{ height: `${Math.max(2, (x.sec / max) * 40)}px`, background: x.sec ? T.accent : T.paperDeep, opacity: x.sec ? 0.85 : 1 }} title={fmtMinutes(x.sec)} />
                    <div className="text-[8px]" style={{ color: T.faint }}>{x.d}</div>
                  </div>
                ))}
              </div>
            </div>
          );
        })()}
        {showStats && <StatsPage books={store.books} onClose={() => setShowStats(false)} />}
        <div className="flex-1 overflow-y-auto px-5 pb-10">
          {!store.books.length && (
            <div className="text-center text-xs leading-relaxed mt-16" style={{ color: T.faint }}>
              点右上角「＋ 书」导入 TXT 或 EPUB<br />他会和你读同一页，只批注你读过的地方，不剧透
            </div>
          )}
          <div className="grid grid-cols-3 gap-4">
            {store.books.map(b => {
              const done = b.readTo.filter((r, i) => r >= (b.chapterSizes[i] || 1) - 1).length;
              const pct = Math.round((done / Math.max(1, b.chapterTitles.length)) * 100);
              const n = store.notes.filter(x => x.bookId === b.id && x.charId === charId).length;
              return (
                <div key={b.id} className="relative">
                  <button onClick={() => setBookId(b.id)} className="w-full aspect-[3/4] rounded-r-lg rounded-l-sm shadow-md p-2.5 flex flex-col text-left text-white" style={{ background: b.cover }}>
                    <div className="flex-1 font-serif font-bold text-[13px] leading-snug line-clamp-4">{b.title}</div>
                    {b.author && <div className="text-[9.5px] opacity-75 truncate">{b.author}</div>}
                  </button>
                  <div className="mt-1 text-[10px] flex justify-between" style={{ color: T.muted }}><span>{loadStats().finished[b.id] ? '读完' : `${pct}%`}{loadStats().books[b.id] ? ` · ${fmtMinutes(loadStats().books[b.id])}` : ''}</span>{n > 0 && <span>✎ {n}</span>}</div>
                  <button onClick={() => { if (confirm(`把《${b.title}》从书架拿下来？他的批注和你们的伴读记录也会一起删掉。`)) deleteBook(b.id); }}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 rounded-full text-[10px] bg-black/40 text-white">×</button>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  /* ───────── 阅读 ───────── */
  const chapter = chapters[ch];
  const contentStyle: React.CSSProperties = { position: 'absolute', left: 26, right: 26, top: 'calc(var(--chrome-top) + 2.1rem)', bottom: 'calc(var(--safe-bottom, 0px) + 2.3rem)', fontFamily: FONTS[family] };
  const tailFor = (ci: number) => (char && !book.annotatedChapters?.includes(ci) && !store.autoNote) ? (
    <div className="pt-3 pb-2 text-center font-sans" style={{ breakInside: 'avoid' }}>
      <button onClick={e => { e.stopPropagation(); runAnnotate(); }} disabled={!!busy} className="text-[12px] px-4 py-1.5 rounded-full" style={{ background: T.paperDeep, color: T.pencil }}>✎ 请{char.name}在这章写批注</button>
    </div>
  ) : null;
  return (
    <div className="h-full w-full flex flex-col relative" style={{ background: T.paper, color: T.ink }}>
      {stage && (
        <StageMode book={book} chapters={chapters} startCh={stage.ch} startPara={stage.para}
          onProgress={(c, p) => { lastActive.current = Date.now(); savePosition(book.id, c, p); }}
          onChapterDone={c => {
            savePosition(book.id, c, Math.max(0, (chapters[c]?.paras.length || 1) - 1));
            markFinishedIfDone(book.id);
            if (!store.outlines[book.id]?.[c] && (chapters[c]?.paras.join('').length || 0) >= 200) summarizeChapter(apiConfig, book, c).catch(() => {});
          }}
          onExit={(c, p) => { savePosition(book.id, c, p); restoreRef.current = 'pos'; setCurl(null); setStage(null); if (c !== ch) setCh(c); if (!flip) setTimeout(() => paraRefs.current[p]?.scrollIntoView({ block: 'start' }), 80); }} />
      )}
      {!flip && <div className="shrink-0 px-4 pb-2 flex items-center gap-2 border-b" style={{ paddingTop: 'calc(var(--chrome-top) + 0.4rem)', borderColor: T.line }}>
        <button onClick={() => { ra.stop(); setBookId(null); setChapters([]); setShowChat(false); }} className="text-sm shrink-0" style={{ color: T.muted }}>‹</button>
        <button onClick={() => setShowToc(true)} className="flex-1 min-w-0 text-left">
          <div className="text-[10px] truncate" style={{ color: T.muted }}>{book.title}</div>
          <div className="text-[13px] font-serif truncate">{chapter?.title || ''}</div>
        </button>
        {readAloudSupported() && <button onClick={toggleListen} className="text-xs px-1" style={{ color: ra.active ? T.accent : T.muted }}>{ra.active ? '■ 停' : '听书'}</button>}
        <button onClick={() => setShowIllust(true)} className="text-xs px-1" style={{ color: chapterIllusts.length ? T.accent : T.muted }}>插图{chapterIllusts.length ? ` ${chapterIllusts.length}` : ''}</button>
        <button onClick={openStage} className="text-xs px-1" style={{ color: T.muted }}>演出</button>
        <button onClick={() => { const v = !flip; setFlip(v); restoreRef.current = 'pos'; try { localStorage.setItem(FLIP_KEY, v ? '1' : '0'); } catch { /* ignore */ } if (!v) setTimeout(() => { const b = loadShelf().books.find(x => x.id === bookId); paraRefs.current[b?.pos.para || 0]?.scrollIntoView({ block: 'start' }); }, 60); }} className="text-xs px-1" style={{ color: T.muted }}>{flip ? '翻页' : '滚动'}</button>
        <button onClick={() => { const v = size >= 22 ? 15 : size + 1; setSize(v); try { localStorage.setItem(FONT_KEY, String(v)); } catch { /* ignore */ } }} className="text-xs px-1.5" style={{ color: T.muted }}>Aa {size}</button>
        {char && <button onClick={() => setShowChat(true)} className="flex items-center gap-1 text-[11px] px-2 py-1 rounded-full" style={{ background: T.paperDeep }}>
          <TokenImg value={char.avatar} className="w-5 h-5 rounded-full object-cover" />伴读{chat.length ? ` ${Math.ceil(chat.length / 2)}` : ''}
        </button>}
      </div>}

      {busy && <div className="absolute left-1/2 -translate-x-1/2 z-30 text-[11px] px-3 py-1 rounded-full shadow" style={{ top: 'calc(var(--chrome-top) + 3.4rem)', background: T.ink, color: T.paper }}>{busy}</div>}

      {flip ? (
        <>
          <div ref={pageBoxRef} onClick={onBoxClick} onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}
            className="flex-1 relative overflow-hidden select-none" style={{ touchAction: 'none', WebkitUserSelect: 'none', background: '#e9e1cf' }}>
            {/* 正在读的这页 */}
            <div className="absolute inset-0 overflow-hidden" style={{ background: T.paper, visibility: curl ? 'hidden' : 'visible' }}>
              <div className="absolute left-0 right-0 px-[26px] text-[10.5px] font-sans truncate pointer-events-none" style={{ top: 'calc(var(--chrome-top) + 0.35rem)', color: T.faint }}>{page === 0 ? book.title : (chapter?.title || '')}</div>
              <div ref={contentRef} style={contentStyle} className="overflow-hidden">
                <div ref={colRef} className="relative" style={{ height: box.h || '100%', columnWidth: box.w ? `${box.w}px` : undefined, columnGap: `${GAP}px`, columnFill: 'auto', transform: `translate3d(${-page * (box.w + GAP)}px,0,0)` }}>
                  {chapter && <ChapterContent title={chapter.title} paras={chapter.paras} size={size} notesFor={i => notesByPara.get(i) || []} onNote={setOpenNote} tail={tailFor(ch)}
                    wrap={(i, node) => <div ref={el => { paraRefs.current[i] = el; }} {...longPress(i)} style={ra.para === i || tapped === i ? { background: tapped === i ? 'rgba(122,78,58,0.12)' : 'rgba(122,78,58,0.08)', borderRadius: 4 } : undefined}>{node}</div>} />}
                </div>
              </div>
              <div className="absolute left-0 right-0 px-[26px] flex justify-between text-[10px] font-sans pointer-events-none" style={{ bottom: 'calc(var(--safe-bottom, 0px) + 0.7rem)', color: T.faint }}>
                <span>{Math.round(((ch + (page + 1) / Math.max(1, pages)) / Math.max(1, chapters.length)) * 1000) / 10}%</span>
                <span>{page + 1} / {pages}</span>
              </div>
            </div>

            {/* 翻页中：下面一张、上面一张（被折线裁掉一块）、折过来的纸背 */}
            {curl && (() => {
              const W = sheet.w, H = sheet.h;
              const g = curlGeom(W, H, curl.C, curl.F);
              const sheetOf = (sp: SheetSpec) => {
                const c2 = chapters[sp.ch]; if (!c2) return null;
                return (
                  <PageSheet w={box.w} h={box.h} gap={GAP} page={sp.page} paper={T.paper} faint={T.faint} contentStyle={contentStyle} fontClass="" header={sp.page === 0 ? book.title : c2.title}>
                    <ChapterContent title={c2.title} paras={c2.paras} size={size} notesFor={sp.ch === ch ? (i => notesByPara.get(i) || []) : undefined} tail={tailFor(sp.ch)} />
                  </PageSheet>
                );
              };
              return (
                <div className="absolute inset-0 pointer-events-none">
                  {sheetOf(curl.bottom)}
                  {g && <div className="absolute inset-0" style={{ clipPath: poly(g.removed) }}><FoldStrip g={g} W={W} H={H} toward={1} width={34} from="rgba(40,30,15,0.30)" /></div>}
                  <div className="absolute inset-0" style={{ clipPath: g ? poly(g.kept) : undefined }}>
                    {sheetOf(curl.top)}
                    {g && <FoldStrip g={g} W={W} H={H} toward={-1} width={Math.min(60, Math.hypot(curl.C.x - curl.F.x, curl.C.y - curl.F.y) / 2 + 12)} from="rgba(40,30,15,0.16)" />}
                  </div>
                  {g && (
                    <div className="absolute inset-0" style={{ clipPath: poly(g.flap), background: '#efe7d5' }}>
                      <FoldStrip g={g} W={W} H={H} toward={-1} width={Math.max(30, Math.hypot(curl.C.x - curl.F.x, curl.C.y - curl.F.y) / 2)} from="rgba(255,255,255,0.55)" to="rgba(80,60,30,0.10)" />
                    </div>
                  )}
                </div>
              );
            })()}

            {/* 长按一段：浮在段落旁边的菜单（不挤动排版） */}
            {menuAt && chapter?.paras[menuAt.i] != null && (
              <div className="absolute left-4 right-4 z-20 flex flex-wrap gap-2 p-2 rounded-2xl shadow-lg font-sans" style={{ top: menuAt.top, background: '#fffdf8', border: `1px solid ${T.line}` }} onClick={e => e.stopPropagation()} onTouchStart={e => e.stopPropagation()} onTouchEnd={e => e.stopPropagation()}>
                <button onClick={() => { const p = chapter.paras[menuAt.i]; setQuote(p.length > 60 ? p.slice(0, 60) + '…' : p); setTapped(null); setMenuAt(null); setShowChat(true); }} className="text-[12px] px-3 py-1.5 rounded-full" style={{ background: T.paperDeep, color: T.accent }}>💬 吐槽这段</button>
                <button onClick={() => { const i = menuAt.i; setTapped(null); setMenuAt(null); savePosition(book.id, ch, i); runAnnotate(i); }} disabled={!!busy} className="text-[12px] px-3 py-1.5 rounded-full" style={{ background: T.paperDeep, color: T.pencil }}>✎ 批注到这里</button>
                {isLatinText(chapter.paras[menuAt.i]) && <button onClick={() => { const i = menuAt.i; setTapped(null); setMenuAt(null); setVocabPara(i); }} className="text-[12px] px-3 py-1.5 rounded-full" style={{ background: T.paperDeep, color: T.mine }}>查词</button>}
                <button onClick={() => { const i = menuAt.i; setTapped(null); setMenuAt(null); ra.start(i); }} className="text-[12px] px-3 py-1.5 rounded-full" style={{ background: T.paperDeep, color: T.muted }}>从这听</button>
              </div>
            )}
          </div>

          {/* 中间点一下：上下菜单 */}
          {bars && (
            <>
              <div className="absolute left-0 right-0 top-0 z-30 px-4 pb-3 flex items-center gap-2 shadow-sm" style={{ paddingTop: 'calc(var(--chrome-top) + 0.4rem)', background: 'rgba(250,246,238,0.97)', borderBottom: `1px solid ${T.line}` }}>
                <button onClick={() => { ra.stop(); setBars(false); setBookId(null); setChapters([]); setShowChat(false); }} className="text-lg px-1 shrink-0" style={{ color: T.muted }}>‹</button>
                <div className="flex-1 min-w-0">
                  <div className="text-[10px] truncate" style={{ color: T.muted }}>{book.title}</div>
                  <div className="text-[13px] font-serif truncate">{chapter?.title || ''}</div>
                </div>
                {char && <button onClick={() => { setBars(false); setShowChat(true); }} className="flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-full shrink-0" style={{ background: T.paperDeep }}>
                  <TokenImg value={char.avatar} className="w-5 h-5 rounded-full object-cover" />伴读{chat.length ? ` ${Math.ceil(chat.length / 2)}` : ''}
                </button>}
              </div>
              <div className="absolute left-0 right-0 bottom-0 z-30 px-5 pt-3 font-sans" style={{ paddingBottom: 'calc(var(--safe-bottom, 0px) + 0.8rem)', background: 'rgba(250,246,238,0.97)', borderTop: `1px solid ${T.line}` }}>
                <div className="flex items-center gap-3 text-[12px]">
                  <button onClick={() => { setBars(false); goChapter(ch - 1); }} disabled={ch === 0} className="disabled:opacity-30" style={{ color: T.muted }}>上一章</button>
                  <input type="range" min={0} max={Math.max(0, pages - 1)} value={page} onChange={e => { const v = Number(e.target.value); setCurl(null); setPage(v); savePagePos(v); }} className="flex-1" style={{ accentColor: T.accent }} />
                  <button onClick={() => { setBars(false); finishChapter(); goChapter(ch + 1); }} disabled={ch >= chapters.length - 1} className="disabled:opacity-30" style={{ color: T.muted }}>下一章</button>
                </div>
                {showType && (
                  <div className="flex items-center justify-center gap-4 mt-3 py-2 rounded-xl text-[12px]" style={{ background: T.paperDeep, color: T.ink }}>
                    <button onClick={() => { const v = Math.max(14, size - 1); setSize(v); restoreRef.current = 'pos'; try { localStorage.setItem(FONT_KEY, String(v)); } catch { /* ignore */ } }} className="px-2">A−</button>
                    <span style={{ color: T.muted }}>{size}</span>
                    <button onClick={() => { const v = Math.min(24, size + 1); setSize(v); restoreRef.current = 'pos'; try { localStorage.setItem(FONT_KEY, String(v)); } catch { /* ignore */ } }} className="px-2">A+</button>
                    <span className="w-px h-4" style={{ background: T.line }} />
                    {(['serif', 'sans'] as const).map(f => (
                      <button key={f} onClick={() => { setFamily(f); restoreRef.current = 'pos'; try { localStorage.setItem(FAMILY_KEY, f); } catch { /* ignore */ } }} className="px-2 py-0.5 rounded-md" style={{ fontFamily: FONTS[f], background: family === f ? '#fffdf8' : 'transparent' }}>{f === 'serif' ? '宋体' : '黑体'}</button>
                    ))}
                    <span className="w-px h-4" style={{ background: T.line }} />
                    <button onClick={() => { setBars(false); setShowType(false); setFlip(false); restoreRef.current = 'pos'; try { localStorage.setItem(FLIP_KEY, '0'); } catch { /* ignore */ } setTimeout(() => { const b = loadShelf().books.find(x => x.id === bookId); paraRefs.current[b?.pos.para || 0]?.scrollIntoView({ block: 'start' }); }, 60); }} className="px-1" style={{ color: T.muted }}>改成滚动</button>
                  </div>
                )}
                <div className="grid grid-cols-5 mt-3 text-[11px] text-center" style={{ color: T.ink }}>
                  <button onClick={() => { setBars(false); setShowToc(true); }}>☰<div className="mt-0.5" style={{ color: T.muted }}>目录</div></button>
                  <button onClick={() => setShowType(v => !v)} style={{ color: showType ? T.accent : T.ink }}>Aa<div className="mt-0.5" style={{ color: T.muted }}>排版</div></button>
                  {readAloudSupported() ? <button onClick={() => { setBars(false); toggleListen(); }} style={{ color: ra.active ? T.accent : T.ink }}>{ra.active ? '■' : '♪'}<div className="mt-0.5" style={{ color: T.muted }}>{ra.active ? '停止' : '听书'}</div></button> : <span />}
                  <button onClick={() => { setBars(false); setShowIllust(true); }} style={{ color: chapterIllusts.length ? T.accent : T.ink }}>▧<div className="mt-0.5" style={{ color: T.muted }}>插图</div></button>
                  <button onClick={openStage}><span style={{ fontFamily: FONTS.serif }}>演</span><div className="mt-0.5" style={{ color: T.muted }}>演出</div></button>
                </div>
              </div>
            </>
          )}
        </>
      ) : (
      <div ref={scrollRef} onScroll={onScroll} className="flex-1 overflow-y-auto px-6 pt-5 pb-28" style={{ fontFamily: FONTS[family] }}>
        {chapter?.paras.map((p, i) => (
          <div key={i} ref={el => { paraRefs.current[i] = el; }} style={ra.para === i ? { background: 'rgba(122,78,58,0.08)', borderRadius: 4 } : undefined}>
            <Para text={p} size={size} notes={notesByPara.get(i) || []} onNote={setOpenNote} onTap={() => { lastActive.current = Date.now(); setTapped(tapped === i ? null : i); }} />
            {tapped === i && (
              <div className="flex gap-2 -mt-1.5 mb-3 font-sans">
                <button onClick={() => { setQuote(p.length > 60 ? p.slice(0, 60) + '…' : p); setTapped(null); setShowChat(true); }} className="text-[11px] px-2.5 py-1 rounded-full" style={{ background: T.paperDeep, color: T.accent }}>💬 跟他吐槽这段</button>
                <button onClick={() => { setTapped(null); savePosition(book.id, ch, i); runAnnotate(i); }} disabled={!!busy} className="text-[11px] px-2.5 py-1 rounded-full" style={{ background: T.paperDeep, color: T.pencil }}>✎ 让他批注到这里</button>
                {isLatinText(p) && <button onClick={() => { setTapped(null); setVocabPara(i); }} className="text-[11px] px-2.5 py-1 rounded-full" style={{ background: T.paperDeep, color: T.mine }}>查词</button>}
                <button onClick={() => { setTapped(null); ra.start(i); }} className="text-[11px] px-2.5 py-1 rounded-full" style={{ background: T.paperDeep, color: T.muted }}>从这听</button>
              </div>
            )}
            {inlineIllust && (illustsByPara.get(i) || []).map(ill => (
              <figure key={ill.id} className="my-4 font-sans" onClick={() => setIllustZoom(ill)}>
                <div className="rounded-xl overflow-hidden shadow-sm border" style={{ borderColor: T.line, background: T.paperDeep }}>
                  <TokenImg value={ill.token} className="w-full h-auto block" />
                </div>
                <figcaption className="mt-1.5 flex items-center justify-between text-[10.5px] px-0.5" style={{ color: T.muted }}>
                  <span>{ill.caption}</span>
                  <span style={{ color: T.faint }}>AI 配图</span>
                </figcaption>
              </figure>
            ))}
          </div>
        ))}
        <div ref={el => { paraRefs.current[chapter?.paras.length || 0] = el; }} className="pt-6 pb-4 text-center font-sans">
          <div className="text-[11px] mb-3" style={{ color: T.faint }}>— 本章完 —</div>
          {char && !book.annotatedChapters?.includes(ch) && !store.autoNote && (
            <button onClick={() => runAnnotate()} disabled={!!busy} className="text-[12px] px-4 py-1.5 rounded-full mb-3" style={{ background: T.paperDeep, color: T.pencil }}>✎ 请{char.name}在这章写批注</button>
          )}
          <div className="flex justify-center gap-3">
            <button onClick={() => goChapter(ch - 1)} disabled={ch === 0} className="text-[12px] px-4 py-2 rounded-xl disabled:opacity-30" style={{ background: T.paperDeep }}>上一章</button>
            <button onClick={() => { finishChapter(); goChapter(ch + 1); }} disabled={ch >= chapters.length - 1} className="text-[12px] px-4 py-2 rounded-xl text-white disabled:opacity-30" style={{ background: T.accent }}>下一章</button>
          </div>
        </div>
      </div>
      )}

      {ra.active && (
        <div className="absolute left-1/2 -translate-x-1/2 z-30 flex items-center gap-3 text-[11px] px-3.5 py-1.5 rounded-full shadow font-sans" style={{ bottom: 'calc(var(--safe-bottom, 0px) + 2.2rem)', background: T.ink, color: T.paper }}>
          <span>在念第 {(ra.para ?? 0) + 1} 段</span>
          <button onClick={() => ra.setRate(ra.rate >= 1.75 ? 0.75 : Math.round((ra.rate + 0.25) * 100) / 100)}>{ra.rate}x</button>
          <button onClick={ra.stop}>■</button>
        </div>
      )}

      {/* 查词：点这段里的词 */}
      {vocabPara !== null && chapter?.paras[vocabPara] && (
        <div className="absolute inset-0 z-40 flex items-end" style={{ background: 'rgba(0,0,0,0.25)' }} onClick={() => { setVocabPara(null); setLookup(null); }}>
          <div className="w-full m-3 rounded-2xl p-4 shadow-xl max-h-[75%] overflow-y-auto" style={{ background: '#fffdf8', border: `1px solid ${T.line}` }} onClick={e => e.stopPropagation()}>
            <div className="text-[11px] mb-2 font-sans" style={{ color: T.muted }}>点不认识的词</div>
            <div className="font-serif text-[15px] leading-[2]">
              {tokenize(chapter.paras[vocabPara]).map((tk, k) => tk.word
                ? <span key={k} onClick={() => doLookup(tk.t.replace(/['’]s$/, ''), chapter.paras[vocabPara])} className="cursor-pointer rounded px-0.5" style={lookup?.word === tk.t.replace(/['’]s$/, '') ? { background: '#e4ece4', color: T.mine } : hasVocab(tk.t) ? { textDecoration: 'underline dotted', textDecorationColor: T.mine } : undefined}>{tk.t}</span>
                : <span key={k}>{tk.t}</span>)}
            </div>
            {lookup && (
              <div className="mt-3 pt-3 border-t font-sans" style={{ borderColor: T.line }}>
                <div className="flex items-baseline gap-2"><span className="font-serif text-[17px] font-semibold">{lookup.word}</span>{lookup.res?.phonetic && <span className="text-[11px]" style={{ color: T.muted }}>{lookup.res.phonetic}</span>}</div>
                {!lookup.res && !lookup.err && <div className="text-[12px] mt-1" style={{ color: T.faint }}>在查…</div>}
                {lookup.err && <div className="text-[12px] mt-1" style={{ color: '#b0563c' }}>{lookup.err}</div>}
                {lookup.res && <>
                  <div className="text-[13px] mt-1">{lookup.res.meaning}</div>
                  {lookup.res.note && <div className="text-[11.5px] mt-1" style={{ color: T.muted }}>{lookup.res.note}</div>}
                  <button onClick={() => { addVocab({ word: lookup.word, phonetic: lookup.res!.phonetic, meaning: lookup.res!.meaning, note: lookup.res!.note, sentence: lookup.sentence, bookTitle: book.title }); addToast?.('收进生词本了', 'success'); }}
                    className="mt-2 text-[12px] px-3 py-1 rounded-full" style={{ background: T.paperDeep, color: T.mine }}>{hasVocab(lookup.word) ? '已在生词本（再收一次会更新）' : '＋ 收进生词本'}</button>
                </>}
              </div>
            )}
          </div>
        </div>
      )}

      {/* 批注气泡 */}
      {openNote && char && (() => { const live = store.notes.find(n => n.id === openNote.id) || openNote; return (
        <div className="absolute inset-0 z-40 flex items-end" onClick={() => { setOpenNote(null); setNoteSay(''); }}>
          <div className="w-full m-3 rounded-2xl p-4 shadow-xl max-h-[80%] overflow-y-auto" style={{ background: '#fffdf8', border: `1px solid ${T.line}` }} onClick={e => e.stopPropagation()}>
            {openNote.quote && (
              <div className="mb-2">
                <div className="flex items-center justify-between mb-1 text-[10px] font-sans" style={{ color: T.faint }}>
                  <span>原文</span>
                  <span className="flex gap-1">
                    {(['highlight', 'wavy', 'line'] as const).map(k => (
                      <button key={k} onClick={() => setNoteStyle(live.id, k)} className="px-1.5 py-0.5 rounded" style={{ background: (live.style || 'wavy') === k ? T.paperDeep : 'transparent', color: (live.style || 'wavy') === k ? T.ink : T.faint }}>{STYLE_LABEL[k]}</button>
                    ))}
                  </span>
                </div>
                <div className="text-[12px] font-serif pl-2" style={{ color: T.muted, borderLeft: `2px solid ${T.pencil}` }}><span style={markStyle(live.style)}>{openNote.quote}</span></div>
              </div>
            )}
            <div className="flex items-start gap-2">
              <TokenImg value={char.avatar} className="w-7 h-7 rounded-full object-cover shrink-0" />
              <div className="flex-1">
                <div className="text-[14px] leading-relaxed" style={{ color: T.pencil, fontFamily: `'Caveat','Long Cang','Ma Shan Zheng',cursive` }}>{openNote.zh}</div>
                {openNote.voice && showOrig.has(openNote.id) && <div className="mt-1.5 text-[11px] italic leading-snug" style={{ color: T.muted }}>{openNote.voice}</div>}
              </div>
            </div>
            <div className="flex gap-2 mt-3">
              {hasVoice && (openNote.voice || openNote.zh) && (
                <button onClick={() => play(openNote.id, openNote.voice || openNote.zh)} className="text-[11px] px-3 py-1 rounded-full" style={{ background: T.paperDeep, color: T.accent }}>
                  {playing === openNote.id ? '■ 停' : `▶ 听他念${openNote.voice ? `（${voiceLanguageLabel(lang)}）` : ''}`}
                </button>
              )}
              {openNote.voice && <button onClick={() => toggleOrig(openNote.id)} className="text-[11px] px-3 py-1 rounded-full" style={{ background: T.paperDeep, color: T.muted }}>{showOrig.has(openNote.id) ? '收起原文' : '看原文'}</button>}
              <button onClick={() => share(() => shareShelfNote(openNote, book, char.name, userName))} className="text-[11px] px-3 py-1 rounded-full" style={{ background: T.paperDeep, color: T.muted }}>发到聊天</button>
            </div>
            {/* 段落讨论：在他的批注下面接着聊 */}
            {(live.thread?.length || 0) > 0 && (
              <div className="mt-3 pl-3 space-y-2 font-sans" style={{ borderLeft: `1px solid ${T.line}` }}>
                {live.thread!.map((t, k) => (
                  <div key={k} className="text-[12.5px] leading-relaxed" style={{ color: t.role === 'me' ? T.mine : T.pencil, fontFamily: t.role === 'him' ? `'Caveat','Long Cang','Ma Shan Zheng',cursive` : undefined, fontSize: t.role === 'him' ? 14 : undefined }}>
                    <span className="text-[10px] mr-1" style={{ color: T.faint, fontFamily: 'inherit' }}>{t.role === 'me' ? userName : char.name}</span>{t.text}
                    {t.role === 'him' && hasVoice && <button onClick={() => play(`${live.id}_${k}`, t.voice || t.text)} className="ml-1.5 text-[10px]" style={{ color: T.accent }}>{playing === `${live.id}_${k}` ? '■' : '▶'}</button>}
                  </div>
                ))}
              </div>
            )}
            <div className="flex gap-2 mt-3 font-sans">
              <input value={noteSay} onChange={e => setNoteSay(e.target.value)} placeholder={`在页边回${char.name}…`} className="flex-1 min-w-0 px-3 py-1.5 rounded-xl text-[12.5px] outline-none" style={{ background: T.paper, border: `1px solid ${T.line}` }}
                onKeyDown={async e => { if (e.key === 'Enter') (e.currentTarget.nextSibling as HTMLButtonElement)?.click(); }} />
              <button disabled={!noteSay.trim() || noteBusy} onClick={async () => {
                const t = noteSay.trim(); if (!t) return; setNoteSay(''); setNoteBusy(true);
                try { await replyToNote(char, apiConfig, userName, book, live.id, t); } catch (err: any) { addToast?.(`没回上：${err?.message || err}`, 'error'); setNoteSay(t); }
                setNoteBusy(false);
              }} className="px-3 rounded-xl text-[12px] text-white disabled:opacity-40" style={{ background: T.accent }}>{noteBusy ? '…' : '回'}</button>
            </div>
          </div>
        </div>
      ); })()}

      {/* 目录 */}
      {showToc && (
        <div className="absolute inset-0 z-40 flex">
          <div className="flex-1 bg-black/30" onClick={() => setShowToc(false)} />
          <div className="w-72 h-full overflow-y-auto p-4" style={{ background: T.paper, paddingTop: 'calc(var(--chrome-top) + 1rem)' }}>
            <div className="flex gap-4 text-xs mb-3 tracking-widest">
              {([['toc', '目录'], ['people', '人物']] as const).map(([k, l]) => <button key={k} onClick={() => setTocTab(k)} style={{ color: tocTab === k ? T.ink : T.faint, borderBottom: tocTab === k ? `2px solid ${T.accent}` : '2px solid transparent', paddingBottom: 3 }}>{l}</button>)}
            </div>
            {tocTab === 'people' && <PeoplePanel book={book} api={apiConfig} readCh={Math.max(ch, loadShelf().books.find(b => b.id === book.id)?.pos.ch ?? 0)} chapterTitles={book.chapterTitles} onJump={i => { setTocTab('toc'); goChapter(i); }} toast={addToast} />}
            {tocTab === 'toc' && book.chapterTitles.map((t, i) => {
              const read = (book.readTo[i] ?? -1) >= (book.chapterSizes[i] || 1) - 1;
              const n = store.notes.filter(x => x.bookId === book.id && x.ch === i && x.charId === charId).length;
              return (
                <button key={i} onClick={() => goChapter(i)} className="w-full text-left py-2 px-2 rounded-lg text-[13px] flex items-center gap-2" style={{ background: i === ch ? T.paperDeep : 'transparent', color: read ? T.muted : T.ink }}>
                  <span className="flex-1 truncate">{t}</span>{n > 0 && <span className="text-[10px]" style={{ color: T.pencil }}>✎{n}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* 伴读小窗 */}
      {showChat && char && (
        <div className="absolute inset-x-0 bottom-0 z-40 h-[62%] rounded-t-3xl shadow-2xl flex flex-col font-sans" style={{ background: '#fffdf8', borderTop: `1px solid ${T.line}` }}>
          <div className="flex items-center justify-between px-4 py-3 border-b" style={{ borderColor: T.line }}>
            <div className="flex items-center gap-2 text-[13px]"><TokenImg value={char.avatar} className="w-6 h-6 rounded-full object-cover" />和{char.name}一起读</div>
            <button onClick={() => setShowChat(false)} className="text-sm px-2" style={{ color: T.muted }}>收起</button>
          </div>
          <div className="flex-1 overflow-y-auto px-4 py-3 space-y-2.5">
            {!chat.length && <div className="text-[11.5px] text-center mt-6 leading-relaxed" style={{ color: T.faint }}>读到哪就吐槽到哪，他只知道你读过的部分。<br />点正文里的一段，可以指着那段跟他说。</div>}
            {chat.map(c => c.role === 'me' ? (
              <div key={c.id} className="flex flex-col items-end">
                {c.quote && <div className="text-[10.5px] max-w-[85%] mb-0.5 truncate" style={{ color: T.faint }}>「{c.quote}」</div>}
                <div className="text-[13px] text-white rounded-2xl rounded-tr-sm px-3 py-2 max-w-[85%] leading-relaxed" style={{ background: T.mine }}>{c.text}</div>
              </div>
            ) : (
              <div key={c.id} className="flex items-start gap-2">
                <TokenImg value={char.avatar} className="w-6 h-6 rounded-full object-cover shrink-0" />
                <div className="max-w-[85%]">
                  <div className="text-[13px] rounded-2xl rounded-tl-sm px-3 py-2 leading-relaxed" style={{ background: T.paperDeep, color: T.ink }}>
                    {c.text}
                    {c.voice && showOrig.has(c.id) && <div className="mt-1.5 pt-1.5 text-[11px] italic leading-snug border-t" style={{ color: T.muted, borderColor: T.line }}>{c.voice}</div>}
                  </div>
                  {c.chart && <ChartCard spec={c.chart} />}
                  <div className="flex gap-3 mt-0.5 ml-1">
                    {hasVoice && <button onClick={() => play(c.id, c.voice || c.text)} className="text-[10.5px]" style={{ color: T.accent }}>{playing === c.id ? '■ 停' : `▶ 听${c.voice ? voiceLanguageLabel(lang) : ''}`}</button>}
                    {c.voice && <button onClick={() => toggleOrig(c.id)} className="text-[10.5px]" style={{ color: T.muted }}>{showOrig.has(c.id) ? '收起原文' : `看${voiceLanguageLabel(lang)}原文`}</button>}
                    <button onClick={() => share(() => shareShelfTalk(c as ShelfChat, book, char.name, userName))} className="text-[10.5px]" style={{ color: T.faint }}>发到聊天</button>
                  </div>
                </div>
              </div>
            ))}
            <div ref={chatEnd} />
          </div>
          {showDraw && (
            <div className="flex gap-1.5 px-4 pb-1.5 overflow-x-auto no-scrollbar">
              {([['relation', '☍ 人物关系'], ['timeline', '┊ 时间线'], ['radar', '✳ 人物对比'], ['mentions', '▥ 出场次数']] as const).map(([k, label]) => (
                <button key={k} onClick={() => { setShowDraw(false); drawChart(k); }} disabled={!!busy} className="shrink-0 text-[11px] px-2.5 py-1 rounded-full disabled:opacity-40" style={{ background: T.paperDeep, color: T.accent }}>{label}</button>
              ))}
            </div>
          )}
          {quote && (
            <div className="mx-4 mb-1 text-[11px] flex items-center gap-2 px-2 py-1 rounded-lg" style={{ background: T.paperDeep, color: T.muted }}>
              <span className="flex-1 truncate">指着：「{quote}」</span><button onClick={() => setQuote('')}>×</button>
            </div>
          )}
          <div className="flex gap-2 px-4 pb-4 pt-1" style={{ paddingBottom: 'calc(var(--safe-bottom, 0px) + 1rem)' }}>
            <button onClick={() => setShowDraw(v => !v)} className="shrink-0 w-9 rounded-xl text-[15px]" style={{ background: showDraw ? T.paperDeep : T.paper, border: `1px solid ${T.line}`, color: T.accent }} aria-label="画图">▥</button>
            <input value={say} onChange={e => setSay(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') send(); }} placeholder="吐槽一句…" className="flex-1 min-w-0 px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: T.paper, border: `1px solid ${T.line}` }} />
            <button onClick={send} disabled={!say.trim() || !!busy} className="px-4 rounded-xl text-[13px] text-white disabled:opacity-40" style={{ background: T.accent }}>说</button>
          </div>
        </div>
      )}

      {/* 随读配图面板（MoRead 1.6.0） */}
      {showIllust && (
        <div className="absolute inset-0 z-40 flex items-end font-sans" style={{ background: 'rgba(30,24,18,0.38)' }} onClick={() => setShowIllust(false)}>
          <div className="w-full rounded-t-3xl p-4 max-h-[82%] flex flex-col space-y-3" style={{ background: '#fffdf8', paddingBottom: 'calc(var(--safe-bottom, 0px) + 1rem)' }} onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between">
              <div className="text-[14px] font-semibold" style={{ color: T.ink }}>本章随读配图</div>
              <button onClick={() => setShowIllust(false)} className="text-[12px]" style={{ color: T.muted }}>关闭</button>
            </div>

            <div className="flex items-center justify-between text-[11.5px] rounded-xl px-3 py-2" style={{ background: T.paperDeep, color: T.ink }}>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={inlineIllust} onChange={e => setInlineIllustOn(book.id, e.target.checked)} />
                <span>插图排进正文（滚动模式生效）</span>
              </label>
              <span className="text-[10.5px]" style={{ color: T.muted }}>今日 {illustStats.ok} 张{illustStats.failed ? ` · 失败 ${illustStats.failed}` : ''}</span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-[11.5px]" style={{ color: T.muted }}>
                <span>每章上限</span>
                {[1, 2, 3, 4].map(n => (
                  <button key={n} onClick={() => setIllustCapPerChapter(n)} className="w-6 h-6 rounded-full text-[11px]"
                    style={{ background: illustCap === n ? T.accent : T.paperDeep, color: illustCap === n ? '#fff' : T.ink }}>
                    {n}
                  </button>
                ))}
              </div>
              <button onClick={() => void runChapterIllust()} disabled={!!busy} className="px-4 py-1.5 rounded-full text-[12px] text-white disabled:opacity-40" style={{ background: T.accent }}>
                {busy ? '生成中…' : '为本章配图'}
              </button>
            </div>

            {illustMsg && <div className="text-[11px]" style={{ color: T.muted }}>{illustMsg}</div>}

            <div className="flex-1 overflow-y-auto space-y-2 pt-1">
              {chapterIllusts.length === 0 ? (
                <div className="text-center text-[12px] py-6 rounded-xl border border-dashed" style={{ color: T.faint, borderColor: T.line }}>
                  这一章还没有配图。点「为本章配图」会复用你的 NovelAI 设置画出最有画面感的段落。
                </div>
              ) : (
                chapterIllusts.map(ill => (
                  <div key={ill.id} className="rounded-xl p-2 flex gap-2.5 border" style={{ borderColor: T.line, background: T.paper }}>
                    <button onClick={() => setIllustZoom(ill)} className="w-24 h-16 rounded-lg overflow-hidden shrink-0 bg-black/5">
                      <TokenImg value={ill.token} className="w-full h-full object-cover" />
                    </button>
                    <div className="flex-1 min-w-0 flex flex-col justify-between">
                      <div>
                        <div className="text-[12px] font-medium truncate" style={{ color: T.ink }}>{ill.caption}</div>
                        <div className="text-[10px]" style={{ color: T.muted }}>第 {ill.para + 1} 段附近 · AI 配图</div>
                      </div>
                      <div className="flex justify-end">
                        <button onClick={() => void deleteIllust(ill.id)} className="text-[10.5px]" style={{ color: '#c2603d' }}>删掉</button>
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* 插图全屏预览 */}
      {illustZoom && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center p-5 font-sans" style={{ background: 'rgba(18,15,12,0.88)' }} onClick={() => setIllustZoom(null)}>
          <div className="max-w-full max-h-[75%] rounded-2xl overflow-hidden shadow-2xl" onClick={e => e.stopPropagation()}>
            <TokenImg value={illustZoom.token} className="max-w-full max-h-[70vh] object-contain block" />
          </div>
          <div className="mt-3 text-[13px] text-white/90 text-center">{illustZoom.caption}</div>
          <div className="mt-1 text-[10.5px] text-white/50">AI 配图 · 点空白处关闭</div>
        </div>
      )}
    </div>
  );
};

export default ShelfApp;
