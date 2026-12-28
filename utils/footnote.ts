/**
 * 「页脚」：诺亚的书影批注墙 · 快问快答转盘 · 深夜点播机。
 * 全部走角色自己的对话 API（resolveDialogueApi），带人设和世界书（ContextBuilder.buildCharacterRequest）。
 * 数据存 localStorage（小体积），按角色 id 区分。
 */
import { buildTodayLifeBlock } from './lifeThread';
import { ContextBuilder } from './context';
import { DB } from './db';
import { safeFetchJson, extractContent } from './safeApi';
import { resolveDialogueApi } from './characterApi';
import type { APIConfig, CharacterProfile } from '../types';
import { voiceLanguagePromptLabel } from './voiceLanguage';
import { getElevenLabsModel, getTtsProvider } from './ttsProvider';
import { isElevenLabsV4Model, isElevenLabsV3Model } from './elevenLabsModels';
import { getBannedTropes, getTropeMode } from './tropeBan';

export const FOOTNOTE_LS_KEY = 'sully_footnote_v1';
export const FOOTNOTE_CHANGED_EVENT = 'sully:footnote-changed';

export type CardKind = 'note' | 'excerpt' | 'frame' | 'memo';
export interface FootCard {
  id: string; charId: string; kind: CardKind;
  source: string;      // 《书名》/ 片名 + 作者 / 导演 + 年份
  quote: string;       // 摘录原文 / 被批注的那句 / 画面描述
  note: string;        // 他的批注
  createdAt: number; starred?: boolean;
  /** 谁贴的：没写就是角色（旧数据） */
  author?: 'char' | 'user';
  /** 字体 key（见 FOOT_FONTS），便签底色 key（见 FOOT_TINTS） */
  font?: string; tint?: string;
  /** 旧版：纸条下面回的一句（现在用 thread） */
  reply?: string; replyAt?: number;
  /** 纸条下面你来我往的回复 */
  thread?: { by: 'char' | 'user'; text: string; at: number }[];
  /** 画面的英文 tag（给 NovelAI 用）和画好的图（blobref 令牌） */
  scene?: string; image?: string; imaging?: boolean;
}
/** 新旧格式统一成一串回复 */
export const threadOf = (c: FootCard) => c.thread?.length ? c.thread : (c.reply ? [{ by: 'char' as const, text: c.reply, at: c.replyAt || c.createdAt }] : []);

export const FOOT_FONTS: { id: string; name: string; css: string; google?: string; hint?: string }[] = [
  { id: 'pen', name: '钢笔行书', css: `'Cedarville Cursive','Long Cang',cursive`, google: 'Cedarville+Cursive&family=Long+Cang', hint: '英文是细钢笔连写，中文行书：随手但讲究' },
  { id: 'scrawl', name: '潦草手账', css: `'Homemade Apple','Liu Jian Mao Cao',cursive`, google: 'Homemade+Apple&family=Liu+Jian+Mao+Cao', hint: '探险家路上写的那种，歪歪扭扭、很有劲' },
  { id: 'scholar', name: '书生小楷', css: `'Cormorant Garamond','ZCOOL XiaoWei',serif`, google: 'Cormorant+Garamond:ital@1&family=ZCOOL+XiaoWei', hint: '摘录和批注用，斯文、有书卷气' },
  { id: 'kai', name: '楷体', css: `'LXGW WenKai','KaiTi','STKaiti',serif` },
  { id: 'song', name: '宋体', css: `'Noto Serif SC','Songti SC',serif` },
  { id: 'mashan', name: '毛笔', css: `'Ma Shan Zheng',cursive`, google: 'Ma+Shan+Zheng' },
  { id: 'longcang', name: '行书', css: `'Long Cang',cursive`, google: 'Long+Cang' },
  { id: 'maocao', name: '毛草', css: `'Liu Jian Mao Cao',cursive`, google: 'Liu+Jian+Mao+Cao' },
  { id: 'zhimang', name: '草写', css: `'Zhi Mang Xing',cursive`, google: 'Zhi+Mang+Xing' },
  { id: 'kuaile', name: '圆趣', css: `'ZCOOL KuaiLe',cursive`, google: 'ZCOOL+KuaiLe' },
  { id: 'hand-en', name: 'English', css: `'Caveat','Long Cang',cursive`, google: 'Caveat' },
]
export const FOOT_TINTS: { id: string; paper: string; tape: string }[] = [
  { id: 'cream', paper: '#fffcf3', tape: 'rgba(222,190,140,0.32)' },
  { id: 'rose', paper: '#fff6f4', tape: 'rgba(225,165,170,0.30)' },
  { id: 'sage', paper: '#f6f9f1', tape: 'rgba(160,185,140,0.32)' },
  { id: 'sky', paper: '#f4f8fc', tape: 'rgba(150,180,215,0.30)' },
  { id: 'lilac', paper: '#f9f5fc', tape: 'rgba(185,160,215,0.30)' },
  { id: 'lemon', paper: '#fffdf0', tape: 'rgba(225,205,120,0.32)' },
]
export const fontCss = (id?: string) => (FOOT_FONTS.find(f => f.id === id) || FOOT_FONTS[0]).css;
export const tintOf = (id?: string) => FOOT_TINTS.find(t => t.id === id) || FOOT_TINTS[0];

/** 角色写纸条用的默认字体 */
const LS_CHAR_FONT = 'sully_footnote_char_font_v1';
export const loadCharFont = () => { try { return localStorage.getItem(LS_CHAR_FONT) || 'pen'; } catch { return 'pen'; } };
export const saveCharFont = (id: string) => { try { localStorage.setItem(LS_CHAR_FONT, id); } catch { /* ignore */ } };
export interface QaRound {
  id: string; charId: string; question: string; fromBank: boolean;
  mine: string; his: string; reaction: string; createdAt: number;
}
export type RadioChannel = 'gossip' | 'sonnet' | 'travel' | 'record' | 'asmr' | 'free' | 'patent';
export interface RadioPiece { id: string; charId: string; channel: RadioChannel; title: string; text: string; createdAt: number; voiceLang?: string; }

/** 时间胶囊：写给未来的自己，他的话一起封进去，到日子才能拆 */
export interface Capsule {
  id: string; charId: string; createdAt: number;
  /** 可以拆的日子（本地日期 YYYY-MM-DD） */
  openOn: string;
  title: string;
  mine: string;
  /** 他封进去的话（拆之前不给看） */
  his?: string;
  /** 他在你信上的划线批注：quote 必须是信里的原文片段 */
  notes?: { quote: string; note: string }[];
  opened?: boolean; openedAt?: number;
  /** 拆开那天他在旁边说的话 */
  reaction?: string;
}
/** 他在聊天里出的题，等你去页脚答 */
export interface AskedQuestion { id: string; charId: string; question: string; createdAt: number; }

interface Store { cards: FootCard[]; qa: QaRound[]; radio: RadioPiece[]; qaPool?: { charId: string; q: string }[]; capsules?: Capsule[]; asked?: AskedQuestion[]; }

export const loadFootnote = (): Store => {
  try {
    const j = JSON.parse(localStorage.getItem(FOOTNOTE_LS_KEY) || '{}');
    return { cards: j.cards || [], qa: j.qa || [], radio: j.radio || [], qaPool: j.qaPool || [], capsules: j.capsules || [], asked: j.asked || [] };
  } catch { return { cards: [], qa: [], radio: [], qaPool: [], capsules: [], asked: [] }; }
};
const saveFootnote = (s: Store) => {
  const trimmed: Store = { cards: s.cards.slice(0, 300), qa: s.qa.slice(0, 200), radio: s.radio.slice(0, 80), qaPool: (s.qaPool || []).slice(0, 60), capsules: (s.capsules || []).slice(0, 200), asked: (s.asked || []).slice(0, 30) };
  try { localStorage.setItem(FOOTNOTE_LS_KEY, JSON.stringify(trimmed)); } catch { /* 满了就算了 */ }
  try { window.dispatchEvent(new Event(FOOTNOTE_CHANGED_EVENT)); } catch { /* ignore */ }
};
export const updateFootnote = (fn: (s: Store) => Store) => saveFootnote(fn(loadFootnote()));
const uid = (p: string) => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;

/* ───────── 调模型 ───────── */

const call = async (char: CharacterProfile, apiConfig: APIConfig, instructions: string, task: string, purpose: string, maxTokens = 3000) => {
  const user = await DB.getUserProfile();
  const api = resolveDialogueApi(apiConfig, char);
  if (!api?.baseUrl || !api.model) throw new Error('先在设置里配好聊天 API');
  const uname = (user as any)?.name || '对方';
  const fill = (t: string) => t.replace(/\{\{user\}\}/g, uname).replace(/\{\{char\}\}/g, char.name);
  // 「页脚」里的通用口味：别老绕回同一个梗
  // 只在「每次都提醒」模式下点名，免得越提越惦记
  const banned = getTropeMode() === 'always' ? getBannedTropes(char.id) : [];
  instructions += banned.length ? `\n- 别绕回${banned.join('、')}这些老梗，说点新鲜的。` : `\n- 别老绕回聊天里用过很多次的那几个梗，说点新鲜的。`;
  const messages = await ContextBuilder.buildCharacterRequest(
    { char, user: user as any, instructions: fill(instructions) },
    [{ role: 'user', content: fill(task) }],
  );
  const data = await safeFetchJson(`${api.baseUrl.replace(/\/+$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${api.apiKey || 'sk-none'}` },
    body: JSON.stringify({ model: api.model, messages, temperature: 0.95, max_tokens: maxTokens, stream: false }),
  }, 0, 0, { appName: '页脚', charId: char.id, charName: char.name, purpose });
  const text = extractContent(data).trim();
  if (!text) throw new Error(data?.choices?.[0]?.finish_reason === 'length' ? '输出被截断了，再试一次' : '模型没有返回内容');
  return { text, userName: (user as any)?.name || '对方' };
};

/** 给别的 App 复用：用角色自己的对话 API + 人设说几句（自习室班主任等） */
export const callAsChar = call;

const parseJson = (t: string): any => {
  const m = t.replace(/```(?:json)?/gi, '').match(/\{[\s\S]*\}/);
  if (!m) throw new Error('格式没对上，再试一次');
  try { return JSON.parse(m[0]); } catch { throw new Error('格式没对上，再试一次'); }
};

/* ───────── 书影批注墙 ───────── */

const KIND_TASK: Record<CardKind, string> = {
  note: '批注：挑一本你真的读过、真实存在的书里的一句话（简短，40 字以内），写下你在页边的批注。',
  excerpt: '摘录：从一本真实存在的书或诗里摘一小段你会抄下来的句子（40 字以内），再写一句你为什么抄它。',
  frame: '电影截帧：挑一部真实存在的电影或剧，描述某一帧画面（不是台词，是你看到的构图、光线、人物动作，40 字以内），再写你的批注。',
  memo: '小纸条：像情侣之间随手贴在冰箱、书里、镜子上的便签，写给 {{user}} 的一两句话。可以是想到 ta 的瞬间、一个小提醒、一句玩笑、一点想念。quote 留空，source 写贴在哪儿（比如「贴在台灯上」）。',
};

/**
 * 一次请求写好几张（省钱：每次请求都要带上整份人设，一张一张要太亏）。
 * 返回这一批新卡，最新的在前。
 */
/** 墙上等他回的纸条：她贴的还没回、或者她在下面写了一句还没接的（最多 4 张） */
export function pendingNotesFor(charId: string): FootCard[] {
  return loadFootnote().cards.filter(c => {
    if (c.charId !== charId) return false;
    const th = threadOf(c);
    if (c.author === 'user') return !th.length || th[th.length - 1].by === 'user';
    return th.length > 0 && th[th.length - 1].by === 'user';
  }).slice(0, 4);
}

export async function dropCards(char: CharacterProfile, apiConfig: APIConfig, count = 4): Promise<FootCard[]> {
  const recent = loadFootnote().cards.filter(c => c.charId === char.id && c.author !== 'user').slice(0, 24).map(c => c.source).filter(Boolean);
  // 顺手回墙上她留的纸条：同一次请求里写，省一份人设的 token，也更像他路过墙边一张张回
  const pending = pendingNotesFor(char.id);
  const pendingText = pending.map((c, i) => {
    const th = threadOf(c).map(t => `${t.by === 'user' ? '{{user}}' : '你'}：${t.text}`).join(' / ');
    return `[R${i + 1}] ${c.author === 'user' ? '{{user}} 贴的' : '你贴的'}：${c.quote ? `「${c.quote}」` : ''}${c.note}${th ? `（下面：${th}）` : ''}`;
  }).join('\n');
  const instructions = `### 【页脚 · 便签墙】
你在家里到处贴便签。现在一口气写 ${count} 张，种类混着来（至少一张小纸条）：
- note ${KIND_TASK.note}
- excerpt ${KIND_TASK.excerpt}
- frame ${KIND_TASK.frame}
- memo ${KIND_TASK.memo}
规矩：
- 除了小纸条，作品必须真实存在，作者/导演和年份要对；拿不准原句就写「大意：……」，不要编造引文。
- 写的话是你自己的：照你平时的语气、口味和偏见，可以刻薄、可以跑题、可以想到 {{user}}，每张 30–100 字。
- 不要重复最近写过的作品：${recent.length ? recent.join('、') : '（还没有）'}
- 每张再附一个 scene：用英文 danbooru tag 描述这张便签能配的一个画面（截帧就是那一帧的构图、光线、物件；其他的是贴便签的地方或相关的物件场景），不画人脸，逗号分隔，10–25 个 tag。
${pending.length ? `
另外，墙上有 {{user}} 留的纸条在等你回。路过的时候拿笔在每张下面接一句：短、自然、你的语气，一两句，60 字以内；可以接着她的话逗她、心疼她、跟她斗嘴，别客套。
${pendingText}
` : ''}只输出一个 JSON：{"cards":[{"kind":"note|excerpt|frame|memo","source":"《作品名》作者或导演 · 年份 / 小纸条写贴在哪儿","quote":"……","note":"……","scene":"english, tags, …"}]${pending.length ? ',"replies":[{"ref":"R1","text":"……"}]' : ''}}`;
  const life = await buildTodayLifeBlock(char, '{{user}}').catch(() => '');
  const { text } = await call(char, apiConfig, (life ? `${life}\n\n` : '') + instructions, `写 ${count} 张。`, '便签墙', 6000);
  const j = parseJson(text);
  const list: any[] = Array.isArray(j.cards) ? j.cards : Array.isArray(j) ? j : [j];
  const tints = FOOT_TINTS.map(t => t.id);
  const now = Date.now();
  const cards: FootCard[] = list.filter(x => x && x.note).slice(0, count).map((x, i) => ({
    id: uid('fc'), charId: char.id, kind: (['note', 'excerpt', 'frame', 'memo'].includes(x.kind) ? x.kind : 'memo') as CardKind,
    source: String(x.source || '').slice(0, 80), quote: x.kind === 'memo' ? '' : String(x.quote || '').slice(0, 200),
    note: String(x.note).slice(0, 400), createdAt: now - i, author: 'char', font: loadCharFont(), tint: tints[Math.floor(Math.random() * tints.length)],
    ...(typeof x.scene === 'string' && x.scene.trim() ? { scene: x.scene.trim().slice(0, 500) } : {}),
  }));
  if (!cards.length) throw new Error('这次一张都没写出来，再试一次');
  const replies = new Map<string, string>();
  if (pending.length && Array.isArray(j.replies)) {
    for (const r of j.replies) {
      const m = String(r?.ref || '').match(/(\d+)/); const card = m ? pending[Number(m[1]) - 1] : undefined;
      const t = String(r?.text || '').replace(/^["“「]|["”」]$/g, '').trim().slice(0, 200);
      if (card && t) replies.set(card.id, t);
    }
  }
  updateFootnote(s => ({
    ...s,
    cards: [...cards, ...s.cards.map(c => replies.has(c.id) ? { ...c, thread: [...threadOf(c), { by: 'char' as const, text: replies.get(c.id)!, at: now }] } : c)],
  }));
  return cards;
}

/** 用户自己贴一张纸条 */
export function addUserNote(charId: string, text: string, font: string, tint: string): FootCard {
  const card: FootCard = { id: uid('fc'), charId, kind: 'memo', source: '', quote: '', note: text.trim().slice(0, 400), createdAt: Date.now(), author: 'user', font, tint };
  updateFootnote(s => ({ ...s, cards: [card, ...s.cards] }));
  return card;
}

/** 用户在某张纸条下面写一句 */
export function addUserReply(cardId: string, text: string) {
  const t = text.trim().slice(0, 200);
  if (!t) return;
  updateFootnote(s => ({ ...s, cards: s.cards.map(c => c.id === cardId ? { ...c, thread: [...threadOf(c), { by: 'user', text: t, at: Date.now() }] } : c) }));
}

/** 让角色在某张纸条下面接着回一句（看得到整串回复） */
export async function replyToNote(char: CharacterProfile, apiConfig: APIConfig, cardId: string): Promise<string> {
  const card = loadFootnote().cards.find(c => c.id === cardId);
  if (!card) throw new Error('这张纸条找不到了');
  const who = card.author === 'user' ? '{{user}} 贴给你的纸条' : '你自己贴的纸条';
  const thread = threadOf(card).map(t => `${t.by === 'user' ? '{{user}}' : '你'}：${t.text}`).join('\n');
  const { text } = await call(char, apiConfig,
    `### 【页脚 · 便签墙】
墙上有一张${who}，下面已经有你们你一句我一句的回复。拿笔接着往下写一句。像情侣之间的小纸条：短、自然、有你的语气，一两句，60 字以内。
只输出你要写的那句话，不要引号。`,
    `纸条：${card.quote ? `「${card.quote}」 ` : ''}${card.note}${card.source ? `（${card.source}）` : ''}${thread ? `\n下面的回复：\n${thread}` : ''}`, '便签回复', 1500);
  const reply = text.replace(/^["“「]|["”」]$/g, '').trim().slice(0, 200);
  updateFootnote(s => ({ ...s, cards: s.cards.map(c => c.id === cardId ? { ...c, thread: [...threadOf(c), { by: 'char', text: reply, at: Date.now() }] } : c) }));
  return reply;
}

/* ───────── 快问快答转盘 ───────── */

export const QA_BANK: string[] = [
  '如果月亮明天开始收房租，你打算怎么付？',
  '给你一天当任意一件家具，你选什么？',
  '世界上所有的猫突然会说话，第一句是什么？',
  '你被困在一本书里，只能选一本，选哪本？',
  '如果可以把一种气味装进瓶子随身带，你装什么？',
  '给伦敦的雨起一个外号。',
  '一个小偷闯进你家，什么都没偷，只留下了一样东西。是什么？',
  '如果每个人出生自带一首主题曲，你的前奏是什么乐器？',
  '你最想和历史上哪个人一起吃一顿难吃的饭？',
  '如果梦可以快递，你今晚想寄出哪一个？',
  '用三个词形容一种不存在的颜色。',
  '你被允许删除世界上的一个声音，删哪个？',
  '假如时间是一种货币，你会把它花在哪种奢侈品上？',
  '你是一座博物馆的夜班保安，哪件展品最可能半夜偷偷溜走？',
  '如果你的影子能单独请假一天，它会去哪？',
  '给明天的自己留一张便利贴，写什么？',
  '如果可以和任意一个季节谈恋爱，你选哪个？为什么？',
  '你被选为一个新星球的第一位邮递员，第一封信寄给谁？',
  '说一个你认为被严重高估的东西。',
  '如果书可以吃，哪本书是什么味道？',
  '你的人生如果拍成电影，片名是什么？',
  '假如你能听懂植物说话，你家的哪盆植物最爱抱怨？',
  '世界上最无用但最浪漫的发明是什么？',
  '如果你可以给一个历史事件加一段背景音乐，加哪首？',
  '你最想住进哪幅画里？',
  '给失眠写一封分手信，开头一句是什么？',
  '如果只能用一个表情回复所有消息，你选哪个？',
  '你在平行世界里的职业是什么？',
  '把你今天的心情做成一道菜，叫什么名字？',
  '你觉得星星之间会互相八卦吗？最近在聊什么？',
  '如果遗忘可以挑选，你最想忘掉哪部作品、好重新看一遍？',
  '雨天和雪天打了一架，你站哪边？',
  '给你一台只能倒带十秒的机器，你会用在哪？',
  '如果你是一个标点符号，你是哪个？',
  '最适合在凌晨三点做的一件事是什么？',
  '你被允许给全世界放一天假，那天叫什么节？',
  '如果爱情有说明书，第一条注意事项是什么？',
  '你最想偷偷改掉哪本名著的结局？',
  '假如你有一只看不见的宠物，它是什么？',
  '如果能给十年后的我们拍一张照片，画面里有什么？',
];

/** 现场出题：一次出一批存着，转一次用一道，用完再出 */
export async function generateQuestion(char: CharacterProfile, apiConfig: APIConfig): Promise<string> {
  const pool = (loadFootnote().qaPool || []).filter(p => p.charId === char.id);
  if (pool.length) {
    const q = pool[0].q;
    updateFootnote(s => { let done = false; return { ...s, qaPool: (s.qaPool || []).filter(p => done || !(p.charId === char.id && p.q === q && (done = true))) }; });
    return q;
  }
  const recent = loadFootnote().qa.slice(0, 20).map(q => q.question);
  const { text } = await call(char, apiConfig,
    `### 【页脚 · 快问快答转盘】
你来出 8 道天马行空的快问快答题：轻松、好玩、有画面感，两个人都能马上答。每道一句话，30 字以内，彼此别太像。
不要和这些重复：${recent.join(' / ') || '（还没有）'}
一行一道，只输出题目本身，不要编号、引号或解释。`, '出题。', '快问快答出题', 3000);
  const qs = text.split('\n').map(l => l.replace(/^\s*(?:\d+[.、)]|[-*•])\s*/, '').replace(/^["“「]|["”」]$/g, '').trim()).filter(l => l.length > 3).slice(0, 8);
  if (!qs.length) throw new Error('没出成题，再转一次');
  const [first, ...rest] = qs;
  updateFootnote(s => ({ ...s, qaPool: [...(s.qaPool || []), ...rest.map(q => ({ charId: char.id, q: q.slice(0, 80) }))] }));
  return first.slice(0, 80);
}

export async function answerQuestion(char: CharacterProfile, apiConfig: APIConfig, question: string, mine: string, fromBank: boolean): Promise<QaRound> {
  const { text, userName } = await call(char, apiConfig,
    `### 【页脚 · 快问快答】
你和 ${'{{user}}'} 在玩快问快答，同一道题各自作答，然后一起揭晓。
1. 先写你自己的答案：照你的性格和口味，像平时说话一样，一两句，不要被对方的答案带跑（你作答时假装还没看到它）。
2. 再看对方的答案，回一句反应：可以笑、可以吐槽、可以被戳中，一句话。
只输出一个 JSON：{"his":"你的答案","reaction":"你对对方答案的反应"}`,
    `题目：${question}\n{{user}} 的答案（揭晓后才看）：${mine}`, '快问快答作答', 2000);
  const j = parseJson(text);
  const round: QaRound = { id: uid('qa'), charId: char.id, question, fromBank, mine, his: String(j.his || '').slice(0, 300), reaction: String(j.reaction || '').slice(0, 200), createdAt: Date.now() };
  void userName;
  updateFootnote(s => ({ ...s, qa: [round, ...s.qa] }));
  return round;
}

/* ───────── 深夜点播机 ───────── */

export const RADIO_CHANNELS: { id: RadioChannel; name: string; desc: string; task: string; noteHint?: string; hidden?: boolean }[] = [
  {
    id: 'gossip', name: '历史狗血八卦', desc: '真实历史里的离谱往事，讲八卦的口气',
    noteHint: '例：欧洲宫廷、文人互撕、民国奇闻、古罗马离谱事（顿号或逗号隔开会轮换抽）',
    task: '挑一段真实历史里狗血、离谱的往事（宫廷、文人、科学家、艺术家都行），用你讲八卦的口气说给 {{user}} 听，像睡前闲聊。只讲有史料的事；传说或有争议的地方要说明「据说」。',
  },
  {
    id: 'sonnet', name: '十四行诗', desc: '原创，或公版名篇',
    noteHint: '例：写给我的情诗、英伦古典、雨夜主题、莎士比亚',
    task: '给 {{user}} 念一首十四行诗：可以是你自己写的原创中文十四行（写给 ta 也行），也可以是莎士比亚这类已进入公版的名篇（附中文大意）。念完自然聊聊你为什么选它、以及某几句让你想到的事。',
  },
  {
    id: 'travel', name: '远行手记', desc: '他去过的某个地方、某一晚',
    noteHint: '例：北欧雪夜、京都小巷、海边火车、老书店街角',
    task: '讲一段你自己远行时的经历：一个你真的去过的地方（按你的人设和经历来，地点要真实存在），某个具体的夜晚或清晨——当时的天气、气味、声音、遇到的人、你在想什么。像翻开旧手账念给 {{user}} 听，可以讲到一半想起 ta。',
  },
  {
    id: 'record', name: '唱片背面', desc: '一张他喜欢的唱片和它背后的事',
    noteHint: '例：爵士老唱片、英伦摇滚、电影原声、夜听民谣',
    task: '从你的唱片架上抽一张你真心喜欢的专辑或单曲（真实存在，符合你的口味），讲它背后的故事：录音时的轶事、歌手当时的处境、你第一次听它是在哪里、为什么想今晚放给 {{user}} 听。轶事只讲确实有记载的，拿不准就说「据说」。',
  },
  {
    id: 'asmr', name: 'ASMR 贴耳', desc: '全程近麦低语不突兀，配任意题材都轻声讲',
    noteHint: '例：雨夜车窗、旧书店、深夜便利店、微醺耳语、冷笑话气音',
    task: '今晚是 ASMR 贴耳低语模式：像关灯后凑在 {{user}} 耳边极轻极慢地说话。不要套模板（不要每次都数呼吸或讲同一套哄睡套话），而是围绕今晚的方向自然展开。短段落、留白多、句子轻，全程保持贴耳的低音量和克制节奏，不要突然切回平时明亮/吐槽的聊天腔，禁止感叹号。',
  },
  {
    id: 'free', name: '他看着办', desc: '今晚讲什么他自己决定，也可以自由填题材',
    noteHint: '例：今天遇到的趣事、睡前胡思乱想、你推荐的冷门电影',
    task: '今晚讲什么由你决定：可以是最近你们聊过的事的后续、你最近在看的书或电影、某个突然想起来的小事、一个你一直想跟 ta 说的念头……挑一个你此刻真的想讲的，用你的方式讲给 {{user}} 听。',
  },
  {
    id: 'patent', name: '催眠专利附录', desc: '', hidden: true,
    task: '讲一个让人放松的小故事。300 字。',
  },
]

/** 双语电台：每段中文后面跟一个 <语音>外语</语音>，念外语、字幕两种都显示 */
export const parseRadioSegments = (text: string): { zh: string; voice: string }[] => {
  if (!/<语音/.test(text)) {
    return text.split(/\n+/).map(t => t.trim()).filter(Boolean).map(t => ({ zh: t, voice: t }));
  }
  const out: { zh: string; voice: string }[] = [];
  const re = /([\s\S]*?)<语音[^>]*>([\s\S]*?)<\/语音>/g;
  let m: RegExpExecArray | null;
  let last = 0;
  while ((m = re.exec(text))) {
    const zh = m[1].trim(); const v = m[2].trim();
    if (zh || v) out.push({ zh: zh || v, voice: v || zh });
    last = re.lastIndex;
  }
  const tail = text.slice(last).trim();
  if (tail) out.push({ zh: tail, voice: tail });
  return out;
};

/** 电台的语气：用 ElevenLabs v3 / v4 念时，让他在外语那句里加几处英文方括号语气标签（睡前电台 / ASMR 的分寸） */
const radioToneGuide = (channel?: RadioChannel): string => {
  try {
    if (getTtsProvider() !== 'elevenlabs') return '';
    const m = getElevenLabsModel();
    if (!isElevenLabsV4Model(m) && !isElevenLabsV3Model(m)) return '';
    if (channel === 'asmr') {
      return `

### ASMR 贴耳控声（极其重要，防止声音忽大忽小）
因为你的音色平时偏日常对话，所以**每一段** <语音> 的开头**必须**带一个轻声锚点标签（在下面几个里自然轮换，别只抄同一个）：\`[whispers]\`、\`[softly, close to mic]\`、\`[quiet whisper]\`、\`[low, soft murmur]\`、\`[softly, low voice]\`。
- 句中可偶尔加 \`[short pause]\`、\`[long pause]\`、\`[exhales softly]\`${isElevenLabsV4Model(m) ? ' 或贴合语境的轻声提示（如 \`[barely audible, gentle]\`、\`[slow, calm whisper]\`）' : ''}。
- 标签只放在 <语音> 里（字幕保持干净）。
- **整篇从头到尾锁死轻、近、慢的低音量**：绝对不要突然切回明亮日常语气，不要大笑、不要挑高尾音、不要连珠炮、不要写 \`!\` / \`！\`。`;
    }
    return `

### 语气（念的时候用）
念出来的那句里可以加英文方括号的语气标签，让声音有起伏，像真的躺着跟 ta 讲：比如 [softly]、[low, warm voice]、[chuckles]、[soft laugh]、[sighs]、[thoughtful]、[teasing]、[whispers]、[short pause]、[long pause]${isElevenLabsV4Model(m) ? '，也可以写更具体的英文描述（[half-asleep, amused murmur]）' : ''}。
- 标签只放在 <语音> 里面（字幕里不要），每段 0–2 个，放在情绪真的变化的地方，不要每句开头都塞。
- 睡前的分寸：笑是轻笑，不要 [laughs loudly]、[shouting]、[excited]。`;
  } catch { return ''; }
};

export type RadioLengthId = 'short' | 'medium' | 'long' | 'xl';
export const RADIO_LENGTHS: { id: RadioLengthId; label: string; desc: string; promptRule: string; maxTokens: number; sleepSegs: string }[] = [
  { id: 'short', label: '短', desc: '300–450 字', promptRule: '字数控制在约 300–450 字（6–9 个短段落），短小精悍。', maxTokens: 2500, sleepSegs: '6–8 小段' },
  { id: 'medium', label: '中', desc: '650–950 字', promptRule: '字数控制在约 650–950 字（10–15 个短段落），充分展开细节与情绪，不要草草收尾。', maxTokens: 4200, sleepSegs: '9–12 小段' },
  { id: 'long', label: '长', desc: '1200–1700 字', promptRule: '字数控制在约 1200–1700 字（16–24 个短段落），把来龙去脉、画面感、停顿和余韵都铺足，像能听很久的完整深夜节目。', maxTokens: 6800, sleepSegs: '13–17 小段' },
  { id: 'xl', label: '超长', desc: '2200–3000 字', promptRule: '字数控制在约 2200–3000 字（24–34 个短段落），从容铺陈起承转合、环境细节与絮语，让对方可以一直听下去。', maxTokens: 10500, sleepSegs: '18–24 小段' },
];
const RADIO_LENGTH_LS_KEY = 'sully_radio_length_v1';
export const loadRadioLength = (): RadioLengthId => {
  try {
    const v = localStorage.getItem(RADIO_LENGTH_LS_KEY) as RadioLengthId;
    return RADIO_LENGTHS.some(x => x.id === v) ? v : 'medium';
  } catch { return 'medium'; }
};
export const saveRadioLength = (id: RadioLengthId) => {
  try { localStorage.setItem(RADIO_LENGTH_LS_KEY, id); } catch { /* ignore */ }
};

/** 哄睡/电台一键纯音乐搜索预设（走用户自己的音乐音源，零版权风险） */
export const PURE_MUSIC_PRESETS: { label: string; query: string }[] = [
  { label: '夜的钢琴曲', query: '夜的钢琴曲' },
  { label: '雨声钢琴', query: '雨声 钢琴 纯音乐' },
  { label: '德彪西 月光', query: '德彪西 月光' },
  { label: '久石让 钢琴', query: '久石让 钢琴 纯音乐' },
  { label: '八音盒 摇篮', query: '八音盒 摇篮曲 纯音乐' },
  { label: '大提琴 夜晚', query: '大提琴 晚安 纯音乐' },
  { label: 'Lo-fi 睡眠', query: 'lofi sleep instrumental' },
  { label: '助眠轻音乐', query: '睡眠 轻音乐 纯音乐' },
];

export const ASMR_NOTE_LS_KEY = 'sully_asmr_custom_note_v1';
const RADIO_NOTES_LS_KEY = 'sully_radio_channel_notes_v1';
const ASMR_LAST_SPARK_KEY = 'sully_asmr_last_sparks_v1';
const CHANNEL_SPARK_PREFIX = 'sully_radio_last_sparks_v1_';

export const loadAsmrNote = (): string => {
  try { return localStorage.getItem(ASMR_NOTE_LS_KEY) || ''; } catch { return ''; }
};
export const saveAsmrNote = (text: string) => {
  try {
    if (text.trim()) localStorage.setItem(ASMR_NOTE_LS_KEY, text);
    else localStorage.removeItem(ASMR_NOTE_LS_KEY);
  } catch { /* ignore */ }
};

/** 所有频道各自保存自己的题材 / 风格备注（ASMR 继续复用旧 key 不丢数据） */
export const loadChannelNote = (channel: RadioChannel): string => {
  if (channel === 'asmr') return loadAsmrNote();
  try {
    const map = JSON.parse(localStorage.getItem(RADIO_NOTES_LS_KEY) || '{}') || {};
    return typeof map[channel] === 'string' ? map[channel] : '';
  } catch { return ''; }
};
export const saveChannelNote = (channel: RadioChannel, text: string) => {
  if (channel === 'asmr') { saveAsmrNote(text); return; }
  try {
    const map = JSON.parse(localStorage.getItem(RADIO_NOTES_LS_KEY) || '{}') || {};
    if (text.trim()) map[channel] = text;
    else delete map[channel];
    localStorage.setItem(RADIO_NOTES_LS_KEY, JSON.stringify(map));
  } catch { /* ignore */ }
};

const ASMR_SPARKS = [
  '刚洗完澡关灯后的被窝角落，随口说一件今天差点忘掉的荒唐小事',
  '深夜空荡的便利店门口或末班车厢，四周只剩空调或铁轨的轻响',
  '窗外风吹动阳台的金属晾衣架，两人谁也不想先睡着',
  '把手机倒扣在枕边，低声聊聊「如果明天不用早起，最想浪费时间干嘛」',
  '像坐在黑暗的电影院最后一排，用气音轻声点评一部看一半睡着的片子',
  '翻到很久前的一张旧票根或便签，轻声回忆那天没说出口的一句',
  '用很慢很慢的节奏，讲一个你小时候以为是真的离奇小误会',
  '挑一个冷门又好看的词或地名，低声讲它听起来像什么颜色和气味',
  '在微凉的夜里分一只耳机，一边等某首慢歌放完一边轻声拌嘴',
  '像在图书馆闭馆前五分钟，压着声音聊两句只有你俩知道的冷笑话',
  '把你俩最近一次聊天里好玩的小细节轻轻捡起来，补一句当时没说的',
  '想象此刻站在下完雪的安静小巷里，呵着白气低声说话',
  '随手描述此刻桌上能摸到的三样小东西，声音放得很近很慢',
  '用气音慢慢讲一段关于「失眠时大脑最爱胡思乱想什么」的吐槽',
];

function pickNonRepeatingSpark(pool: string[], storeKey = ASMR_LAST_SPARK_KEY): string {
  let recent: string[] = [];
  try { recent = JSON.parse(localStorage.getItem(storeKey) || '[]'); } catch { recent = []; }
  const fresh = pool.filter(x => !recent.includes(x));
  const use = fresh.length ? fresh : pool;
  const pick = use[Math.floor(Math.random() * use.length)];
  try {
    localStorage.setItem(storeKey, JSON.stringify([pick, ...recent.filter(x => x !== pick)].slice(0, Math.min(8, Math.max(1, pool.length - 1)))));
  } catch { /* ignore */ }
  return pick;
}

export async function playRadio(char: CharacterProfile, apiConfig: APIConfig, channel: RadioChannel, voiceLang = '', topic = '', extra = '', lengthId?: RadioLengthId): Promise<RadioPiece> {
  const ch = RADIO_CHANNELS.find(c => c.id === channel)!;
  const len = RADIO_LENGTHS.find(x => x.id === (lengthId || loadRadioLength())) || RADIO_LENGTHS[1];
  const prevPieces = loadFootnote().radio.filter(r => r.charId === char.id && r.channel === channel);
  const recent = prevPieces.slice(0, 10).map(r => r.title);
  const recentOpenings = prevPieces.slice(0, 5)
    .map(r => (r.text.split('\n').find(l => l.trim() && !l.trim().startsWith('<')) || '').trim().slice(0, 28))
    .filter(Boolean);
  const life = channel === 'asmr' ? '' : await buildTodayLifeBlock(char, '{{user}}').catch(() => '');

  let channelSpark = '';
  let channelUserNote = '';
  const savedNote = loadChannelNote(channel).trim();
  if (topic.trim()) {
    if (savedNote) channelUserNote = `\n用户给「${ch.name}」平时设定的口味/题材备注：${savedNote}`;
  } else if (savedNote) {
    const parts = savedNote.split(/[、，,\n]+/).map(x => x.trim()).filter(Boolean);
    const chosen = parts.length >= 2
      ? pickNonRepeatingSpark(parts, channel === 'asmr' ? ASMR_LAST_SPARK_KEY : `${CHANNEL_SPARK_PREFIX}${channel}`)
      : savedNote;
    channelSpark = `\n今晚从用户给「${ch.name}」自定的题材备注里选的这一次方向：「${chosen}」。` + (parts.length >= 2 ? '（其余备选留给以后，这次只聚焦这一个）' : '');
    channelUserNote = `\n用户给「${ch.name}」的整体备注要求：${savedNote}`;
  } else if (channel === 'asmr') {
    channelSpark = `\n今晚的随机夜话方向（只作切入灵感，别照抄词句）：「${pickNonRepeatingSpark(ASMR_SPARKS, ASMR_LAST_SPARK_KEY)}」。`;
  }

  const maxTokens = voiceLang ? Math.min(16000, Math.round(len.maxTokens * 1.7)) : len.maxTokens;
  const { text } = await call(char, apiConfig,
    `${life ? `${life}\n（电台里可以聊两句今天怎么过的，但主题还是这个频道。）\n\n` : ''}### 【页脚 · 深夜点播机：${ch.name}】
现在是睡前，你在给 {{user}} 点播。
${ch.task}${channelSpark}${channelUserNote}${topic.trim() ? `\n{{user}} 今晚临时点了题：「${topic.trim().slice(0, 150)}」——必须紧扣它来展开，怎么理解、从哪讲起由你。` : ''}
### 篇幅要求
${len.promptRule}${extra ? `\n${extra}` : ''}
${channel === 'asmr'
  ? '注意：全程保持压低的近麦低语感，不要写得像平时发微信闲聊，也不要夹杂日常报备和感叹号。换一个全新的切入点、场景和第一句话！'
  : '这是要念出来的睡前电台：就用你平时说话的声音和语气，自然、放松，像睡前躺着跟 ta 聊天——不用刻意压嗓子、装温柔或发嗲；只是别突然拔高音量、大笑或惊呼，少用感叹号，情绪放在字里；写成很多个短段落，每段一到三句话，像一句一句讲给 ta 听。不要写成报告。'}
不要重复最近讲过的标题：${recent.join('、') || '（还没有）'}${recentOpenings.length ? `\n也不要再用这些雷同的开头或意象：\n- ${recentOpenings.join('\n- ')}` : ''}
第一行写一个短标题（10 字以内），空一行后写正文。不要用 Markdown 符号。${voiceLang ? `

### 双语
真正念出来的是${voiceLanguagePromptLabel(voiceLang)}。每一段先写中文（给 ta 看的字幕），紧接着换行写 <语音>这一段的${voiceLanguagePromptLabel(voiceLang)}说法</语音>。外语要自然口语，像你本人在说，不要机翻味；中文和外语意思一致。每段只有一个 <语音> 标签。` : ''}${radioToneGuide(channel)}`, '开始吧。', `深夜点播·${ch.name}`, maxTokens);
  const lines = text.replace(/^#+\s*/gm, '').replace(/\*\*/g, '').trim().split('\n');
  const title = (lines.shift() || ch.name).replace(/^标题[:：]\s*/, '').trim().slice(0, 30);
  const piece: RadioPiece = { id: uid('rd'), charId: char.id, channel, title, text: lines.join('\n').trim(), createdAt: Date.now(), ...(voiceLang ? { voiceLang } : {}) };
  updateFootnote(s => ({ ...s, radio: [piece, ...s.radio] }));
  return piece;
}


/* ───────── 电台音频：合成过的段落存本机，重播不再花钱，也能下载 ───────── */
const audioKey = (pieceId: string, i: number) => `fn_radio_${pieceId}_${i}`;
export async function getRadioAudio(pieceId: string, i: number): Promise<Blob | null> {
  try { const v = await DB.getAssetRaw(audioKey(pieceId, i)); return v?.blob || null; } catch { return null; }
}
export async function saveRadioAudio(pieceId: string, i: number, blob: Blob): Promise<void> {
  try { await DB.saveAssetRaw(audioKey(pieceId, i), { blob, mimeType: blob.type || 'audio/mpeg' }); } catch { /* 存不下就算了 */ }
}
export async function deleteRadioPiece(piece: RadioPiece): Promise<void> {
  updateFootnote(s => ({ ...s, radio: s.radio.filter(r => r.id !== piece.id) }));
  const n = parseRadioSegments(piece.text).length;
  for (let i = 0; i < n; i++) { try { await DB.deleteAsset(audioKey(piece.id, i)); } catch { /* ignore */ } }
}
/** 把这期节目已经合成过的音频拼成一个文件（mp3 分段直接首尾相接即可播放）；返回缺了几段 */
export async function collectRadioAudio(piece: RadioPiece): Promise<{ blob: Blob | null; missing: number }> {
  const n = parseRadioSegments(piece.text).length;
  const parts: Blob[] = [];
  let missing = 0;
  for (let i = 0; i < n; i++) { const b = await getRadioAudio(piece.id, i); if (b) parts.push(b); else missing++; }
  return { blob: parts.length ? new Blob(parts, { type: parts[0].type || 'audio/mpeg' }) : null, missing };
}


/* ───────── 便签配图（NovelAI） ───────── */
export async function drawCardImage(cardId: string, charId: string, onProgress?: (m: string) => void): Promise<void> {
  const { generateNaiImage } = await import('./nai');
  const { putImageBlob } = await import('./blobRef');
  const card = loadFootnote().cards.find(c => c.id === cardId);
  if (!card?.scene) throw new Error('这张便签没有画面描述');
  updateFootnote(s => ({ ...s, cards: s.cards.map(c => c.id === cardId ? { ...c, imaging: true } : c) }));
  try {
    const blob = await generateNaiImage(card.scene, { charId, orient: card.kind === 'frame' ? 'landscape' : 'square', onProgress });
    const token = await putImageBlob(blob);
    updateFootnote(s => ({ ...s, cards: s.cards.map(c => c.id === cardId ? { ...c, image: token, imaging: false } : c) }));
  } catch (e) {
    updateFootnote(s => ({ ...s, cards: s.cards.map(c => c.id === cardId ? { ...c, imaging: false } : c) }));
    throw e;
  }
}


/* ───────── 他自己在聊天里用页脚 ───────── */

/** 他从聊天里贴一张纸条到墙上 */
export function addCharNote(charId: string, text: string, source = ''): FootCard {
  const tints = FOOT_TINTS.map(t => t.id);
  const card: FootCard = {
    id: uid('fc'), charId, kind: 'memo', source: source.trim().slice(0, 40), quote: '', note: text.trim().slice(0, 400),
    createdAt: Date.now(), author: 'char', font: loadCharFont(), tint: tints[Math.floor(Math.random() * tints.length)],
  };
  updateFootnote(s => ({ ...s, cards: [card, ...s.cards] }));
  return card;
}
/** 他出一道快问快答，等你去页脚答 */
export function addAskedQuestion(charId: string, question: string): AskedQuestion {
  const q: AskedQuestion = { id: uid('qq'), charId, question: question.trim().slice(0, 80), createdAt: Date.now() };
  updateFootnote(s => ({ ...s, asked: [q, ...(s.asked || []).filter(a => !(a.charId === charId && a.question === q.question))] }));
  return q;
}
export function removeAskedQuestion(id: string) {
  updateFootnote(s => ({ ...s, asked: (s.asked || []).filter(a => a.id !== id) }));
}

/* ───────── 时间胶囊 ───────── */

export const todayKey = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
export const canOpenCapsule = (c: Capsule, today = todayKey()) => c.openOn <= today;

/** 封一个胶囊；他看完你的信，写一段自己的话一起封进去（拆之前你看不到） */
export async function sealCapsule(char: CharacterProfile, apiConfig: APIConfig, opts: { title: string; mine: string; openOn: string; withHim: boolean }): Promise<Capsule> {
  let his = '';
  let notes: { quote: string; note: string }[] = [];
  const mine = opts.mine.trim().slice(0, 4000);
  if (opts.withHim) {
    const { text } = await call(char, apiConfig,
      `### 【页脚 · 时间胶囊】
{{user}} 写了一封信给 ${opts.openOn} 那天的自己，要封进时间胶囊，到那天才能拆。你拿着笔在旁边看完了这封信。
1. 在信上划线批注：挑 2–6 处让你有话想说的句子，在旁边写批注——可以是回应、吐槽、心疼、补充、给那时候的 ta 的话。quote 必须原封不动地从信里复制（一小段，5–40 字），note 是你写在页边的话（一两句）。
2. 再写一段你自己的话一起封进去：写给到那天拆开它的 ta。可以说你现在的心情、猜那时候的你们会是什么样、留一个小约定。100–250 字。
照你平时的语气，不要写成贺卡，也别剧透说「我知道你会……」。
只输出一个 JSON：{"notes":[{"quote":"信里的原文片段","note":"你的批注"}],"letter":"你封进去的话"}`,
      `胶囊标题：${opts.title || '（没写）'}\n拆开的日子：${opts.openOn}\n\n{{user}} 的信：\n${mine}`, '时间胶囊·封存', 5000);
    try {
      const j = parseJson(text);
      his = String(j.letter || '').trim().slice(0, 1500);
      notes = (Array.isArray(j.notes) ? j.notes : [])
        .map((n: any) => ({ quote: String(n?.quote || '').trim(), note: String(n?.note || '').trim().slice(0, 200) }))
        .filter((n: any) => n.quote && n.note && mine.includes(n.quote))
        .slice(0, 8);
    } catch {
      his = text.replace(/^["“「]|["”」]$/g, '').trim().slice(0, 1500);
    }
  }
  const cap: Capsule = { id: uid('tc'), charId: char.id, createdAt: Date.now(), openOn: opts.openOn, title: opts.title.trim().slice(0, 40), mine, ...(his ? { his } : {}), ...(notes.length ? { notes } : {}) };
  updateFootnote(s => ({ ...s, capsules: [cap, ...(s.capsules || [])] }));
  return cap;
}

/** 拆胶囊：标记已拆，他在旁边说一句现在的感受 */
export async function openCapsule(char: CharacterProfile, apiConfig: APIConfig, id: string): Promise<Capsule> {
  const cap = (loadFootnote().capsules || []).find(c => c.id === id);
  if (!cap) throw new Error('胶囊找不到了');
  if (!canOpenCapsule(cap)) throw new Error('还没到拆的日子');
  let reaction = '';
  try {
    const { text } = await call(char, apiConfig,
      `### 【页脚 · 拆时间胶囊】
今天是拆时间胶囊的日子。这个胶囊是 ${new Date(cap.createdAt).toLocaleDateString()} 封的，里面有 {{user}} 写给今天的自己的信${cap.his ? '，还有你当时封进去的话' : ''}。你们刚一起拆开。
看完之后，用你现在的语气说几句：对照那时候和现在，有什么变了、什么没变；也可以回应你当时写的话。像在 ta 身边说话，60–150 字。只输出你要说的话。`,
      `胶囊标题：${cap.title || '（没写）'}\n{{user}} 当时写的：\n${cap.mine}${cap.notes?.length ? `\n\n你当时在信上的批注：\n${cap.notes.map(n => `「${n.quote}」→ ${n.note}`).join('\n')}` : ''}${cap.his ? `\n\n你当时封进去的：\n${cap.his}` : ''}`, '时间胶囊·拆开', 2500);
    reaction = text.replace(/^["“「]|["”」]$/g, '').trim().slice(0, 800);
  } catch { /* 他没说话也能拆 */ }
  const next: Capsule = { ...cap, opened: true, openedAt: Date.now(), ...(reaction ? { reaction } : {}) };
  updateFootnote(s => ({ ...s, capsules: (s.capsules || []).map(c => c.id === id ? next : c) }));
  return next;
}


/** 哄睡模式：一次写好整份睡前稿，分成好几小段，播的时候段与段之间越停越久（只调一次模型、每段只合成一次语音） */
export const buildSleepScriptNote = (lengthId?: RadioLengthId) => {
  const len = RADIO_LENGTHS.find(x => x.id === (lengthId || loadRadioLength())) || RADIO_LENGTHS[1];
  return `【哄睡稿】这份稿子会分段慢慢念：每段之间会停很久，越往后停得越久，中间只有背景音。
- 写 ${len.sleepSegs}，段与段之间空一行（整体篇幅按「${len.label}」：${len.desc}）。
- 前面几段可以慢慢铺开细节和画面，之后越往后越短、越慢、越安静；最后两段只有一两句，最后一句是很轻的晚安。
- 不提问、不要悬念和转折，不要让 ta 需要回应；内容平淡、温柔、有画面感。`;
};

export const SLEEP_SCRIPT_NOTE = `【哄睡稿】这份稿子会分段慢慢念：每段之间会停很久，越往后停得越久，中间只有背景音。
- 写 7–9 小段，段与段之间空一行。
- 第一段三四句，之后每段越来越短、越来越慢、越来越安静；最后两段只有一两句，最后一句是很轻的晚安。
- 不提问、不要悬念和转折，不要让 ta 需要回应；内容平淡、温柔、有画面感。`;
