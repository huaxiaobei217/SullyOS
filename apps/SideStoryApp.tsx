/**
 * 番外小剧场（个人二改）：
 * - 专门用来写和读独立番外 / AU / 平行世界小剧场，不污染主聊天上下文（也可按需勾选带入最近聊天）。
 * - 完整支持导入酒馆（SillyTavern）预设 JSON：保留提示词顺序、role、marker 与采样参数，
 *   可逐条开关/编辑内容；不内置任何预设或破限词，全部由用户自己导入与随时更换。
 * - 支持一键把当前启用的预设设为「全局附加提示词」（或随时清空），方便统一管理与替换。
 * - 支持重 roll（保留历史版本左右翻）、续写、编辑任意段落、停下、导出 TXT、独立选 API 预设。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useOS } from '../context/OSContext';
import { safeFetchJson, extractContent } from '../utils/safeApi';
import { loadCharacterContextMessages } from '../utils/chatContextRange';
import { getAppApiChoice, setAppApiChoice, resolveAppApi, appApiOptions } from '../utils/appApiChoice';
import {
  parseStPreset,
  loadStPresets,
  saveStPresets,
  loadActiveStPresetId,
  saveActiveStPresetId,
  compilePresetMessages,
  compilePresetToText,
  loadGlobalCustomPrompt,
  saveGlobalCustomPrompt,
  clearGlobalCustomPrompt,
  type StPreset,
  type StPromptEntry,
} from '../utils/stPreset';
import { shareOrDownloadBlob } from '../utils/shareExport';
import type { APIConfig, CharacterProfile } from '../types';

const C = {
  bg: '#f5f3ef',
  card: '#ffffff',
  ink: '#1f1d1a',
  muted: '#8a857c',
  faint: '#c4beb3',
  line: '#e9e4da',
  accent: '#7c5cbf',
  soft: '#f0ebf9',
  warn: '#c2603d',
  ok: '#3f8f6b',
};

const LS_STORIES = 'sully_side_stories_v1';
const APP_API_KEY = 'side_story';

interface StoryTurn {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  alts?: string[];
  alt?: number;
  error?: string;
  at: number;
}

interface SideStory {
  id: string;
  title: string;
  charId: string;
  charName: string;
  scenario: string;
  presetId: string;
  lengthHint: 'short' | 'medium' | 'long';
  useRecentChat: boolean;
  turns: StoryTurn[];
  createdAt: number;
  updatedAt: number;
}

const uid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const loadStories = (): SideStory[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_STORIES) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
};
const saveStories = (list: SideStory[]) => {
  try {
    localStorage.setItem(LS_STORIES, JSON.stringify(list));
  } catch {
    /* ignore */
  }
};

const showAlt = (t: StoryTurn, idx: number): StoryTurn => {
  const alts = t.alts?.length ? t.alts : [t.text];
  const i = Math.max(0, Math.min(alts.length - 1, idx));
  return { ...t, alts, alt: i, text: alts[i] };
};

const LENGTH_LABEL: Record<SideStory['lengthHint'], string> = {
  short: '短篇（约 600–900 字）',
  medium: '中篇（约 1200–1800 字）',
  long: '长篇（约 2200–3200 字）',
};

const LENGTH_TOKENS: Record<SideStory['lengthHint'], number> = {
  short: 1400,
  medium: 2600,
  long: 4200,
};

const MOOD_CHIPS = ['现代日常', '校园 AU', '职场', '古风', '雨夜', '重逢', '旅行', '睡前', '悬疑', '微甜'];

const getCharDescription = (char: CharacterProfile | undefined): string => {
  if (!char) return '';
  const c = char as any;
  return [c.description, c.systemPrompt, c.bio, c.personality].filter(v => typeof v === 'string' && v.trim()).join('\n\n').trim();
};

const getCharPersonaExtra = (char: CharacterProfile | undefined): string => {
  if (!char) return '';
  const c = char as any;
  return typeof c.personality === 'string' ? c.personality.trim() : '';
};

const cleanModelText = (raw: string): string =>
  String(raw || '')
    .replace(/<(think|thinking|reasoning)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .trim();

const Btn: React.FC<React.ButtonHTMLAttributes<HTMLButtonElement> & { tone?: 'solid' | 'soft' | 'ghost' | 'warn'; small?: boolean }> = ({
  tone = 'soft',
  small,
  className = '',
  style,
  ...p
}) => (
  <button
    {...p}
    className={`${small ? 'text-[11px] px-2.5 py-1' : 'text-[12px] px-3 py-1.5'} rounded-full active:scale-[0.97] transition disabled:opacity-40 ${className}`}
    style={{
      ...(tone === 'solid'
        ? { background: C.ink, color: '#fff' }
        : tone === 'soft'
          ? { background: C.soft, color: C.accent }
          : tone === 'warn'
            ? { background: '#fceee8', color: C.warn }
            : { background: 'transparent', color: C.muted, border: `1px solid ${C.line}` }),
      ...style,
    }}
  />
);

const inputSty: React.CSSProperties = {
  background: '#faf8f4',
  border: `1px solid ${C.line}`,
  color: C.ink,
};

const SideStoryApp: React.FC = () => {
  const { closeApp, characters, activeCharacterId, userProfile, apiConfig, apiPresets, addToast } = useOS();

  const [tab, setTab] = useState<'write' | 'preset' | 'library'>('write');
  const [apiChoice, setApiChoice] = useState<string>(() => getAppApiChoice(APP_API_KEY));
  const [presets, setPresets] = useState<StPreset[]>(() => loadStPresets());
  const [activePresetId, setActivePresetId] = useState<string>(() => loadActiveStPresetId());
  const [globalState, setGlobalState] = useState(() => loadGlobalCustomPrompt());
  const [stories, setStories] = useState<SideStory[]>(() => loadStories());

  // 当前正在编辑/阅读的番外
  const defaultCharId = activeCharacterId || characters[0]?.id || '';
  const [currentId, setCurrentId] = useState<string>('');
  const [charId, setCharId] = useState<string>(defaultCharId);
  const [title, setTitle] = useState('');
  const [scenario, setScenario] = useState('');
  const [lengthHint, setLengthHint] = useState<SideStory['lengthHint']>('medium');
  const [useRecentChat, setUseRecentChat] = useState(false);
  const [turns, setTurns] = useState<StoryTurn[]>([]);
  const [promptInput, setPromptInput] = useState('');
  const [generating, setGenerating] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  // 编辑单条段落
  const [editingTurnId, setEditingTurnId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  // 预设管理 UI 状态
  const [expandedPresetId, setExpandedPresetId] = useState<string>('');
  const [editingEntry, setEditingEntry] = useState<{ presetId: string; identifier: string; text: string } | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // 存档筛选
  const [libCharFilter, setLibCharFilter] = useState<string>('all');

  const selectedChar = useMemo(
    () => characters.find(c => c.id === charId) || characters[0],
    [characters, charId],
  );
  const activePreset = useMemo(
    () => presets.find(p => p.id === activePresetId) || null,
    [presets, activePresetId],
  );
  const effectiveApi: APIConfig = useMemo(
    () => resolveAppApi(apiConfig, apiPresets, apiChoice),
    [apiConfig, apiPresets, apiChoice],
  );
  const apiOptions = useMemo(() => appApiOptions(apiConfig, apiPresets), [apiConfig, apiPresets]);

  useEffect(() => {
    saveStPresets(presets);
  }, [presets]);
  useEffect(() => {
    saveActiveStPresetId(activePresetId);
  }, [activePresetId]);
  useEffect(() => {
    saveStories(stories);
  }, [stories]);

  const persistCurrentStory = (nextTurns: StoryTurn[], override?: Partial<SideStory>) => {
    const now = Date.now();
    const id = override?.id || currentId || uid();
    if (!currentId) setCurrentId(id);
    const derivedTitle =
      (override?.title ?? title).trim() ||
      scenario.trim().slice(0, 18) ||
      nextTurns.find(t => t.role === 'user')?.text.slice(0, 18) ||
      '未命名番外';
    const record: SideStory = {
      id,
      title: derivedTitle,
      charId: selectedChar?.id || charId,
      charName: selectedChar?.name || '角色',
      scenario,
      presetId: activePresetId,
      lengthHint,
      useRecentChat,
      turns: nextTurns,
      createdAt: override?.createdAt || now,
      updatedAt: now,
    };
    setStories(prev => {
      const idx = prev.findIndex(s => s.id === id);
      if (idx >= 0) {
        const copy = prev.slice();
        copy[idx] = { ...record, createdAt: prev[idx].createdAt };
        return copy;
      }
      return [record, ...prev];
    });
  };

  const resetDraft = () => {
    abortRef.current?.abort();
    setGenerating(false);
    setCurrentId('');
    setTitle('');
    setScenario('');
    setTurns([]);
    setPromptInput('');
    setEditingTurnId(null);
  };

  const openStory = (s: SideStory) => {
    abortRef.current?.abort();
    setGenerating(false);
    setCurrentId(s.id);
    setCharId(s.charId || defaultCharId);
    setTitle(s.title);
    setScenario(s.scenario);
    setLengthHint(s.lengthHint || 'medium');
    setUseRecentChat(!!s.useRecentChat);
    setTurns(s.turns || []);
    if (s.presetId && presets.some(p => p.id === s.presetId)) {
      setActivePresetId(s.presetId);
    }
    setTab('write');
  };

  const deleteStory = (id: string) => {
    setStories(prev => prev.filter(s => s.id !== id));
    if (currentId === id) resetDraft();
    addToast('已删除这份番外', 'info');
  };

  const exportStoryTxt = async (s?: SideStory) => {
    const targetTurns = s ? s.turns : turns;
    if (!targetTurns.length) {
      addToast('还没有内容可导出', 'info');
      return;
    }
    const tName = (s ? s.title : title.trim()) || '番外小剧场';
    const cName = s ? s.charName : (selectedChar?.name || '角色');
    const sc = s ? s.scenario : scenario;
    const lines = [
      `《${tName}》`,
      `角色：${cName}`,
      sc.trim() ? `设定：${sc.trim()}` : '',
      '────────────────────',
      '',
      ...targetTurns.map(t => (t.role === 'user' ? `【指令 / 剧情走向】\n${t.text}\n` : `${t.text}\n`)),
    ].filter(x => x !== null);
    await shareOrDownloadBlob({
      blob: new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' }),
      fileName: `${tName.replace(/[\\/:*?"<>|]/g, '_')}.txt`,
      shareTitle: tName,
      preferDownloadOnWeb: true,
    });
  };

  /* ───────── 调模型生成 ───────── */
  const callStoryModel = async (storyTurns: StoryTurn[], signal: AbortSignal): Promise<string> => {
    if (!effectiveApi?.baseUrl || !effectiveApi.model) {
      throw new Error('先在「设置 → API」或右上角配好可用的聊天 API');
    }

    let recentSnippet = '';
    if (useRecentChat && selectedChar) {
      try {
        const msgs = await loadCharacterContextMessages(selectedChar);
        const tail = msgs.slice(-14).filter(m => m.type === 'text' && typeof m.content === 'string' && m.content.trim());
        if (tail.length) {
          recentSnippet = tail
            .map(m => `${m.role === 'user' ? (userProfile?.name || '我') : selectedChar.name}：${String(m.content).slice(0, 180)}`)
            .join('\n');
        }
      } catch {
        /* 读不到就跳过 */
      }
    }

    const baseInstruction = [
      `现在是独立的「番外小剧场」模式，不影响主聊天记录。`,
      `请以细腻、有画面感的小说/剧场文风创作，贴合角色性格与语气，节奏自然，不要写大纲、前言或出戏解释。`,
      `本段篇幅参考：${LENGTH_LABEL[lengthHint]}。`,
      recentSnippet ? `\n参考的近期聊天记忆：\n${recentSnippet}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const messages = compilePresetMessages(
      activePreset,
      {
        charName: selectedChar?.name || '角色',
        userName: userProfile?.name || '我',
        charDescription: getCharDescription(selectedChar),
        charPersonality: getCharPersonaExtra(selectedChar),
        scenario: scenario.trim(),
        personaDescription: userProfile?.bio || '',
      },
      storyTurns.filter(t => !t.error && t.text.trim()).map(t => ({ role: t.role, content: t.text })),
      baseInstruction,
    );

    const sampling = activePreset?.sampling || {};
    const maxTokens = Math.max(LENGTH_TOKENS[lengthHint], sampling.max_tokens || 0);
    const body: Record<string, any> = {
      model: effectiveApi.model,
      messages,
      stream: false,
      max_tokens: maxTokens,
      temperature: sampling.temperature ?? 0.85,
    };
    if (sampling.top_p !== undefined) body.top_p = sampling.top_p;
    if (sampling.frequency_penalty !== undefined) body.frequency_penalty = sampling.frequency_penalty;
    if (sampling.presence_penalty !== undefined) body.presence_penalty = sampling.presence_penalty;

    const data = await safeFetchJson(
      `${effectiveApi.baseUrl.replace(/\/+$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${effectiveApi.apiKey || 'sk-none'}`,
        },
        body: JSON.stringify(body),
        signal,
      },
      0,
      0,
      { appName: '番外小剧场', purpose: '生成番外' },
    );
    const text = cleanModelText(extractContent(data));
    if (!text) throw new Error('模型返回为空，换个预设或重试试试');
    return text;
  };

  const runGenerate = async (nextTurns: StoryTurn[], mode: 'append' | 'reroll', targetId?: string) => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setGenerating(true);

    try {
      const text = await callStoryModel(nextTurns, ctrl.signal);
      if (ctrl.signal.aborted) return;

      let updated: StoryTurn[];
      if (mode === 'reroll' && targetId) {
        updated = nextTurns.map(t => {
          if (t.id !== targetId) return t;
          const prevAlts = t.alts?.length ? t.alts : (t.text && !t.error ? [t.text] : []);
          const alts = [...prevAlts, text];
          return { ...t, text, alts, alt: alts.length - 1, error: undefined, at: Date.now() };
        });
      } else {
        updated = [
          ...nextTurns,
          { id: uid(), role: 'assistant', text, alts: [text], alt: 0, at: Date.now() },
        ];
      }
      setTurns(updated);
      persistCurrentStory(updated);
      setTimeout(() => scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }), 80);
    } catch (e: any) {
      if (ctrl.signal.aborted) return;
      const msg = String(e?.message || e || '生成失败');
      if (mode === 'reroll' && targetId) {
        setTurns(prev => prev.map(t => (t.id === targetId ? { ...t, error: msg } : t)));
      } else {
        const failed = [
          ...nextTurns,
          { id: uid(), role: 'assistant' as const, text: '', error: msg, at: Date.now() },
        ];
        setTurns(failed);
        persistCurrentStory(failed);
      }
      addToast(msg, 'error');
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      setGenerating(false);
    }
  };

  const handleSend = () => {
    const clean = promptInput.trim();
    if (!clean && !scenario.trim() && !turns.length) {
      addToast('先写一句番外设定或想看什么剧情吧', 'info');
      return;
    }
    const userText = clean || (turns.length ? '继续往下写，自然推进情节和对话。' : `根据设定开始写这篇番外：${scenario.trim()}`);
    const nextTurns: StoryTurn[] = [...turns, { id: uid(), role: 'user', text: userText, at: Date.now() }];
    setTurns(nextTurns);
    setPromptInput('');
    void runGenerate(nextTurns, 'append');
  };

  const handleContinue = () => {
    const nextTurns: StoryTurn[] = [
      ...turns,
      { id: uid(), role: 'user', text: promptInput.trim() || '继续往下写，保持人物性格和文风衔接。', at: Date.now() },
    ];
    setTurns(nextTurns);
    setPromptInput('');
    void runGenerate(nextTurns, 'append');
  };

  const rerollAssistant = (turnId: string) => {
    const idx = turns.findIndex(t => t.id === turnId);
    if (idx < 0) return;
    const base = turns.slice(0, idx);
    // 用单独的上下文只发前面 turns，但更新目标 turnId 的 alts
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setGenerating(true);
    callStoryModel(base, ctrl.signal)
      .then(text => {
        if (ctrl.signal.aborted) return;
        const updated = turns.map(t => {
          if (t.id !== turnId) return t;
          const prevAlts = t.alts?.length ? t.alts : (t.text && !t.error ? [t.text] : []);
          const alts = [...prevAlts, text];
          return { ...t, text, alts, alt: alts.length - 1, error: undefined, at: Date.now() };
        });
        setTurns(updated);
        persistCurrentStory(updated);
      })
      .catch((e: any) => {
        if (ctrl.signal.aborted) return;
        addToast(String(e?.message || e || '重 roll 失败'), 'error');
      })
      .finally(() => {
        if (abortRef.current === ctrl) abortRef.current = null;
        setGenerating(false);
      });
  };

  const saveTurnEdit = (turnId: string, regenAfter = false) => {
    const idx = turns.findIndex(t => t.id === turnId);
    if (idx < 0) return;
    const nextText = editingText.trim();
    const updated = turns.map((t, i) => {
      if (i !== idx) return t;
      if (t.role === 'assistant') {
        const alts = t.alts?.length ? t.alts.slice() : [t.text];
        const a = Math.max(0, Math.min(alts.length - 1, t.alt || 0));
        alts[a] = nextText;
        return { ...t, text: nextText, alts, alt: a, error: undefined };
      }
      return { ...t, text: nextText };
    });
    setEditingTurnId(null);
    setEditingText('');
    if (regenAfter && updated[idx].role === 'user') {
      const sliced = updated.slice(0, idx + 1);
      setTurns(sliced);
      void runGenerate(sliced, 'append');
    } else {
      setTurns(updated);
      persistCurrentStory(updated);
    }
  };

  /* ───────── 酒馆预设导入与管理 ───────── */
  const importPresetFromText = (raw: string, fallbackName: string) => {
    try {
      const parsed = parseStPreset(raw, fallbackName);
      setPresets(prev => [parsed, ...prev]);
      setActivePresetId(parsed.id);
      setExpandedPresetId(parsed.id);
      setPasteText('');
      setPasteOpen(false);
      addToast(`已导入预设「${parsed.name}」（${parsed.prompts.length} 条）`, 'success');
    } catch (e: any) {
      addToast(e?.message || '导入失败', 'error');
    }
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const text = await file.text();
    importPresetFromText(text, file.name);
  };

  const togglePresetEntry = (presetId: string, identifier: string) => {
    setPresets(prev =>
      prev.map(p =>
        p.id !== presetId
          ? p
          : {
              ...p,
              prompts: p.prompts.map(item =>
                item.identifier === identifier ? { ...item, enabled: !item.enabled } : item,
              ),
            },
      ),
    );
  };

  const saveEntryEdit = () => {
    if (!editingEntry) return;
    setPresets(prev =>
      prev.map(p =>
        p.id !== editingEntry.presetId
          ? p
          : {
              ...p,
              prompts: p.prompts.map(item =>
                item.identifier === editingEntry.identifier ? { ...item, content: editingEntry.text } : item,
              ),
            },
      ),
    );
    setEditingEntry(null);
    addToast('条目已保存', 'success');
  };

  const deletePreset = (id: string) => {
    setPresets(prev => prev.filter(p => p.id !== id));
    if (activePresetId === id) setActivePresetId('');
    if (expandedPresetId === id) setExpandedPresetId('');
    addToast('已删除预设', 'info');
  };

  const applyPresetToGlobal = (preset: StPreset) => {
    const compiled = compilePresetToText(preset);
    if (!compiled) {
      addToast('这个预设里没有已启用的正文条目', 'info');
      return;
    }
    const next = { enabled: true, text: compiled, sourceName: preset.name, updatedAt: Date.now() };
    saveGlobalCustomPrompt(next);
    setGlobalState(next);
    addToast(`已将「${preset.name}」设为全局附加提示词`, 'success');
  };

  const handleClearGlobal = () => {
    clearGlobalCustomPrompt();
    setGlobalState({ enabled: false, text: '' });
    addToast('已清空全局附加提示词', 'info');
  };

  const filteredStories = useMemo(
    () => (libCharFilter === 'all' ? stories : stories.filter(s => s.charId === libCharFilter)),
    [stories, libCharFilter],
  );

  return (
    <div className="h-full w-full flex flex-col overflow-hidden" style={{ background: C.bg, color: C.ink }}>
      {/* 顶栏 */}
      <div
        className="flex items-center justify-between px-4 pb-2.5 flex-shrink-0"
        style={{ paddingTop: 'max(var(--chrome-top, 14px), 14px)', borderBottom: `1px solid ${C.line}`, background: C.card }}
      >
        <button onClick={closeApp} className="text-[13px] px-1 py-1" style={{ color: C.muted }}>
          ← 返回
        </button>
        <div className="text-[15px] font-semibold tracking-tight">番外小剧场</div>
        <select
          value={apiChoice}
          onChange={e => {
            setApiChoice(e.target.value);
            setAppApiChoice(APP_API_KEY, e.target.value);
          }}
          className="text-[11px] rounded-full px-2.5 py-1 max-w-[110px] truncate outline-none"
          style={{ background: '#f1eee8', color: C.ink, border: `1px solid ${C.line}` }}
          title="番外专用 API（可选）"
        >
          {apiOptions.map(o => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </div>

      {/* 标签栏 */}
      <div className="flex gap-2 px-4 py-2.5 flex-shrink-0" style={{ background: C.card, borderBottom: `1px solid ${C.line}` }}>
        {([
          ['write', '剧场写作'],
          ['preset', `酒馆预设${presets.length ? ` (${presets.length})` : ''}`],
          ['library', `存档${stories.length ? ` (${stories.length})` : ''}`],
        ] as const).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className="text-[12px] px-3 py-1 rounded-full transition"
            style={{
              background: tab === k ? C.ink : 'transparent',
              color: tab === k ? '#fff' : C.muted,
              border: tab === k ? 'none' : `1px solid ${C.line}`,
            }}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 内容区 */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
        {/* ───────── 剧场写作 ───────── */}
        {tab === 'write' && (
          <>
            <div className="rounded-2xl p-3.5 space-y-2.5" style={{ background: C.card, border: `1px solid ${C.line}` }}>
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0 flex-1">
                  <span className="text-[11px] flex-shrink-0" style={{ color: C.muted }}>角色</span>
                  <select
                    value={selectedChar?.id || ''}
                    onChange={e => setCharId(e.target.value)}
                    className="text-[12.5px] font-medium rounded-lg px-2 py-1 flex-1 min-w-0 outline-none"
                    style={inputSty}
                  >
                    {characters.map(c => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
                <Btn small tone="ghost" onClick={resetDraft}>新开一篇</Btn>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] flex-shrink-0" style={{ color: C.muted }}>预设</span>
                <select
                  value={activePresetId}
                  onChange={e => setActivePresetId(e.target.value)}
                  className="text-[12px] rounded-lg px-2 py-1 flex-1 min-w-0 outline-none"
                  style={inputSty}
                >
                  <option value="">不用预设（只按角色卡 + 你的设定）</option>
                  {presets.map(p => (
                    <option key={p.id} value={p.id}>
                      {p.name}（{p.prompts.filter(x => x.enabled).length} 条启用）
                    </option>
                  ))}
                </select>
                <Btn small tone="soft" onClick={() => setTab('preset')}>导入</Btn>
              </div>

              <input
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder="番外标题（可留空，会自动取）"
                className="w-full rounded-xl px-3 py-1.5 text-[12.5px] outline-none"
                style={inputSty}
              />

              <textarea
                value={scenario}
                onChange={e => setScenario(e.target.value)}
                rows={2}
                placeholder="世界观 / 场景 / AU 设定（例如：雨夜被困在旧书店、互不相识的大学同学…）"
                className="w-full rounded-xl px-3 py-2 text-[12.5px] outline-none resize-none"
                style={inputSty}
              />

              <div className="flex flex-wrap gap-1.5">
                {MOOD_CHIPS.map(chip => (
                  <button
                    key={chip}
                    onClick={() => setScenario(s => (s.includes(chip) ? s : [s.trim(), chip].filter(Boolean).join('、')))}
                    className="text-[10.5px] px-2 py-0.5 rounded-full"
                    style={{ background: '#f3f0ea', color: C.muted }}
                  >
                    + {chip}
                  </button>
                ))}
              </div>

              <div className="flex items-center justify-between flex-wrap gap-2 pt-0.5">
                <div className="flex gap-1.5">
                  {(['short', 'medium', 'long'] as const).map(k => (
                    <button
                      key={k}
                      onClick={() => setLengthHint(k)}
                      className="text-[11px] px-2.5 py-0.5 rounded-full"
                      style={{
                        background: lengthHint === k ? C.soft : 'transparent',
                        color: lengthHint === k ? C.accent : C.muted,
                        border: `1px solid ${lengthHint === k ? 'transparent' : C.line}`,
                      }}
                    >
                      {k === 'short' ? '短篇' : k === 'medium' ? '中篇' : '长篇'}
                    </button>
                  ))}
                </div>
                <label className="flex items-center gap-1.5 text-[11px]" style={{ color: C.muted }}>
                  <input type="checkbox" checked={useRecentChat} onChange={e => setUseRecentChat(e.target.checked)} />
                  参考近期聊天
                </label>
              </div>
            </div>

            {/* 正文与回合 */}
            <div className="space-y-3 pb-2">
              {turns.length === 0 && (
                <div className="rounded-2xl p-6 text-center text-[12.5px]" style={{ color: C.muted, border: `1px dashed ${C.line}` }}>
                  先选角色（可选导入酒馆预设），写下你的番外脑洞，点下面「开始写」就能开吃 ✨
                </div>
              )}

              {turns.map((t, idx) => {
                const isEditing = editingTurnId === t.id;
                const altCount = t.alts?.length || 1;
                const altIdx = t.alt || 0;
                return (
                  <div
                    key={t.id}
                    className="rounded-2xl p-3.5 space-y-2"
                    style={{
                      background: t.role === 'user' ? '#efecf7' : C.card,
                      border: `1px solid ${t.error ? '#efc9bc' : C.line}`,
                    }}
                  >
                    <div className="flex items-center justify-between text-[10.5px]" style={{ color: C.muted }}>
                      <span>{t.role === 'user' ? '你的导演指令' : `${selectedChar?.name || '角色'} · 番外正文`}</span>
                      <div className="flex items-center gap-1.5">
                        {t.role === 'assistant' && altCount > 1 && (
                          <span className="inline-flex items-center gap-1">
                            <button onClick={() => setTurns(prev => prev.map(x => (x.id === t.id ? showAlt(x, altIdx - 1) : x)))}>‹</button>
                            <span>{altIdx + 1}/{altCount}</span>
                            <button onClick={() => setTurns(prev => prev.map(x => (x.id === t.id ? showAlt(x, altIdx + 1) : x)))}>›</button>
                          </span>
                        )}
                        <button onClick={() => { setEditingTurnId(t.id); setEditingText(t.text); }}>编辑</button>
                        {t.text && (
                          <button
                            onClick={() => {
                              navigator.clipboard?.writeText(t.text).then(() => addToast('已复制', 'success')).catch(() => {});
                            }}
                          >
                            复制
                          </button>
                        )}
                        <button
                          onClick={() => {
                            const updated = turns.filter(x => x.id !== t.id);
                            setTurns(updated);
                            persistCurrentStory(updated);
                          }}
                        >
                          删
                        </button>
                      </div>
                    </div>

                    {isEditing ? (
                      <div className="space-y-2">
                        <textarea
                          value={editingText}
                          onChange={e => setEditingText(e.target.value)}
                          rows={t.role === 'assistant' ? 8 : 3}
                          className="w-full rounded-xl px-3 py-2 text-[13px] leading-relaxed outline-none"
                          style={inputSty}
                        />
                        <div className="flex gap-2 justify-end">
                          <Btn small tone="ghost" onClick={() => setEditingTurnId(null)}>取消</Btn>
                          <Btn small tone="soft" onClick={() => saveTurnEdit(t.id, false)}>只改字</Btn>
                          {t.role === 'user' && (
                            <Btn small tone="solid" onClick={() => saveTurnEdit(t.id, true)}>改完重写</Btn>
                          )}
                        </div>
                      </div>
                    ) : t.error && !t.text ? (
                      <div className="text-[12px]" style={{ color: C.warn }}>
                        {t.error}
                        <div className="mt-2">
                          <Btn small tone="warn" disabled={generating} onClick={() => rerollAssistant(t.id)}>重试</Btn>
                        </div>
                      </div>
                    ) : (
                      <div className="text-[13.5px] leading-[1.85] whitespace-pre-wrap break-words" style={{ color: C.ink }}>
                        {t.text}
                      </div>
                    )}

                    {!isEditing && t.role === 'assistant' && (
                      <div className="flex items-center justify-end gap-2 pt-1">
                        {t.error && <span className="text-[10.5px]" style={{ color: C.warn }}>{t.error}</span>}
                        <Btn small tone="ghost" disabled={generating} onClick={() => rerollAssistant(t.id)}>↻ 重 roll</Btn>
                        {idx === turns.length - 1 && (
                          <Btn small tone="soft" disabled={generating} onClick={handleContinue}>继续写</Btn>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {turns.length > 0 && (
                <div className="flex justify-end gap-2">
                  <Btn small tone="ghost" onClick={() => void exportStoryTxt()}>导出 TXT</Btn>
                </div>
              )}
              <div ref={scrollEndRef} />
            </div>
          </>
        )}

        {/* ───────── 酒馆预设 ───────── */}
        {tab === 'preset' && (
          <div className="space-y-3">
            {/* 全局附加提示词槽（默认空、无内置） */}
            <div className="rounded-2xl p-3.5 space-y-2" style={{ background: C.card, border: `1px solid ${C.line}` }}>
              <div className="flex items-center justify-between">
                <div>
                  <div className="text-[13px] font-semibold">全局附加提示词（聊天通用）</div>
                  <div className="text-[10.5px]" style={{ color: C.muted }}>
                    {globalState.text.trim()
                      ? `${globalState.enabled ? '已启用' : '已暂停'} · ${globalState.sourceName || '自定义'}（${globalState.text.trim().length} 字）`
                      : '默认为空，不内置任何破限词；可点下方预设「设为全局」随时切换'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  {globalState.text.trim() && (
                    <>
                      <Btn
                        small
                        tone={globalState.enabled ? 'soft' : 'ghost'}
                        onClick={() => {
                          const next = { ...globalState, enabled: !globalState.enabled };
                          saveGlobalCustomPrompt(next);
                          setGlobalState(next);
                        }}
                      >
                        {globalState.enabled ? '开' : '关'}
                      </Btn>
                      <Btn small tone="warn" onClick={handleClearGlobal}>清空</Btn>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* 导入区 */}
            <div className="rounded-2xl p-3.5 space-y-2.5" style={{ background: C.card, border: `1px solid ${C.line}` }}>
              <div className="text-[13px] font-semibold">导入酒馆预设 (.json)</div>
              <div className="text-[11px] leading-relaxed" style={{ color: C.muted }}>
                支持 SillyTavern Chat Completion 预设 JSON（自动读取 prompts、prompt_order 和采样参数），仅保存在你本机。
              </div>
              <div className="flex gap-2">
                <input ref={fileInputRef} type="file" accept=".json,application/json" className="hidden" onChange={handleImportFile} />
                <Btn tone="solid" onClick={() => fileInputRef.current?.click()}>选择 JSON 文件</Btn>
                <Btn tone="ghost" onClick={() => setPasteOpen(v => !v)}>{pasteOpen ? '收起粘贴框' : '粘贴 JSON'}</Btn>
              </div>
              {pasteOpen && (
                <div className="space-y-2 pt-1">
                  <textarea
                    value={pasteText}
                    onChange={e => setPasteText(e.target.value)}
                    rows={5}
                    placeholder="把酒馆预设 JSON 内容粘贴到这里…"
                    className="w-full rounded-xl px-3 py-2 text-[11.5px] font-mono outline-none"
                    style={inputSty}
                  />
                  <Btn small tone="solid" onClick={() => importPresetFromText(pasteText, '粘贴的预设')}>解析并导入</Btn>
                </div>
              )}
            </div>

            {/* 预设列表 */}
            {presets.length === 0 ? (
              <div className="rounded-2xl p-5 text-center text-[12px]" style={{ color: C.muted, border: `1px dashed ${C.line}` }}>
                还没有导入预设。你可以随时把酒馆导出的 `.json` 放进来，不导入也能直接写番外。
              </div>
            ) : (
              presets.map(p => {
                const isActive = p.id === activePresetId;
                const expanded = p.id === expandedPresetId;
                const enabledCount = p.prompts.filter(x => x.enabled).length;
                return (
                  <div key={p.id} className="rounded-2xl p-3.5 space-y-2.5" style={{ background: C.card, border: `1px solid ${isActive ? C.accent : C.line}` }}>
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-semibold truncate">{p.name}</div>
                        <div className="text-[10.5px]" style={{ color: C.muted }}>
                          {enabledCount}/{p.prompts.length} 条启用
                          {p.sampling.temperature !== undefined ? ` · temp ${p.sampling.temperature}` : ''}
                          {p.sampling.top_p !== undefined ? ` · top_p ${p.sampling.top_p}` : ''}
                          {p.sampling.max_tokens ? ` · max ${p.sampling.max_tokens}` : ''}
                        </div>
                      </div>
                      <Btn small tone={isActive ? 'solid' : 'soft'} onClick={() => setActivePresetId(isActive ? '' : p.id)}>
                        {isActive ? '使用中' : '用于番外'}
                      </Btn>
                    </div>

                    <div className="flex flex-wrap gap-1.5">
                      <Btn small tone="ghost" onClick={() => setExpandedPresetId(expanded ? '' : p.id)}>
                        {expanded ? '收起条目' : '查看 / 开关条目'}
                      </Btn>
                      <Btn small tone="soft" onClick={() => applyPresetToGlobal(p)}>设为全局附加提示词</Btn>
                      <Btn small tone="warn" onClick={() => deletePreset(p.id)}>删除</Btn>
                    </div>

                    {expanded && (
                      <div className="space-y-1.5 pt-1 border-t" style={{ borderColor: C.line }}>
                        {p.prompts.map((item: StPromptEntry) => {
                          const isEditingThis = editingEntry?.presetId === p.id && editingEntry?.identifier === item.identifier;
                          return (
                            <div key={item.identifier} className="rounded-xl px-2.5 py-2 space-y-1.5" style={{ background: '#faf8f4', border: `1px solid ${C.line}` }}>
                              <div className="flex items-center justify-between gap-2">
                                <label className="flex items-center gap-2 min-w-0 flex-1 text-[12px]">
                                  <input type="checkbox" checked={item.enabled} onChange={() => togglePresetEntry(p.id, item.identifier)} />
                                  <span className={`truncate ${item.enabled ? '' : 'opacity-45 line-through'}`}>{item.name}</span>
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-white" style={{ color: C.muted }}>
                                    {item.marker ? '占位' : item.role}
                                  </span>
                                </label>
                                {!item.marker && (
                                  <button
                                    className="text-[10.5px]"
                                    style={{ color: C.accent }}
                                    onClick={() =>
                                      setEditingEntry(isEditingThis ? null : { presetId: p.id, identifier: item.identifier, text: item.content })
                                    }
                                  >
                                    {isEditingThis ? '取消' : '编辑'}
                                  </button>
                                )}
                              </div>
                              {isEditingThis ? (
                                <div className="space-y-1.5">
                                  <textarea
                                    value={editingEntry!.text}
                                    onChange={e => setEditingEntry(prev => (prev ? { ...prev, text: e.target.value } : null))}
                                    rows={4}
                                    className="w-full rounded-lg px-2 py-1.5 text-[11.5px] outline-none"
                                    style={{ background: '#fff', border: `1px solid ${C.line}` }}
                                  />
                                  <div className="flex justify-end">
                                    <Btn small tone="solid" onClick={saveEntryEdit}>保存条目</Btn>
                                  </div>
                                </div>
                              ) : item.content.trim() ? (
                                <div className="text-[10.5px] line-clamp-2 whitespace-pre-wrap" style={{ color: C.muted }}>
                                  {item.content}
                                </div>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        )}

        {/* ───────── 存档 ───────── */}
        {tab === 'library' && (
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <span className="text-[11px]" style={{ color: C.muted }}>筛选角色</span>
              <select
                value={libCharFilter}
                onChange={e => setLibCharFilter(e.target.value)}
                className="text-[12px] rounded-lg px-2 py-1 outline-none"
                style={inputSty}
              >
                <option value="all">全部角色（{stories.length}）</option>
                {characters.map(c => (
                  <option key={c.id} value={c.id}>{c.name}</option>
                ))}
              </select>
            </div>

            {filteredStories.length === 0 ? (
              <div className="rounded-2xl p-6 text-center text-[12px]" style={{ color: C.muted, border: `1px dashed ${C.line}` }}>
                还没有存档的番外～
              </div>
            ) : (
              filteredStories.map(s => (
                <div key={s.id} className="rounded-2xl p-3.5 space-y-2" style={{ background: C.card, border: `1px solid ${C.line}` }}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[13.5px] font-semibold truncate">《{s.title}》</div>
                      <div className="text-[10.5px]" style={{ color: C.muted }}>
                        {s.charName} · {s.turns.filter(t => t.role === 'assistant').length} 段 · {new Date(s.updatedAt).toLocaleString('zh-CN')}
                      </div>
                    </div>
                  </div>
                  {s.scenario && (
                    <div className="text-[11.5px] line-clamp-2" style={{ color: C.muted }}>{s.scenario}</div>
                  )}
                  <div className="flex gap-2">
                    <Btn small tone="solid" onClick={() => openStory(s)}>打开继续</Btn>
                    <Btn small tone="ghost" onClick={() => void exportStoryTxt(s)}>导出 TXT</Btn>
                    <Btn small tone="warn" onClick={() => deleteStory(s.id)}>删除</Btn>
                  </div>
                </div>
              ))
            )}
          </div>
        )}
      </div>

      {/* 底部输入栏（剧场写作 tab） */}
      {tab === 'write' && (
        <div
          className="px-4 py-2.5 flex items-end gap-2 flex-shrink-0"
          style={{
            background: C.card,
            borderTop: `1px solid ${C.line}`,
            paddingBottom: 'max(env(safe-area-inset-bottom, 10px), 10px)',
          }}
        >
          <textarea
            value={promptInput}
            onChange={e => setPromptInput(e.target.value)}
            rows={2}
            placeholder={turns.length ? '下一段想怎么发展？（留空直接续写）' : '写一句开场方向或想看的情节…'}
            className="flex-1 rounded-2xl px-3 py-2 text-[13px] outline-none resize-none"
            style={inputSty}
          />
          {generating ? (
            <Btn tone="warn" onClick={() => abortRef.current?.abort()}>停下</Btn>
          ) : (
            <Btn tone="solid" onClick={handleSend}>
              {turns.length ? '续写' : '开始写'}
            </Btn>
          )}
        </div>
      )}
    </div>
  );
};

export default SideStoryApp;
