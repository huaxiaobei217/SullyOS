/**
 * 账本（个人二改 · 实用进阶版）：
 * 与诺亚聊天代记共用同一份流水（bank_transactions，标着「他记的」），并替代鸡肋的咖啡屋存钱罐。
 * 四大标签页：
 * - 明细：本月概览 + 搜索/收支/分类/账户筛选 + 列表 / 月历热力图切换 + 固定月付一键入账
 * - 分析：诺亚看了看 + 分类占比与分类预算 + 近 6 个月收支趋势 + 每日支出 + 最大几笔
 * - 资产：多账户实时余额与净资产 + 心愿存钱罐（实用存钱目标，一键存取）
 * - 管理：月总预算/分类预算（无丑陋 prompt）+ 固定月付 + 常用快记 + 微信/支付宝 CSV 导入导出
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useOS } from '../context/OSContext';
import type { BankTransaction, CharacterProfile } from '../types';
import { DB } from '../utils/db';
import { isExpense, parseLedgerAmount, formatLedgerCsv } from '../utils/bankLedger';
import { roundMoney, sumMoney, formatMoney } from '../utils/format';
import { getLocalDateKey } from '../utils/localDate';
import { shareOrDownloadFile } from '../utils/shareExport';
import { callAsChar } from '../utils/footnote';
import {
  LEDGER_TAGS,
  loadAccounts, saveAccounts,
  loadTxExtras, saveTxExtra, deleteTxExtra,
  loadCatBudgets, saveCatBudgets,
  loadGoals, saveGoals,
  loadRecurring, saveRecurring,
  loadTemplates, saveTemplates, resetDefaultTemplates,
  loadTransfers, saveTransfers,
  evalLedgerExpr, computeAccountBalances, parseLedgerCsvImport, parseNaturalLedgerText,
  type LedgerAccount, type SavingsGoal, type RecurringBill, type QuickTemplate, type TxExtra,
  type LedgerTransfer, type ParsedNaturalEntry,
} from '../utils/ledgerExtra';
import TokenImg from '../components/os/TokenImg';

const C = {
  bg: '#f7f4ee', card: '#ffffff', ink: '#26231e', muted: '#8a8478', faint: '#bab3a5',
  line: '#ece6db', accent: '#c26a3d', accentSoft: '#f9ece4', income: '#3c8c68', incomeSoft: '#e8f4ee',
  warn: '#d89a2b', danger: '#d24d47', deep: '#efeae0',
};

export const CATS: Record<string, { emoji: string; label: string; color: string; re?: RegExp }> = {
  food: { emoji: '🍜', label: '吃饭', color: '#e07a4f', re: /饭|餐|吃|外卖|食|奶茶|咖啡|早餐|午餐|晚餐|夜宵|火锅|烧烤|面|饮|零食|水果|买菜|甜品|蛋糕|美团|饿了么/ },
  transport: { emoji: '🚇', label: '交通', color: '#4f8fd6', re: /车|地铁|公交|打车|滴滴|油费|加油|停车|出租|高铁|火车|机票|骑行|单车|高德/ },
  shopping: { emoji: '🛍️', label: '购物', color: '#a368c9', re: /买|购|淘宝|京东|拼多多|商场|衣服|鞋|包|化妆|护肤|日用|天猫/ },
  fun: { emoji: '🎮', label: '玩乐', color: '#58a967', re: /游戏|电影|娱乐|ktv|酒吧|玩|演出|门票|旅游|展|steam|猫眼/i },
  rent: { emoji: '🏠', label: '房租水电', color: '#e0a23a', re: /房租|租金|押金|水电|电费|水费|燃气|物业|宽带/ },
  bills: { emoji: '📱', label: '订阅话费', color: '#c9a227', re: /话费|网费|会员|订阅|api|vps|服务器|域名|梯子|节点|流量|icloud|openai|claude|eleven/i },
  health: { emoji: '💊', label: '医疗', color: '#d9534f', re: /医|药|体检|看病|挂号|牙/ },
  study: { emoji: '📚', label: '学习', color: '#5c6bc0', re: /书|课|学习|培训|考试|报名/ },
  social: { emoji: '🎁', label: '人情', color: '#d36f9c', re: /红包|礼物|请客|份子|生日/ },
  other: { emoji: '📦', label: '其他', color: '#8d969c' },
};
const INCOME_CATS: Record<string, { emoji: string; label: string; re?: RegExp }> = {
  salary: { emoji: '💼', label: '工资', re: /工资|薪|奖金|绩效/ },
  side: { emoji: '✍️', label: '外快', re: /稿费|兼职|外快|接单|佣金/ },
  gift: { emoji: '🧧', label: '红包', re: /红包|压岁|礼金|转账给我/ },
  refund: { emoji: '↩️', label: '退款报销', re: /退款|报销|退货/ },
  other_in: { emoji: '💰', label: '其他收入' },
};
export const guessCat = (note: string, income: boolean) => {
  const table = income ? INCOME_CATS : CATS;
  for (const [k, v] of Object.entries(table)) if (v.re?.test(note)) return k;
  return income ? 'other_in' : 'other';
};
const catOf = (tx: BankTransaction) => {
  const inc = !isExpense(tx);
  const table: Record<string, any> = inc ? INCOME_CATS : CATS;
  return table[tx.category] ? tx.category : guessCat(tx.note || '', inc);
};
const catInfo = (tx: BankTransaction) => (isExpense(tx) ? CATS : (INCOME_CATS as any))[catOf(tx)] as { emoji: string; label: string; color?: string };

const LS_BUDGET = 'sully_ledger_budget_v1';
const LS_TALK = 'sully_ledger_talk_v1';
const money = (n: number) => formatMoney(roundMoney(n));
const monthOf = (k: string) => k.slice(0, 7);
const shiftMonth = (m: string, d: number) => {
  const [y, mo] = m.split('-').map(Number);
  const t = new Date(y, mo - 1 + d, 1);
  return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}`;
};
const daysIn = (m: string) => { const [y, mo] = m.split('-').map(Number); return new Date(y, mo, 0).getDate(); };
const WEEK = '日一二三四五六';
const uid = (p: string) => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;

const LedgerApp: React.FC = () => {
  const { closeApp, characters, apiConfig, addToast } = useOS() as any;
  const him: CharacterProfile | undefined = characters.find((c: any) => /诺亚|Noah/i.test(c.name)) || characters[0];
  const today = getLocalDateKey();

  const [txs, setTxs] = useState<BankTransaction[]>([]);
  const [month, setMonth] = useState(monthOf(today));
  const [tab, setTab] = useState<'list' | 'stats' | 'assets' | 'manage'>('list');
  const [viewMode, setViewMode] = useState<'list' | 'cal'>('list');
  const [selectedDay, setSelectedDay] = useState<string>('');
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState<'all' | 'expense' | 'income' | 'him'>('all');
  const [filterCat, setFilterCat] = useState('');
  const [filterAcc, setFilterAcc] = useState('');

  const [budget, setBudget] = useState<number>(() => { try { return Number(localStorage.getItem(LS_BUDGET)) || 0; } catch { return 0; } });
  const [catBudgets, setCatBudgets] = useState<Record<string, number>>(() => loadCatBudgets());
  const [accounts, setAccounts] = useState<LedgerAccount[]>(() => loadAccounts());
  const [extras, setExtras] = useState<Record<string, TxExtra>>(() => loadTxExtras());
  const [goals, setGoals] = useState<SavingsGoal[]>(() => loadGoals());
  const [recurring, setRecurring] = useState<RecurringBill[]>(() => loadRecurring());
  const [templates, setTemplates] = useState<QuickTemplate[]>(() => loadTemplates());
  const [transfers, setTransfers] = useState<LedgerTransfer[]>(() => loadTransfers());
  const [statsScope, setStatsScope] = useState<'month' | 'year'>('month');

  const [adding, setAdding] = useState(false);
  const [addingDate, setAddingDate] = useState<string>('');
  const [smartOpen, setSmartOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [addingTpl, setAddingTpl] = useState(false);
  const [editing, setEditing] = useState<BankTransaction | null>(null);
  const [editingGoal, setEditingGoal] = useState<SavingsGoal | 'new' | null>(null);
  const [editingBill, setEditingBill] = useState<RecurringBill | 'new' | null>(null);
  const [editingAcc, setEditingAcc] = useState<LedgerAccount | 'new' | null>(null);
  const [talk, setTalk] = useState<Record<string, string>>(() => { try { return JSON.parse(localStorage.getItem(LS_TALK) || '{}'); } catch { return {}; } });
  const [talking, setTalking] = useState(false);
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  const reload = () => DB.getAllTransactions().then(list => setTxs(list.sort((a, b) => b.timestamp - a.timestamp))).catch(() => {});
  useEffect(() => { reload(); const t = setInterval(reload, 15000); return () => clearInterval(t); }, []);
  useEffect(() => { setSelectedDay(''); }, [month]);

  const inMonth = useMemo(() => txs.filter(t => t.dateStr.startsWith(month)), [txs, month]);
  const lastMonth = useMemo(() => txs.filter(t => t.dateStr.startsWith(shiftMonth(month, -1))), [txs, month]);
  const spent = sumMoney(inMonth.filter(isExpense).map(t => t.amount));
  const earned = sumMoney(inMonth.filter(t => !isExpense(t)).map(t => t.amount));
  const lastSpent = sumMoney(lastMonth.filter(isExpense).map(t => t.amount));
  const isThisMonth = month === monthOf(today);
  const daysLeft = isThisMonth ? daysIn(month) - Number(today.slice(8)) + 1 : 0;

  // 过滤后的明细
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return inMonth.filter(t => {
      if (selectedDay && t.dateStr !== selectedDay) return false;
      if (filterType === 'expense' && !isExpense(t)) return false;
      if (filterType === 'income' && isExpense(t)) return false;
      if (filterType === 'him' && !t.id.startsWith('tx-life-')) return false;
      if (filterCat && catOf(t) !== filterCat) return false;
      if (filterAcc && extras[t.id]?.accountId !== filterAcc) return false;
      if (q) {
        const hay = `${t.note || ''} ${catInfo(t).label} ${extras[t.id]?.tag || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [inMonth, selectedDay, filterType, filterCat, filterAcc, search, extras]);

  const byDay = useMemo(() => {
    const m = new Map<string, BankTransaction[]>();
    for (const t of filtered) {
      const a = m.get(t.dateStr);
      if (a) a.push(t); else m.set(t.dateStr, [t]);
    }
    return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0]));
  }, [filtered]);

  // 每日收支 Map（给月历热力图用）
  const dayStats = useMemo(() => {
    const m = new Map<string, { out: number; inn: number }>();
    for (const t of inMonth) {
      const cur = m.get(t.dateStr) || { out: 0, inn: 0 };
      if (isExpense(t)) cur.out += t.amount; else cur.inn += t.amount;
      m.set(t.dateStr, cur);
    }
    return m;
  }, [inMonth]);

  // 分类汇总
  const cats = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of inMonth.filter(isExpense)) m.set(catOf(t), (m.get(catOf(t)) || 0) + t.amount);
    return [...m.entries()].map(([k, v]) => ({ k, v: roundMoney(v) })).sort((a, b) => b.v - a.v);
  }, [inMonth]);

  // 每日支出柱状图（不含房租）
  const daily = useMemo(() => {
    const n = daysIn(month);
    const arr = Array(n).fill(0);
    for (const t of inMonth.filter(isExpense)) {
      if (catOf(t) !== 'rent') arr[Number(t.dateStr.slice(8)) - 1] += t.amount;
    }
    return arr.map(roundMoney);
  }, [inMonth, month]);

  // 近 6 个月趋势
  const trend6 = useMemo(() => {
    return Array.from({ length: 6 }, (_, i) => {
      const m = shiftMonth(month, i - 5);
      const list = txs.filter(t => t.dateStr.startsWith(m));
      return {
        m,
        label: `${Number(m.slice(5))}月`,
        out: sumMoney(list.filter(isExpense).map(t => t.amount)),
        inn: sumMoney(list.filter(t => !isExpense(t)).map(t => t.amount)),
      };
    });
  }, [txs, month]);

  const accSummary = useMemo(() => computeAccountBalances(accounts, txs, extras, transfers), [accounts, txs, extras, transfers]);
  const accMap = useMemo(() => new Map(accounts.map(a => [a.id, a])), [accounts]);
  const pendingBills = useMemo(() => recurring.filter(b => b.lastPostedMonth !== month), [recurring, month]);

  // 全年汇总（分析页切到「全年」时用）
  const yearStr = month.slice(0, 4);
  const inYear = useMemo(() => txs.filter(t => t.dateStr.startsWith(yearStr)), [txs, yearStr]);
  const yearSpent = sumMoney(inYear.filter(isExpense).map(t => t.amount));
  const yearEarned = sumMoney(inYear.filter(t => !isExpense(t)).map(t => t.amount));
  const yearMonthly = useMemo(() => Array.from({ length: 12 }, (_, i) => {
    const mk = `${yearStr}-${String(i + 1).padStart(2, '0')}`;
    const list = inYear.filter(t => t.dateStr.startsWith(mk));
    return {
      m: mk,
      label: `${i + 1}`,
      out: sumMoney(list.filter(isExpense).map(t => t.amount)),
      inn: sumMoney(list.filter(t => !isExpense(t)).map(t => t.amount)),
    };
  }), [inYear, yearStr]);
  const yearCats = useMemo(() => {
    const m = new Map<string, number>();
    for (const t of inYear.filter(isExpense)) m.set(catOf(t), (m.get(catOf(t)) || 0) + t.amount);
    return [...m.entries()].map(([k, v]) => ({ k, v: roundMoney(v) })).sort((a, b) => b.v - a.v);
  }, [inYear]);
  const tagTotals = useMemo(() => {
    const src = statsScope === 'year' ? inYear : inMonth;
    const m = new Map<string, number>();
    for (const t of src.filter(isExpense)) {
      const tg = extras[t.id]?.tag;
      if (tg) m.set(tg, roundMoney((m.get(tg) || 0) + t.amount));
    }
    return [...m.entries()].sort((a, b) => b[1] - a[1]);
  }, [statsScope, inYear, inMonth, extras]);

  const save = async (tx: BankTransaction, extra?: TxExtra) => {
    await DB.saveTransaction(tx);
    if (extra !== undefined) {
      saveTxExtra(tx.id, extra);
      setExtras(loadTxExtras());
    }
    await reload();
  };
  const remove = async (id: string) => {
    await DB.deleteTransaction(id);
    deleteTxExtra(id);
    setExtras(loadTxExtras());
    await reload();
  };

  const postBill = async (b: RecurringBill) => {
    const now = Date.now();
    const dNum = Math.min(daysIn(month), Math.max(1, b.dayOfMonth || 1));
    const dateStr = `${month}-${String(dNum).padStart(2, '0')}`;
    const tx: BankTransaction = {
      id: `tx-rec-${b.id}-${month}`,
      type: b.type,
      amount: roundMoney(b.amount),
      category: b.category,
      note: b.name,
      timestamp: new Date(`${dateStr}T10:00:00`).getTime() || now,
      dateStr,
    };
    await save(tx, { accountId: b.accountId, tag: '固定' });
    const nextRec = recurring.map(x => x.id === b.id ? { ...x, lastPostedMonth: month } : x);
    setRecurring(nextRec); saveRecurring(nextRec);
    addToast?.(`已入账「${b.name}」¥${money(b.amount)}`, 'success');
  };

  const postAllBills = async () => {
    for (const b of pendingBills) await postBill(b);
  };

  const handleImportCsv = async (file?: File) => {
    if (!file) return;
    try {
      const buf = await file.arrayBuffer();
      let text = new TextDecoder('utf-8').decode(buf);
      if ((text.match(/\uFFFD/g) || []).length > 10) {
        try { text = new TextDecoder('gb18030').decode(buf); } catch { /* ignore */ }
      }
      const { rows, sourceName } = parseLedgerCsvImport(text, guessCat);
      if (!rows.length) { addToast?.('没识别到有效账单行（支持微信/支付宝/导出账本 CSV）', 'error'); return; }
      const existingKeys = new Set(txs.map(t => `${t.dateStr}|${t.type}|${roundMoney(t.amount)}|${(t.note || '').slice(0, 12)}`));
      let added = 0;
      const nextExtras = { ...extras };
      for (const r of rows) {
        const k = `${r.tx.dateStr}|${r.tx.type}|${roundMoney(r.tx.amount)}|${(r.tx.note || '').slice(0, 12)}`;
        if (existingKeys.has(k)) continue;
        existingKeys.add(k);
        await DB.saveTransaction(r.tx);
        if (r.accountId) nextExtras[r.tx.id] = { accountId: r.accountId };
        added++;
      }
      localStorage.setItem('sully_ledger_tx_extra_v1', JSON.stringify(nextExtras));
      setExtras(nextExtras);
      await reload();
      addToast?.(`已从${sourceName}导入 ${added} 笔（跳过重复 ${rows.length - added} 笔）`, 'success');
    } catch (e: any) {
      addToast?.(`导入失败：${e?.message || e}`, 'error');
    }
  };

  const exportCsv = async (all = false) => {
    try {
      const src = all ? txs : inMonth;
      await shareOrDownloadFile({
        content: formatLedgerCsv(src, t => catInfo(t).label),
        fileName: all ? `账本_全部_${today}.csv` : `账本_${month}.csv`,
        mimeType: 'text/csv;charset=utf-8',
        shareTitle: '账本',
      });
    } catch { addToast?.('导出失败', 'error'); }
  };

  const askHim = async () => {
    if (!him || talking) return;
    setTalking(true);
    try {
      const catText = cats.map(c => `${CATS[c.k]?.label || c.k} ${money(c.v)}${catBudgets[c.k] ? `(预算${money(catBudgets[c.k])})` : ''}`).join('，');
      const top = inMonth.filter(isExpense).sort((a, b) => b.amount - a.amount).slice(0, 5).map(t => `${t.note || '没写'} ${money(t.amount)}`).join('，');
      const impulseSum = sumMoney(inMonth.filter(t => isExpense(t) && extras[t.id]?.tag === '冲动').map(t => t.amount));
      const goalTxt = goals.length ? `存钱目标：${goals.map(g => `${g.name}(${money(g.saved)}/${money(g.target)})`).join('、')}` : '';
      const { text } = await callAsChar(him, apiConfig,
        `### 【她的账本】她把这个月的账给你看，让你帮她看看。
用你平时跟她说话的口气，3～6 句：说说钱主要花在哪、有没有哪项偏多（和上个月/预算比）、一两个做得到的小建议。
不要说教、不要列条目、不要报菜名式念一堆数字（挑一两个关键的说就行）、不要当理财顾问；可以损她一句，也可以夸她。房租水电是固定开销，别拿它说她花多了。`,
        `${month}：支出 ${money(spent)}，收入 ${money(earned)}${budget ? `，月预算 ${money(budget)}` : ''}；上个月支出 ${money(lastSpent)}。
分类：${catText || '没什么支出'}
最大的几笔：${top || '无'}${impulseSum > 0 ? `\n她自己标了「冲动消费」：¥${money(impulseSum)}` : ''}${goalTxt ? `\n${goalTxt}` : ''}`,
        '账本·他看看', 900);
      const next = { ...talk, [month]: text.replace(/<[^>]+>/g, '').trim() };
      setTalk(next);
      try { localStorage.setItem(LS_TALK, JSON.stringify(next)); } catch { /* ignore */ }
    } catch (e: any) { addToast?.(`他没看成：${e?.message || e}`, 'error'); }
    setTalking(false);
  };

  const pct = budget ? Math.min(1, spent / budget) : 0;
  const maxDay = Math.max(1, ...daily);
  const maxTrend = Math.max(1, ...trend6.map(x => Math.max(x.out, x.inn)));
  const catTotal = cats.reduce((a, c) => a + c.v, 0) || 1;
  const updateTotalBudget = (n: number) => {
    const val = Math.max(0, roundMoney(n || 0));
    setBudget(val);
    try { localStorage.setItem(LS_BUDGET, String(val)); } catch { /* ignore */ }
  };

  // 月历格子计算
  const calCells = useMemo(() => {
    const [y, mo] = month.split('-').map(Number);
    const firstDow = new Date(y, mo - 1, 1).getDay();
    const total = daysIn(month);
    const cells: ({ day: number; key: string; out: number; inn: number } | null)[] = Array(firstDow).fill(null);
    for (let d = 1; d <= total; d++) {
      const key = `${month}-${String(d).padStart(2, '0')}`;
      const st = dayStats.get(key) || { out: 0, inn: 0 };
      cells.push({ day: d, key, out: st.out, inn: st.inn });
    }
    return cells;
  }, [month, dayStats]);

  return (
    <div className="h-full w-full flex flex-col relative overflow-hidden" style={{ background: C.bg, color: C.ink }}>
      {/* 顶栏 */}
      <div className="shrink-0 px-4 pb-2 flex items-center justify-between" style={{ paddingTop: 'calc(var(--chrome-top) + 0.5rem)' }}>
        <button onClick={closeApp} className="text-sm px-1" style={{ color: C.muted }}>‹ 返回</button>
        <div className="flex items-center gap-3 text-[15px] font-semibold">
          <button onClick={() => setMonth(shiftMonth(month, -1))} className="px-1" style={{ color: C.muted }}>‹</button>
          <span>{month.slice(0, 4)}年{Number(month.slice(5))}月</span>
          <button onClick={() => setMonth(shiftMonth(month, 1))} disabled={isThisMonth} className="px-1 disabled:opacity-20" style={{ color: C.muted }}>›</button>
        </div>
        <button onClick={() => csvInputRef.current?.click()} className="text-[12px] px-2 py-1 rounded-full" style={{ background: C.deep, color: C.accent }}>导账单</button>
        <input ref={csvInputRef} type="file" accept=".csv,text/csv,text/plain" className="hidden" onChange={e => { void handleImportCsv(e.target.files?.[0]); e.target.value = ''; }} />
      </div>

      {/* 主体 */}
      <div className="flex-1 overflow-y-auto px-4 pb-28 no-scrollbar">
        {/* 本月概览卡 */}
        {(tab === 'list' || tab === 'stats') && (
          <div className="rounded-3xl p-4 mb-3" style={{ background: C.card, boxShadow: '0 2px 14px rgba(60,40,20,0.05)' }}>
            <div className="flex items-end justify-between">
              <div>
                <div className="text-[11px]" style={{ color: C.muted }}>本月支出</div>
                <div className="text-[30px] font-bold tracking-tight leading-tight tabular-nums">¥{money(spent)}</div>
              </div>
              <div className="text-right text-[11px]" style={{ color: C.muted }}>
                <div>收入 <b style={{ color: C.income }}>¥{money(earned)}</b></div>
                <div className="mt-0.5">结余 <b style={{ color: earned - spent >= 0 ? C.income : C.accent }}>¥{money(earned - spent)}</b></div>
              </div>
            </div>
            <div className="flex items-center justify-between mt-1.5 text-[10.5px]" style={{ color: C.faint }}>
              <span>{inMonth.length} 笔记录{lastSpent > 0 ? ` · 比上月${spent >= lastSpent ? '多' : '少'} ${Math.abs(Math.round((spent / lastSpent - 1) * 100))}%` : ''}</span>
              {accSummary.net !== 0 && <span>净资产 ¥{money(accSummary.net)}</span>}
            </div>
            {budget > 0 ? (
              <div className="mt-3">
                <div className="h-2 rounded-full overflow-hidden" style={{ background: C.deep }}>
                  <div className="h-full rounded-full transition-all" style={{ width: `${pct * 100}%`, background: pct > 0.9 ? C.danger : pct > 0.72 ? C.warn : C.income }} />
                </div>
                <div className="flex justify-between mt-1 text-[10.5px]" style={{ color: C.muted }}>
                  <span>预算 ¥{money(budget)} · 剩 ¥{money(Math.max(0, budget - spent))}{spent > budget ? `（超 ¥${money(spent - budget)}）` : ''}</span>
                  {isThisMonth && budget > spent && <span>日均剩 ¥{money((budget - spent) / Math.max(1, daysLeft))}</span>}
                </div>
              </div>
            ) : (
              <button onClick={() => setTab('manage')} className="mt-2 text-[11px]" style={{ color: C.accent }}>＋ 去设置月预算 / 分类预算</button>
            )}
          </div>
        )}

        {/* 4 个导航 Tab */}
        <div className="grid grid-cols-4 gap-1 p-1 rounded-full mb-3 text-[12px]" style={{ background: C.deep }}>
          {([['list', '明细'], ['stats', '分析'], ['assets', '资产'], ['manage', '管理']] as const).map(([k, l]) => (
            <button key={k} onClick={() => setTab(k)} className="py-1.5 rounded-full transition"
              style={{ background: tab === k ? C.card : 'transparent', fontWeight: tab === k ? 600 : 400, color: tab === k ? C.ink : C.muted }}>
              {l}
            </button>
          ))}
        </div>

        {/* ── Tab 1: 明细 + 月历热力图 ── */}
        {tab === 'list' && (
          <div className="space-y-3">
            {/* 固定月付提醒 */}
            {pendingBills.length > 0 && (
              <div className="rounded-2xl p-3 flex items-center gap-2" style={{ background: C.accentSoft, border: '1px solid #efd8cb' }}>
                <div className="flex-1 min-w-0 text-[11.5px]" style={{ color: '#8f4725' }}>
                  本月有 <b>{pendingBills.length}</b> 笔固定账单未入账（{pendingBills.map(b => b.name).slice(0, 2).join('、')}{pendingBills.length > 2 ? '…' : ''}）
                </div>
                <button onClick={postAllBills} className="shrink-0 px-3 py-1 rounded-full text-[11px] font-semibold text-white" style={{ background: C.accent }}>一键入账</button>
              </div>
            )}

            {/* 搜索 + 列表/月历切换 */}
            <div className="flex items-center gap-2">
              <input value={search} onChange={e => setSearch(e.target.value)} placeholder="搜备注 / 分类 / 标签…"
                className="flex-1 min-w-0 px-3 py-2 rounded-xl text-[12px] outline-none" style={{ background: C.card, border: `1px solid ${C.line}` }} />
              <div className="flex p-0.5 rounded-xl shrink-0" style={{ background: C.deep }}>
                {([['list', '列表'], ['cal', '日历']] as const).map(([m, l]) => (
                  <button key={m} onClick={() => setViewMode(m)} className="px-2.5 py-1.5 rounded-lg text-[11px]"
                    style={{ background: viewMode === m ? C.card : 'transparent', color: viewMode === m ? C.ink : C.muted, fontWeight: viewMode === m ? 600 : 400 }}>
                    {l}
                  </button>
                ))}
              </div>
            </div>

            {/* 筛选胶囊 */}
            <div className="flex gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
              {([['all', '全部'], ['expense', '支出'], ['income', '收入'], ['him', `${him?.name.split(/[·・\s]/)[0] || '他'}记的`]] as const).map(([k, l]) => (
                <button key={k} onClick={() => setFilterType(k)} className="shrink-0 px-2.5 py-1 rounded-full text-[11px]"
                  style={{ background: filterType === k ? C.ink : C.card, color: filterType === k ? '#fff' : C.muted, border: `1px solid ${C.line}` }}>
                  {l}
                </button>
              ))}
              {filterCat && (
                <button onClick={() => setFilterCat('')} className="shrink-0 px-2.5 py-1 rounded-full text-[11px]" style={{ background: C.accentSoft, color: C.accent }}>
                  {CATS[filterCat]?.label || INCOME_CATS[filterCat]?.label || filterCat} ×
                </button>
              )}
              {filterAcc && (
                <button onClick={() => setFilterAcc('')} className="shrink-0 px-2.5 py-1 rounded-full text-[11px]" style={{ background: C.accentSoft, color: C.accent }}>
                  {accMap.get(filterAcc)?.name || '账户'} ×
                </button>
              )}
              {selectedDay && (
                <>
                  <button onClick={() => setSelectedDay('')} className="shrink-0 px-2.5 py-1 rounded-full text-[11px]" style={{ background: C.accentSoft, color: C.accent }}>
                    {selectedDay.slice(5)} ×
                  </button>
                  <button onClick={() => { setAddingDate(selectedDay); setAdding(true); }} className="shrink-0 px-2.5 py-1 rounded-full text-[11px] font-medium" style={{ background: C.ink, color: '#fff' }}>
                    ＋ 补记那天
                  </button>
                </>
              )}
            </div>

            {/* 月历视图 */}
            {viewMode === 'cal' && (
              <div className="rounded-2xl p-3" style={{ background: C.card }}>
                <div className="grid grid-cols-7 text-center text-[10px] mb-1.5" style={{ color: C.faint }}>
                  {Array.from(WEEK).map(w => <div key={w}>{w}</div>)}
                </div>
                <div className="grid grid-cols-7 gap-1">
                  {calCells.map((cell, idx) => {
                    if (!cell) return <div key={`e-${idx}`} />;
                    const sel = selectedDay === cell.key;
                    const isToday = cell.key === today;
                    const intensity = cell.out > 0 ? Math.min(1, cell.out / Math.max(100, (budget || 3000) / daysIn(month) * 2)) : 0;
                    return (
                      <button key={cell.key} onClick={() => setSelectedDay(sel ? '' : cell.key)}
                        className="rounded-xl py-1 px-0.5 flex flex-col items-center justify-center min-h-[46px] transition active:scale-95"
                        style={{
                          background: sel ? C.ink : intensity > 0 ? `rgba(194,106,61,${0.08 + intensity * 0.24})` : 'transparent',
                          color: sel ? '#fff' : C.ink,
                          border: isToday && !sel ? `1px solid ${C.accent}` : '1px solid transparent',
                        }}>
                        <span className="text-[11px] font-medium leading-none">{cell.day}</span>
                        {cell.out > 0 && <span className="text-[8.5px] leading-tight mt-0.5 tabular-nums" style={{ color: sel ? '#ffd8c2' : C.accent }}>-{Math.round(cell.out)}</span>}
                        {cell.inn > 0 && <span className="text-[8.5px] leading-tight tabular-nums" style={{ color: sel ? '#b5f0d2' : C.income }}>+{Math.round(cell.inn)}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* 流水列表 */}
            {!byDay.length && (
              <div className="text-center text-[12px] py-10" style={{ color: C.faint }}>
                {inMonth.length ? '没有符合筛选条件的记录' : `这个月还没有记录。点下面的「记一笔」、右上角「导账单」，或在聊天里让${him?.name || '他'}帮你记。`}
              </div>
            )}
            {byDay.map(([d, list]) => {
              const out = sumMoney(list.filter(isExpense).map(t => t.amount));
              const inn = sumMoney(list.filter(t => !isExpense(t)).map(t => t.amount));
              const dt = new Date(`${d}T12:00:00`);
              return (
                <div key={d} className="rounded-2xl overflow-hidden" style={{ background: C.card }}>
                  <div className="flex justify-between px-3.5 pt-2.5 pb-1.5 text-[11px]" style={{ color: C.muted }}>
                    <span>{d === today ? '今天' : `${dt.getMonth() + 1}月${dt.getDate()}日`} · 周{WEEK[dt.getDay()]}</span>
                    <span className="tabular-nums">{out > 0 && `出 ¥${money(out)}`}{out > 0 && inn > 0 && '  '}{inn > 0 && `入 ¥${money(inn)}`}</span>
                  </div>
                  {list.map(t => {
                    const ci = catInfo(t);
                    const inc = !isExpense(t);
                    const ex = extras[t.id];
                    const acc = ex?.accountId ? accMap.get(ex.accountId) : undefined;
                    return (
                      <button key={t.id} onClick={() => setEditing(t)} className="w-full flex items-center gap-3 px-3.5 py-2.5 text-left border-t active:bg-[#faf7f1]" style={{ borderColor: C.line }}>
                        <span className="w-9 h-9 rounded-full flex items-center justify-center text-[16px] shrink-0" style={{ background: C.deep }}>{ci.emoji}</span>
                        <div className="flex-1 min-w-0">
                          <div className="text-[13px] truncate flex items-center gap-1.5">
                            <span className="truncate">{t.note || ci.label}</span>
                            {ex?.tag && <span className="shrink-0 text-[9.5px] px-1.5 py-0.2 rounded-full" style={{ background: C.deep, color: C.muted }}>{ex.tag}</span>}
                          </div>
                          <div className="text-[10px] flex gap-1.5 items-center mt-0.5" style={{ color: C.faint }}>
                            <span>{ci.label}</span>
                            {acc && <span>· {acc.name}</span>}
                            <span>· {new Date(t.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>
                            {t.id.startsWith('tx-life-') && <span style={{ color: C.accent }}>{him?.name.split(/[·・\s]/)[0] || '他'}记的</span>}
                          </div>
                        </div>
                        <span className="text-[14px] font-semibold tabular-nums shrink-0" style={{ color: inc ? C.income : C.ink }}>{inc ? '+' : '-'}{money(t.amount)}</span>
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}

        {/* ── Tab 2: 分析 & 趋势 ── */}
        {tab === 'stats' && (
          <div className="space-y-3">
            {/* 本月 / 全年切换 */}
            <div className="flex items-center justify-between">
              <div className="flex gap-1 p-0.5 rounded-full text-[11.5px]" style={{ background: C.deep }}>
                {([['month', `${Number(month.slice(5))} 月`], ['year', `${yearStr} 全年`]] as const).map(([k, l]) => (
                  <button key={k} onClick={() => setStatsScope(k)} className="px-3.5 py-1 rounded-full"
                    style={{ background: statsScope === k ? C.card : 'transparent', fontWeight: statsScope === k ? 600 : 400, color: statsScope === k ? C.ink : C.muted }}>
                    {l}
                  </button>
                ))}
              </div>
              <span className="text-[10.5px]" style={{ color: C.faint }}>{statsScope === 'year' ? `${inYear.length} 笔` : `${inMonth.length} 笔`}</span>
            </div>

            {statsScope === 'year' ? (
              <>
                <div className="rounded-3xl p-4" style={{ background: C.card, boxShadow: '0 2px 14px rgba(60,40,20,0.05)' }}>
                  <div className="text-[11px]" style={{ color: C.muted }}>{yearStr} 全年支出</div>
                  <div className="text-[28px] font-bold tracking-tight tabular-nums">¥{money(yearSpent)}</div>
                  <div className="flex gap-4 mt-1 text-[11.5px]" style={{ color: C.muted }}>
                    <span>收入 <b style={{ color: C.income }}>¥{money(yearEarned)}</b></span>
                    <span>结余 <b style={{ color: yearEarned - yearSpent >= 0 ? C.income : C.accent }}>¥{money(yearEarned - yearSpent)}</b></span>
                  </div>
                </div>

                <div className="rounded-2xl p-3.5" style={{ background: C.card }}>
                  <div className="flex justify-between text-[12px] mb-3">
                    <span className="font-semibold">12 个月收支</span>
                    <span className="text-[10px]" style={{ color: C.muted }}>
                      <i className="inline-block w-2 h-2 rounded-sm mr-1" style={{ background: C.accent }} />支出
                      <i className="inline-block w-2 h-2 rounded-sm mx-1 ml-2" style={{ background: C.income }} />收入
                    </span>
                  </div>
                  {(() => {
                    const maxY = Math.max(1, ...yearMonthly.map(x => Math.max(x.out, x.inn)));
                    return (
                      <div className="flex items-end gap-1 h-24">
                        {yearMonthly.map(x => (
                          <button key={x.m} onClick={() => { setMonth(x.m); setStatsScope('month'); }} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                            <div className="flex items-end gap-[1px] justify-center h-16">
                              <div className="w-1.5 rounded-t-sm" style={{ height: `${Math.max(x.out ? 4 : 1, (x.out / maxY) * 60)}px`, background: C.accent }} />
                              <div className="w-1.5 rounded-t-sm" style={{ height: `${Math.max(x.inn ? 4 : 1, (x.inn / maxY) * 60)}px`, background: C.income }} />
                            </div>
                            <span className="text-[9px]" style={{ color: C.faint }}>{x.label}</span>
                          </button>
                        ))}
                      </div>
                    );
                  })()}
                </div>

                <div className="rounded-2xl p-3.5 space-y-2" style={{ background: C.card }}>
                  <div className="text-[12px] font-semibold">全年分类排行</div>
                  {!yearCats.length ? <div className="text-[11.5px]" style={{ color: C.faint }}>这一年还没有支出</div> : yearCats.map(c => {
                    const yt = yearCats.reduce((a, b) => a + b.v, 0) || 1;
                    return (
                      <div key={c.k}>
                        <div className="flex justify-between text-[11.5px] mb-1">
                          <span>{CATS[c.k]?.emoji} {CATS[c.k]?.label}</span>
                          <span className="tabular-nums">¥{money(c.v)} ({Math.round(c.v / yt * 100)}%)</span>
                        </div>
                        <div className="h-1.5 rounded-full overflow-hidden" style={{ background: C.deep }}>
                          <div className="h-full rounded-full" style={{ width: `${Math.max(2, c.v / yt * 100)}%`, background: CATS[c.k]?.color || C.accent }} />
                        </div>
                      </div>
                    );
                  })}
                </div>

                {tagTotals.length > 0 && (
                  <div className="rounded-2xl p-3.5 space-y-2" style={{ background: C.card }}>
                    <div className="text-[12px] font-semibold">全年标签统计（刚需 / 冲动 / 报销）</div>
                    <div className="flex flex-wrap gap-2">
                      {tagTotals.map(([tg, amt]) => (
                        <div key={tg} className="px-3 py-1.5 rounded-xl text-[11.5px]" style={{ background: tg === '冲动' ? C.accentSoft : tg === '报销' ? '#eef3fc' : C.deep }}>
                          <span>{tg}</span> <b className="tabular-nums ml-1">¥{money(amt)}</b>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </>
            ) : (
              <>
            {/* 诺亚看了看 */}
            {him && (
              <div className="rounded-2xl p-3.5" style={{ background: C.card }}>
                <div className="flex items-center gap-2 mb-1.5">
                  <TokenImg value={him.avatar} className="w-6 h-6 rounded-full object-cover" />
                  <span className="text-[12px] font-semibold flex-1">{him.name.split(/[·・\s]/)[0]}看了看</span>
                  <button onClick={askHim} disabled={talking || !inMonth.length} className="text-[11px] px-2.5 py-1 rounded-full disabled:opacity-40" style={{ background: C.deep, color: C.accent }}>
                    {talking ? '在看…' : talk[month] ? '再看一次' : '让他看看'}
                  </button>
                </div>
                <div className="text-[12.5px] leading-relaxed whitespace-pre-wrap" style={{ color: talk[month] ? C.ink : C.faint }}>
                  {talk[month] || '把这个月的账给他看，他会用他的口气说说钱都花哪了。'}
                </div>
              </div>
            )}

            {/* 分类占比 + 分类预算进度 */}
            <div className="rounded-2xl p-3.5" style={{ background: C.card }}>
              <div className="flex items-center justify-between mb-2.5">
                <span className="text-[12px] font-semibold">花在哪了（点分类筛选明细）</span>
                <button onClick={() => setTab('manage')} className="text-[10.5px]" style={{ color: C.accent }}>设分类预算</button>
              </div>
              {!cats.length ? <div className="text-[11.5px]" style={{ color: C.faint }}>还没有支出</div> : (
                <>
                  <div className="flex items-center gap-4 mb-3">
                    <svg viewBox="0 0 100 100" className="w-24 h-24 shrink-0 -rotate-90">
                      {(() => {
                        let acc = 0;
                        return cats.map(c => {
                          const frac = c.v / catTotal;
                          const dash = frac * 251.3;
                          const el = <circle key={c.k} cx={50} cy={50} r={40} fill="none" stroke={CATS[c.k]?.color || '#999'} strokeWidth={16} strokeDasharray={`${dash} ${251.3 - dash}`} strokeDashoffset={-acc * 251.3} />;
                          acc += frac;
                          return el;
                        });
                      })()}
                    </svg>
                    <div className="flex-1 text-[11px] space-y-1 min-w-0">
                      {cats.slice(0, 4).map(c => (
                        <div key={c.k} className="flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full shrink-0" style={{ background: CATS[c.k]?.color || '#999' }} />
                          <span className="flex-1 truncate">{CATS[c.k]?.label}</span>
                          <span style={{ color: C.muted }}>{Math.round((c.v / catTotal) * 100)}%</span>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="space-y-2">
                    {cats.map(c => {
                      const cb = catBudgets[c.k] || 0;
                      const cpct = cb ? Math.min(1, c.v / cb) : c.v / catTotal;
                      const over = cb > 0 && c.v > cb;
                      return (
                        <button key={c.k} onClick={() => { setFilterCat(c.k); setTab('list'); }} className="w-full text-left">
                          <div className="flex items-center justify-between text-[11.5px] mb-1">
                            <span>{CATS[c.k]?.emoji} {CATS[c.k]?.label}</span>
                            <span className="tabular-nums" style={{ color: over ? C.danger : C.ink }}>
                              ¥{money(c.v)}{cb ? ` / ¥${money(cb)}` : ` (${Math.round((c.v / catTotal) * 100)}%)`}
                            </span>
                          </div>
                          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: C.deep }}>
                            <div className="h-full rounded-full" style={{ width: `${Math.max(2, cpct * 100)}%`, background: over ? C.danger : CATS[c.k]?.color || C.accent }} />
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </>
              )}
            </div>

            {/* 近 6 个月趋势 */}
            <div className="rounded-2xl p-3.5" style={{ background: C.card }}>
              <div className="flex justify-between text-[12px] mb-3">
                <span className="font-semibold">近 6 个月收支趋势</span>
                <span className="text-[10px]" style={{ color: C.muted }}>
                  <i className="inline-block w-2 h-2 rounded-sm mr-1" style={{ background: C.accent }} />支出
                  <i className="inline-block w-2 h-2 rounded-sm mx-1 ml-2" style={{ background: C.income }} />收入
                </span>
              </div>
              <div className="flex items-end gap-2 h-24">
                {trend6.map(x => (
                  <div key={x.m} className="flex-1 flex flex-col items-center gap-1 h-full justify-end">
                    <div className="flex items-end gap-1 w-full justify-center h-16">
                      <div className="w-2.5 rounded-t-sm" style={{ height: `${Math.max(x.out ? 4 : 2, (x.out / maxTrend) * 60)}px`, background: x.m === month ? C.accent : '#dca689' }} title={`支出 ¥${money(x.out)}`} />
                      <div className="w-2.5 rounded-t-sm" style={{ height: `${Math.max(x.inn ? 4 : 2, (x.inn / maxTrend) * 60)}px`, background: x.m === month ? C.income : '#9ac9b3' }} title={`收入 ¥${money(x.inn)}`} />
                    </div>
                    <span className="text-[9.5px]" style={{ color: x.m === month ? C.ink : C.faint, fontWeight: x.m === month ? 600 : 400 }}>{x.label}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* 每日 */}
            <div className="rounded-2xl p-3.5" style={{ background: C.card }}>
              <div className="flex justify-between text-[12px] mb-2">
                <span className="font-semibold">每天花了多少</span>
                <span style={{ color: C.muted }}>日均 ¥{money((spent - (cats.find(c => c.k === 'rent')?.v || 0)) / Math.max(1, isThisMonth ? Number(today.slice(8)) : daysIn(month)))}{cats.some(c => c.k === 'rent') ? '（不含房租）' : ''}</span>
              </div>
              <div className="flex items-end gap-[2px] h-20">
                {daily.map((v, i) => (
                  <div key={i} className="flex-1 flex flex-col items-center justify-end h-full" title={`${i + 1}日 ¥${money(v)}`}>
                    <div className="w-full rounded-t-sm" style={{ height: `${Math.max(v ? 3 : 1, (v / maxDay) * 72)}px`, background: v ? (budget && v > (budget / daysIn(month)) * 1.8 ? C.warn : C.accent) : C.deep }} />
                  </div>
                ))}
              </div>
              <div className="flex justify-between text-[9px] mt-1" style={{ color: C.faint }}><span>1</span><span>{Math.ceil(daily.length / 2)}</span><span>{daily.length}</span></div>
            </div>

            {/* 最大几笔 */}
            <div className="rounded-2xl p-3.5" style={{ background: C.card }}>
              <div className="text-[12px] font-semibold mb-2">最大的几笔</div>
              {inMonth.filter(isExpense).sort((a, b) => b.amount - a.amount).slice(0, 5).map(t => (
                <button key={t.id} onClick={() => setEditing(t)} className="w-full flex items-center gap-2 text-[12px] py-1.5 text-left">
                  <span>{catInfo(t).emoji}</span>
                  <span className="flex-1 truncate">{t.note || catInfo(t).label}</span>
                  <span className="text-[10px]" style={{ color: C.faint }}>{t.dateStr.slice(5)}</span>
                  <span className="tabular-nums w-16 text-right font-medium">¥{money(t.amount)}</span>
                </button>
              ))}
              {!inMonth.some(isExpense) && <div className="text-[11.5px]" style={{ color: C.faint }}>还没有支出</div>}
            </div>

            {tagTotals.length > 0 && (
              <div className="rounded-2xl p-3.5 space-y-2" style={{ background: C.card }}>
                <div className="text-[12px] font-semibold">本月标签统计（刚需 / 冲动 / 报销）</div>
                <div className="flex flex-wrap gap-2">
                  {tagTotals.map(([tg, amt]) => (
                    <div key={tg} className="px-3 py-1.5 rounded-xl text-[11.5px]" style={{ background: tg === '冲动' ? C.accentSoft : tg === '报销' ? '#eef3fc' : C.deep }}>
                      <span>{tg}</span> <b className="tabular-nums ml-1">¥{money(amt)}</b>
                    </div>
                  ))}
                </div>
              </div>
            )}
              </>
            )}
          </div>
        )}

        {/* ── Tab 3: 资产（多账户 + 实用心愿存钱罐） ── */}
        {tab === 'assets' && (
          <div className="space-y-3">
            <div className="rounded-3xl p-4" style={{ background: 'linear-gradient(135deg,#2a2621,#45392e)', color: '#faf3e7' }}>
              <div className="text-[11px] opacity-70">净资产（按初始余额 + 已关联账户的流水计算）</div>
              <div className="text-[30px] font-bold tracking-tight mt-0.5 tabular-nums">¥{money(accSummary.net)}</div>
              <div className="flex gap-5 mt-2 text-[11.5px] opacity-80">
                <span>总资产 ¥{money(accSummary.assets)}</span>
                <span>信用待还 ¥{money(accSummary.debt)}</span>
              </div>
            </div>

            {/* 账户列表 */}
            <div className="rounded-2xl p-3.5 space-y-2" style={{ background: C.card }}>
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold">我的账户</span>
                <div className="flex gap-2">
                  {accounts.length >= 2 && (
                    <button onClick={() => setTransferOpen(true)} className="text-[11px] px-2 py-0.5 rounded-full" style={{ background: C.deep, color: C.ink }}>⇄ 转账/还款</button>
                  )}
                  <button onClick={() => setEditingAcc('new')} className="text-[11px]" style={{ color: C.accent }}>＋ 新增账户</button>
                </div>
              </div>
              {accounts.map(a => {
                const bal = accSummary.balances[a.id] ?? 0;
                return (
                  <div key={a.id} className="flex items-center gap-3 py-2 border-t" style={{ borderColor: C.line }}>
                    <span className="text-[18px]">{a.emoji}</span>
                    <button onClick={() => { setFilterAcc(a.id); setTab('list'); }} className="flex-1 min-w-0 text-left">
                      <div className="text-[13px] font-medium">{a.name} {a.credit && <span className="text-[9.5px] px-1.5 py-0.5 rounded-full" style={{ background: C.deep, color: C.muted }}>信用</span>}</div>
                      <div className="text-[10px]" style={{ color: C.faint }}>点此查看该账户明细</div>
                    </button>
                    <button onClick={() => setEditingAcc(a)} className="text-right">
                      <div className="text-[14px] font-semibold tabular-nums" style={{ color: bal < 0 ? C.danger : C.ink }}>¥{money(bal)}</div>
                      <div className="text-[9.5px]" style={{ color: C.accent }}>改初始</div>
                    </button>
                  </div>
                );
              })}
            </div>

            {/* 账户间转账记录 */}
            {transfers.length > 0 && (
              <div className="rounded-2xl p-3.5 space-y-1.5" style={{ background: C.card }}>
                <div className="text-[12px] font-semibold">最近转账 / 还款（不计收支）</div>
                {transfers.slice(0, 8).map(tr => (
                  <div key={tr.id} className="flex items-center gap-2 text-[11.5px] py-1 border-t" style={{ borderColor: C.line }}>
                    <span className="flex-1 truncate">
                      {accMap.get(tr.fromAccountId)?.name || '账户'} → {accMap.get(tr.toAccountId)?.name || '账户'}
                      {tr.note ? ` · ${tr.note}` : ''}
                    </span>
                    <span className="text-[10px]" style={{ color: C.faint }}>{tr.dateStr.slice(5)}</span>
                    <span className="tabular-nums font-medium">¥{money(tr.amount)}</span>
                    <button onClick={() => {
                      const next = transfers.filter(x => x.id !== tr.id);
                      setTransfers(next); saveTransfers(next);
                    }} className="opacity-45 px-1">×</button>
                  </div>
                ))}
              </div>
            )}

            {/* 心愿存钱罐（实用版，没有咖啡屋废话） */}
            <div className="rounded-2xl p-3.5 space-y-2.5" style={{ background: C.card }}>
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold">心愿存钱罐</span>
                <button onClick={() => setEditingGoal('new')} className="text-[11px]" style={{ color: C.accent }}>＋ 新目标</button>
              </div>
              {!goals.length && (
                <div className="text-[11.5px] py-4 text-center" style={{ color: C.faint }}>
                  想攒一笔旅行费、新手机或应急金？建个心愿目标随时存一笔～
                </div>
              )}
              {goals.map(g => {
                const gpct = g.target > 0 ? Math.min(1, g.saved / g.target) : 0;
                const done = g.target > 0 && g.saved >= g.target;
                return (
                  <div key={g.id} className="rounded-2xl p-3 border" style={{ borderColor: C.line, background: done ? C.incomeSoft : '#fcfbf8' }}>
                    <div className="flex items-center justify-between">
                      <button onClick={() => setEditingGoal(g)} className="text-left flex items-center gap-2 min-w-0">
                        <span className="text-[18px]">{g.emoji}</span>
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold truncate">{g.name}{done ? ' · 已达成' : ''}</div>
                          <div className="text-[10.5px] tabular-nums" style={{ color: C.muted }}>
                            已存 ¥{money(g.saved)} / ¥{money(g.target)}{g.deadline ? ` · ${g.deadline}` : ''}
                          </div>
                        </div>
                      </button>
                      <span className="text-[12px] font-semibold tabular-nums" style={{ color: done ? C.income : C.accent }}>{Math.round(gpct * 100)}%</span>
                    </div>
                    <div className="h-2 rounded-full overflow-hidden my-2" style={{ background: C.deep }}>
                      <div className="h-full rounded-full transition-all" style={{ width: `${gpct * 100}%`, background: done ? C.income : C.accent }} />
                    </div>
                    <div className="flex gap-1.5">
                      {[100, 500].map(amt => (
                        <button key={amt} onClick={() => {
                          const next = goals.map(x => x.id === g.id ? { ...x, saved: roundMoney(x.saved + amt) } : x);
                          setGoals(next); saveGoals(next);
                          addToast?.(`往「${g.name}」存了 ¥${amt}`, 'success');
                        }} className="px-2.5 py-1 rounded-full text-[10.5px]" style={{ background: C.deep, color: C.ink }}>+¥{amt}</button>
                      ))}
                      <button onClick={() => setEditingGoal(g)} className="ml-auto px-2.5 py-1 rounded-full text-[10.5px]" style={{ color: C.accent }}>存取 / 编辑</button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* ── Tab 4: 管理（预算 / 固定月付 / 快记模板 / 导入导出） ── */}
        {tab === 'manage' && (
          <div className="space-y-3">
            {/* 月总预算 & 分类预算 */}
            <div className="rounded-2xl p-3.5 space-y-2.5" style={{ background: C.card }}>
              <div className="text-[12.5px] font-semibold">月预算设置</div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-[12px]" style={{ color: C.muted }}>每月总预算</span>
                <div className="flex items-center gap-1 rounded-xl px-2.5 py-1.5" style={{ background: C.deep }}>
                  <span className="text-[12px]" style={{ color: C.muted }}>¥</span>
                  <input inputMode="decimal" value={budget || ''} onChange={e => updateTotalBudget(Number(e.target.value.replace(/[^\d.]/g, '')) || 0)}
                    placeholder="不限" className="w-24 bg-transparent outline-none text-[13px] text-right tabular-nums" />
                </div>
              </div>
              <div className="pt-1 border-t grid grid-cols-2 gap-2" style={{ borderColor: C.line }}>
                {Object.entries(CATS).map(([k, v]) => (
                  <div key={k} className="flex items-center justify-between gap-1 rounded-xl px-2 py-1.5" style={{ background: '#faf8f4' }}>
                    <span className="text-[11px] truncate">{v.emoji} {v.label}</span>
                    <input inputMode="decimal" value={catBudgets[k] || ''} placeholder="不限"
                      onChange={e => {
                        const n = Math.max(0, Number(e.target.value.replace(/[^\d.]/g, '')) || 0);
                        const next = { ...catBudgets };
                        if (n) next[k] = n; else delete next[k];
                        setCatBudgets(next); saveCatBudgets(next);
                      }}
                      className="w-14 bg-transparent outline-none text-[11px] text-right tabular-nums" />
                  </div>
                ))}
              </div>
            </div>

            {/* 固定月付账单 */}
            <div className="rounded-2xl p-3.5 space-y-2" style={{ background: C.card }}>
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold">固定月付（房租/订阅/话费）</span>
                <button onClick={() => setEditingBill('new')} className="text-[11px]" style={{ color: C.accent }}>＋ 新增</button>
              </div>
              {!recurring.length && <div className="text-[11.5px]" style={{ color: C.faint }}>添加每月固定的房租、话费、iCloud 等，月初一键入账。</div>}
              {recurring.map(b => (
                <div key={b.id} className="flex items-center gap-2 py-1.5 border-t" style={{ borderColor: C.line }}>
                  <span className="text-[15px]">{(b.type === 'income' ? INCOME_CATS : CATS)[b.category]?.emoji || '📌'}</span>
                  <button onClick={() => setEditingBill(b)} className="flex-1 min-w-0 text-left">
                    <div className="text-[12.5px] truncate">{b.name}</div>
                    <div className="text-[10px]" style={{ color: C.faint }}>每月 {b.dayOfMonth} 日 · ¥{money(b.amount)}{b.lastPostedMonth === month ? ' · 本月已记' : ''}</div>
                  </button>
                  <button onClick={() => postBill(b)} disabled={b.lastPostedMonth === month}
                    className="px-2.5 py-1 rounded-full text-[10.5px] disabled:opacity-35"
                    style={{ background: C.deep, color: C.accent }}>
                    {b.lastPostedMonth === month ? '已记' : '入账'}
                  </button>
                </div>
              ))}
            </div>

            {/* 常用快记 */}
            <div className="rounded-2xl p-3.5 space-y-2" style={{ background: C.card }}>
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-semibold">常用快记模板</span>
                <div className="flex gap-2">
                  {templates.length === 0 && (
                    <button onClick={() => {
                      const next = resetDefaultTemplates();
                      setTemplates(next);
                      addToast?.('已恢复默认快记模板', 'info');
                    }} className="text-[10.5px]" style={{ color: C.muted }}>恢复默认</button>
                  )}
                  <button onClick={() => setAddingTpl(true)} className="text-[11px]" style={{ color: C.accent }}>＋ 新增</button>
                </div>
              </div>
              {templates.length === 0 ? (
                <div className="text-[11.5px] py-2" style={{ color: C.faint }}>已清空，不会再自动恢复。想加的时候点右上「＋ 新增」就行。</div>
              ) : (
                <div className="flex flex-wrap gap-1.5">
                  {templates.map(tpl => (
                    <div key={tpl.id} className="flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px]" style={{ background: C.deep }}>
                      <span>{CATS[tpl.category]?.emoji || INCOME_CATS[tpl.category]?.emoji || '📌'} {tpl.label} ¥{tpl.amount}</span>
                      <button onClick={() => {
                        const next = templates.filter(x => x.id !== tpl.id);
                        setTemplates(next); saveTemplates(next);
                      }} className="opacity-45 ml-0.5">×</button>
                    </div>
                  ))}
                </div>
              )}
              <div className="text-[10.5px]" style={{ color: C.faint }}>点「记一笔」顶部就能一键套用，也可以删光保持清爽。</div>
            </div>

            {/* 导入导出 */}
            <div className="rounded-2xl p-3.5 space-y-2" style={{ background: C.card }}>
              <div className="text-[12.5px] font-semibold">数据导入 / 导出（零 token）</div>
              <div className="grid grid-cols-2 gap-2">
                <button onClick={() => csvInputRef.current?.click()} className="py-2 rounded-xl text-[12px] font-medium" style={{ background: C.accentSoft, color: C.accent }}>导入微信/支付宝 CSV</button>
                <button onClick={() => void exportCsv(false)} className="py-2 rounded-xl text-[12px]" style={{ background: C.deep }}>导出本月 CSV</button>
                <button onClick={() => void exportCsv(true)} className="col-span-2 py-2 rounded-xl text-[12px]" style={{ background: C.deep }}>导出全部历史账本 CSV</button>
              </div>
              <div className="text-[10.5px]" style={{ color: C.faint }}>自动去重、跳过已关闭/退款/不计收支订单，支持 UTF-8 与 GBK 编码。</div>
            </div>
          </div>
        )}
      </div>

      {/* 底部双按钮：一句话识账 + 记一笔 */}
      <div className="absolute left-0 right-0 bottom-0 px-4 pt-2 flex gap-2" style={{ paddingBottom: 'calc(var(--safe-bottom, 0px) + 0.9rem)', background: `linear-gradient(to top, ${C.bg} 72%, transparent)` }}>
        <button onClick={() => setSmartOpen(true)} className="shrink-0 px-4 py-3 rounded-2xl text-[13.5px] font-semibold shadow-sm active:scale-[0.98] transition-transform"
          style={{ background: C.accentSoft, color: C.accent, border: '1px solid #eccfbb' }}>
          ✦ 文本识账
        </button>
        <button onClick={() => { setAddingDate(''); setAdding(true); }} className="flex-1 py-3 rounded-2xl text-white text-[14px] font-semibold shadow-lg active:scale-[0.98] transition-transform" style={{ background: C.ink }}>
          ＋ 记一笔
        </button>
      </div>

      {/* 弹窗们 */}
      {(adding || editing) && (
        <TxSheet
          tx={editing}
          defaultDate={addingDate || today}
          lastTx={txs[0]}
          lastExtra={txs[0] ? extras[txs[0].id] : undefined}
          extra={editing ? extras[editing.id] : undefined}
          accounts={accounts}
          templates={templates}
          onSaveTemplate={tpl => {
            const next = [tpl, ...templates].slice(0, 12);
            setTemplates(next); saveTemplates(next);
            addToast?.(`已存为快记「${tpl.label}」`, 'success');
          }}
          onClose={() => { setAdding(false); setAddingDate(''); setEditing(null); }}
          onSave={async (tx, ex) => { await save(tx, ex); setAdding(false); setAddingDate(''); setEditing(null); }}
          onDelete={editing ? async () => { await remove(editing.id); setEditing(null); addToast?.('已删除', 'info'); } : undefined}
        />
      )}

      {smartOpen && (
        <SmartParseSheet
          today={today}
          accounts={accounts}
          him={him}
          apiConfig={apiConfig}
          onClose={() => setSmartOpen(false)}
          onCommit={async (entries) => {
            let n = 0;
            for (const e of entries) {
              const tx: BankTransaction = {
                id: `tx-nl-${Date.now()}-${n}-${Math.floor(Math.random() * 1e3)}`,
                type: e.type,
                amount: roundMoney(e.amount),
                category: e.category,
                note: e.note,
                timestamp: e.dateStr === today ? Date.now() + n : new Date(`${e.dateStr}T12:00:00`).getTime() + n,
                dateStr: e.dateStr,
              };
              await save(tx, { accountId: e.accountId, tag: e.tag });
              n++;
            }
            setSmartOpen(false);
            addToast?.(`已自动识别并入账 ${n} 笔`, 'success');
          }}
        />
      )}

      {transferOpen && (
        <TransferSheet
          accounts={accounts}
          today={today}
          onClose={() => setTransferOpen(false)}
          onSave={tr => {
            const next = [tr, ...transfers];
            setTransfers(next); saveTransfers(next); setTransferOpen(false);
            addToast?.('转账已记录（不计收支）', 'success');
          }}
        />
      )}

      {addingTpl && (
        <TemplateSheet
          accounts={accounts}
          onClose={() => setAddingTpl(false)}
          onSave={tpl => {
            const next = [tpl, ...templates].slice(0, 16);
            setTemplates(next); saveTemplates(next); setAddingTpl(false);
            addToast?.(`已添加快记「${tpl.label}」`, 'success');
          }}
        />
      )}

      {editingAcc && (
        <AccountSheet
          acc={editingAcc === 'new' ? null : editingAcc}
          onClose={() => setEditingAcc(null)}
          onSave={a => {
            const next = editingAcc === 'new' ? [...accounts, a] : accounts.map(x => x.id === a.id ? a : x);
            setAccounts(next); saveAccounts(next); setEditingAcc(null);
          }}
          onDelete={editingAcc !== 'new' && accounts.length > 1 ? () => {
            const next = accounts.filter(x => x.id !== editingAcc.id);
            setAccounts(next); saveAccounts(next); setEditingAcc(null);
          } : undefined}
        />
      )}

      {editingGoal && (
        <GoalSheet
          goal={editingGoal === 'new' ? null : editingGoal}
          onClose={() => setEditingGoal(null)}
          onSave={g => {
            const next = editingGoal === 'new' ? [g, ...goals] : goals.map(x => x.id === g.id ? g : x);
            setGoals(next); saveGoals(next); setEditingGoal(null);
          }}
          onDelete={editingGoal !== 'new' ? () => {
            const next = goals.filter(x => x.id !== editingGoal.id);
            setGoals(next); saveGoals(next); setEditingGoal(null);
          } : undefined}
        />
      )}

      {editingBill && (
        <BillSheet
          bill={editingBill === 'new' ? null : editingBill}
          accounts={accounts}
          onClose={() => setEditingBill(null)}
          onSave={b => {
            const next = editingBill === 'new' ? [...recurring, b] : recurring.map(x => x.id === b.id ? b : x);
            setRecurring(next); saveRecurring(next); setEditingBill(null);
          }}
          onDelete={editingBill !== 'new' ? () => {
            const next = recurring.filter(x => x.id !== editingBill.id);
            setRecurring(next); saveRecurring(next); setEditingBill(null);
          } : undefined}
        />
      )}
    </div>
  );
};

/* ───────── 记一笔 / 改一笔弹窗（支持 12.5+8 算式 + 账户 + 标签 + 快记） ───────── */
const TxSheet: React.FC<{
  tx: BankTransaction | null;
  defaultDate?: string;
  lastTx?: BankTransaction;
  lastExtra?: TxExtra;
  extra?: TxExtra;
  accounts: LedgerAccount[];
  templates: QuickTemplate[];
  onSaveTemplate: (tpl: QuickTemplate) => void;
  onClose: () => void;
  onSave: (tx: BankTransaction, ex: TxExtra) => void;
  onDelete?: () => void;
}> = ({ tx, defaultDate, lastTx, lastExtra, extra, accounts, templates, onSaveTemplate, onClose, onSave, onDelete }) => {
  const [income, setIncome] = useState(tx ? !isExpense(tx) : false);
  const [expr, setExpr] = useState(tx ? String(tx.amount) : '');
  const [note, setNote] = useState(tx?.note || '');
  const [cat, setCat] = useState<string | null>(tx ? catOf(tx) : null);
  const [accountId, setAccountId] = useState(extra?.accountId || accounts[0]?.id || '');
  const [tag, setTag] = useState(extra?.tag || '');
  const [date, setDate] = useState(tx?.dateStr || defaultDate || getLocalDateKey());
  const [confirmDel, setConfirmDel] = useState(false);

  const table: Record<string, { emoji: string; label: string }> = income ? INCOME_CATS : CATS;
  const autoCat = guessCat(note, income);
  const effCat = cat && table[cat] ? cat : autoCat;
  const amt = evalLedgerExpr(expr) ?? parseLedgerAmount(expr);
  const hasCalc = /[+-]/.test(expr);

  const applyTpl = (tpl: QuickTemplate) => {
    setIncome(tpl.type === 'income');
    setExpr(String(tpl.amount));
    setCat(tpl.category);
    setNote(tpl.note);
    if (tpl.accountId) setAccountId(tpl.accountId);
  };

  const submit = () => {
    if (!amt) return;
    const now = Date.now();
    const ts = tx
      ? (tx.dateStr === date ? tx.timestamp : new Date(`${date}T12:00:00`).getTime())
      : (date === getLocalDateKey() ? now : new Date(`${date}T12:00:00`).getTime());
    onSave(
      { id: tx?.id || `tx-${now}-${Math.floor(Math.random() * 1e4)}`, type: income ? 'income' : 'expense', amount: amt, category: effCat, note: note.trim(), timestamp: ts, dateStr: date },
      { accountId: accountId || undefined, tag: tag || undefined },
    );
  };

  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: 'rgba(0,0,0,0.3)' }} onClick={onClose}>
      <div className="w-full rounded-t-3xl p-5 space-y-3 max-h-[90%] overflow-y-auto no-scrollbar" style={{ background: C.card, paddingBottom: 'calc(var(--safe-bottom, 0px) + 1.2rem)' }} onClick={e => e.stopPropagation()}>
        {!tx && templates.length > 0 && (
          <div className="flex gap-1.5 overflow-x-auto no-scrollbar">
            {templates.map(tpl => (
              <button key={tpl.id} onClick={() => applyTpl(tpl)} className="shrink-0 px-2.5 py-1 rounded-full text-[11px]" style={{ background: C.deep }}>
                {CATS[tpl.category]?.emoji || '📌'} {tpl.label} ¥{tpl.amount}
              </button>
            ))}
          </div>
        )}
        <div className="flex items-center justify-between">
          <div className="flex gap-1 p-1 rounded-full text-[12.5px] w-36" style={{ background: C.deep }}>
            {[false, true].map(v => (
              <button key={String(v)} onClick={() => { setIncome(v); setCat(null); }} className="flex-1 py-1 rounded-full"
                style={{ background: income === v ? C.card : 'transparent', color: income === v ? (v ? C.income : C.ink) : C.muted, fontWeight: income === v ? 600 : 400 }}>
                {v ? '收入' : '支出'}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            {!tx && lastTx && (
              <button onClick={() => {
                setIncome(!isExpense(lastTx));
                setExpr(String(lastTx.amount));
                setNote(lastTx.note || '');
                setCat(catOf(lastTx));
                if (lastExtra?.accountId) setAccountId(lastExtra.accountId);
                if (lastExtra?.tag) setTag(lastExtra.tag);
              }} className="text-[11px]" style={{ color: C.muted }}>复制上一笔</button>
            )}
            {!tx && amt && note.trim() && (
              <button onClick={() => onSaveTemplate({ id: uid('tpl'), label: note.trim().slice(0, 6), amount: amt, type: income ? 'income' : 'expense', category: effCat, accountId, note: note.trim() })}
                className="text-[11px]" style={{ color: C.accent }}>存为快记</button>
            )}
          </div>
        </div>

        <div className="flex items-baseline gap-1 border-b pb-1" style={{ borderColor: C.line }}>
          <span className="text-[20px]" style={{ color: C.muted }}>¥</span>
          <input autoFocus value={expr} onChange={e => setExpr(e.target.value.replace(/[^\d.+-]/g, ''))}
            placeholder="0（支持 12.5+8）" className="flex-1 min-w-0 text-[28px] font-bold outline-none bg-transparent tabular-nums"
            style={{ color: income ? C.income : C.ink }} />
          {hasCalc && amt !== null && <span className="text-[13px] tabular-nums shrink-0" style={{ color: C.muted }}>= {money(amt)}</span>}
        </div>

        <input value={note} onChange={e => setNote(e.target.value)} placeholder="买了什么 / 哪来的（自动猜分类）"
          className="w-full px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep }} />

        {/* 分类 */}
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(table).map(([k, v]) => (
            <button key={k} onClick={() => setCat(k)} className="px-2.5 py-1 rounded-full text-[11.5px]"
              style={{ background: effCat === k ? C.ink : C.deep, color: effCat === k ? '#fff' : C.ink }}>
              {v.emoji} {v.label}
            </button>
          ))}
        </div>

        {/* 账户 */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <span className="text-[10.5px] shrink-0" style={{ color: C.muted }}>账户</span>
          {accounts.map(a => (
            <button key={a.id} onClick={() => setAccountId(accountId === a.id ? '' : a.id)}
              className="shrink-0 px-2.5 py-1 rounded-full text-[11px]"
              style={{ background: accountId === a.id ? C.accentSoft : '#f7f5f0', color: accountId === a.id ? C.accent : C.muted, border: `1px solid ${accountId === a.id ? C.accent : 'transparent'}` }}>
              {a.emoji} {a.name}
            </button>
          ))}
        </div>

        {/* 标签 */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          <span className="text-[10.5px] shrink-0" style={{ color: C.muted }}>标签</span>
          {LEDGER_TAGS.map(tg => (
            <button key={tg} onClick={() => setTag(tag === tg ? '' : tg)}
              className="shrink-0 px-2.5 py-1 rounded-full text-[11px]"
              style={{ background: tag === tg ? C.ink : '#f7f5f0', color: tag === tg ? '#fff' : C.muted }}>
              {tg}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2 pt-1">
          <input type="date" value={date} onChange={e => setDate(e.target.value || getLocalDateKey())} className="px-2 py-1.5 rounded-lg text-[12px]" style={{ background: C.deep }} />
          <span className="flex-1" />
          {onDelete && (
            <button onClick={() => { if (confirmDel) onDelete(); else setConfirmDel(true); }}
              className="text-[12px] px-3 py-2 rounded-xl" style={{ color: confirmDel ? '#fff' : C.danger, background: confirmDel ? C.danger : 'transparent' }}>
              {confirmDel ? '确认删除' : '删除'}
            </button>
          )}
          <button onClick={submit} disabled={!amt} className="px-6 py-2 rounded-xl text-white text-[13.5px] font-semibold disabled:opacity-30" style={{ background: income ? C.income : C.ink }}>
            {tx ? '保存' : '记下'}
          </button>
        </div>
      </div>
    </div>
  );
};

/* ───────── 账户编辑弹窗 ───────── */
const AccountSheet: React.FC<{ acc: LedgerAccount | null; onClose: () => void; onSave: (a: LedgerAccount) => void; onDelete?: () => void }> = ({ acc, onClose, onSave, onDelete }) => {
  const [name, setName] = useState(acc?.name || '');
  const [emoji, setEmoji] = useState(acc?.emoji || '💳');
  const [initBalance, setInitBalance] = useState(acc ? String(acc.initBalance) : '0');
  const [credit, setCredit] = useState(!!acc?.credit);
  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: 'rgba(0,0,0,0.3)' }} onClick={onClose}>
      <div className="w-full rounded-t-3xl p-5 space-y-3" style={{ background: C.card, paddingBottom: 'calc(var(--safe-bottom, 0px) + 1.2rem)' }} onClick={e => e.stopPropagation()}>
        <div className="text-[14px] font-semibold">{acc ? '编辑账户' : '新增账户'}</div>
        <div className="flex gap-2">
          <input value={emoji} onChange={e => setEmoji(e.target.value.slice(0, 2))} className="w-12 text-center px-2 py-2 rounded-xl text-[18px]" style={{ background: C.deep }} />
          <input value={name} onChange={e => setName(e.target.value)} placeholder="账户名（例：招商储蓄卡）" className="flex-1 px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep }} />
        </div>
        <div className="flex items-center gap-2">
          <span className="text-[12px]" style={{ color: C.muted }}>初始余额（欠款可填负数）</span>
          <input value={initBalance} onChange={e => setInitBalance(e.target.value.replace(/[^\d.-]/g, ''))} className="flex-1 px-3 py-2 rounded-xl text-[13px] text-right outline-none" style={{ background: C.deep }} />
        </div>
        <label className="flex items-center gap-2 text-[12px]">
          <input type="checkbox" checked={credit} onChange={e => setCredit(e.target.checked)} /> 信用账户（花呗/信用卡，负余额计入待还）
        </label>
        <div className="flex gap-2 pt-1">
          {onDelete && <button onClick={onDelete} className="px-3 py-2 text-[12px]" style={{ color: C.danger }}>删除</button>}
          <span className="flex-1" />
          <button disabled={!name.trim()} onClick={() => onSave({ id: acc?.id || uid('acc'), name: name.trim(), emoji: emoji || '💳', initBalance: roundMoney(Number(initBalance) || 0), credit })}
            className="px-6 py-2 rounded-xl text-white text-[13px] font-semibold disabled:opacity-30" style={{ background: C.ink }}>保存</button>
        </div>
      </div>
    </div>
  );
};

/* ───────── 心愿存钱罐编辑弹窗 ───────── */
const GoalSheet: React.FC<{ goal: SavingsGoal | null; onClose: () => void; onSave: (g: SavingsGoal) => void; onDelete?: () => void }> = ({ goal, onClose, onSave, onDelete }) => {
  const [name, setName] = useState(goal?.name || '');
  const [emoji, setEmoji] = useState(goal?.emoji || '🎯');
  const [target, setTarget] = useState(goal ? String(goal.target) : '');
  const [saved, setSaved] = useState(goal ? String(goal.saved) : '0');
  const [deadline, setDeadline] = useState(goal?.deadline || '');
  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: 'rgba(0,0,0,0.3)' }} onClick={onClose}>
      <div className="w-full rounded-t-3xl p-5 space-y-3" style={{ background: C.card, paddingBottom: 'calc(var(--safe-bottom, 0px) + 1.2rem)' }} onClick={e => e.stopPropagation()}>
        <div className="text-[14px] font-semibold">{goal ? '编辑心愿存钱罐' : '新建心愿存钱罐'}</div>
        <div className="flex gap-2">
          <input value={emoji} onChange={e => setEmoji(e.target.value.slice(0, 2))} className="w-12 text-center px-2 py-2 rounded-xl text-[18px]" style={{ background: C.deep }} />
          <input value={name} onChange={e => setName(e.target.value)} placeholder="目标名（例：去日本玩、应急金）" className="flex-1 px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep }} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px]" style={{ color: C.muted }}>目标金额
            <input inputMode="decimal" value={target} onChange={e => setTarget(e.target.value.replace(/[^\d.]/g, ''))} className="w-full mt-1 px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep, color: C.ink }} />
          </label>
          <label className="text-[11px]" style={{ color: C.muted }}>已存金额
            <input inputMode="decimal" value={saved} onChange={e => setSaved(e.target.value.replace(/[^\d.]/g, ''))} className="w-full mt-1 px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep, color: C.ink }} />
          </label>
        </div>
        <label className="block text-[11px]" style={{ color: C.muted }}>预计日期（可选）
          <input type="date" value={deadline} onChange={e => setDeadline(e.target.value)} className="w-full mt-1 px-3 py-2 rounded-xl text-[12px] outline-none" style={{ background: C.deep, color: C.ink }} />
        </label>
        <div className="flex gap-2 pt-1">
          {onDelete && <button onClick={onDelete} className="px-3 py-2 text-[12px]" style={{ color: C.danger }}>删除</button>}
          <span className="flex-1" />
          <button disabled={!name.trim() || !(Number(target) > 0)} onClick={() => onSave({ id: goal?.id || uid('goal'), name: name.trim(), emoji: emoji || '🎯', target: roundMoney(Number(target)), saved: Math.max(0, roundMoney(Number(saved) || 0)), deadline: deadline || undefined, createdAt: goal?.createdAt || Date.now() })}
            className="px-6 py-2 rounded-xl text-white text-[13px] font-semibold disabled:opacity-30" style={{ background: C.ink }}>保存</button>
        </div>
      </div>
    </div>
  );
};

/* ───────── 固定月付弹窗 ───────── */
const BillSheet: React.FC<{ bill: RecurringBill | null; accounts: LedgerAccount[]; onClose: () => void; onSave: (b: RecurringBill) => void; onDelete?: () => void }> = ({ bill, accounts, onClose, onSave, onDelete }) => {
  const [name, setName] = useState(bill?.name || '');
  const [amount, setAmount] = useState(bill ? String(bill.amount) : '');
  const [type, setType] = useState<'expense' | 'income'>(bill?.type || 'expense');
  const [category, setCategory] = useState(bill?.category || 'rent');
  const [accountId, setAccountId] = useState(bill?.accountId || accounts[0]?.id || '');
  const [dayOfMonth, setDayOfMonth] = useState(String(bill?.dayOfMonth || 1));
  const table = type === 'income' ? INCOME_CATS : CATS;
  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: 'rgba(0,0,0,0.3)' }} onClick={onClose}>
      <div className="w-full rounded-t-3xl p-5 space-y-3" style={{ background: C.card, paddingBottom: 'calc(var(--safe-bottom, 0px) + 1.2rem)' }} onClick={e => e.stopPropagation()}>
        <div className="text-[14px] font-semibold">{bill ? '编辑固定月付' : '新增固定月付'}</div>
        <div className="flex gap-1 p-1 rounded-full text-[12px] w-36" style={{ background: C.deep }}>
          {(['expense', 'income'] as const).map(v => (
            <button key={v} onClick={() => { setType(v); setCategory(v === 'income' ? 'salary' : 'rent'); }} className="flex-1 py-1 rounded-full"
              style={{ background: type === v ? C.card : 'transparent', fontWeight: type === v ? 600 : 400 }}>{v === 'income' ? '收入' : '支出'}</button>
          ))}
        </div>
        <input value={name} onChange={e => setName(e.target.value)} placeholder="名称（例：房租 / iCloud / 工资）" className="w-full px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep }} />
        <div className="grid grid-cols-2 gap-2">
          <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="金额" className="px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep }} />
          <input inputMode="numeric" value={dayOfMonth} onChange={e => setDayOfMonth(e.target.value.replace(/\D/g, '').slice(0, 2))} placeholder="每月几号 (1-28)" className="px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep }} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(table).map(([k, v]) => (
            <button key={k} onClick={() => setCategory(k)} className="px-2.5 py-1 rounded-full text-[11px]" style={{ background: category === k ? C.ink : C.deep, color: category === k ? '#fff' : C.ink }}>{v.emoji} {v.label}</button>
          ))}
        </div>
        <select value={accountId} onChange={e => setAccountId(e.target.value)} className="w-full px-3 py-2 rounded-xl text-[12px] outline-none" style={{ background: C.deep }}>
          <option value="">不绑定账户</option>
          {accounts.map(a => <option key={a.id} value={a.id}>{a.emoji} {a.name}</option>)}
        </select>
        <div className="flex gap-2 pt-1">
          {onDelete && <button onClick={onDelete} className="px-3 py-2 text-[12px]" style={{ color: C.danger }}>删除</button>}
          <span className="flex-1" />
          <button disabled={!name.trim() || !(Number(amount) > 0)} onClick={() => onSave({ id: bill?.id || uid('rec'), name: name.trim(), amount: roundMoney(Number(amount)), type, category, accountId: accountId || undefined, dayOfMonth: Math.min(28, Math.max(1, Number(dayOfMonth) || 1)), lastPostedMonth: bill?.lastPostedMonth })}
            className="px-6 py-2 rounded-xl text-white text-[13px] font-semibold disabled:opacity-30" style={{ background: C.ink }}>保存</button>
        </div>
      </div>
    </div>
  );
};

/* ───────── 一段话智能识账弹窗（零 token 本地拆解 + 可选 AI 拆解） ───────── */
const SmartParseSheet: React.FC<{
  today: string;
  accounts: LedgerAccount[];
  him?: CharacterProfile;
  apiConfig: any;
  onClose: () => void;
  onCommit: (entries: ParsedNaturalEntry[]) => Promise<void>;
}> = ({ today, accounts, him, apiConfig, onClose, onCommit }) => {
  const [raw, setRaw] = useState('');
  const [items, setItems] = useState<ParsedNaturalEntry[]>([]);
  const [unmatched, setUnmatched] = useState<string[]>([]);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiErr, setAiErr] = useState('');

  const runLocal = (text: string) => {
    setRaw(text);
    setAiErr('');
    if (!text.trim()) { setItems([]); setUnmatched([]); return; }
    const res = parseNaturalLedgerText(text, today, accounts, guessCat);
    setItems(res.entries);
    setUnmatched(res.unmatched);
  };

  const runAi = async () => {
    if (!raw.trim() || !him || aiBusy) return;
    setAiBusy(true); setAiErr('');
    try {
      const catList = Object.entries(CATS).map(([k, v]) => `${k}(${v.label})`).join('、');
      const inCatList = Object.entries(INCOME_CATS).map(([k, v]) => `${k}(${v.label})`).join('、');
      const accList = accounts.map(a => `${a.id}(${a.name})`).join('、');
      const { text } = await callAsChar(
        him, apiConfig,
        `你是记账拆分助手，只输出 JSON 数组，不要任何解释和 markdown。
每项格式：{"type":"expense或income","amount":数字,"note":"简短备注","category":"分类key","dateStr":"YYYY-MM-DD","accountId":"账户id或空","tag":"刚需/开心/报销/冲动/固定或空"}。
支出分类：${catList}
收入分类：${inCatList}
账户：${accList}
今天日期：${today}。`,
        `把下面这段话拆成记账明细：\n${raw.trim()}`,
        '账本·AI识账',
        1200,
      );
      const m = text.replace(/```(?:json)?/gi, '').match(/\[[\s\S]*\]/);
      if (!m) throw new Error('没识别出 JSON 数组');
      const arr = JSON.parse(m[0]);
      if (!Array.isArray(arr) || !arr.length) throw new Error('没有拆分出有效条目');
      const parsed: ParsedNaturalEntry[] = arr
        .map((x: any, i: number) => ({
          key: `ai_${i}_${Date.now().toString(36)}`,
          include: true,
          type: x?.type === 'income' ? 'income' : 'expense',
          amount: roundMoney(Math.abs(Number(x?.amount))),
          note: String(x?.note || '记账').slice(0, 60),
          category: String(x?.category || (x?.type === 'income' ? 'other_in' : 'other')),
          dateStr: /^\d{4}-\d{2}-\d{2}$/.test(String(x?.dateStr || '')) ? String(x.dateStr) : today,
          accountId: accounts.some(a => a.id === x?.accountId) ? String(x.accountId) : undefined,
          tag: LEDGER_TAGS.includes(x?.tag) ? String(x.tag) : undefined,
        }))
        .filter(e => Number.isFinite(e.amount) && e.amount > 0);
      if (!parsed.length) throw new Error('金额无效');
      setItems(parsed);
      setUnmatched([]);
    } catch (e: any) {
      setAiErr(`AI 拆分失败：${e?.message || e}`);
    } finally {
      setAiBusy(false);
    }
  };

  const selected = items.filter(x => x.include && x.amount > 0);
  const accMap = useMemo(() => new Map(accounts.map(a => [a.id, a])), [accounts]);

  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: 'rgba(0,0,0,0.32)' }} onClick={onClose}>
      <div className="w-full rounded-t-3xl p-5 space-y-3 max-h-[88%] flex flex-col" style={{ background: C.card, paddingBottom: 'calc(var(--safe-bottom, 0px) + 1.2rem)' }} onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between">
          <div className="text-[14.5px] font-semibold">✦ 一段话智能识账</div>
          <button onClick={onClose} className="text-[12px]" style={{ color: C.muted }}>关闭</button>
        </div>
        <textarea
          autoFocus
          rows={3}
          value={raw}
          onChange={e => runLocal(e.target.value)}
          placeholder={'直接粘一段话或多行（零 token 自动拆）\n例：今天早饭12，午饭外卖28.5支付宝，昨天吃火锅168 冲动，发工资6000银行卡'}
          className="w-full px-3 py-2.5 rounded-2xl text-[12.5px] leading-relaxed outline-none resize-none"
          style={{ background: C.deep }}
        />
        <div className="flex items-center justify-between text-[11px]">
          <span style={{ color: C.muted }}>本地已识别 <b>{selected.length}</b> 笔{unmatched.length ? `（跳过 ${unmatched.length} 段）` : ''}</span>
          {him && raw.trim() && (
            <button onClick={() => void runAi()} disabled={aiBusy} className="px-2.5 py-1 rounded-full disabled:opacity-50" style={{ background: C.accentSoft, color: C.accent }}>
              {aiBusy ? 'AI 拆分中…' : '格式太乱？让 AI 帮我拆'}
            </button>
          )}
        </div>
        {aiErr && <div className="text-[11px]" style={{ color: C.danger }}>{aiErr}</div>}

        <div className="flex-1 overflow-y-auto space-y-1.5 min-h-[40px] max-h-[38vh] no-scrollbar">
          {items.map((it, idx) => {
            const ci = (it.type === 'income' ? INCOME_CATS : CATS)[it.category] || { emoji: '📦', label: '其他' };
            return (
              <div key={it.key} className="flex items-center gap-2 p-2.5 rounded-xl border" style={{ borderColor: C.line, opacity: it.include ? 1 : 0.45 }}>
                <input type="checkbox" checked={it.include} onChange={e => setItems(prev => prev.map((x, i) => i === idx ? { ...x, include: e.target.checked } : x))} />
                <span className="text-[15px]">{ci.emoji}</span>
                <div className="flex-1 min-w-0">
                  <input value={it.note} onChange={e => setItems(prev => prev.map((x, i) => i === idx ? { ...x, note: e.target.value } : x))}
                    className="w-full text-[12.5px] bg-transparent outline-none truncate" />
                  <div className="text-[10px] flex gap-1.5" style={{ color: C.faint }}>
                    <span>{it.dateStr.slice(5)}</span>
                    <span>{ci.label}</span>
                    {it.accountId && <span>· {accMap.get(it.accountId)?.name}</span>}
                    {it.tag && <span>· #{it.tag}</span>}
                  </div>
                </div>
                <button onClick={() => setItems(prev => prev.map((x, i) => i === idx ? { ...x, type: x.type === 'income' ? 'expense' : 'income' } : x))}
                  className="text-[10.5px] px-1.5 py-0.5 rounded" style={{ background: it.type === 'income' ? C.incomeSoft : C.deep, color: it.type === 'income' ? C.income : C.ink }}>
                  {it.type === 'income' ? '+' : '-'}
                </button>
                <input inputMode="decimal" value={it.amount} onChange={e => setItems(prev => prev.map((x, i) => i === idx ? { ...x, amount: Number(e.target.value.replace(/[^\d.]/g, '')) || 0 } : x))}
                  className="w-16 text-right text-[13px] font-semibold tabular-nums bg-transparent outline-none" />
              </div>
            );
          })}
          {!items.length && (
            <div className="text-center text-[11.5px] py-5" style={{ color: C.faint }}>支持「今天/昨天/前天/12月28日」、微信/支付宝/花呗/银行卡、标签词（刚需/冲动/报销）自动识别</div>
          )}
        </div>

        <button disabled={!selected.length} onClick={() => void onCommit(selected)}
          className="w-full py-3 rounded-2xl text-white text-[13.5px] font-semibold disabled:opacity-30"
          style={{ background: C.ink }}>
          一键入账（{selected.length} 笔）
        </button>
      </div>
    </div>
  );
};

/* ───────── 账户间转账 / 还款弹窗（不计收支） ───────── */
const TransferSheet: React.FC<{
  accounts: LedgerAccount[];
  today: string;
  onClose: () => void;
  onSave: (tr: LedgerTransfer) => void;
}> = ({ accounts, today, onClose, onSave }) => {
  const [fromId, setFromId] = useState(accounts[0]?.id || '');
  const [toId, setToId] = useState(accounts[1]?.id || accounts[0]?.id || '');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [date, setDate] = useState(today);
  const amt = roundMoney(Number(amount) || 0);
  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: 'rgba(0,0,0,0.3)' }} onClick={onClose}>
      <div className="w-full rounded-t-3xl p-5 space-y-3" style={{ background: C.card, paddingBottom: 'calc(var(--safe-bottom, 0px) + 1.2rem)' }} onClick={e => e.stopPropagation()}>
        <div className="text-[14px] font-semibold">账户间转账 / 还花呗（不计收支）</div>
        <div className="grid grid-cols-2 gap-2">
          <label className="text-[11px]" style={{ color: C.muted }}>从哪个账户转出
            <select value={fromId} onChange={e => setFromId(e.target.value)} className="w-full mt-1 px-2.5 py-2 rounded-xl text-[12px]" style={{ background: C.deep, color: C.ink }}>
              {accounts.map(a => <option key={a.id} value={a.id}>{a.emoji} {a.name}</option>)}
            </select>
          </label>
          <label className="text-[11px]" style={{ color: C.muted }}>转入哪个账户
            <select value={toId} onChange={e => setToId(e.target.value)} className="w-full mt-1 px-2.5 py-2 rounded-xl text-[12px]" style={{ background: C.deep, color: C.ink }}>
              {accounts.map(a => <option key={a.id} value={a.id}>{a.emoji} {a.name}</option>)}
            </select>
          </label>
        </div>
        <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="金额" className="w-full px-3 py-2.5 rounded-xl text-[15px] font-semibold outline-none" style={{ background: C.deep }} />
        <div className="flex gap-2">
          <input value={note} onChange={e => setNote(e.target.value)} placeholder="备注（例：还花呗 / 提现）" className="flex-1 px-3 py-2 rounded-xl text-[12px] outline-none" style={{ background: C.deep }} />
          <input type="date" value={date} onChange={e => setDate(e.target.value || today)} className="px-2 py-2 rounded-xl text-[12px]" style={{ background: C.deep }} />
        </div>
        <button disabled={!amt || fromId === toId} onClick={() => onSave({ id: uid('tr'), fromAccountId: fromId, toAccountId: toId, amount: amt, note: note.trim() || undefined, dateStr: date, timestamp: Date.now() })}
          className="w-full py-2.5 rounded-xl text-white text-[13.5px] font-semibold disabled:opacity-30" style={{ background: C.ink }}>
          记录转账
        </button>
      </div>
    </div>
  );
};

/* ───────── 新增快记模板弹窗 ───────── */
const TemplateSheet: React.FC<{
  accounts: LedgerAccount[];
  onClose: () => void;
  onSave: (tpl: QuickTemplate) => void;
}> = ({ accounts, onClose, onSave }) => {
  const [label, setLabel] = useState('');
  const [amount, setAmount] = useState('');
  const [type, setType] = useState<'expense' | 'income'>('expense');
  const [category, setCategory] = useState('food');
  const [accountId, setAccountId] = useState(accounts[0]?.id || '');
  const table = type === 'income' ? INCOME_CATS : CATS;
  const amt = roundMoney(Number(amount) || 0);
  return (
    <div className="absolute inset-0 z-50 flex items-end" style={{ background: 'rgba(0,0,0,0.3)' }} onClick={onClose}>
      <div className="w-full rounded-t-3xl p-5 space-y-3" style={{ background: C.card, paddingBottom: 'calc(var(--safe-bottom, 0px) + 1.2rem)' }} onClick={e => e.stopPropagation()}>
        <div className="text-[14px] font-semibold">新增快记模板</div>
        <div className="flex gap-1 p-1 rounded-full text-[12px] w-36" style={{ background: C.deep }}>
          {(['expense', 'income'] as const).map(v => (
            <button key={v} onClick={() => { setType(v); setCategory(v === 'income' ? 'salary' : 'food'); }} className="flex-1 py-1 rounded-full"
              style={{ background: type === v ? C.card : 'transparent', fontWeight: type === v ? 600 : 400 }}>{v === 'income' ? '收入' : '支出'}</button>
          ))}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <input value={label} onChange={e => setLabel(e.target.value)} placeholder="名称（例：拿铁）" className="px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep }} />
          <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value.replace(/[^\d.]/g, ''))} placeholder="金额" className="px-3 py-2 rounded-xl text-[13px] outline-none" style={{ background: C.deep }} />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(table).map(([k, v]) => (
            <button key={k} onClick={() => setCategory(k)} className="px-2.5 py-1 rounded-full text-[11px]" style={{ background: category === k ? C.ink : C.deep, color: category === k ? '#fff' : C.ink }}>{v.emoji} {v.label}</button>
          ))}
        </div>
        <select value={accountId} onChange={e => setAccountId(e.target.value)} className="w-full px-3 py-2 rounded-xl text-[12px]" style={{ background: C.deep }}>
          <option value="">不绑定账户</option>
          {accounts.map(a => <option key={a.id} value={a.id}>{a.emoji} {a.name}</option>)}
        </select>
        <button disabled={!label.trim() || !amt} onClick={() => onSave({ id: uid('tpl'), label: label.trim().slice(0, 10), amount: amt, type, category, accountId: accountId || undefined, note: label.trim() })}
          className="w-full py-2.5 rounded-xl text-white text-[13.5px] font-semibold disabled:opacity-30" style={{ background: C.ink }}>
          保存快记
        </button>
      </div>
    </div>
  );
};

export default LedgerApp;
