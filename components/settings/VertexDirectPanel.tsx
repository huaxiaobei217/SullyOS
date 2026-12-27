/**
 * 设置页 · Vertex 直连（默认折叠的低调入口）。
 * 导入服务账号 JSON → 只存本机 → 一键把当前 API 设置切到 Vertex。详见 utils/vertexDirect.ts。
 */
import React, { useRef, useState } from 'react';
import {
  loadVertexStore, saveVertexStore, parseServiceAccount, vertexBaseUrl,
  getVertexAccessToken, VERTEX_PLACEHOLDER_KEY, rememberVertexModel, loadExtraModels, pullVertexModels,
} from '../../utils/vertexDirect';

const LOCATIONS = ['global', 'us', 'eu', 'europe-west2', 'asia-southeast1', 'us-central1', 'us-east5', 'europe-west1', 'asia-northeast1'];
const FALLBACK_OPTIONS = ['', 'us', 'eu', 'global', 'asia-southeast1', 'europe-west2', 'us-central1', 'europe-west1', 'asia-northeast1'];

const VertexDirectPanel: React.FC<{
  onApply: (patch: { baseUrl: string; apiKey: string; model: string }) => void;
}> = ({ onApply }) => {
  const [open, setOpen] = useState(false);
  const [store, setStore] = useState(() => loadVertexStore());
  const [location, setLocation] = useState(store?.location || 'global');
  const [fallbackOn, setFallbackOn] = useState(store?.regionFallbackEnabled !== false);
  const [fb1, setFb1] = useState(store?.fallbackLocations?.[0] ?? 'us');
  const [fb2, setFb2] = useState(store?.fallbackLocations?.[1] ?? 'eu');
  const [testModel, setTestModel] = useState(() => loadExtraModels()[0] || 'google/gemini-4-argon');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [models, setModels] = useState<string[]>(() => loadExtraModels());
  const [pulling, setPulling] = useState(false);
  const pull = async () => {
    setPulling(true);
    try { setModels(await pullVertexModels()); } catch (e: any) { setStatus(`拉取失败：${e?.message || e}`); }
    setPulling(false);
  };
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = async (f?: File) => {
    if (!f) return;
    try {
      const sa = parseServiceAccount(await f.text());
      const next = {
        sa,
        location,
        regionFallbackEnabled: fallbackOn,
        fallbackLocations: [fb1, fb2].filter(Boolean),
      };
      saveVertexStore(next);
      setStore(next);
      setStatus(`已导入：${sa.client_email}（项目 ${sa.project_id}）。密钥只存在这台设备上。`);
    } catch (e: any) {
      setStatus(`导入失败：${e?.message || e}`);
    }
  };

  const changeLocation = (loc: string) => {
    setLocation(loc);
    if (store) { const next = { ...store, location: loc }; saveVertexStore(next); setStore(next); }
  };

  const updateFallback = (enabled: boolean, f1: string, f2: string) => {
    setFallbackOn(enabled); setFb1(f1); setFb2(f2);
    if (store) {
      const next = {
        ...store,
        regionFallbackEnabled: enabled,
        fallbackLocations: [f1, f2].filter(Boolean),
      };
      saveVertexStore(next);
      setStore(next);
    }
  };

  const test = async () => {
    if (!store) return;
    setBusy(true);
    setStatus('① 正在本机签名、向 Google 换 token…');
    try {
      await getVertexAccessToken();
      setStatus('① 换 token 成功\n② 正在请求模型…');
      const res = await fetch(`${vertexBaseUrl(store.sa.project_id, location)}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${VERTEX_PLACEHOLDER_KEY}` },
        body: JSON.stringify({ model: testModel.trim(), messages: [{ role: 'user', content: '用一句话说你好' }], max_tokens: 2000 }),
      });
      const j = await res.json().catch(() => null);
      if (!res.ok) {
        const err = Array.isArray(j) ? j[0]?.error : j?.error;
        throw new Error(err?.message || `HTTP ${res.status}`);
      }
      const text = j?.choices?.[0]?.message?.content || '（空回复）';
      rememberVertexModel(testModel);
      setStatus(`连接成功 ✓\n${testModel}：${String(text).slice(0, 120)}`);
    } catch (e: any) {
      const msg = String(e?.message || e);
      setStatus(`失败：${msg}${/Failed to fetch|NetworkError|Load failed/i.test(msg) ? '\n（多半是浏览器拦了跨域请求，或网络连不上 Google）' : ''}`);
    } finally { setBusy(false); }
  };

  const apply = () => {
    if (!store) return;
    rememberVertexModel(testModel);
    onApply({ baseUrl: vertexBaseUrl(store.sa.project_id, location), apiKey: VERTEX_PLACEHOLDER_KEY, model: testModel.trim() || 'google/gemini-4-argon' });
    setStatus('已填进当前 API 设置（地址 + 占位密钥 vertex-local + 模型）。可以在那里「拉取模型」换别的，也可以存成预设。');
  };

  const remove = () => {
    saveVertexStore(null);
    setStore(null);
    setStatus('已从这台设备删除服务账号密钥。');
  };

  if (!open) {
    return (
      <button onClick={() => setOpen(true)} className="w-full text-center text-[10px] text-slate-300 hover:text-slate-400 py-1 transition-colors">
        · Vertex 直连 ·
      </button>
    );
  }

  return (
    <section className="bg-white/60 rounded-2xl p-4 border border-slate-100">
      <div className="flex items-center justify-between mb-2">
        <h2 className="text-xs font-semibold text-slate-500">Vertex AI 直连（本机）</h2>
        <button onClick={() => setOpen(false)} className="text-[10px] text-slate-400">收起</button>
      </div>
      <div className="text-[10px] text-slate-500 bg-slate-50 border border-slate-100 rounded-lg px-2.5 py-2 mb-3 leading-relaxed">
        导入 Google Cloud <b>服务账号 JSON</b>。密钥<b>只存在这台设备</b>，不进备份、不上云、不经过任何 Worker；
        请求从你自己的网络直接发给 Google。换设备要重新导入。<br />
        主动消息 2.0 是在云端跑的，用不了这个，那边请另配一个 API。
      </div>

      <input ref={fileRef} type="file" accept=".json,application/json" className="hidden"
        onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
      <div className="flex gap-2 mb-2">
        <button onClick={() => fileRef.current?.click()} className="flex-1 py-2 rounded-xl text-xs font-bold bg-slate-100 text-slate-600 active:scale-95">
          {store ? '重新导入 JSON' : '导入服务账号 JSON'}
        </button>
        {store && <button onClick={remove} className="px-3 py-2 rounded-xl text-xs font-bold bg-red-50 text-red-500 active:scale-95">删除</button>}
      </div>

      {store && (
        <>
          <div className="text-[10px] text-slate-500 mb-2 break-all">账号：{store.sa.client_email}<br />项目：{store.sa.project_id}</div>
          <label className="block text-[10px] text-slate-500 mb-1">区域</label>
          <select value={location} onChange={e => changeLocation(e.target.value)} className="w-full mb-2 px-2 py-1.5 rounded-lg border border-slate-200 text-xs bg-white">
            {LOCATIONS.map(l => <option key={l} value={l}>{l}</option>)}
          </select>
          <div className="mb-2.5 p-2.5 rounded-xl bg-slate-50 border border-slate-100 space-y-1.5">
            <label className="flex items-center gap-2 text-[10.5px] font-medium text-slate-600">
              <input type="checkbox" checked={fallbackOn} onChange={e => updateFallback(e.target.checked, fb1, fb2)} />
              遇到 429 自动切换备用区域重试（默认开启）
            </label>
            {fallbackOn && (
              <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                <select value={fb1} onChange={e => updateFallback(fallbackOn, e.target.value, fb2)} className="px-2 py-1 rounded-lg border border-slate-200 text-[10.5px] bg-white">
                  {FALLBACK_OPTIONS.map(l => <option key={l || 'none'} value={l}>{l ? `备用1：${l}` : '备用1：无'}</option>)}
                </select>
                <select value={fb2} onChange={e => updateFallback(fallbackOn, fb1, e.target.value)} className="px-2 py-1 rounded-lg border border-slate-200 text-[10.5px] bg-white">
                  {FALLBACK_OPTIONS.map(l => <option key={l || 'none'} value={l}>{l ? `备用2：${l}` : '备用2：无'}</option>)}
                </select>
              </div>
            )}
            <div className="text-[9.5px] text-slate-400 leading-relaxed">
              Argon 支持 global / us / eu / europe-west2 / asia-southeast1；会自动跳过当前模型不支持的区域。
            </div>
          </div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-[10px] text-slate-500">模型（默认填上次用的）</label>
            <button disabled={pulling} onClick={pull} className="text-[10px] text-indigo-500 disabled:opacity-50">{pulling ? '拉取中…' : '拉取模型'}</button>
          </div>
          <input value={testModel} onChange={e => setTestModel(e.target.value)} className="w-full mb-1.5 px-2 py-1.5 rounded-lg border border-slate-200 text-xs" />
          {models.length > 0 && (
            <div className="flex flex-wrap gap-1 mb-3 max-h-24 overflow-y-auto">
              {models.map(m => (
                <button key={m} onClick={() => setTestModel(m)} className={`px-1.5 py-0.5 rounded-md text-[10px] border ${m === testModel ? 'bg-indigo-50 border-indigo-200 text-indigo-600' : 'bg-white border-slate-200 text-slate-500'}`}>{m.replace(/^google\//, '')}</button>
              ))}
            </div>
          )}
          {models.length === 0 && <div className="mb-3" />}
          <div className="flex gap-2">
            <button disabled={busy} onClick={test} className="flex-1 py-2 rounded-xl text-xs font-bold bg-slate-100 text-slate-600 active:scale-95 disabled:opacity-50">{busy ? '测试中…' : '测试连接'}</button>
            <button onClick={apply} className="flex-1 py-2 rounded-xl text-xs font-bold bg-primary text-white active:scale-95">用到当前 API 设置</button>
          </div>
        </>
      )}
      {status && <div className="mt-3 p-2.5 rounded-xl text-[11px] whitespace-pre-wrap break-words bg-slate-100 text-slate-600">{status}</div>}
    </section>
  );
};

export default VertexDirectPanel;
