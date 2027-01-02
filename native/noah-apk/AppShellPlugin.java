package com.kythie.sullyos;

import android.app.DownloadManager;
import android.content.Context;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.Settings;

import androidx.core.content.FileProvider;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * App 壳自己的小工具（个人二改）：
 *  - getBuild：这个安装包是哪次打包的（打包时写进资源里的时间戳）
 *  - downloadAndInstall：在 App 里下载新安装包，下完直接弹系统安装界面（签名一样，覆盖安装不丢数据）
 */
@CapacitorPlugin(name = "AppShell")
public class AppShellPlugin extends Plugin {

    @PluginMethod
    public void getBuild(PluginCall call) {
        JSObject r = new JSObject();
        int id = getContext().getResources().getIdentifier("noah_build_stamp", "string", getContext().getPackageName());
        r.put("stamp", id != 0 ? getContext().getString(id) : "");
        r.put("canInstall", Build.VERSION.SDK_INT < Build.VERSION_CODES.O || getContext().getPackageManager().canRequestPackageInstalls());
        call.resolve(r);
    }

    @PluginMethod
    public void openInstallPermission(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getContext().getPackageName()));
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(i);
        }
        call.resolve();
    }

    @PluginMethod
    public void downloadAndInstall(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.isEmpty()) { call.reject("没有下载地址"); return; }
        final Context ctx = getContext();
        final File dir = ctx.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
        if (dir == null) { call.reject("找不到下载目录"); return; }
        final File out = new File(dir, "SullyOS-update.apk");
        if (out.exists()) out.delete();

        final DownloadManager dm = (DownloadManager) ctx.getSystemService(Context.DOWNLOAD_SERVICE);
        DownloadManager.Request req = new DownloadManager.Request(Uri.parse(url));
        req.setTitle("诺亚手机 · 新版本");
        req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE);
        req.setDestinationUri(Uri.fromFile(out));
        req.setMimeType("application/vnd.android.package-archive");
        final long id = dm.enqueue(req);
        call.resolve();

        new Thread(() -> {
            while (true) {
                try { Thread.sleep(700); } catch (InterruptedException e) { return; }
                Cursor c = dm.query(new DownloadManager.Query().setFilterById(id));
                if (c == null || !c.moveToFirst()) { if (c != null) c.close(); emit("failed", 0, "下载被取消了"); return; }
                int status = c.getInt(c.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                long done = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                long total = c.getLong(c.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                c.close();
                if (status == DownloadManager.STATUS_SUCCESSFUL) { emit("done", 1, ""); install(out); return; }
                if (status == DownloadManager.STATUS_FAILED) { emit("failed", 0, "下载失败（网络 / 梯子？）"); return; }
                emit("progress", total > 0 ? (double) done / total : 0, "");
            }
        }).start();
    }

    private void emit(String state, double progress, String message) {
        JSObject o = new JSObject();
        o.put("state", state); o.put("progress", progress); o.put("message", message);
        notifyListeners("update", o);
    }

    private void install(File apk) {
        Context ctx = getContext();
        Uri uri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apk);
        Intent i = new Intent(Intent.ACTION_VIEW);
        i.setDataAndType(uri, "application/vnd.android.package-archive");
        i.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        ctx.startActivity(i);
    }

    /**
     * 原生 HTTP 转发（给 LX 音源脚本用）：绕开浏览器跨域和 User-Agent 限制，
     * 也绕开 Cloudflare Worker 的共享机房 IP（音源站会封 CF 出口 IP），直接走手机自己的网络。
     * 参数: { url, method?, headers?, body?, timeout? } → { statusCode, headers, body }
     */
    @PluginMethod
    public void lxRequest(PluginCall call) {
        final String urlStr = call.getString("url", "");
        final String method = call.getString("method", "GET").toUpperCase(Locale.ROOT);
        final JSObject reqHeaders = call.getObject("headers", new JSObject());
        final String bodyStr = call.getString("body", null);
        final int rawTimeout = call.getInt("timeout", 15000);
        final int timeoutMs = Math.min(Math.max(rawTimeout, 1000), 30000);

        if (urlStr == null || !isAllowedPublicHttpUrl(urlStr)) {
            call.reject("host not allowed");
            return;
        }

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                String currentUrl = urlStr;
                int redirects = 0;
                while (true) {
                    URL url = new URL(currentUrl);
                    conn = (HttpURLConnection) url.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(timeoutMs);
                    conn.setReadTimeout(timeoutMs);
                    conn.setRequestMethod(redirects == 0 ? method : "GET");

                    if (reqHeaders != null) {
                        Iterator<String> keys = reqHeaders.keys();
                        while (keys.hasNext()) {
                            String k = keys.next();
                            String kl = k.toLowerCase(Locale.ROOT);
                            if (kl.equals("host") || kl.equals("cookie") || kl.equals("origin")
                                    || kl.equals("referer-policy") || kl.equals("content-length")) {
                                continue;
                            }
                            Object v = reqHeaders.opt(k);
                            if (v != null) {
                                conn.setRequestProperty(k, String.valueOf(v));
                            }
                        }
                    }

                    if (redirects == 0 && bodyStr != null && !method.equals("GET") && !method.equals("HEAD")) {
                        byte[] payload = bodyStr.getBytes(StandardCharsets.UTF_8);
                        conn.setDoOutput(true);
                        conn.setFixedLengthStreamingMode(payload.length);
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(payload);
                        }
                    }

                    int code = conn.getResponseCode();
                    if ((code == 301 || code == 302 || code == 303 || code == 307 || code == 308) && redirects < 5) {
                        String loc = conn.getHeaderField("Location");
                        if (loc != null && !loc.isEmpty()) {
                            URL nextUrl = new URL(url, loc);
                            String nextStr = nextUrl.toString();
                            conn.disconnect();
                            conn = null;
                            if (!isAllowedPublicHttpUrl(nextStr)) {
                                call.reject("redirect host not allowed");
                                return;
                            }
                            currentUrl = nextStr;
                            redirects++;
                            continue;
                        }
                    }

                    InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                    String respBody = "";
                    if (is != null) {
                        try (InputStream in = is; ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                            byte[] buf = new byte[8192];
                            int n;
                            int total = 0;
                            final int maxBytes = 4 * 1024 * 1024;
                            while ((n = in.read(buf)) != -1) {
                                total += n;
                                if (total > maxBytes) {
                                    call.reject("response too large");
                                    return;
                                }
                                baos.write(buf, 0, n);
                            }
                            respBody = baos.toString(StandardCharsets.UTF_8.name());
                        }
                    }

                    JSObject outHeaders = new JSObject();
                    Map<String, List<String>> headerFields = conn.getHeaderFields();
                    if (headerFields != null) {
                        for (Map.Entry<String, List<String>> entry : headerFields.entrySet()) {
                            if (entry.getKey() != null && entry.getValue() != null && !entry.getValue().isEmpty()) {
                                outHeaders.put(entry.getKey().toLowerCase(Locale.ROOT), entry.getValue().get(0));
                            }
                        }
                    }

                    JSObject result = new JSObject();
                    result.put("statusCode", code);
                    result.put("headers", outHeaders);
                    result.put("body", respBody);
                    call.resolve(result);
                    return;
                }
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "native request failed");
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    /**
     * 仅限本机回环地址的只读 GET（给手机 Termux 里的小米手环桥 127.0.0.1:8765 用）：
     * 彻底绕开 Android WebView 对 https → http://127.0.0.1 的 Mixed Content / CORS 拦截。
     * 安全限制：只允许 http://127.0.0.1 或 http://localhost + GET + 不跟随跳转 + 2MB 上限。
     */
    @PluginMethod
    public void localGet(PluginCall call) {
        final String urlStr = call.getString("url", "");
        final int rawTimeout = call.getInt("timeout", 15000);
        final int timeoutMs = Math.min(Math.max(rawTimeout, 1000), 60000);

        if (urlStr == null || !isAllowedLoopbackHttpUrl(urlStr)) {
            call.reject("only loopback http url allowed");
            return;
        }

        new Thread(() -> {
            HttpURLConnection conn = null;
            try {
                URL url = new URL(urlStr);
                conn = (HttpURLConnection) url.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(timeoutMs);
                conn.setReadTimeout(timeoutMs);
                conn.setRequestMethod("GET");

                int code = conn.getResponseCode();
                InputStream is = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
                String respBody = "";
                if (is != null) {
                    try (InputStream in = is; ByteArrayOutputStream baos = new ByteArrayOutputStream()) {
                        byte[] buf = new byte[8192];
                        int n;
                        int total = 0;
                        final int maxBytes = 2 * 1024 * 1024;
                        while ((n = in.read(buf)) != -1) {
                            total += n;
                            if (total > maxBytes) {
                                call.reject("response too large");
                                return;
                            }
                            baos.write(buf, 0, n);
                        }
                        respBody = baos.toString(StandardCharsets.UTF_8.name());
                    }
                }
                JSObject result = new JSObject();
                result.put("statusCode", code);
                result.put("body", respBody);
                call.resolve(result);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : "local request failed");
            } finally {
                if (conn != null) conn.disconnect();
            }
        }).start();
    }

    private static boolean isAllowedLoopbackHttpUrl(String raw) {
        try {
            URL u = new URL(raw);
            String scheme = u.getProtocol().toLowerCase(Locale.ROOT);
            if (!scheme.equals("http")) return false;
            String host = u.getHost().toLowerCase(Locale.ROOT);
            return host.equals("127.0.0.1") || host.equals("localhost");
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isAllowedPublicHttpUrl(String raw) {
        try {
            URL u = new URL(raw);
            String scheme = u.getProtocol().toLowerCase(Locale.ROOT);
            if (!scheme.equals("http") && !scheme.equals("https")) return false;
            String host = u.getHost().toLowerCase(Locale.ROOT);
            if (host.isEmpty() || host.equals("localhost") || host.endsWith(".local") || host.endsWith(".internal")) return false;
            if (host.contains(":")) return false;
            if (host.matches("^(127\\.|10\\.|192\\.168\\.|169\\.254\\.|0\\.).*")) return false;
            if (host.matches("^172\\.(1[6-9]|2\\d|3[01])\\..*")) return false;
            return true;
        } catch (Exception e) {
            return false;
        }
    }
}
