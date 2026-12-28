/**
 * 2026 年度报告 App（个人二改 · 轻量无冲突版）
 * 7 张可左右滑动 / 点击翻页的暖金夜色故事卡片 + 角色亲笔年终寄语 + PNG 明信片海报导出。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useOS } from '../context/OSContext';
import {
  YEAR_REVIEW_TARGET,
  collectYearReviewData,
  generateYearReviewLetter,
  loadSavedYearLetter,
  exportYearReviewPosterPng,
  type YearReviewData,
  type YearReviewLetter,
} from '../utils/yearReview';
import { fmtDur as fmtMusicDur } from '../utils/music/musicStats';
import { fmtDur as fmtBodyDur } from '../utils/bodyLog';

const TOTAL_SLIDES = 7;

const fmtHours = (sec: number) => {
  if (sec < 60) return '0 分钟';
  const h = Math.floor(sec / 3600);
  const m = Math.round((sec % 3600) / 60);
  return h > 0 ? `${h} 小时${m ? ` ${m} 分` : ''}` : `${m} 分钟`;
};

const StatTile: React.FC<{ label: string; value: string; sub?: string }> = ({ label, value, sub }) => (
  <div className="rounded-2xl border border-[#e5be78]/20 bg-white/[0.04] p-3.5 backdrop-blur-sm">
    <div className="text-[11px] tracking-wider text-[#e5be78]/80">{label}</div>
    <div className="mt-1.5 font-serif text-[22px] font-semibold leading-tight text-[#f8f1e4]">{value}</div>
    {sub && <div className="mt-1 text-[11px] text-[#f8f1e4]/55 truncate">{sub}</div>}
  </div>
);

const YearReviewApp: React.FC = () => {
  const { characters, activeCharacterId, userProfile, apiConfig, closeApp, addToast } = useOS();

  const [charId, setCharId] = useState<string>(
    () => activeCharacterId || characters[0]?.id || '',
  );
  const activeChar = useMemo(
    () => characters.find(c => c.id === charId) || characters[0] || null,
    [characters, charId],
  );

  const [slide, setSlide] = useState(0);
  const [data, setData] = useState<YearReviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [letter, setLetter] = useState<YearReviewLetter | null>(null);
  const [writing, setWriting] = useState(false);
  const [exporting, setExporting] = useState(false);
  const touchStartX = useRef<number | null>(null);

  useEffect(() => {
    if (!activeChar) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setLetter(loadSavedYearLetter(activeChar.id, YEAR_REVIEW_TARGET));
    collectYearReviewData(activeChar, userProfile?.name || '你', YEAR_REVIEW_TARGET)
      .then(res => {
        if (!cancelled) {
          setData(res);
          setLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [activeChar?.id, userProfile?.name]);

  const go = (delta: number) => {
    setSlide(prev => Math.max(0, Math.min(TOTAL_SLIDES - 1, prev + delta)));
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowRight') go(1);
      if (e.key === 'ArrowLeft') go(-1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const handleWriteLetter = async () => {
    if (!activeChar || !data || writing) return;
    setWriting(true);
    try {
      const next = await generateYearReviewLetter(activeChar, apiConfig, data);
      setLetter(next);
      addToast?.(`${activeChar.name} 写好了 ${YEAR_REVIEW_TARGET} 年终寄语`, 'success');
    } catch (e: any) {
      addToast?.(e?.message || '生成失败，请检查 API 设置', 'error');
    } finally {
      setWriting(false);
    }
  };

  const handleExport = async () => {
    if (!data || exporting) return;
    setExporting(true);
    try {
      await exportYearReviewPosterPng(data, letter);
      addToast?.('年度明信片已生成', 'success');
    } catch (e: any) {
      addToast?.(e?.message || '导出失败', 'error');
    } finally {
      setExporting(false);
    }
  };

  const onTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0]?.clientX ?? null;
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    const dx = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
    touchStartX.current = null;
    if (Math.abs(dx) > 48) go(dx < 0 ? 1 : -1);
  };

  const maxMonth = useMemo(() => Math.max(1, ...(data?.chat.monthlyCounts || [1])), [data]);
  const maxHour = useMemo(() => Math.max(1, ...(data?.chat.hourlyCounts || [1])), [data]);

  return (
    <div
      className="relative flex h-full w-full flex-col overflow-hidden text-[#f8f1e4]"
      style={{
        background: 'linear-gradient(160deg, #16110e 0%, #241b15 52%, #120e0c 100%)',
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      {/* 背景柔光 */}
      <div
        className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full opacity-25 blur-3xl"
        style={{ background: 'radial-gradient(circle, #e5be78 0%, transparent 70%)' }}
      />
      <div
        className="pointer-events-none absolute -bottom-28 -left-20 h-72 w-72 rounded-full opacity-20 blur-3xl"
        style={{ background: 'radial-gradient(circle, #c97f62 0%, transparent 70%)' }}
      />

      {/* 顶部进度条 */}
      <div className="relative z-10 flex gap-1.5 px-4 pt-3">
        {Array.from({ length: TOTAL_SLIDES }).map((_, idx) => (
          <button
            key={idx}
            type="button"
            onClick={() => setSlide(idx)}
            className="h-1 flex-1 overflow-hidden rounded-full bg-white/15"
            aria-label={`第 ${idx + 1} 页`}
          >
            <div
              className="h-full rounded-full bg-[#e5be78] transition-all duration-300"
              style={{ width: idx <= slide ? '100%' : '0%' }}
            />
          </button>
        ))}
      </div>

      {/* 顶栏 */}
      <div className="relative z-10 flex items-center justify-between px-4 py-3">
        <button
          type="button"
          onClick={closeApp}
          className="rounded-full border border-white/15 bg-white/5 px-3 py-1 text-[12px] text-[#f8f1e4]/80 active:scale-95"
        >
          返回
        </button>

        {characters.length > 1 ? (
          <select
            value={charId}
            onChange={e => { setCharId(e.target.value); setSlide(0); }}
            className="rounded-full border border-[#e5be78]/30 bg-[#221a15] px-3 py-1 text-[12px] text-[#e5be78] outline-none"
          >
            {characters.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
        ) : (
          <span className="text-[12px] tracking-widest text-[#e5be78]/85">
            {YEAR_REVIEW_TARGET} · {activeChar?.name || '年度报告'}
          </span>
        )}

        <span className="text-[11px] tabular-nums text-[#f8f1e4]/50">
          {slide + 1} / {TOTAL_SLIDES}
        </span>
      </div>

      {/* 主内容 */}
      <div className="relative z-10 flex-1 overflow-y-auto px-5 pb-4 no-scrollbar">
        {loading ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#e5be78]/30 border-t-[#e5be78]" />
            <div className="text-[13px] text-[#f8f1e4]/65">正在翻阅这一年的记录…</div>
          </div>
        ) : !data ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-center text-[#f8f1e4]/70">
            <div className="font-serif text-lg">还没有选定角色</div>
            <div className="text-[12px] text-[#f8f1e4]/50">先去创建一个角色再来翻阅年度报告吧</div>
          </div>
        ) : (
          <div className="mx-auto flex min-h-full max-w-md flex-col justify-center py-2">
            {/* Slide 0: 封面 */}
            {slide === 0 && (
              <div className="space-y-6 text-center">
                <div className="inline-block rounded-full border border-[#e5be78]/35 bg-[#e5be78]/10 px-3.5 py-1 text-[11px] tracking-[0.22em] text-[#e5be78]">
                  ANNUAL REVIEW · {data.year}
                </div>
                <div>
                  <h1 className="font-serif text-[40px] font-bold leading-tight tracking-wide text-[#faf3e7]">
                    {data.year}
                    <span className="block text-[26px] font-normal text-[#e5be78] mt-1">
                      我们写下的这一年
                    </span>
                  </h1>
                  <p className="mt-3 text-[13px] text-[#f8f1e4]/65">
                    {data.charName} × {data.userName}
                    {data.chat.daysSinceFirst > 0 && ` · 相识第 ${data.chat.daysSinceFirst} 天`}
                  </p>
                  {data.isFallbackAllTime && (
                    <p className="mt-2 text-[11px] text-[#e5be78]/75">
                      {data.year} 年内暂无新对话，当前展示全部历史记录
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-3 text-left">
                  <StatTile
                    label="对话总条数"
                    value={data.chat.totalMsgs.toLocaleString('en-US')}
                    sub={`你 ${data.chat.userMsgs} · TA ${data.chat.charMsgs}`}
                  />
                  <StatTile
                    label="共写字数"
                    value={data.chat.totalChars.toLocaleString('en-US')}
                    sub={`活跃了 ${data.chat.activeDays} 天`}
                  />
                  <StatTile
                    label="最长连聊"
                    value={`${data.chat.longestStreak} 天`}
                    sub={data.chat.busiestDay ? `最热闹 ${data.chat.busiestDay}` : '慢慢攒起故事'}
                  />
                  <StatTile
                    label="一起听歌"
                    value={fmtMusicDur(data.music.togetherSec || data.music.totalSec)}
                    sub={data.music.listenDays ? `共 ${data.music.listenDays} 天有音乐` : '耳机还没热起来'}
                  />
                </div>
              </div>
            )}

            {/* Slide 1: 对话节律 */}
            {slide === 1 && (
              <div className="space-y-5">
                <div>
                  <div className="text-[11px] tracking-[0.2em] text-[#e5be78]/80">CHAPTER 01 · RHYTHM</div>
                  <h2 className="mt-1.5 font-serif text-[28px] font-bold">
                    {data.chat.peakMonth ? `${data.chat.peakMonth} 月，我们话最多` : '我们的对话节律'}
                  </h2>
                  <p className="mt-1 text-[13px] text-[#f8f1e4]/65">
                    {data.chat.totalMsgs > 0
                      ? `最常聊天的时刻在 ${data.chat.peakPeriodLabel}（${data.chat.peakHour}:00 左右），零点到五点留下了 ${data.chat.lateNightMsgs} 条深夜消息。`
                      : '等你和 TA 多聊几句，这里就会点亮月份和作息热力柱。'}
                  </p>
                </div>

                {/* 月度柱状图 */}
                <div className="rounded-2xl border border-[#e5be78]/20 bg-white/[0.04] p-4">
                  <div className="mb-3 flex items-center justify-between text-[11px] text-[#f8f1e4]/60">
                    <span>12 个月对话分布</span>
                    {data.chat.peakMonth > 0 && (
                      <span className="text-[#e5be78]">峰值 {data.chat.peakMonthCount} 条</span>
                    )}
                  </div>
                  <div className="flex h-28 items-end gap-1.5">
                    {data.chat.monthlyCounts.map((cnt, idx) => {
                      const pct = cnt > 0 ? Math.max(8, Math.round((cnt / maxMonth) * 100)) : 3;
                      const isPeak = idx + 1 === data.chat.peakMonth && cnt > 0;
                      return (
                        <div key={idx} className="flex flex-1 flex-col items-center gap-1.5">
                          <div
                            className={`w-full rounded-t-sm transition-all ${isPeak ? 'bg-[#e5be78]' : 'bg-[#f8f1e4]/25'}`}
                            style={{ height: `${pct}%` }}
                            title={`${idx + 1}月：${cnt} 条`}
                          />
                          <span className={`text-[10px] ${isPeak ? 'text-[#e5be78] font-semibold' : 'text-[#f8f1e4]/45'}`}>
                            {idx + 1}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>

                {/* 24 小时作息弧 */}
                <div className="rounded-2xl border border-[#e5be78]/20 bg-white/[0.04] p-4">
                  <div className="mb-3 text-[11px] text-[#f8f1e4]/60">24 小时活跃分布</div>
                  <div className="flex h-16 items-end gap-[2px]">
                    {data.chat.hourlyCounts.map((cnt, h) => {
                      const pct = cnt > 0 ? Math.max(10, Math.round((cnt / maxHour) * 100)) : 4;
                      const isLate = h < 5;
                      return (
                        <div
                          key={h}
                          className={`flex-1 rounded-t-sm ${h === data.chat.peakHour && cnt > 0 ? 'bg-[#e5be78]' : isLate ? 'bg-[#d98e73]/55' : 'bg-[#f8f1e4]/22'}`}
                          style={{ height: `${pct}%` }}
                          title={`${h}:00 · ${cnt} 条`}
                        />
                      );
                    })}
                  </div>
                  <div className="mt-1.5 flex justify-between text-[10px] text-[#f8f1e4]/40">
                    <span>0时</span><span>6时</span><span>12时</span><span>18时</span><span>23时</span>
                  </div>
                </div>

                {data.chat.busiestDay && (
                  <div className="rounded-2xl border border-[#e5be78]/15 bg-[#e5be78]/[0.07] px-4 py-3 text-[12.5px] text-[#f8f1e4]/85">
                    最多话的一天是 <span className="font-semibold text-[#e5be78]">{data.chat.busiestDay}</span>，那天你们来来回回说了 <span className="font-semibold text-[#e5be78]">{data.chat.busiestDayCount}</span> 条消息。
                  </div>
                )}
              </div>
            )}

            {/* Slide 2: 我们的歌 */}
            {slide === 2 && (
              <div className="space-y-5">
                <div>
                  <div className="text-[11px] tracking-[0.2em] text-[#e5be78]/80">CHAPTER 02 · SOUNDTRACK</div>
                  <h2 className="mt-1.5 font-serif text-[28px] font-bold">
                    {data.music.togetherSec >= 60 ? '耳机分你一半' : '这一年的背景音'}
                  </h2>
                  <p className="mt-1 text-[13px] text-[#f8f1e4]/65">
                    {data.music.topArtist
                      ? `最常在耳边响起的歌手是 ${data.music.topArtist}。`
                      : '在音乐 App 和 TA 一起听歌，这里会自动记下你们的歌单。'}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <StatTile label="累计听歌" value={fmtMusicDur(data.music.totalSec)} sub={`${data.music.listenDays} 天`} />
                  <StatTile label="和 TA 一起听" value={fmtMusicDur(data.music.togetherSec)} sub={`TA 推歌 ${data.music.charPicksCount} 次`} />
                </div>

                <div className="rounded-2xl border border-[#e5be78]/20 bg-white/[0.04] p-4">
                  <div className="mb-3 text-[11px] text-[#e5be78]/80">单曲循环 Top 3</div>
                  {data.music.topSongs.length ? (
                    <div className="space-y-3">
                      {data.music.topSongs.map((s, idx) => (
                        <div key={`${s.name}-${idx}`} className="flex items-center gap-3">
                          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-[#e5be78]/35 text-[12px] font-serif text-[#e5be78]">
                            {idx + 1}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[14px] font-medium text-[#f8f1e4]">{s.name}</div>
                            <div className="truncate text-[11px] text-[#f8f1e4]/50">{s.artists}</div>
                          </div>
                          <div className="shrink-0 text-right text-[11px] text-[#e5be78]/85">
                            <div>{s.plays} 遍</div>
                            <div className="text-[#f8f1e4]/45">{fmtMusicDur(s.sec)}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="py-6 text-center text-[12px] text-[#f8f1e4]/45">还没有本地播放统计</div>
                  )}
                </div>
              </div>
            )}

            {/* Slide 3: 书影与页脚 */}
            {slide === 3 && (
              <div className="space-y-5">
                <div>
                  <div className="text-[11px] tracking-[0.2em] text-[#e5be78]/80">CHAPTER 03 · PAGES & NOTES</div>
                  <h2 className="mt-1.5 font-serif text-[28px] font-bold">翻过的页，留下的注脚</h2>
                  <p className="mt-1 text-[13px] text-[#f8f1e4]/65">
                    {data.shelf.topBookTitle
                      ? `读得最久的一本书是《${data.shelf.topBookTitle}》。`
                      : '书影架的批注、随读插图、深夜电台和时间胶囊都会记在这里。'}
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <StatTile
                    label="共读时长"
                    value={fmtHours(data.shelf.readingSec)}
                    sub={`书架 ${data.shelf.totalBooks} 本 · 读完 ${data.shelf.finishedInYear} 本`}
                  />
                  <StatTile
                    label="批注与插图"
                    value={`${data.shelf.notesCount} 条`}
                    sub={`讨论 ${data.shelf.chatsCount} 次 · 插图 ${data.shelf.illustCount} 张`}
                  />
                  <StatTile
                    label="页脚纸条"
                    value={`${data.footnote.cardsCount} 张`}
                    sub={`快问快答 ${data.footnote.qaCount} 轮`}
                  />
                  <StatTile
                    label="深夜电台"
                    value={`${data.footnote.radioCount} 期`}
                    sub={`其中 ASMR ${data.footnote.asmrCount} 期`}
                  />
                </div>

                <div className="rounded-2xl border border-[#e5be78]/20 bg-[#e5be78]/[0.07] p-4 flex items-center justify-between">
                  <div>
                    <div className="text-[11px] text-[#e5be78]/80">时间胶囊</div>
                    <div className="mt-1 text-[14px] text-[#f8f1e4]">
                      封存了 <span className="font-semibold text-[#e5be78]">{data.footnote.capsulesSealed}</span> 个，已拆开 <span className="font-semibold text-[#e5be78]">{data.footnote.capsulesOpened}</span> 个
                    </div>
                  </div>
                  <span className="font-serif text-2xl text-[#e5be78]/60">✉</span>
                </div>
              </div>
            )}

            {/* Slide 4: 番外、绘图与身体 */}
            {slide === 4 && (
              <div className="space-y-5">
                <div>
                  <div className="text-[11px] tracking-[0.2em] text-[#e5be78]/80">CHAPTER 04 · SIDE STORIES & LIFE</div>
                  <h2 className="mt-1.5 font-serif text-[28px] font-bold">平行小剧场，与现实的每一天</h2>
                  <p className="mt-1 text-[13px] text-[#f8f1e4]/65">
                    既在脑海里写了番外，也有好好记录睡眠、步数和心跳。
                  </p>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <StatTile
                    label="番外小剧场"
                    value={`${data.sideStory.count} 篇`}
                    sub={`共写约 ${data.sideStory.totalChars.toLocaleString('en-US')} 字`}
                  />
                  <StatTile
                    label="绘图作品"
                    value={`${data.draw.count} 张`}
                    sub="保存于绘图历史"
                  />
                  <StatTile
                    label="手环记录"
                    value={`${data.body.loggedDays} 天`}
                    sub={data.body.exerciseDays ? `运动打卡 ${data.body.exerciseDays} 天` : '支持小米手环导入'}
                  />
                  <StatTile
                    label="年度总步数"
                    value={data.body.totalSteps.toLocaleString('en-US')}
                    sub={data.body.avgSleepMin ? `均睡 ${fmtBodyDur(data.body.avgSleepMin)}` : '等待导入睡眠数据'}
                  />
                </div>

                {data.body.avgRestingHr > 0 && (
                  <div className="rounded-2xl border border-[#e5be78]/15 bg-white/[0.04] px-4 py-3 text-[12.5px] text-[#f8f1e4]/80">
                    这一年的平均静息心率是 <span className="font-semibold text-[#e5be78]">{data.body.avgRestingHr} bpm</span>，记得照顾好自己。
                  </div>
                )}
              </div>
            )}

            {/* Slide 5: 他的年度寄语 */}
            {slide === 5 && (
              <div className="space-y-4">
                <div>
                  <div className="text-[11px] tracking-[0.2em] text-[#e5be78]/80">CHAPTER 05 · LETTER</div>
                  <h2 className="mt-1.5 font-serif text-[28px] font-bold">
                    {data.charName} 的 {data.year} 年终寄语
                  </h2>
                </div>

                <div className="rounded-3xl border border-[#e5be78]/30 bg-[#f7efe0]/[0.06] p-5 shadow-inner">
                  {letter?.text ? (
                    <>
                      <p className="whitespace-pre-wrap font-serif text-[14.5px] leading-[1.9] text-[#f7eee0]">
                        {letter.text}
                      </p>
                      <div className="mt-4 flex items-center justify-between border-t border-[#e5be78]/15 pt-3 text-[11px] text-[#e5be78]/70">
                        <span>— {data.charName}</span>
                        <span>{new Date(letter.createdAt).toLocaleDateString('zh-CN')}</span>
                      </div>
                    </>
                  ) : (
                    <div className="py-8 text-center space-y-2">
                      <div className="font-serif text-[16px] text-[#f7eee0]/85">这页信纸还空着</div>
                      <div className="text-[12px] text-[#f8f1e4]/50">
                        点下面按钮，让 {data.charName} 看完这些真实数字后给你写一封年终信
                      </div>
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  onClick={handleWriteLetter}
                  disabled={writing}
                  className="w-full rounded-full bg-[#e5be78] py-3 text-[13.5px] font-semibold text-[#1b140f] shadow-lg transition active:scale-[0.98] disabled:opacity-50"
                >
                  {writing
                    ? `${data.charName} 正在落笔…`
                    : letter?.text
                      ? '请 TA 重新写一封'
                      : `请 ${data.charName} 写年终寄语`}
                </button>
              </div>
            )}

            {/* Slide 6: 总结与导出 PNG */}
            {slide === 6 && (
              <div className="space-y-5 text-center">
                <div className="text-[11px] tracking-[0.22em] text-[#e5be78]/80">FINALE · POSTCARD</div>
                <h2 className="font-serif text-[32px] font-bold leading-snug">
                  明年，也要继续
                  <span className="block text-[#e5be78]">一起写下去</span>
                </h2>

                <div className="rounded-3xl border border-[#e5be78]/30 bg-white/[0.05] p-5 text-left space-y-2.5">
                  <div className="flex justify-between text-[13px]">
                    <span className="text-[#f8f1e4]/60">对象</span>
                    <span>{data.charName} × {data.userName}</span>
                  </div>
                  <div className="flex justify-between text-[13px]">
                    <span className="text-[#f8f1e4]/60">对话</span>
                    <span>{data.chat.totalMsgs.toLocaleString('en-US')} 条 · {data.chat.activeDays} 天</span>
                  </div>
                  <div className="flex justify-between text-[13px]">
                    <span className="text-[#f8f1e4]/60">音乐</span>
                    <span>{fmtMusicDur(data.music.togetherSec || data.music.totalSec)}</span>
                  </div>
                  <div className="flex justify-between text-[13px]">
                    <span className="text-[#f8f1e4]/60">书影 / 页脚</span>
                    <span>{data.shelf.notesCount} 批注 · {data.footnote.cardsCount + data.footnote.radioCount} 份</span>
                  </div>
                  <div className="flex justify-between text-[13px]">
                    <span className="text-[#f8f1e4]/60">番外 / 绘图</span>
                    <span>{data.sideStory.count} 篇 · {data.draw.count} 张</span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={handleExport}
                  disabled={exporting}
                  className="w-full rounded-full bg-[#e5be78] py-3.5 text-[14px] font-semibold text-[#1b140f] shadow-lg transition active:scale-[0.98] disabled:opacity-50"
                >
                  {exporting ? '正在生成高清明信片…' : '导出 2026 年度明信片 (PNG)'}
                </button>
                <p className="text-[11px] text-[#f8f1e4]/45">
                  完全在本机绘制 PNG，不上传、不消耗 token
                </p>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 底部翻页控制 */}
      <div className="relative z-10 flex items-center justify-between px-5 pb-4 pt-1">
        <button
          type="button"
          onClick={() => go(-1)}
          disabled={slide === 0}
          className="rounded-full border border-white/15 bg-white/5 px-4 py-2 text-[12px] text-[#f8f1e4]/85 transition active:scale-95 disabled:opacity-30"
        >
          ← 上一页
        </button>
        <div className="text-[11px] text-[#f8f1e4]/40">左右滑动或点击翻页</div>
        <button
          type="button"
          onClick={() => go(1)}
          disabled={slide === TOTAL_SLIDES - 1}
          className="rounded-full border border-[#e5be78]/35 bg-[#e5be78]/15 px-4 py-2 text-[12px] text-[#e5be78] transition active:scale-95 disabled:opacity-30"
        >
          下一页 →
        </button>
      </div>
    </div>
  );
};

export default YearReviewApp;
