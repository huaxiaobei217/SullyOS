/**
 * 酒馆（SillyTavern）预设解析 + 全局可选附加提示词槽（个人二改）。
 *
 * - 不内置任何预设或破限词，所有内容全部由用户自行导入 / 填写，随时可开关、替换、清空。
 * - 支持常见 SillyTavern Chat Completion 预设 JSON（prompts + prompt_order + 采样参数），
 *   也支持简单的 { name, content } / { name, systemPrompt } JSON。
 */

export type StRole = 'system' | 'user' | 'assistant';

export interface StPromptEntry {
  identifier: string;
  name: string;
  role: StRole;
  content: string;
  enabled: boolean;
  marker?: boolean;
  injectionPosition?: number;
  injectionDepth?: number;
}

export interface StSamplingParams {
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  frequency_penalty?: number;
  presence_penalty?: number;
  repetition_penalty?: number;
}

export interface StPreset {
  id: string;
  name: string;
  importedAt: number;
  prompts: StPromptEntry[];
  sampling: StSamplingParams;
}

export interface GlobalCustomPromptState {
  enabled: boolean;
  text: string;
  sourceName?: string;
  updatedAt?: number;
}

export interface PresetRenderVars {
  charName: string;
  userName: string;
  charDescription?: string;
  charPersonality?: string;
  scenario?: string;
  personaDescription?: string;
  dialogueExamples?: string;
  worldInfo?: string;
}

const LS_PRESETS_KEY = 'sully_st_presets_v1';
const LS_ACTIVE_PRESET_KEY = 'sully_st_active_preset_v1';
const LS_GLOBAL_PROMPT_KEY = 'sully_global_custom_prompt_v1';

const uid = () => `stp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

const normalizeRole = (role: unknown): StRole => {
  const r = String(role || '').toLowerCase();
  if (r === 'user' || r === 'assistant') return r;
  return 'system';
};

const toNum = (v: unknown): number | undefined => {
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/** 常见的 SillyTavern 占位 marker 标识（本身没有内容，用来标明角色卡/人设/历史插入位置） */
export const ST_MARKER_IDS = new Set([
  'charDescription',
  'charPersonality',
  'scenario',
  'personaDescription',
  'dialogueExamples',
  'worldInfoBefore',
  'worldInfoAfter',
  'chatHistory',
  'enhanceDefinitions',
  'nsfw',
]);

/** 解析酒馆（SillyTavern）预设 JSON 或简单自定义预设 JSON */
export function parseStPreset(raw: unknown, fallbackName = '未命名预设'): StPreset {
  let obj: any = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      throw new Error('JSON 格式不正确，请确认导出的是酒馆预设文件');
    }
  }
  if (!obj || typeof obj !== 'object') {
    throw new Error('预设内容为空或不是 JSON 对象');
  }

  const name = String(obj.name || obj.preset_name || fallbackName).replace(/\.json$/i, '').trim() || '未命名预设';
  const sampling: StSamplingParams = {};
  const temp = toNum(obj.temperature);
  const topP = toNum(obj.top_p);
  const maxTok = toNum(obj.openai_max_tokens ?? obj.max_tokens ?? obj.max_response_tokens);
  const freqPen = toNum(obj.frequency_penalty);
  const presPen = toNum(obj.presence_penalty);
  const repPen = toNum(obj.repetition_penalty);
  if (temp !== undefined && temp >= 0 && temp <= 2) sampling.temperature = temp;
  if (topP !== undefined && topP > 0 && topP <= 1) sampling.top_p = topP;
  if (maxTok !== undefined && maxTok >= 64) sampling.max_tokens = Math.round(maxTok);
  if (freqPen !== undefined) sampling.frequency_penalty = freqPen;
  if (presPen !== undefined) sampling.presence_penalty = presPen;
  if (repPen !== undefined) sampling.repetition_penalty = repPen;

  let prompts: StPromptEntry[] = [];

  if (Array.isArray(obj.prompts)) {
    const byId = new Map<string, any>();
    const rawList: any[] = [];
    for (const p of obj.prompts) {
      if (!p || typeof p !== 'object') continue;
      const id = String(p.identifier || p.id || `entry_${rawList.length}`);
      byId.set(id, p);
      rawList.push({ ...p, identifier: id });
    }

    // 尝试读取 prompt_order（优先 100001 全局顺序，否则取第一组有 order 的）
    const orderMap = new Map<string, boolean>();
    let orderIds: string[] = [];
    if (Array.isArray(obj.prompt_order)) {
      const preferred =
        obj.prompt_order.find((o: any) => Number(o?.character_id) === 100001 && Array.isArray(o?.order)) ||
        obj.prompt_order.find((o: any) => Array.isArray(o?.order));
      if (preferred) {
        for (const item of preferred.order) {
          const id = String(item?.identifier || '');
          if (!id) continue;
          orderIds.push(id);
          if (typeof item.enabled === 'boolean') orderMap.set(id, item.enabled);
        }
      }
    }

    const ordered: any[] = [];
    const seen = new Set<string>();
    for (const id of orderIds) {
      const p = byId.get(id);
      if (p && !seen.has(id)) {
        seen.add(id);
        ordered.push(p);
      }
    }
    for (const p of rawList) {
      if (!seen.has(p.identifier)) {
        seen.add(p.identifier);
        ordered.push(p);
      }
    }

    prompts = ordered.map((p, idx) => {
      const id = String(p.identifier || `entry_${idx}`);
      const enabled = orderMap.has(id)
        ? orderMap.get(id)!
        : typeof p.enabled === 'boolean'
          ? p.enabled
          : true;
      const isMarker = p.marker === true || (ST_MARKER_IDS.has(id) && !String(p.content || '').trim());
      return {
        identifier: id,
        name: String(p.name || id).trim(),
        role: normalizeRole(p.role),
        content: String(p.content || ''),
        enabled,
        ...(isMarker ? { marker: true } : {}),
        ...(typeof p.injection_position === 'number' ? { injectionPosition: p.injection_position } : {}),
        ...(typeof p.injection_depth === 'number' ? { injectionDepth: p.injection_depth } : {}),
      };
    });
  } else if (typeof obj.systemPrompt === 'string' || typeof obj.system_prompt === 'string' || typeof obj.content === 'string') {
    const text = String(obj.systemPrompt ?? obj.system_prompt ?? obj.content ?? '').trim();
    if (text) {
      prompts = [{
        identifier: 'main',
        name,
        role: 'system',
        content: text,
        enabled: true,
      }];
    }
  }

  if (!prompts.length) {
    throw new Error('这份文件里没有找到可用的 prompts 条目');
  }

  return {
    id: uid(),
    name,
    importedAt: Date.now(),
    prompts,
    sampling,
  };
}

/** 替换酒馆常见变量占位符 */
export function replaceStMacros(text: string, vars: PresetRenderVars): string {
  return String(text || '')
    .replace(/\{\{\s*char\s*\}\}/gi, vars.charName || '角色')
    .replace(/\{\{\s*user\s*\}\}/gi, vars.userName || '我')
    .replace(/\{\{\s*description\s*\}\}/gi, vars.charDescription || '')
    .replace(/\{\{\s*personality\s*\}\}/gi, vars.charPersonality || '')
    .replace(/\{\{\s*scenario\s*\}\}/gi, vars.scenario || '')
    .replace(/\{\{\s*persona\s*\}\}/gi, vars.personaDescription || '')
    .replace(/\{\{\s*trim\s*\}\}/gi, '');
}

/** 将预设里启用的非 marker 条目提取为纯文本（给全局附加提示词槽用） */
export function compilePresetToText(preset: StPreset, vars?: Partial<PresetRenderVars>): string {
  const parts: string[] = [];
  for (const p of preset.prompts) {
    if (!p.enabled || p.marker) continue;
    let content = p.content.trim();
    if (!content) continue;
    if (vars) {
      content = replaceStMacros(content, {
        charName: vars.charName || '{{char}}',
        userName: vars.userName || '{{user}}',
        charDescription: vars.charDescription,
        charPersonality: vars.charPersonality,
        scenario: vars.scenario,
        personaDescription: vars.personaDescription,
      });
    }
    parts.push(content);
  }
  return parts.join('\n\n').trim();
}

/** 按预设顺序编译番外小剧场请求的消息列表（保留角色卡/人设/场景在正确槽位） */
export function compilePresetMessages(
  preset: StPreset | null,
  vars: PresetRenderVars,
  storyTurns: { role: 'user' | 'assistant'; content: string }[],
  baseInstruction: string,
): { role: StRole; content: string }[] {
  const cardBlocks: { key: string; label: string; text: string }[] = [
    { key: 'worldInfoBefore', label: '世界观与设定', text: (vars.worldInfo || '').trim() },
    { key: 'charDescription', label: `角色档案（${vars.charName}）`, text: (vars.charDescription || '').trim() },
    { key: 'charPersonality', label: '性格补充', text: (vars.charPersonality || '').trim() },
    { key: 'personaDescription', label: `读者/用户人设（${vars.userName}）`, text: (vars.personaDescription || '').trim() },
    { key: 'scenario', label: '本次番外场景 / 设定', text: (vars.scenario || '').trim() },
    { key: 'dialogueExamples', label: '语气示例', text: (vars.dialogueExamples || '').trim() },
  ];
  const cardByKey = new Map(cardBlocks.map(b => [b.key, b]));
  const usedKeys = new Set<string>();
  const messages: { role: StRole; content: string }[] = [];

  if (preset) {
    let historyInserted = false;
    const afterHistory: { role: StRole; content: string }[] = [];
    for (const p of preset.prompts) {
      if (!p.enabled) continue;
      if (p.identifier === 'chatHistory') {
        if (!historyInserted) {
          historyInserted = true;
        }
        continue;
      }
      if (p.marker) {
        const block = cardByKey.get(p.identifier);
        if (block?.text) {
          usedKeys.add(block.key);
          const msg = { role: 'system' as StRole, content: `### ${block.label}\n${block.text}` };
          if (historyInserted) afterHistory.push(msg); else messages.push(msg);
        }
        continue;
      }
      const rendered = replaceStMacros(p.content, vars).trim();
      if (!rendered) continue;
      const msg = { role: p.role, content: rendered };
      if (historyInserted) afterHistory.push(msg); else messages.push(msg);
    }

    // 没被 marker 消费的角色/人设/场景信息自动补进 system
    const leftovers = cardBlocks
      .filter(b => b.text && !usedKeys.has(b.key))
      .map(b => `### ${b.label}\n${b.text}`);
    if (leftovers.length) {
      messages.push({ role: 'system', content: leftovers.join('\n\n') });
    }
    if (baseInstruction.trim()) {
      messages.push({ role: 'system', content: baseInstruction.trim() });
    }
    for (const t of storyTurns) {
      messages.push({ role: t.role, content: t.content });
    }
    for (const tail of afterHistory) {
      messages.push(tail);
    }
    return messages;
  }

  // 无预设：用干净默认结构组装
  const sysParts = [
    baseInstruction.trim(),
    ...cardBlocks.filter(b => b.text).map(b => `### ${b.label}\n${b.text}`),
  ].filter(Boolean);
  if (sysParts.length) {
    messages.push({ role: 'system', content: sysParts.join('\n\n') });
  }
  for (const t of storyTurns) {
    messages.push({ role: t.role, content: t.content });
  }
  return messages;
}

/* ───────── 本机存储（预设库 + 全局可选附加提示词槽） ───────── */

export function loadStPresets(): StPreset[] {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_PRESETS_KEY) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export function saveStPresets(list: StPreset[]): void {
  try {
    localStorage.setItem(LS_PRESETS_KEY, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

export function loadActiveStPresetId(): string {
  try {
    return localStorage.getItem(LS_ACTIVE_PRESET_KEY) || '';
  } catch {
    return '';
  }
}

export function saveActiveStPresetId(id: string): void {
  try {
    if (id) localStorage.setItem(LS_ACTIVE_PRESET_KEY, id);
    else localStorage.removeItem(LS_ACTIVE_PRESET_KEY);
  } catch {
    /* ignore */
  }
}

export function loadGlobalCustomPrompt(): GlobalCustomPromptState {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_GLOBAL_PROMPT_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return { enabled: false, text: '' };
    return {
      enabled: raw.enabled === true,
      text: typeof raw.text === 'string' ? raw.text : '',
      sourceName: typeof raw.sourceName === 'string' ? raw.sourceName : undefined,
      updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : undefined,
    };
  } catch {
    return { enabled: false, text: '' };
  }
}

export function saveGlobalCustomPrompt(state: GlobalCustomPromptState): void {
  try {
    if (!state.text.trim() && !state.enabled) {
      localStorage.removeItem(LS_GLOBAL_PROMPT_KEY);
      return;
    }
    localStorage.setItem(
      LS_GLOBAL_PROMPT_KEY,
      JSON.stringify({
        enabled: !!state.enabled,
        text: state.text,
        sourceName: state.sourceName,
        updatedAt: Date.now(),
      }),
    );
  } catch {
    /* ignore */
  }
}

export function clearGlobalCustomPrompt(): void {
  try {
    localStorage.removeItem(LS_GLOBAL_PROMPT_KEY);
  } catch {
    /* ignore */
  }
}

/** 聊天主提示词调用：关闭或留空时返回空串，完全零影响 */
export function getGlobalCustomPromptText(): string {
  const s = loadGlobalCustomPrompt();
  if (!s.enabled) return '';
  return s.text.trim();
}

/* ───────── 精简日常背景开关（普通聊天少报备、保留主动消息的日常点缀） ───────── */

const LS_SLIM_DAILY_BG_KEY = 'sully_slim_daily_bg_v1';

export function isSlimDailyBgEnabled(): boolean {
  try { return localStorage.getItem(LS_SLIM_DAILY_BG_KEY) === '1'; } catch { return false; }
}

export function setSlimDailyBgEnabled(on: boolean): void {
  try {
    if (on) localStorage.setItem(LS_SLIM_DAILY_BG_KEY, '1');
    else localStorage.removeItem(LS_SLIM_DAILY_BG_KEY);
  } catch { /* ignore */ }
}
