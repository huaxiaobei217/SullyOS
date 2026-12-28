import React, { useMemo, useState } from 'react';
import { buildModelPickerView } from '../../utils/modelPickerView';

const FAMILY_TAGS = ['gemini', 'claude', 'gpt', 'deepseek', 'qwen', 'grok'] as const;

export default function ModelPicker({
  availableModels, localModel, setLocalModel, confirmModelPicker, onRefresh, isLoadingModels,
}: {
  availableModels: string[];
  localModel: string;
  setLocalModel: (model: string) => void;
  confirmModelPicker: (model: string) => void;
  onRefresh?: () => void;
  isLoadingModels?: boolean;
}) {
  const [modelFilter, setModelFilter] = useState('');
  const modelPickerView = useMemo(() => buildModelPickerView(availableModels, modelFilter), [availableModels, modelFilter]);
  const families = useMemo(() => {
    if (availableModels.length < 12) return [];
    const lower = availableModels.map(m => m.toLowerCase());
    return FAMILY_TAGS.filter(tag => lower.some(m => m.includes(tag)));
  }, [availableModels]);

  const { filtered, commonPrefix } = modelPickerView;
  const trimmedManual = localModel.trim();
  const manualNotInList = Boolean(trimmedManual && !availableModels.includes(trimmedManual));

  return (
    <div className="space-y-3 p-1">
      <div className="flex gap-2">
        <input
          type="text"
          value={localModel}
          onChange={(e) => setLocalModel(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && trimmedManual) confirmModelPicker(trimmedManual); }}
          placeholder="手动输入模型名称，回车确认…"
          className="min-w-0 flex-1 bg-white/50 border border-slate-200/60 rounded-xl px-4 py-2.5 text-sm font-mono focus:outline-primary focus:bg-white transition-all"
        />
        <button
          type="button"
          onClick={() => confirmModelPicker(trimmedManual || localModel)}
          className="px-4 py-2.5 bg-primary text-white text-sm font-bold rounded-xl active:scale-95 transition-all shrink-0"
        >
          确定
        </button>
      </div>

      <div className="flex items-center gap-2">
        <div className="relative flex-1 min-w-0">
          <input
            type="text"
            value={modelFilter}
            onChange={(e) => setModelFilter(e.target.value)}
            placeholder={availableModels.length ? `🔍 搜索 ${availableModels.length} 个模型...` : '暂无列表，可点右侧刷新'}
            className="w-full bg-slate-50 border border-slate-200/60 rounded-xl px-3.5 py-2 text-xs focus:outline-primary focus:bg-white transition-all"
          />
          {modelFilter && (
            <button
              type="button"
              onClick={() => setModelFilter('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 text-xs px-2"
            >
              ×
            </button>
          )}
        </div>
        {onRefresh && (
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoadingModels}
            className="shrink-0 px-3 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 active:scale-95 disabled:opacity-50"
          >
            {isLoadingModels ? '拉取中…' : '刷新'}
          </button>
        )}
      </div>

      {families.length > 0 && (
        <div className="flex flex-wrap gap-1.5 px-0.5">
          <button
            type="button"
            onClick={() => setModelFilter('')}
            className={`px-2 py-0.5 rounded-full text-[10.5px] border ${!modelFilter ? 'bg-primary/10 border-primary/30 text-primary font-semibold' : 'bg-white border-slate-200 text-slate-500'}`}
          >
            全部 ({availableModels.length})
          </button>
          {families.map(f => {
            const active = modelFilter.toLowerCase() === f;
            return (
              <button
                key={f}
                type="button"
                onClick={() => setModelFilter(active ? '' : f)}
                className={`px-2 py-0.5 rounded-full text-[10.5px] border ${active ? 'bg-primary/10 border-primary/30 text-primary font-semibold' : 'bg-white border-slate-200 text-slate-500'}`}
              >
                {f}
              </button>
            );
          })}
        </div>
      )}

      {commonPrefix && (
        <div className="text-[10px] text-slate-400 px-1 flex items-center gap-1 flex-wrap">
          <span>共同前缀:</span>
          <code className="font-mono bg-slate-100 text-slate-500 px-1.5 py-0.5 rounded break-all">{commonPrefix}</code>
          <span className="text-slate-300">(下方已弱化显示)</span>
        </div>
      )}

      {manualNotInList && (
        <button
          type="button"
          onClick={() => confirmModelPicker(trimmedManual)}
          className="w-full text-left px-3.5 py-2.5 rounded-xl text-xs font-mono bg-amber-50 text-amber-700 border border-amber-200/70 active:scale-[0.99]"
        >
          ＋ 直接使用手填模型：{trimmedManual}
        </button>
      )}

      <div className="max-h-[40vh] overflow-y-auto no-scrollbar space-y-2">
        {filtered.length > 0 ? filtered.map(m => {
          const suffix = commonPrefix && m.startsWith(commonPrefix) ? m.slice(commonPrefix.length) : m;
          const selected = m === localModel;
          return (
            <button
              key={m}
              type="button"
              onClick={() => confirmModelPicker(m)}
              title={m}
              className={`w-full text-left px-4 py-3 rounded-xl text-sm font-mono flex justify-between items-start gap-2 ${selected ? 'bg-primary/10 text-primary font-bold ring-1 ring-primary/20' : 'bg-slate-50 text-slate-600 hover:bg-slate-100'}`}
            >
              <span className="break-all min-w-0 flex-1 leading-relaxed">
                {commonPrefix && suffix !== m && (
                  <span className={selected ? 'text-primary/40 font-normal' : 'text-slate-400 font-normal'}>{commonPrefix}</span>
                )}
                <span>{suffix}</span>
              </span>
              {selected && <div className="w-2 h-2 rounded-full bg-primary mt-1.5 flex-shrink-0"></div>}
            </button>
          );
        }) : (
          <div className="text-center text-slate-400 py-8 text-xs">
            {availableModels.length === 0
              ? '列表为空，可手动输入或点击右上「刷新」拉取'
              : `没有匹配 "${modelFilter}" 的模型`}
          </div>
        )}
      </div>
    </div>
  );
}
