/**
 * 账本增强模块（个人二改）：
 * 在不动 IndexedDB bank_transactions 原表结构（保持与诺亚聊天代记 100% 兼容）的前提下，
 * 补充：多账户、分类预算、心愿存钱目标、固定月付、快记模板、交易附加标签/账户、
 * 安全算式求值（例：12.5+8）、以及微信/支付宝/通用账单 CSV 零 token 导入。
 */
import type { BankTransaction } from '../types';
import { roundMoney } from './format';

export interface LedgerAccount {
  id: string;
  name: string;
  emoji: string;
  initBalance: number;
  credit?: boolean; // true = 信用账户（花呗/信用卡），待还计入负债
}

export interface SavingsGoal {
  id: string;
  name: string;
  emoji: string;
  target: number;
  saved: number;
  deadline?: string;
  createdAt: number;
}

export interface RecurringBill {
  id: string;
  name: string;
  amount: number;
  type: 'expense' | 'income';
  category: string;
  accountId?: string;
  dayOfMonth: number; // 1..28
  lastPostedMonth?: string; // YYYY-MM
}

export interface QuickTemplate {
  id: string;
  label: string;
  amount: number;
  type: 'expense' | 'income';
  category: string;
  accountId?: string;
  note: string;
}

export interface TxExtra {
  accountId?: string;
  tag?: string;
}

const LS_ACCOUNTS = 'sully_ledger_accounts_v1';
const LS_TX_EXTRA = 'sully_ledger_tx_extra_v1';
const LS_CAT_BUDGETS = 'sully_ledger_cat_budgets_v1';
const LS_GOALS = 'sully_ledger_goals_v1';
const LS_RECURRING = 'sully_ledger_recurring_v1';
const LS_TEMPLATES = 'sully_ledger_templates_v1';

export const LEDGER_TAGS = ['刚需', '开心', '报销', '冲动', '固定'] as const;

export const DEFAULT_ACCOUNTS: LedgerAccount[] = [
  { id: 'acc_wechat', name: '微信', emoji: '💚', initBalance: 0 },
  { id: 'acc_alipay', name: '支付宝', emoji: '💙', initBalance: 0 },
  { id: 'acc_card', name: '银行卡', emoji: '💳', initBalance: 0 },
  { id: 'acc_cash', name: '现金', emoji: '💵', initBalance: 0 },
  { id: 'acc_credit', name: '花呗/信用', emoji: '🧾', initBalance: 0, credit: true },
];

export const DEFAULT_TEMPLATES: QuickTemplate[] = [
  { id: 'tpl_breakfast', label: '早饭', amount: 12, type: 'expense', category: 'food', accountId: 'acc_wechat', note: '早饭' },
  { id: 'tpl_coffee', label: '咖啡/奶茶', amount: 18, type: 'expense', category: 'food', accountId: 'acc_wechat', note: '咖啡/奶茶' },
  { id: 'tpl_lunch', label: '午饭', amount: 25, type: 'expense', category: 'food', accountId: 'acc_alipay', note: '午饭' },
  { id: 'tpl_metro', label: '地铁公交', amount: 4, type: 'expense', category: 'transport', accountId: 'acc_wechat', note: '地铁' },
];

const readJson = <T,>(k: string, fb: T): T => {
  try {
    const raw = localStorage.getItem(k);
    if (!raw) return fb;
    const v = JSON.parse(raw);
    return v ?? fb;
  } catch { return fb; }
};
const writeJson = (k: string, v: unknown) => {
  try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ }
};

export const loadAccounts = (): LedgerAccount[] => {
  const list = readJson<LedgerAccount[]>(LS_ACCOUNTS, []);
  return Array.isArray(list) && list.length ? list : DEFAULT_ACCOUNTS;
};
export const saveAccounts = (list: LedgerAccount[]) => writeJson(LS_ACCOUNTS, list);

export const loadTxExtras = (): Record<string, TxExtra> => readJson<Record<string, TxExtra>>(LS_TX_EXTRA, {});
export const saveTxExtra = (txId: string, extra: TxExtra) => {
  const all = loadTxExtras();
  if (!extra.accountId && !extra.tag) delete all[txId];
  else all[txId] = extra;
  writeJson(LS_TX_EXTRA, all);
};
export const deleteTxExtra = (txId: string) => {
  const all = loadTxExtras();
  if (all[txId]) { delete all[txId]; writeJson(LS_TX_EXTRA, all); }
};

export const loadCatBudgets = (): Record<string, number> => readJson<Record<string, number>>(LS_CAT_BUDGETS, {});
export const saveCatBudgets = (m: Record<string, number>) => writeJson(LS_CAT_BUDGETS, m);

export const loadGoals = (): SavingsGoal[] => readJson<SavingsGoal[]>(LS_GOALS, []);
export const saveGoals = (list: SavingsGoal[]) => writeJson(LS_GOALS, list);

export const loadRecurring = (): RecurringBill[] => readJson<RecurringBill[]>(LS_RECURRING, []);
export const saveRecurring = (list: RecurringBill[]) => writeJson(LS_RECURRING, list);

export const loadTemplates = (): QuickTemplate[] => {
  const list = readJson<QuickTemplate[]>(LS_TEMPLATES, []);
  return Array.isArray(list) && list.length ? list : DEFAULT_TEMPLATES;
};
export const saveTemplates = (list: QuickTemplate[]) => writeJson(LS_TEMPLATES, list);

/**
 * 安全算式求值（仅支持数字、小数点和 + -），不用 eval，方便记账时直接输 "18.5+6+3.5"
 */
export function evalLedgerExpr(input: string): number | null {
  const cleaned = String(input || '').replace(/[^\d.+-]/g, '').trim();
  if (!cleaned) return null;
  if (!/^[+-]?\d+(?:\.\d{0,2})?(?:[+-]\d+(?:\.\d{0,2})?)*$/.test(cleaned)) return null;
  const tokens = cleaned.match(/[+-]?\d+(?:\.\d+)?/g);
  if (!tokens?.length) return null;
  let sum = 0;
  for (const t of tokens) sum += Number(t);
  const val = roundMoney(sum);
  return Number.isFinite(val) && val > 0 && val <= Number.MAX_SAFE_INTEGER / 100 ? val : null;
}

/** 计算每个账户的当前实时余额 */
export function computeAccountBalances(
  accounts: LedgerAccount[],
  txs: BankTransaction[],
  extras: Record<string, TxExtra>,
): { balances: Record<string, number>; assets: number; debt: number; net: number } {
  const balances: Record<string, number> = {};
  for (const a of accounts) balances[a.id] = roundMoney(a.initBalance || 0);
  for (const tx of txs) {
    const aid = extras[tx.id]?.accountId;
    if (!aid || !(aid in balances)) continue;
    const isExp = tx.type !== 'income';
    balances[aid] = roundMoney(balances[aid] + (isExp ? -tx.amount : tx.amount));
  }
  let assets = 0;
  let debt = 0;
  for (const a of accounts) {
    const b = balances[a.id] || 0;
    if (a.credit) {
      if (b < 0) debt += -b;
      else assets += b;
    } else {
      assets += b;
    }
  }
  assets = roundMoney(assets);
  debt = roundMoney(debt);
  return { balances, assets, debt, net: roundMoney(assets - debt) };
}

/** 轻量 CSV 分行解析（支持引号转义） */
function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQ) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') inQ = false;
      else cur += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ',') { out.push(cur.trim()); cur = ''; }
      else cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

const pad2 = (n: number) => String(n).padStart(2, '0');
const normalizeDate = (raw: string): { dateStr: string; ts: number } | null => {
  const m = String(raw || '').match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:\s+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (!m) return null;
  const [, y, mo, d, hh = '12', mm = '0', ss = '0'] = m;
  const dateStr = `${y}-${pad2(Number(mo))}-${pad2(Number(d))}`;
  const ts = new Date(Number(y), Number(mo) - 1, Number(d), Number(hh), Number(mm), Number(ss)).getTime();
  return Number.isFinite(ts) ? { dateStr, ts } : null;
};

export interface ImportedLedgerRow {
  tx: BankTransaction;
  accountId?: string;
}

/**
 * 解析微信支付 / 支付宝 / 通用账本 CSV（自动找表头、自动过滤无效状态、自动识别收支与账户）
 */
export function parseLedgerCsvImport(
  text: string,
  guessCategory: (note: string, income: boolean) => string,
): { rows: ImportedLedgerRow[]; sourceName: string } {
  const lines = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let headerIdx = -1;
  let sourceName = '通用账本 CSV';
  let cols: string[] = [];

  for (let i = 0; i < Math.min(lines.length, 40); i++) {
    const c = splitCsvLine(lines[i]);
    const joined = c.join(',');
    if ((joined.includes('交易时间') || joined.includes('日期')) && (joined.includes('金额') || joined.includes('金额(元)'))) {
      headerIdx = i;
      cols = c;
      if (joined.includes('交易对方') && joined.includes('当前状态')) sourceName = '微信账单';
      else if (joined.includes('交易对方') && joined.includes('交易状态')) sourceName = '支付宝账单';
      break;
    }
  }
  if (headerIdx < 0) return { rows: [], sourceName };

  const colIdx = (...names: string[]) => {
    for (const n of names) {
      const idx = cols.findIndex(h => h === n);
      if (idx >= 0) return idx;
    }
    for (const n of names) {
      const idx = cols.findIndex(h => h.includes(n));
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const iDate = colIdx('交易时间', '日期');
  const iTime = colIdx('时间');
  const iDir = colIdx('收/支', '类型', '收支');
  const iAmt = colIdx('金额');
  const iPeer = colIdx('交易对方');
  const iItem = colIdx('商品', '备注', '说明');
  const iStatus = colIdx('当前状态', '交易状态');
  const iCat = colIdx('交易类型', '交易分类', '分类');

  const rows: ImportedLedgerRow[] = [];
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const r = splitCsvLine(lines[i]);
    if (r.length < 3) continue;
    const status = iStatus >= 0 ? (r[iStatus] || '') : '';
    if (/已关闭|已取消|退款成功|未付款/.test(status)) continue;

    const dirRaw = iDir >= 0 ? (r[iDir] || '') : '';
    if (/不计收支|中性/.test(dirRaw)) continue;
    const isIncome = /收入/.test(dirRaw);

    const amtRaw = String(iAmt >= 0 ? r[iAmt] : '').replace(/[¥￥,\s]/g, '');
    const amount = roundMoney(Math.abs(Number(amtRaw)));
    if (!Number.isFinite(amount) || amount <= 0) continue;

    const rawDate = iDate >= 0 ? r[iDate] : '';
    const mergedDate = iTime >= 0 && iTime !== iDate && /^\d{1,2}:\d{2}/.test(r[iTime] || '') ? `${rawDate} ${r[iTime]}` : rawDate;
    const d = normalizeDate(mergedDate);
    if (!d) continue;

    const peer = iPeer >= 0 ? (r[iPeer] || '').replace(/^[/'"]+/, '') : '';
    const item = iItem >= 0 ? (r[iItem] || '').replace(/^[/'"]+/, '') : '';
    const rawCat = iCat >= 0 ? (r[iCat] || '') : '';
    const note = [peer, item && item !== '/' ? item : ''].filter(Boolean).join(' · ').slice(0, 80) || rawCat || '导入账单';
    const category = guessCategory(`${note} ${rawCat}`, isIncome);
    const id = `tx-imp-${d.ts}-${Math.round(amount * 100)}-${i}`;
    const accountId = sourceName === '微信账单' ? 'acc_wechat' : sourceName === '支付宝账单' ? 'acc_alipay' : undefined;

    rows.push({
      tx: {
        id,
        type: isIncome ? 'income' : 'expense',
        amount,
        category,
        note,
        timestamp: d.ts,
        dateStr: d.dateStr,
      },
      accountId,
    });
  }
  return { rows, sourceName };
}
