/**
 * 全局附加提示词（可选，个人二改）：
 * - 默认关闭且内容为空，不内置任何提示词或破限词。
 * - 支持直接填写、粘贴，或一键导入酒馆（SillyTavern）预设 JSON；随时可开关、替换、清空。
 * - 与「番外小剧场 → 酒馆预设」共用同一个存储槽位。
 */
import React, { useRef, useState } from 'react';
import {
  loadGlobalCustomPrompt,
  saveGlobalCustomPrompt,
  clearGlobalCustomPrompt,
  parseStPreset,
  compilePresetToText,
  isSlimDailyBgEnabled,
  setSlimDailyBgEnabled,
} from '../../utils/stPreset';
import { isFriendFeedAutoEnabled, setFriendFeedAutoEnabled } from '../../utils/friendFeedSettings';

const GlobalPromptPanel: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState(() => loadGlobalCustomPrompt());
  const [bibiAuto, setBibiAuto] = useState(() => isFriendFeedAutoEnabled());
  const [slimDaily, setSlimDaily] = useState(() => isSlimDailyBgEnabled());
  const [msg, setMsg] = useState('');
  const fileRef = useRef<HTMLInputElement | null>(null);

  const update = (next: typeof state) => {
    setState(next);
    saveGlobalCustomPrompt(next);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseStPreset(text, file.name);
      const compiled = compilePresetToText(parsed);
      if (!compiled) {
        setMsg('预设里没有启用的正文条目');
        return;
      }
      update({ enabled: true, text: compiled, sourceName: parsed.name, updatedAt: Date.now() });
      setMsg(`已导入「${parsed.name}」（${compiled.length} 字）并启用`);
      setOpen(true);
    } catch (err: any) {
      setMsg(err?.message || '导入失败');
    }
  };

  return (
    <section className="bg-white/60 rounded-2xl p-4 border border-slate-100">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-slate-600 tracking-wider">全局附加提示词</h2>
        <button type="button" onClick={() => setOpen(v => !v)} className="text-[10px] text-slate-400">
          {open ? '收起' : '展开'}
        </button>
      </div>
      {!open ? (
        <div className="text-[10px] text-slate-400 mt-1 truncate">
          {state.text.trim()
            ? `${state.enabled ? '已启用' : '已暂停'} · ${state.sourceName || '自定义'}（${state.text.trim().length} 字）`
            : '默认为空 · 可导入酒馆预设 / 开关聊天刷哔哔与精简日常背景'}
        </div>
      ) : (
        <div className="mt-3 pt-3 border-t border-slate-100 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={state.enabled}
                onChange={e => update({ ...state, enabled: e.target.checked })}
              />
              <span>启用全局附加提示词（追加在系统提示词末尾）</span>
            </label>
          </div>

          <textarea
            value={state.text}
            onChange={e => update({ ...state, text: e.target.value, sourceName: state.sourceName || '自定义' })}
            rows={4}
            placeholder="留空即可；可粘贴自己的附加指令或导入酒馆预设 JSON。不内置任何默认词。"
            className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700 leading-relaxed outline-none"
          />

          <div className="flex flex-wrap items-center gap-2">
            <input ref={fileRef} type="file" accept=".json,application/json" className="hidden" onChange={handleImportFile} />
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="px-3 py-1.5 rounded-xl bg-slate-100 text-slate-600 text-[11px] font-bold active:scale-95 transition"
            >
              导入酒馆预设 (.json)
            </button>
            <button
              type="button"
              disabled={!state.text.trim() && !state.enabled}
              onClick={() => {
                clearGlobalCustomPrompt();
                setState({ enabled: false, text: '' });
                setMsg('已清空');
              }}
              className="px-3 py-1.5 rounded-xl bg-red-50 text-red-500 text-[11px] font-bold active:scale-95 transition disabled:opacity-40"
            >
              清空
            </button>
            {msg && <span className="text-[10px] text-slate-500">{msg}</span>}
          </div>

          <div className="pt-2 border-t border-slate-100 space-y-2">
            <label className="flex items-start gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={bibiAuto}
                onChange={e => {
                  setBibiAuto(e.target.checked);
                  setFriendFeedAutoEnabled(e.target.checked);
                }}
              />
              <span>
                允许角色在聊天 / 后台时顺手刷哔哔
                <span className="block text-[10px] text-slate-400">
                  默认关闭，防止每回一句就发动态或在旧帖下面鬼打墙
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                className="mt-0.5"
                checked={slimDaily}
                onChange={e => {
                  setSlimDaily(e.target.checked);
                  setSlimDailyBgEnabled(e.target.checked);
                }}
              />
              <span>
                精简日常背景（少报备、更松弛轻佻）
                <span className="block text-[10px] text-slate-400">
                  普通聊天不硬塞逛网/状态/跟进事项/纸条/出差，主动消息或你问起时仍会带
                </span>
              </span>
            </label>
          </div>
        </div>
      )}
    </section>
  );
};

export default GlobalPromptPanel;
