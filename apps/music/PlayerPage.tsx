/**
 * 正在播放（LX 歌曲用）：封面屏 / 歌词屏，点击切换（同 LX）
 *   第一屏：大封面 + 歌名 + 当前一句歌词
 *   第二屏：完整滚动歌词（点某句可跳到那里）
 * 点封面进歌词，点歌词屏任意处回封面；拖动歌词时中间出现定位线，点 ▶ 才跳到那句。底部控制条两屏共用。
 */
import React, { useEffect, useRef, useState } from 'react';
import { useMusic } from '../../context/MusicContext';
import { C, MizuHeader, GlassProgress, PlayControls } from './MusicUI';
import Cover from './Cover';
import SongActionSheet from './SongActionSheet';
import { Heart, Repeat, RepeatOnce, Shuffle, DotsThree, Play, Headphones, Check, Clock, List } from '@phosphor-icons/react';
import { useOS } from '../../context/OSContext';
import { listenToSong, loadDiaries, songKeyOf, isListenApiReady, LISTEN_DIARY_CHANGED_EVENT, ListenDiary, analyzeSong, getAnalysis, SongAnalysis, plainAnalysis, getUserSongNote, saveUserSongNote } from '../../utils/music/songListen';
import { NotePencil } from '@phosphor-icons/react';
import { isInFavorites, toggleFavorite, PLAYLISTS_CHANGED_EVENT, normalizeCoverUrl } from '../../utils/music/lxList';
import { LX_QUALITY_LABEL, loadLxQualityPref } from '../../utils/music/lxQuality';

const fmt = (s: number) => {
  if (!isFinite(s) || s < 0) s = 0;
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
};
const SOURCE_LABEL: Record<string, string> = { wy: '网易', kg: '酷狗', kw: '酷我', tx: 'QQ', mg: '咪咕' };

const PlayerPage: React.FC<{
  onBack: () => void;
  toast: (msg: string, type?: 'info' | 'success' | 'error') => void;
  companions?: React.ReactNode;
}> = ({ onBack, toast, companions }) => {
  const {
    queue, idx, current, playing, progress, duration, loadingSong, lyric, tlyric, activeLyricIdx,
    playSong, togglePlay, nextSong, prevSong, seek, playMode, setPlayMode, playOrder,
    sleepTimerRemainingSec, sleepTimerAfterSong, setSleepTimer,
    listeningTogetherWith, addListeningPartner, removeListeningPartner,
  } = useMusic();
  const [showTimer, setShowTimer] = useState(false);
  const [showQueue, setShowQueue] = useState(false);
  const { characters } = useOS();
  const [pickPartner, setPickPartner] = useState(false);
  const [showDiary, setShowDiary] = useState(false);
  const [diaries, setDiaries] = useState<ListenDiary[]>([]);
  const [analysis, setAnalysis] = useState<SongAnalysis | undefined>(undefined);
  const [analyzing, setAnalyzing] = useState(false);
  const [showAnalysis, setShowAnalysis] = useState(false);
  const [listening, setListening] = useState<Record<string, boolean>>({});
  const [myNote, setMyNote] = useState('');
  const [noteSaved, setNoteSaved] = useState('');
  useEffect(() => {
    if (!current) return;
    const h = () => {
      setDiaries(loadDiaries().filter(d => d.songKey === songKeyOf(current)));
      setAnalysis(getAnalysis(songKeyOf(current)));
      const n = getUserSongNote(songKeyOf(current))?.text || '';
      setNoteSaved(n);
    };
    h();
    setMyNote(getUserSongNote(songKeyOf(current))?.text || '');
    window.addEventListener(LISTEN_DIARY_CHANGED_EVENT, h);
    return () => window.removeEventListener(LISTEN_DIARY_CHANGED_EVENT, h);
  }, [current?.id]);
  const askAnalyze = (force = false) => {
    if (!current) return;
    if (!isListenApiReady()) { toast('先在音乐的音源设置里填「听歌模型」', 'info'); return; }
    setAnalyzing(true);
    toast('正在听这首歌、写解读，要等一会儿', 'info');
    analyzeSong(current, { force }).then(() => setShowAnalysis(true))
      .catch(e => toast(`解读失败：${e?.message || e}`, 'error'))
      .finally(() => setAnalyzing(false));
  };
  const askListen = (charId: string, name: string) => {
    if (!current) return;
    if (!isListenApiReady()) { toast('先在音乐的音源设置里填「听歌模型」', 'info'); return; }
    setListening(m => ({ ...m, [charId]: true }));
    toast(`${name}戴上耳机开始听了，大概要等一会儿`, 'info');
    listenToSong(charId, current, partners.some(p => p.id === charId) ? 'together' : 'alone', { force: true }).then(r => {
      setListening(m => ({ ...m, [charId]: false }));
      if (r.status === 'failed' || r.status === 'skipped') toast(`没听成：${r.error}`, 'error');
    });
  };
  const partners = characters.filter(c => listeningTogetherWith.includes(c.id));
  const lyricBoxRef = useRef<HTMLDivElement | null>(null);
  const [page, setPage] = useState(0);
  const [padY, setPadY] = useState(200);
  const [liked, setLiked] = useState(() => (current ? isInFavorites(current.id) : false));
  const [menu, setMenu] = useState(false);
  // 手动拖歌词时：暂停自动滚动，中间出现定位线 + ▶，点 ▶ 才跳过去（同 LX）
  const [userScrolling, setUserScrolling] = useState(false);
  const [centerIdx, setCenterIdx] = useState(-1);
  const autoScrollingRef = useRef(false);
  const userTimerRef = useRef<number | null>(null);

  useEffect(() => {
    const h = () => setLiked(current ? isInFavorites(current.id) : false);
    h();
    window.addEventListener(PLAYLISTS_CHANGED_EVENT, h);
    return () => window.removeEventListener(PLAYLISTS_CHANGED_EVENT, h);
  }, [current?.id]);

  // 歌词屏：当前句滚到中间
  useEffect(() => {
    // 歌词屏隐藏时也同步位置，切过去时直接就在当前句
    const box = lyricBoxRef.current; if (!box || activeLyricIdx < 0 || userScrolling) return;
    const el = box.querySelector<HTMLDivElement>(`[data-i="${activeLyricIdx}"]`);
    if (!el) return;
    const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    autoScrollingRef.current = true;
    box.scrollTo({ top: top - box.clientHeight / 2 + el.clientHeight / 2, behavior: page === 1 ? 'smooth' : 'auto' });
    window.setTimeout(() => { autoScrollingRef.current = false; }, 700);
  }, [activeLyricIdx, page, padY, userScrolling]);

  const onLyricScroll = () => {
    const box = lyricBoxRef.current; if (!box || autoScrollingRef.current) return;
    setUserScrolling(true);
    // 找最靠近中线的那一句
    const mid = box.getBoundingClientRect().top + box.clientHeight / 2;
    let best = -1, bestD = Infinity;
    box.querySelectorAll<HTMLDivElement>('[data-i]').forEach(el => {
      const r = el.getBoundingClientRect();
      const d = Math.abs(r.top + r.height / 2 - mid);
      if (d < bestD) { bestD = d; best = Number(el.dataset.i); }
    });
    setCenterIdx(best);
    if (userTimerRef.current) window.clearTimeout(userTimerRef.current);
    userTimerRef.current = window.setTimeout(() => setUserScrolling(false), 3000);
  };

  const seekToCenter = () => {
    const l = lyric[centerIdx];
    if (l && duration) seek(l.t / duration);
    if (userTimerRef.current) window.clearTimeout(userTimerRef.current);
    setUserScrolling(false);
  };

  const goPage = (p: number) => setPage(p);

  // 歌词上下留白 = 容器高度的一半，让第一句 / 最后一句也能停在正中间（按高度算，宽屏不会偏下）
  useEffect(() => {
    const box = lyricBoxRef.current; if (!box) return;
    const update = () => setPadY(Math.round(box.clientHeight / 2));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(box);
    return () => ro.disconnect();
  }, [page]);

  if (!current) return null;

  const transFor = (t: number) => {
    if (!tlyric.length) return '';
    let best = tlyric[0];
    for (const l of tlyric) if (Math.abs(l.t - t) < Math.abs(best.t - t)) best = l;
    return Math.abs(best.t - t) < 1.5 ? best.text : '';
  };
  const curLine = activeLyricIdx >= 0 ? lyric[activeLyricIdx] : null;

  const cycleMode = () => {
    const order = ['loop', 'single', 'shuffle'] as const;
    const next = order[(order.indexOf(playMode as any) + 1) % 3];
    setPlayMode(next);
    toast(next === 'loop' ? '列表循环' : next === 'single' ? '单曲循环' : '随机播放', 'info');
  };
  const ModeIcon = playMode === 'single' ? RepeatOnce : playMode === 'shuffle' ? Shuffle : Repeat;

  return (
    <div className="flex flex-col h-full relative overflow-hidden" style={{ background: C.bg }}>
      {/* 模糊封面做背景 */}
      {current.albumPic && (
        <img src={normalizeCoverUrl(current.albumPic)} alt="" referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover pointer-events-none"
          style={{ filter: 'blur(40px) saturate(1.2)', opacity: 0.35, transform: 'scale(1.3)' }}
          onError={e => { (e.target as HTMLImageElement).style.display = 'none'; }} />
      )}
      <div className="absolute inset-0 pointer-events-none" style={{ background: 'linear-gradient(180deg, rgba(255,255,255,0.55), rgba(255,255,255,0.75))' }} />

      <MizuHeader title={page === 0 ? '正在播放' : '歌词'} onBack={onBack}
        right={
          <div className="flex items-center">
            <button onClick={() => setPickPartner(true)} className="p-1.5" style={{ color: partners.length ? C.primary : C.muted }} title="一起听">
              <Headphones size={18} weight={partners.length ? 'fill' : 'regular'} />
            </button>
            <button onClick={() => setShowDiary(true)} className="p-1.5" style={{ color: diaries.length ? C.primary : C.muted }} title="听歌日记">
              <NotePencil size={18} weight={diaries.length ? 'fill' : 'regular'} />
            </button>
            <button onClick={() => setMenu(true)} className="p-1.5" style={{ color: C.muted }}><DotsThree size={20} weight="bold" /></button>
          </div>
        } />

      {companions}
      {partners.length > 0 && (
        <button onClick={() => setPickPartner(true)} className="relative z-10 mx-auto mt-1 flex items-center gap-1.5 px-3 py-1 rounded-full shizuku-glass">
          <span className="flex -space-x-1.5">
            {partners.map(c => (
              <img key={c.id} src={c.avatar} alt="" className="w-5 h-5 rounded-full object-cover border border-white" />
            ))}
          </span>
          <span className="text-[11px]" style={{ color: C.muted }}>和{partners.map(c => c.name).join('、')}一起听</span>
        </button>
      )}

      {/* 封面屏 / 歌词屏：点击切换（同 LX） */}
      <div className="flex-1 relative z-10 min-h-0">
        {/* 封面屏 */}
        <div className="absolute inset-0 flex flex-col items-center justify-center px-8 gap-5 transition-opacity duration-300"
          style={{ opacity: page === 0 ? 1 : 0, pointerEvents: page === 0 ? 'auto' : 'none' }}>
          <button onClick={() => goPage(1)} className="w-full max-w-[300px] aspect-square rounded-3xl overflow-hidden shadow-xl">
            <Cover src={current.albumPic} seed={current.name} className="w-full h-full" iconSize={56} />
          </button>
          <div className="text-center w-full">
            <div className="text-xl font-semibold truncate" style={{ color: C.text }}>{current.name}</div>
            <div className="text-xs mt-1 truncate" style={{ color: C.muted }}>{current.artists}{current.album ? ` · ${current.album}` : ''}</div>
            <div className="mt-3 min-h-[2.5rem]" onClick={() => goPage(1)}>
              <div className="text-sm" style={{ color: C.primary }}>{curLine?.text || (lyric.length ? '' : '暂无歌词')}</div>
              {curLine && <div className="text-[11px] mt-0.5" style={{ color: C.muted }}>{transFor(curLine.t)}</div>}
            </div>
            <button onClick={() => setShowDiary(true)} className="mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px]"
              style={{ color: analysis ? C.primary : C.muted, border: `1px solid ${analysis ? C.primary : C.muted}40` }}>
              <NotePencil size={12} weight={analysis ? 'fill' : 'regular'} />
              {analyzing ? '正在解读…' : analysis ? `已解读${diaries.length ? ` · ${diaries.length} 篇日记` : ''}` : '还没解读 · 点这里'}
            </button>
          </div>
        </div>

        {/* 歌词屏 */}
        <div ref={lyricBoxRef} onClick={() => goPage(0)} onScroll={onLyricScroll}
          className="absolute inset-0 overflow-y-auto px-6 text-center shizuku-scrollbar transition-opacity duration-300"
          style={{ paddingTop: padY, paddingBottom: padY, opacity: page === 1 ? 1 : 0, pointerEvents: page === 1 ? 'auto' : 'none' }}>
          {lyric.length === 0 && <div className="text-sm" style={{ color: C.faint }}>暂无歌词</div>}
          {lyric.map((l, i) => {
            const active = i === activeLyricIdx;
            const tr = transFor(l.t);
            return (
              <div key={i} data-i={i} className="py-2 transition-all">
                <div className={active ? 'text-[17px] font-semibold' : 'text-[15px]'}
                  style={{ color: active ? C.primary : C.muted, opacity: active ? 1 : (userScrolling && i === centerIdx ? 0.95 : 0.65) }}>{l.text || '·'}</div>
                {tr && <div className="text-[11px] mt-0.5" style={{ color: C.muted, opacity: active ? 0.9 : 0.5 }}>{tr}</div>}
              </div>
            );
          })}
        </div>

        {/* 手动拖动时的定位线 */}
        {page === 1 && userScrolling && centerIdx >= 0 && lyric[centerIdx] && (
          <div className="absolute left-0 right-0 top-1/2 -translate-y-1/2 flex items-center gap-2 px-3 pointer-events-none">
            <span className="text-[10px] tabular-nums" style={{ color: C.muted }}>{fmt(lyric[centerIdx].t)}</span>
            <div className="flex-1 h-px" style={{ background: `${C.muted}55` }} />
            <button onClick={seekToCenter} className="pointer-events-auto w-7 h-7 rounded-full flex items-center justify-center text-white"
              style={{ background: C.primary }} aria-label="从这句播放">
              <Play size={12} weight="fill" />
            </button>
          </div>
        )}
      </div>


      {/* 控制条 */}
      <div className="relative z-10 px-6 pb-6 pt-1">
        <div className="flex items-center justify-between mb-2">
          <div className="flex items-center gap-1">
            <button onClick={() => { const on = toggleFavorite(current); setLiked(on); toast(on ? '已加入我喜欢' : '已取消喜欢', 'success'); }}
              className="p-1.5" style={{ color: liked ? '#f43f5e' : C.muted }}>
              <Heart size={20} weight={liked ? 'fill' : 'regular'} />
            </button>
            <button onClick={() => setShowTimer(true)} className="p-1.5 flex items-center gap-1"
              style={{ color: (sleepTimerRemainingSec > 0 || sleepTimerAfterSong) ? C.primary : C.muted }} title="定时关闭">
              <Clock size={19} weight={(sleepTimerRemainingSec > 0 || sleepTimerAfterSong) ? 'fill' : 'regular'} />
              {(sleepTimerRemainingSec > 0 || sleepTimerAfterSong) && (
                <span className="text-[10px] font-mono">
                  {sleepTimerAfterSong ? '播完' : fmt(sleepTimerRemainingSec)}
                </span>
              )}
            </button>
          </div>
          <span className="text-[10px] px-2 py-0.5 rounded-full" style={{ color: C.muted, border: `1px solid ${C.muted}40` }}>
            {current.lxSource ? `${SOURCE_LABEL[current.lxSource] || current.lxSource} · ${LX_QUALITY_LABEL[loadLxQualityPref()]}` : ''}
          </span>
          <div className="flex items-center gap-1">
            <button onClick={cycleMode} className="p-1.5" style={{ color: C.muted }}><ModeIcon size={20} /></button>
            <button onClick={() => setShowQueue(true)} className="p-1.5" style={{ color: C.muted }} title="播放队列"><List size={20} /></button>
          </div>
        </div>
        <GlassProgress progress={progress} duration={duration} fmtTime={fmt} onSeek={seek} />
        <PlayControls playing={playing} loading={loadingSong} onPrev={prevSong} onToggle={togglePlay} onNext={nextSong} />
      </div>

      {/* 睡眠定时面板 */}
      {showTimer && (
        <div className="absolute inset-0 z-50 flex items-end" onClick={() => setShowTimer(false)}>
          <div className="absolute inset-0 bg-black/30" />
          <div className="relative w-full rounded-t-3xl px-4 pb-6 pt-3 space-y-2" style={{ background: 'rgba(255,255,255,0.97)' }} onClick={e => e.stopPropagation()}>
            <div className="mx-auto w-10 h-1 rounded-full bg-black/10 mb-1" />
            <div className="text-sm font-semibold px-1" style={{ color: C.text }}>定时关闭</div>
            <div className="grid grid-cols-3 gap-2 pt-1">
              {([
                [null, '不定时'],
                ['song', '播完这首'],
                [15, '15 分钟'],
                [30, '30 分钟'],
                [45, '45 分钟'],
                [60, '60 分钟'],
                [90, '90 分钟'],
              ] as const).map(([val, label]) => (
                <button key={String(val)} onClick={() => {
                  setSleepTimer(val);
                  setShowTimer(false);
                  toast(val === null ? '已取消定时' : val === 'song' ? '播完这首后暂停' : `${val} 分钟后渐弱暂停`, 'success');
                }} className="py-2 rounded-xl text-xs font-medium active:scale-95 transition"
                  style={{ background: C.bgDeep, color: C.text }}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* 播放队列（按真实下一首顺序展示，随机模式也严格一致） */}
      {showQueue && (
        <div className="absolute inset-0 z-50 flex items-end" onClick={() => setShowQueue(false)}>
          <div className="absolute inset-0 bg-black/30" />
          <div className="relative w-full rounded-t-3xl pb-6 pt-3 max-h-[65%] flex flex-col" style={{ background: 'rgba(255,255,255,0.97)' }} onClick={e => e.stopPropagation()}>
            <div className="mx-auto w-10 h-1 rounded-full bg-black/10 mb-2" />
            <div className="px-4 pb-2 flex items-center justify-between">
              <span className="text-sm font-semibold" style={{ color: C.text }}>
                接下来播放（{playMode === 'shuffle' ? '随机顺序' : playMode === 'single' ? '单曲循环' : '列表顺序'}）
              </span>
              <span className="text-[11px]" style={{ color: C.muted }}>{queue.length} 首</span>
            </div>
            <div className="flex-1 overflow-y-auto px-2">
              {(() => {
                const order = playMode === 'shuffle' && playOrder.length === queue.length
                  ? playOrder
                  : Array.from({ length: queue.length }, (_, i) => i);
                const curPos = Math.max(0, order.indexOf(idx));
                const rotated = [...order.slice(curPos), ...order.slice(0, curPos)];
                return rotated.map((qIdx, pos) => {
                  const s = queue[qIdx];
                  if (!s) return null;
                  const isCur = qIdx === idx;
                  const isNext = pos === 1;
                  return (
                    <button key={`${s.id}-${qIdx}`} onClick={() => {
                      void playSong(s, { replaceQueue: queue, startIdx: qIdx });
                      setShowQueue(false);
                    }} className="w-full flex items-center gap-3 px-3 py-2 rounded-xl text-left active:bg-black/5">
                      <span className="w-9 text-[10px] font-mono shrink-0" style={{ color: isCur || isNext ? C.primary : C.faint }}>
                        {isCur ? '正在播' : isNext ? '下一首' : pos}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className={`text-[13px] truncate ${isCur ? 'font-semibold' : ''}`} style={{ color: isCur ? C.primary : C.text }}>{s.name}</div>
                        <div className="text-[10.5px] truncate" style={{ color: C.muted }}>{s.artists}</div>
                      </div>
                    </button>
                  );
                });
              })()}
            </div>
          </div>
        </div>
      )}

      {menu && <SongActionSheet song={current} onClose={() => setMenu(false)} toast={toast} />}

      {showDiary && (
        <div className="absolute inset-0 z-50 flex items-end" onClick={() => setShowDiary(false)}>
          <div className="absolute inset-0 bg-black/30" />
          <div className="relative w-full rounded-t-3xl pb-6 pt-2 max-h-[75%] overflow-y-auto" style={{ background: 'rgba(255,255,255,0.97)' }}
            onClick={e => e.stopPropagation()}>
            <div className="mx-auto w-10 h-1 rounded-full bg-black/10 mb-2" />
            <div className="px-4 pb-2 text-sm font-semibold" style={{ color: C.text }}>《{current.name}》</div>

            {/* 歌曲解读（客观，所有角色共用） */}
            <div className="mx-4 mb-3 p-3 rounded-2xl" style={{ border: `1px solid ${C.primary}30` }}>
              <div className="flex items-center justify-between mb-1">
                <span className="text-xs font-semibold" style={{ color: C.primary }}>歌曲解读</span>
                {analysis ? (
                  <span className="flex gap-3">
                    <button onClick={() => setShowAnalysis(v => !v)} className="text-[11px]" style={{ color: C.muted }}>{showAnalysis ? '收起' : '展开'}</button>
                    <button onClick={() => askAnalyze(true)} disabled={analyzing} className="text-[11px]" style={{ color: C.muted }}>{analyzing ? '解读中…' : '重新解读'}</button>
                  </span>
                ) : (
                  <button onClick={() => askAnalyze()} disabled={analyzing} className="text-[11px]" style={{ color: C.primary }}>{analyzing ? '解读中…' : '解读这首'}</button>
                )}
              </div>
              <div className="text-[11px] leading-relaxed" style={{ color: C.muted }}>
                {analysis ? (showAnalysis
                  ? <span className="whitespace-pre-wrap" style={{ color: C.text }}>{plainAnalysis(analysis.text)}</span>
                  : '已存档：放这首歌时，聊天里的角色都能知道它听起来是什么样。')
                  : '还没解读。解读会听一次整首歌，之后所有角色共用，不用再听。'}
              </div>
            </div>

            {/* 我听这首时的想法（所有角色都能看到） */}
            <div className="mx-4 mb-3 p-3 rounded-2xl" style={{ border: `1px solid ${C.accent}40` }}>
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold" style={{ color: C.accent }}>我的想法</span>
                {myNote.trim() !== noteSaved && (
                  <button onClick={() => { saveUserSongNote(current, myNote); toast(myNote.trim() ? '记下了，聊天和写日记时 TA 都会看到' : '已删掉', 'success'); }}
                    className="text-[11px]" style={{ color: C.primary }}>保存</button>
                )}
              </div>
              <textarea value={myNote} onChange={e => setMyNote(e.target.value)} rows={3}
                placeholder="听这首时想到什么都可以写。放这首歌聊天、或者 TA 写听歌日记时，都会看到。"
                className="w-full text-[12px] leading-relaxed bg-transparent outline-none resize-none" style={{ color: C.text }} />
            </div>

            <div className="px-4 pb-2 text-[11px] leading-relaxed" style={{ color: C.muted }}>
              听歌日记：每个角色自己的感受，读上面的解读和歌词来写。日记一直保存；写完一个半小时内、以及之后再放这首歌时，聊天里 TA 都记得自己听过、写了什么。
            </div>
            {diaries.map(d => {
              const c = characters.find(x => x.id === d.charId);
              return (
                <div key={d.id} className="mx-4 mb-3 p-3 rounded-2xl" style={{ background: `${C.bgDeep}` }}>
                  <div className="flex items-center gap-2 mb-1.5">
                    {c?.avatar && <img src={c.avatar} alt="" className="w-6 h-6 rounded-full object-cover" />}
                    <span className="text-xs font-semibold" style={{ color: C.text }}>{c?.name || '角色'}</span>
                    <span className="text-[10px]" style={{ color: C.muted }}>{d.mode === 'together' ? '一起听' : '自己听'} · {new Date(d.createdAt).toLocaleDateString()}</span>
                  </div>
                  <div className="text-[13px] leading-relaxed whitespace-pre-wrap" style={{ color: C.text }}>{d.content}</div>
                </div>
              );
            })}
            <div className="px-4 pt-1 text-[11px]" style={{ color: C.muted }}>让 TA 听这首：</div>
            {characters.map(c => {
              const has = diaries.some(d => d.charId === c.id);
              return (
                <button key={c.id} disabled={listening[c.id]} onClick={() => askListen(c.id, c.name)}
                  className="w-full flex items-center gap-3 px-4 py-2 text-left active:bg-black/5">
                  <img src={c.avatar} alt="" className="w-8 h-8 rounded-full object-cover" />
                  <span className="flex-1 text-sm" style={{ color: C.text }}>{c.name}</span>
                  <span className="text-[11px]" style={{ color: C.primary }}>{listening[c.id] ? '正在听…' : has ? '重听一遍' : '听这首'}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {pickPartner && (
        <div className="absolute inset-0 z-50 flex items-end" onClick={() => setPickPartner(false)}>
          <div className="absolute inset-0 bg-black/30" />
          <div className="relative w-full rounded-t-3xl pb-6 pt-2 max-h-[65%] overflow-y-auto" style={{ background: 'rgba(255,255,255,0.97)' }}
            onClick={e => e.stopPropagation()}>
            <div className="mx-auto w-10 h-1 rounded-full bg-black/10 mb-2" />
            <div className="px-4 pb-2 text-[11px] leading-relaxed" style={{ color: C.muted }}>
              一起听：TA 聊天时能感受到你正在放的歌和唱到哪几句。在这里邀请的会一直陪你听下去，换歌也不散，再点一次结束。
            </div>
            {characters.map(c => {
              const on = listeningTogetherWith.includes(c.id);
              return (
                <button key={c.id} onClick={() => (on ? removeListeningPartner(c.id) : addListeningPartner(c.id, { sticky: true }))}
                  className="w-full flex items-center gap-3 px-4 py-2.5 text-left active:bg-black/5">
                  <img src={c.avatar} alt="" className="w-9 h-9 rounded-full object-cover" />
                  <span className="flex-1 text-sm" style={{ color: C.text }}>{c.name}</span>
                  {on && <Check size={16} weight="bold" style={{ color: C.primary }} />}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};

export default PlayerPage;
