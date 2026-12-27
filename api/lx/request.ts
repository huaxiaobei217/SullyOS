/**
 * Vercel Serverless Function：LX 自定义音源请求转发（网页端 / 旧 APK 备用通道）。
 * 绕开 Cloudflare Worker 共享出口 IP 被音源站封禁的问题；仅放行公网 http/https，不碰内网地址。
 * POST /api/lx/request { url, method?, headers?, body?, timeout? } → { statusCode, headers, body }
 */

function isAllowedPublicHttpUrl(raw: string): URL | null {
  let target: URL;
  try {
    target = new URL(String(raw || ''));
  } catch {
    return null;
  }
  if (!/^https?:$/.test(target.protocol)) return null;
  const host = target.hostname.toLowerCase();
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.includes(':')
  ) {
    return null;
  }
  return target;
}

export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method Not Allowed' });

  const payload = typeof req.body === 'string' ? (() => { try { return JSON.parse(req.body); } catch { return null; } })() : req.body;
  const target = isAllowedPublicHttpUrl(payload?.url || '');
  if (!target) {
    return res.status(400).json({ error: 'invalid or disallowed url' });
  }

  const method = String(payload?.method || 'GET').toUpperCase();
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(payload?.headers || {})) {
    if (typeof v === 'string' && !/^(host|cookie|origin|referer-policy|content-length)$/i.test(k)) {
      headers[k] = v;
    }
  }

  let body: string | undefined;
  if (method !== 'GET' && method !== 'HEAD' && payload?.body != null) {
    body = typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body);
  }

  const timeoutMs = Math.min(Math.max(Number(payload?.timeout) || 15000, 1000), 30000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const upstream = await fetch(target.toString(), {
      method,
      headers,
      body,
      redirect: 'follow',
      signal: controller.signal,
    });
    const text = await upstream.text();
    const outHeaders: Record<string, string> = {};
    upstream.headers.forEach((v, k) => {
      outHeaders[k] = v;
    });
    return res.status(200).json({ statusCode: upstream.status, headers: outHeaders, body: text });
  } catch (e: any) {
    return res.status(502).json({ error: String(e?.message || e || 'upstream request failed') });
  } finally {
    clearTimeout(timer);
  }
}
