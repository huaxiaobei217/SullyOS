/**
 * Vertex AI 本机直连。
 *
 * 用户导入 Google Cloud 服务账号 JSON，只存在这台设备的 localStorage 里（不进备份、不进镜像、
 * 不上云、不经过任何 Worker / 中转）。需要调用时在浏览器里用 WebCrypto 给 JWT 签名，
 * 直接向 Google 换一小时有效的 access token，再直接请求 Vertex 的 OpenAI 兼容端点：
 *   https://aiplatform.googleapis.com/v1/projects/{项目}/locations/global/endpoints/openapi/chat/completions
 *
 * 接入方式：API 设置里 baseUrl 填上面的 …/endpoints/openapi，密钥填占位符 vertex-local。
 * fetchLlm 发现请求打到 aiplatform.googleapis.com 时交给这里：换上真 token、补全模型名前缀、
 * 把「拉取模型」的 /models 请求换成 Vertex 自己的模型列表。
 *
 * 安全约束：私钥只会被拿来在本机签名；网络上只发往 oauth2.googleapis.com（换 token）和
 * *.aiplatform.googleapis.com（调用模型）。
 */

export const VERTEX_STORE_KEY = 'sully_vertex_sa_v1';
export const VERTEX_PLACEHOLDER_KEY = 'vertex-local';
const TOKEN_URI = 'https://oauth2.googleapis.com/token';

export interface VertexServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  private_key_id?: string;
}

export interface VertexStore {
  sa: VertexServiceAccount;
  location: string;
  /** 遇到 HTTP 429 时是否自动切到备用区域重试（默认开启） */
  regionFallbackEnabled?: boolean;
  /** 备用区域列表（按顺序尝试，默认 ['us', 'eu']） */
  fallbackLocations?: string[];
}

/* ───────── 区域主机名与模型支持表 ───────── */

const MULTI_REGIONS = ['global', 'us', 'eu'];
const US_REGIONS = ['us-west1', 'us-west4', 'us-central1', 'us-east1', 'us-east4', 'us-east5', 'us-south1'];
const EU_REGIONS = ['europe-west1', 'europe-west4', 'europe-north1', 'europe-central2', 'europe-west8', 'europe-west9'];

const MODEL_LOCATIONS: Record<string, string[]> = {
  'gemini-4-neon': MULTI_REGIONS,
  'gemini-4-carbon': MULTI_REGIONS,
  'gemini-4-hydrogen': MULTI_REGIONS,
  'gemini-4-argon': [...MULTI_REGIONS, 'europe-west2', 'asia-southeast1'],
  'gemini-3.8-flash': [...MULTI_REGIONS, 'northamerica-northeast1', 'asia-northeast1'],
  'gemini-3.7-flash': MULTI_REGIONS,
  'gemini-3.6-flash': MULTI_REGIONS,
  'gemini-3.5-flash-lite': [...MULTI_REGIONS, 'asia-south1'],
  'gemini-3.1-flash-lite': MULTI_REGIONS,
  'gemini-3.5-flash': [
    ...MULTI_REGIONS,
    'northamerica-northeast1',
    'europe-west2',
    'europe-west3',
    'asia-south1',
    'asia-southeast1',
    'asia-northeast1',
    'australia-southeast1',
  ],
  'gemini-3.1-pro-preview': ['global'],
  'gemini-3-flash-preview': ['global'],
  'gemini-2.5-pro': [...MULTI_REGIONS, ...US_REGIONS, ...EU_REGIONS, 'europe-southwest1', 'northamerica-northeast1', 'asia-northeast1'],
  'gemini-2.5-flash-lite': [...MULTI_REGIONS, ...US_REGIONS, ...EU_REGIONS, 'europe-southwest1'],
  'gemini-2.5-flash': [
    ...MULTI_REGIONS,
    ...US_REGIONS,
    ...EU_REGIONS,
    'europe-southwest1',
    'northamerica-northeast1',
    'southamerica-east1',
    'europe-west2',
    'europe-west3',
    'asia-south1',
    'asia-southeast1',
    'asia-northeast1',
    'australia-southeast1',
    'asia-northeast3',
  ],
};

export const DEFAULT_FALLBACK_LOCATIONS = ['us', 'eu'];

export const isMultiRegionLocation = (location: string): boolean => location === 'us' || location === 'eu';

export const vertexHostForLocation = (location: string): string => {
  const loc = (location || 'global').trim().toLowerCase();
  if (loc === 'global') return 'aiplatform.googleapis.com';
  if (isMultiRegionLocation(loc)) return `aiplatform.${loc}.rep.googleapis.com`;
  return `${loc}-aiplatform.googleapis.com`;
};

export const supportedVertexLocations = (model: string): string[] | undefined => {
  const id = String(model || '').replace(/^(?:google\/|publishers\/google\/models\/)/, '').split('@')[0];
  return Object.prototype.hasOwnProperty.call(MODEL_LOCATIONS, id) ? MODEL_LOCATIONS[id] : undefined;
};

/** 替换 Vertex OpenAI 兼容 URL 里的区域和域名 */
export const rewriteVertexUrlLocation = (rawUrl: string, nextLocation: string): string => {
  const u = new URL(rawUrl);
  u.hostname = vertexHostForLocation(nextLocation);
  u.pathname = u.pathname.replace(/\/locations\/[^/]+\//, `/locations/${encodeURIComponent(nextLocation)}/`);
  return u.toString();
};

const extractLocationFromVertexUrl = (rawUrl: string): string => {
  try {
    const m = new URL(rawUrl).pathname.match(/\/locations\/([^/]+)\//);
    return m ? decodeURIComponent(m[1]) : 'global';
  } catch {
    return 'global';
  }
};

/** 解析 Retry-After 头（支持秒数和 HTTP 日期），最低 1s，上限 15s */
export const parseRetryAfterMs = (header: string | null | undefined, fallbackMs = 1500): number => {
  const raw = String(header || '').trim();
  if (!raw) return Math.max(1000, Math.min(15000, fallbackMs));
  const secs = Number(raw);
  if (Number.isFinite(secs) && secs >= 0) {
    return Math.max(1000, Math.min(15000, Math.round(secs * 1000)));
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs)) {
    return Math.max(1000, Math.min(15000, dateMs - Date.now()));
  }
  return Math.max(1000, Math.min(15000, fallbackMs));
};

/** 计算本次请求的候选区域顺序（首选 + 备用，自动过滤不支持该模型的区域） */
export const buildVertexLocationPlan = (
  primaryLocation: string,
  model: string,
  store?: Pick<VertexStore, 'regionFallbackEnabled' | 'fallbackLocations'> | null,
): string[] => {
  const primary = (primaryLocation || 'global').trim();
  if (store?.regionFallbackEnabled === false) return [primary];
  const configured = Array.isArray(store?.fallbackLocations) && store!.fallbackLocations.length > 0
    ? store!.fallbackLocations
    : DEFAULT_FALLBACK_LOCATIONS;
  const allowed = supportedVertexLocations(model);
  const plan: string[] = [primary];
  for (const loc of configured) {
    const clean = String(loc || '').trim();
    if (!clean || plan.includes(clean)) continue;
    if (allowed && !allowed.includes(clean)) continue;
    plan.push(clean);
  }
  // 如果当前是 gemini-4-argon 且用户选了默认 ['us', 'eu']，再补上官方支持的 asia-southeast1 作末位救生圈
  if (allowed?.includes('asia-southeast1') && !store?.fallbackLocations?.length && !plan.includes('asia-southeast1')) {
    plan.push('asia-southeast1');
  }
  return plan;
};

const sleepWithAbort = (ms: number, signal?: AbortSignal | null): Promise<void> =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });

const cloneResponseWithHeaders = (res: Response, extra: Record<string, string>): Response => {
  if (res.status === 204 || res.status === 205 || res.status === 304) return res;
  const headers = new Headers(res.headers);
  // fetch() 已自动解压响应体，重建 Response 时去掉旧的压缩/长度头避免 WebView 二次解码报错
  headers.delete('content-encoding');
  headers.delete('content-length');
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
};

const URL_FETCH_ERROR_RE = /Cannot fetch content from the provided URL|URL_ERROR/i;

/**
 * 清理 Vertex 无法抓取的图片链接：
 * - mode = 'invalid'：只替换非 data:/http(s): 的无效链接（blob:/blobref:/空串等）
 * - mode = 'external'：把所有外链 http(s):// 图片也替换成文字占位（保留内联 data:image base64）
 */
export const stripBadImageUrlsForVertex = (
  bodyStr: string,
  mode: 'invalid' | 'external' = 'invalid',
): { body: string; stripped: number } => {
  let stripped = 0;
  try {
    const j = JSON.parse(bodyStr);
    if (!Array.isArray(j?.messages)) return { body: bodyStr, stripped: 0 };
    for (const msg of j.messages) {
      if (!Array.isArray(msg?.content)) continue;
      const nextParts: any[] = [];
      for (const part of msg.content) {
        const url = part?.type === 'image_url' ? String(part?.image_url?.url ?? '').trim() : null;
        if (url === null) {
          nextParts.push(part);
          continue;
        }
        const isData = /^data:image\//i.test(url);
        const isHttp = /^https?:\/\//i.test(url);
        const shouldStrip =
          mode === 'external'
            ? !isData
            : (!isData && !isHttp);
        if (shouldStrip) {
          stripped += 1;
          nextParts.push({
            type: 'text',
            text: mode === 'external' ? '[图片（原外链无法被 Google 读取，已跳过）]' : '[图片（无效本地链接，已跳过）]',
          });
        } else {
          nextParts.push(part);
        }
      }
      if (stripped > 0) msg.content = nextParts;
    }
    return stripped > 0 ? { body: JSON.stringify(j), stripped } : { body: bodyStr, stripped: 0 };
  } catch {
    return { body: bodyStr, stripped: 0 };
  }
};

export const loadVertexStore = (): VertexStore | null => {
  try {
    const raw = localStorage.getItem(VERTEX_STORE_KEY);
    const j = raw ? JSON.parse(raw) : null;
    return j?.sa?.private_key && j?.sa?.client_email ? j : null;
  } catch { return null; }
};

export const saveVertexStore = (s: VertexStore | null) => {
  cachedToken = null;
  try {
    if (s) localStorage.setItem(VERTEX_STORE_KEY, JSON.stringify(s));
    else localStorage.removeItem(VERTEX_STORE_KEY);
  } catch { /* ignore */ }
};

/** 解析用户导入的服务账号 JSON，只留下需要的四个字段 */
export const parseServiceAccount = (text: string): VertexServiceAccount => {
  let j: any;
  try { j = JSON.parse(text); } catch { throw new Error('不是有效的 JSON 文件'); }
  if (j?.type !== 'service_account' || !j.private_key || !j.client_email || !j.project_id) {
    throw new Error('这不像服务账号密钥（需要 type=service_account，含 private_key / client_email / project_id）');
  }
  return { project_id: j.project_id, client_email: j.client_email, private_key: j.private_key, private_key_id: j.private_key_id };
};

export const isVertexUrl = (url: string): boolean => {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === 'aiplatform.googleapis.com'
      || host.endsWith('-aiplatform.googleapis.com')
      || /^aiplatform\.[a-z0-9-]+\.rep\.googleapis\.com$/.test(host);
  } catch { return false; }
};

export const vertexBaseUrl = (project: string, location: string): string => {
  const loc = (location || 'global').trim();
  const host = vertexHostForLocation(loc);
  return `https://${host}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(loc)}/endpoints/openapi`;
};

/* ───────── 本机签名换 token ───────── */

const b64url = (data: ArrayBuffer | Uint8Array | string): string => {
  const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data as ArrayBuffer);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const importPrivateKey = async (pem: string): Promise<CryptoKey> => {
  const body = pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s+/g, '');
  const der = Uint8Array.from(atob(body), c => c.charCodeAt(0));
  return crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
};

let cachedToken: { token: string; exp: number; email: string } | null = null;
let inflight: Promise<string> | null = null;

export const getVertexAccessToken = async (transport: typeof fetch = fetch): Promise<string> => {
  const store = loadVertexStore();
  if (!store) throw new Error('还没导入 Vertex 服务账号（设置 → · Vertex 直连 ·）');
  const now = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedToken.email === store.sa.client_email && cachedToken.exp - 120 > now) return cachedToken.token;
  if (inflight) return inflight;
  inflight = (async () => {
    const header = { alg: 'RS256', typ: 'JWT', ...(store.sa.private_key_id ? { kid: store.sa.private_key_id } : {}) };
    const claims = {
      iss: store.sa.client_email,
      scope: 'https://www.googleapis.com/auth/cloud-platform',
      aud: TOKEN_URI,
      iat: now,
      exp: now + 3600,
    };
    const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
    const key = await importPrivateKey(store.sa.private_key);
    const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
    const assertion = `${unsigned}.${b64url(sig)}`;
    let res: Response;
    try {
      res = await transport(TOKEN_URI, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `grant_type=${encodeURIComponent('urn:ietf:params:oauth:grant-type:jwt-bearer')}&assertion=${encodeURIComponent(assertion)}`,
      });
    } catch (e: any) {
      throw new Error(`连不上 Google 登录服务（${e?.message || e}）。可能是网络或浏览器拦截了跨域请求`);
    }
    const j = await res.json().catch(() => null);
    if (!res.ok || !j?.access_token) throw new Error(`换取 Vertex token 失败：${j?.error_description || j?.error || `HTTP ${res.status}`}`);
    cachedToken = { token: j.access_token, exp: now + Number(j.expires_in || 3600), email: store.sa.client_email };
    return cachedToken.token;
  })().finally(() => { inflight = null; });
  return inflight;
};

/* ───────── 请求改写 ───────── */

const FALLBACK_MODELS = [
  'google/gemini-4-argon',
  'google/gemini-4-carbon',
  'google/gemini-4-neon',
  'google/gemini-4-hydrogen',
  'google/gemini-3.5-flash',
  'google/gemini-3.1-pro-preview',
  'google/gemini-3-flash-preview',
  'google/gemini-2.5-pro',
  'google/gemini-2.5-flash',
  'google/gemini-2.5-flash-lite',
];
const EXTRA_MODELS_KEY = 'sully_vertex_extra_models_v1';

export const curatedVertexModels = (): string[] => [...FALLBACK_MODELS];

/** 目录里查不到、但用户测试通过的模型（比如预览版），记下来，拉取模型时一起列出 */
export const rememberVertexModel = (model: string) => {
  const m = model.trim();
  if (!m) return;
  try {
    const arr: string[] = JSON.parse(localStorage.getItem(EXTRA_MODELS_KEY) || '[]');
    // 最近用过的排最前面（面板默认填它）
    localStorage.setItem(EXTRA_MODELS_KEY, JSON.stringify([m, ...arr.filter(x => x !== m)].slice(0, 30)));
  } catch { /* ignore */ }
};
export const loadExtraModels = (): string[] => {
  try { const a = JSON.parse(localStorage.getItem(EXTRA_MODELS_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; }
};

/** 面板里「拉取模型」用：返回合并列表与可选提示（目录异常时不静默吞掉原因） */
export const pullVertexModelsWithStatus = async (): Promise<{ models: string[]; note?: string }> => {
  const token = await getVertexAccessToken();
  const { models: live, error } = await listVertexModelsDetailed(fetch, token);
  const merged = Array.from(new Set([...loadExtraModels(), ...FALLBACK_MODELS, ...live]));
  return error
    ? { models: merged, note: `目录接口返回 ${error}，已合并内置常用模型与历史模型（共 ${merged.length} 个）` }
    : { models: merged, note: `已拉取 ${merged.length} 个可用模型` };
};

export const pullVertexModels = async (): Promise<string[]> => {
  return (await pullVertexModelsWithStatus()).models;
};

const listVertexModelsDetailed = async (transport: typeof fetch, token: string): Promise<{ models: string[]; error?: string }> => {
  try {
    const res = await transport('https://aiplatform.googleapis.com/v1beta1/publishers/google/models?pageSize=200', {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) return { models: FALLBACK_MODELS, error: `HTTP ${res.status}` };
    const j = await res.json();
    const names: string[] = (j?.publisherModels || [])
      .map((m: any) => String(m?.name || '').split('/').pop() || '')
      .filter((n: string) => /^gemini/i.test(n));
    return names.length
      ? { models: Array.from(new Set(names)).map(n => `google/${n}`).sort() }
      : { models: FALLBACK_MODELS, error: '返回列表为空' };
  } catch (e: any) {
    return { models: FALLBACK_MODELS, error: e?.message || '网络错误' };
  }
};

const listVertexModels = async (transport: typeof fetch, token: string): Promise<string[]> =>
  (await listVertexModelsDetailed(transport, token)).models;

const SCHEMA_KEYS = new Set(['type', 'description', 'properties', 'required', 'items', 'enum', 'format', 'nullable', 'minimum', 'maximum', 'minItems', 'maxItems', 'anyOf', 'title']);
const cleanSchema = (node: any): any => {
  if (Array.isArray(node)) return node.map(cleanSchema);
  if (!node || typeof node !== 'object') return node;
  const out: any = {};
  for (const [k, v] of Object.entries(node)) {
    if (!SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties' && v && typeof v === 'object') {
      out.properties = Object.fromEntries(Object.entries(v as any).map(([pk, pv]) => [pk, cleanSchema(pv)]));
    } else if (k === 'type' && Array.isArray(v)) {
      // ["string","null"] → string + nullable
      const types = (v as string[]).filter(x => x !== 'null');
      out.type = types[0] || 'string';
      if ((v as string[]).includes('null')) out.nullable = true;
    } else if (k === 'format' && !['enum', 'date-time'].includes(String(v))) {
      continue;
    } else out[k] = (k === 'items' || k === 'anyOf') ? cleanSchema(v) : v;
  }
  if (Array.isArray(out.required) && out.properties) out.required = out.required.filter((r: string) => r in out.properties);
  return out;
};

/** 由 fetchLlm 调用：所有打到 aiplatform.googleapis.com 的请求都从这里走 */
export async function fetchVertex(resource: RequestInfo | URL, init: RequestInit | undefined, transport: typeof fetch): Promise<Response> {
  const url = typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url;
  const method = (init?.method || (resource instanceof Request ? resource.method : 'GET')).toUpperCase();
  const token = await getVertexAccessToken(transport);

  // 「拉取模型」：OpenAI 兼容端点没有 /models，换成 Vertex 的模型目录
  if (method === 'GET' && /\/endpoints\/openapi\/models\/?$/.test(new URL(url).pathname)) {
    const ids = Array.from(new Set([...loadExtraModels(), ...FALLBACK_MODELS, ...(await listVertexModels(transport, token))]));
    return new Response(JSON.stringify({ object: 'list', data: ids.map(id => ({ id, object: 'model', owned_by: 'google' })) }), {
      status: 200, headers: { 'content-type': 'application/json' },
    });
  }

  const headers = new Headers(init?.headers || (resource instanceof Request ? resource.headers : undefined));
  headers.set('Authorization', `Bearer ${token}`);
  let body = init?.body;
  let modelName = '';
  if (method === 'POST' && typeof body === 'string') {
    try {
      const j = JSON.parse(body);
      let changed = false;
      // Vertex 的 OpenAI 端点要求带发布方前缀：gemini-2.5-pro → google/gemini-2.5-pro
      if (typeof j?.model === 'string') {
        if (!j.model.includes('/')) {
          j.model = `google/${j.model}`;
          changed = true;
        }
        modelName = j.model;
      }
      // Gemini 的工具参数只认 OpenAPI 子集：去掉不认识的字段、空参数对象，不然整个 tools 被拒，
      // 只能退回「正文写工具调用」的兼容模式
      if (Array.isArray(j?.tools)) {
        j.tools = j.tools.map((t: any) => {
          const fn = t?.function;
          if (!fn) return t;
          const params = fn.parameters ? cleanSchema(fn.parameters) : undefined;
          const next = { ...fn };
          if (!params || (params.type === 'object' && !Object.keys(params.properties || {}).length)) delete next.parameters;
          else next.parameters = params;
          return { ...t, function: next };
        });
        changed = true;
      }
      if (changed) body = JSON.stringify(j);
    } catch { /* 非 JSON 原样发 */ }
  }
  // 预清洗：去掉 Vertex 绝对读不了的无效本地图片链接（blob:/blobref:/空串），保留 data: 和合法 http(s):
  if (method === 'POST' && typeof body === 'string') {
    const pre = stripBadImageUrlsForVertex(body, 'invalid');
    if (pre.stripped > 0) {
      body = pre.body;
      console.warn(`[vertex] pre-stripped ${pre.stripped} invalid image_url(s)`);
    }
  }
  const targetUrl = typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url;
  const isChatCall = method === 'POST' && /\/chat\/completions\/?$/.test(new URL(targetUrl).pathname);
  if (!isChatCall) {
    return transport(targetUrl, { ...init, method, headers, body });
  }

  // 429 自动换区 + 400 外链图片抓取失败自动兜底：
  // 1) 遇到 400 且提示 Cannot fetch content from the provided URL / URL_ERROR 时，
  //    说明历史消息里混进了 Google 抓不到的外链表情/图片；自动把外链图片换成文字占位（保留内联 base64）后重发一次。
  // 2) 遇到 429 时，按 Retry-After（至少 1s）等待后自动切到备用区域重发。
  const store = loadVertexStore();
  const primaryLoc = extractLocationFromVertexUrl(targetUrl);
  const plan = buildVertexLocationPlan(primaryLoc, modelName, store);
  const tried: string[] = [];
  let strippedExternalOnce = false;
  let activeBody = body;

  for (let i = 0; i < plan.length; i++) {
    const loc = plan[i];
    tried.push(loc);
    const attemptUrl = loc === primaryLoc ? targetUrl : rewriteVertexUrlLocation(targetUrl, loc);
    let res = await transport(attemptUrl, { ...init, method, headers, body: activeBody });

    if (res.status === 400 && !strippedExternalOnce && typeof activeBody === 'string') {
      const errText = await res.clone().text().catch(() => '');
      if (URL_FETCH_ERROR_RE.test(errText)) {
        const cleaned = stripBadImageUrlsForVertex(activeBody, 'external');
        if (cleaned.stripped > 0) {
          strippedExternalOnce = true;
          activeBody = cleaned.body;
          console.warn(`[vertex] 400 URL_ERROR, stripped ${cleaned.stripped} external image_url(s) and retrying`);
          try { await res.body?.cancel(); } catch { /* ignore */ }
          res = await transport(attemptUrl, { ...init, method, headers, body: activeBody });
        }
      }
    }

    if (res.status !== 429) {
      if (i > 0) console.info(`[vertex] 429 换区成功：${tried.slice(0, -1).join(' → ')} 改走 ${loc}`);
      return cloneResponseWithHeaders(res, {
        'x-sully-vertex-location': loc,
        ...(i > 0 ? { 'x-sully-vertex-failover-from': tried.slice(0, -1).join(',') } : {}),
        ...(strippedExternalOnce ? { 'x-sully-vertex-stripped-urls': '1' } : {}),
      });
    }
    const isLast = i >= plan.length - 1;
    if (isLast || init?.signal?.aborted) {
      return cloneResponseWithHeaders(res, {
        'x-sully-vertex-location': loc,
        'x-sully-vertex-tried': tried.join(','),
        ...(plan.length > 1 ? { 'x-sully-vertex-exhausted': '1' } : {}),
      });
    }
    const delay = parseRetryAfterMs(res.headers.get('retry-after'), i === 0 ? 1200 : 2000);
    console.warn(`[vertex] 429 on ${loc}, switching to ${plan[i + 1]} after ${delay}ms`);
    try { await res.body?.cancel(); } catch { /* ignore */ }
    await sleepWithAbort(delay, init?.signal);
  }
  return transport(targetUrl, { ...init, method, headers, body: activeBody });
}
