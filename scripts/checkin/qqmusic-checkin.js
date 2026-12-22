/**
 * QQ 音乐绿钻成长值每日签到（由原版 JJEncode 反混淆审计还原为 100% 明文源码）
 * Upstream: https://github.com/ZenmoFeiShi/Qx/blob/main/QQMusic.js (2024-09-04)
 * Audit: 已全量反混淆审计，确认仅与 u6.y.qq.com 通信、无私货外传
 * Fixes: 修复首次未抓包 JSON.parse(undefined) 崩溃、兼容小写 cookie 头、统一 shared/shim.js
 */
// === SHIM:BEGIN (single source: shared/shim.js — do not hand-edit inlined copies) ===
function createEnv(name) {
  const g = globalThis;
  const isLoon = g.$loon !== undefined, isSurge = g.$httpClient !== undefined && !isLoon;
  const isQX = !isLoon && !isSurge && g.$task !== undefined && !g.$task.__envBridge;
  const isNode = g.process !== undefined && !!g.process.versions?.node && !isQX && !isLoon && !isSurge;
  const platform = isLoon ? "Loon" : isQX ? "QX" : isSurge ? "Surge" : isNode ? "Node" : "Unknown";
  const memStore = Object.create(null);
  const safeDecode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; } };

  const args = (() => {
    const rawArg = g.$argument;
    if (rawArg == null || rawArg === "") return {};
    if (typeof rawArg === "object") return rawArg;
    const raw = String(rawArg).trim();
    if (raw.startsWith("{")) { try { return JSON.parse(raw); } catch { return {}; } }
    const out = {};
    for (const part of raw.split("&")) {
      const idx = part.indexOf("=");
      if (idx > 0) out[safeDecode(part.slice(0, idx))] = safeDecode(part.slice(idx + 1));
    }
    return out;
  })();

  const get = (key) => isQX ? $prefs.valueForKey(key) : (isLoon || isSurge) ? $persistentStore.read(key) : (key in memStore ? memStore[key] : (g.process && g.process.env ? g.process.env[key] : undefined));

  const set = (key, val) => {
    if (val == null) {
      if (isQX) return typeof $prefs.removeValueForKey === "function" ? $prefs.removeValueForKey(key) : $prefs.setValueForKey("", key);
      if (isLoon) return $persistentStore.write(undefined, key);
      if (isSurge) return $persistentStore.write("", key);
      delete memStore[key];
      return true;
    }
    const s = String(val);
    if (isQX) return $prefs.setValueForKey(s, key);
    if (isLoon || isSurge) return $persistentStore.write(s, key);
    memStore[key] = s;
    return true;
  };

  const arg = (key, fallback = "") => {
    if (args[key] != null && args[key] !== "") return args[key];
    const stored = get(key);
    return stored != null && stored !== "" ? stored : fallback;
  };

  // timeout 统一毫秒：Loon(ms)、Surge(s)、QX(ms+JS兜底)、Node(AbortSignal)
  const http = (opts) => {
    const base = typeof opts === "string" ? { url: opts, method: "GET" } : { method: "GET", ...opts };
    const method = String(base.method || "GET").toUpperCase();
    const timeoutMs = Number(base.timeout) > 0 ? Number(base.timeout) : 10000;
    const headers = { ...(base.headers || {}) };
    let body = base.body;
    if (body != null && typeof body === "object" && !(body instanceof Uint8Array)) {
      body = JSON.stringify(body);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json";
    }
    if (isQX) {
      const qxReq = { url: base.url, method, headers, timeout: timeoutMs };
      if (body != null && method !== "GET" && method !== "HEAD") qxReq.body = body;
      if (base.opts) qxReq.opts = base.opts;
      return new Promise((resolve, reject) => {
        let settled = false, tid = null;
        const clr = () => { if (tid !== null && typeof clearTimeout === "function") { try { clearTimeout(tid); } catch {} tid = null; } };
        if (typeof setTimeout === "function") tid = setTimeout(() => { if (!settled) { settled = true; reject(new Error(`QX fetch timeout after ${timeoutMs}ms`)); } }, timeoutMs);
        $task.fetch(qxReq).then(
          (r) => { if (!settled) { settled = true; clr(); resolve({ status: r.statusCode ?? r.status ?? 0, headers: r.headers || {}, body: r.body || "" }); } },
          (e) => { if (!settled) { settled = true; clr(); reject(e); } }
        );
      });
    }
    if (isLoon || isSurge) {
      const fn = $httpClient[method.toLowerCase()];
      if (typeof fn !== "function") return Promise.reject(new Error(`Unsupported HTTP method on ${platform}: ${method}`));
      const req = { url: base.url, headers, timeout: isLoon ? timeoutMs : Math.max(1, Math.ceil(timeoutMs / 1000)) };
      if (body != null && method !== "GET" && method !== "HEAD") req.body = body;
      if (base.node) req.node = base.node;
      else if (isLoon && base.opts?.policy) req.node = base.opts.policy;
      if (base.policy) req.policy = base.policy;
      if (isLoon) {
        if (typeof base["auto-cookie"] === "boolean") req["auto-cookie"] = base["auto-cookie"];
        else if (typeof base.opts?.["auto-cookie"] === "boolean") req["auto-cookie"] = base.opts["auto-cookie"];
        if (typeof base["auto-redirect"] === "boolean") req["auto-redirect"] = base["auto-redirect"];
        else if (typeof base.opts?.redirection === "boolean") req["auto-redirect"] = base.opts.redirection;
        if (typeof base["binary-mode"] === "boolean") req["binary-mode"] = base["binary-mode"];
        if (typeof base.insecure === "boolean") req.insecure = base.insecure;
        if (base.alpn) req.alpn = base.alpn;
      }
      return new Promise((resolve, reject) => {
        fn.call($httpClient, req, (err, resp, respBody) => err ? reject(err) : resolve({ status: resp?.status ?? resp?.statusCode ?? 0, headers: resp?.headers || {}, body: respBody ?? resp?.body ?? "" }));
      });
    }
    if (isNode && typeof fetch === "function") {
      return fetch(base.url, {
        method, headers, body: method === "GET" || method === "HEAD" ? undefined : body,
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
      }).then(async (r) => ({ status: r.status, headers: Object.fromEntries(r.headers.entries()), body: await r.text() }));
    }
    return Promise.reject(new Error(`Unsupported runtime: ${platform}`));
  };

  const notify = (title, subtitle = "", body = "", attach) => {
    if (isQX) {
      if (attach && typeof attach === "object") {
        const opt = {};
        for (const [k, v] of Object.entries(attach)) {
          if (v == null || v === "") continue;
          opt[k === "openUrl" ? "open-url" : k === "mediaUrl" ? "media-url" : k === "clipboard" ? "update-pasteboard" : k] = v;
        }
        $notify(title, subtitle, body, Object.keys(opt).length ? opt : undefined);
      } else $notify(title, subtitle, body, attach || undefined);
    } else if (isLoon || isSurge) {
      if (attach && typeof attach === "object") {
        const opt = {}, m = attach["media-url"] || attach.mediaUrl, o = attach["open-url"] || attach.openUrl, c = attach.clipboard || attach["update-pasteboard"];
        if (m) opt.mediaUrl = m;
        if (o) opt.openUrl = o;
        if (c) opt.clipboard = c;
        $notification.post(title, subtitle, body, Object.keys(opt).length ? opt : undefined);
      } else $notification.post(title, subtitle, body);
    } else console.log(`[NOTIFY:${name}] ${[title, subtitle, body].filter(Boolean).join(" | ")}`);
  };

  const reportPulse = (id, status, brief = "") => {
    try {
      const k = "iospc.pulse.v1";
      let data = {};
      try { data = JSON.parse(get(k) || "{}") || {}; } catch {}
      if (typeof data !== "object" || Array.isArray(data)) data = {};
      data[String(id || name || "unknown").slice(0, 32)] = {
        st: status === "warn" || status === "fail" || status === "expired" ? status : "ok",
        msg: String(brief || "").replace(/[\r\n]+/g, " ").slice(0, 64),
        ts: Date.now(),
      };
      const sorted = Object.entries(data).sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0)).slice(0, 40);
      let out = JSON.stringify(Object.fromEntries(sorted));
      while (out.length > 4096 && sorted.length > 1) { sorted.pop(); out = JSON.stringify(Object.fromEntries(sorted)); }
      if (out.length <= 4096) set(k, out);
    } catch {}
  };

  const caps = {
    canReadConfig: Boolean(isLoon && g.$config && typeof g.$config.getConfig === "function"),
    canSwitchMode: Boolean((isLoon && g.$config && typeof g.$config.setRunningModel === "function") || (isQX && g.$configuration && typeof g.$configuration.sendMessage === "function")),
    canWritePolicy: Boolean(isLoon && g.$config && typeof g.$config.setSelectPolicy === "function"),
  };

  const log = (...a) => console.log(`[${name}]`, ...a);
  const done = (val = {}) => typeof g.$done === "function" ? g.$done(val) : console.log(`[DONE:${name}]`, typeof val === "string" ? val : JSON.stringify(val));
  return { name, platform, isQX, isLoon, isSurge, isNode, caps, get, set, arg, http, notify, log, reportPulse, done };
}

function installQXBridge(name) {
  const env = createEnv(name), g = globalThis;
  if (!env.isQX) {
    g.$prefs = { valueForKey: (k) => env.get(k), setValueForKey: (v, k) => env.set(k, v) };
    g.$notify = (t, s = "", b = "", attach) => env.notify(t, s, b, attach);
    g.$task = { __envBridge: true, fetch: (req) => env.http(req).then((r) => ({ status: r.status, statusCode: r.status, headers: r.headers, body: r.body }), (err) => Promise.reject({ error: err?.message || String(err) })) };
  }
  return env;
}
// === SHIM:END ===

const env = createEnv("QQMusicCheckin");
const COOKIE_KEY = "qqmusic_cookie";
const URL_KEY = "qqmusic_request_url";
const HEADERS_KEY = "qqmusic_request_headers";
const BODY_KEY = "qqmusic_request_body";

const SIGN_HOST_RE = /^https:\/\/u6\.y\.qq\.com\/cgi-bin\/musics\.fcg\?/;
const POPUP_RE = /^https?:\/\/u6\.y\.qq\.com\/cgi-bin\/musicu\.fcg(?:\?|$)/;

function isSignUrl(url) {
  return SIGN_HOST_RE.test(url) && /(?:^|[?&])_webcgikey=EveryDaySignLvzScore(?:&|$)/.test(url);
}

function getHeader(headers, name) {
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers || {})) {
    if (k.toLowerCase() === target) return v;
  }
  return "";
}

async function run() {
  if (globalThis.$request !== undefined) {
    const url = $request.url || "";
    const headers = $request.headers || {};

    if (POPUP_RE.test(url)) {
      const cookie = getHeader(headers, "Cookie");
      if (cookie && /(?:qm_keyst|uin)=/.test(cookie)) {
        const saved = env.get(COOKIE_KEY);
        if (!saved) {
          env.set(COOKIE_KEY, cookie);
          env.notify("QQ 音乐签到", "首次获取 Cookie 成功", "后续打开 App 将自动静默刷新");
        } else if (saved !== cookie) {
          env.set(COOKIE_KEY, cookie);
          console.log("[QQMusic] Cookie 已静默刷新");
        }
      }
      return env.done({});
    }

    if (isSignUrl(url)) {
      env.set(URL_KEY, url);
      env.set(HEADERS_KEY, JSON.stringify(headers));
      env.set(BODY_KEY, $request.body || "");
      const cookie = getHeader(headers, "Cookie");
      if (cookie) env.set(COOKIE_KEY, cookie);
      env.notify("QQ 音乐签到", "获取签到参数成功", "后续将按定时自动签到");
      return env.done({});
    }

    return env.done({});
  }

  const url = env.get(URL_KEY);
  const rawHeaders = env.get(HEADERS_KEY);
  const body = env.get(BODY_KEY);
  const savedCookie = env.get(COOKIE_KEY);

  let headers = null;
  if (rawHeaders) {
    try { headers = JSON.parse(rawHeaders); } catch { headers = null; }
  }

  if (!url || !headers || typeof body !== "string") {
    env.reportPulse("qqmusic-checkin", "warn", "缺少签到参数");
    env.notify("QQ 音乐签到", "缺少签到参数", "请先在 QQ 音乐「我的 → 会员 → 每日签到」手动签到一次");
    return env.done();
  }
  if (!savedCookie) {
    env.reportPulse("qqmusic-checkin", "warn", "缺少Cookie");
    env.notify("QQ 音乐签到", "缺少 Cookie", "请先打开一次 QQ 音乐刷新 Cookie");
    return env.done();
  }

  const reqHeaders = {};
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== "cookie") reqHeaders[k] = v;
  }
  reqHeaders.Cookie = savedCookie;

  try {
    const resp = await env.http({ url, method: "POST", headers: reqHeaders, body, timeout: 10000 });
    let obj;
    try {
      obj = JSON.parse(resp.body || "{}");
    } catch (e) {
      env.reportPulse("qqmusic-checkin", "fail", "响应解析失败");
      env.notify("QQ 音乐签到", "响应解析失败", e.message);
      return env.done();
    }

    const data = obj?.req_0?.data;
    if (data && data.Total !== undefined && data.Total !== null) {
      env.reportPulse("qqmusic-checkin", "ok", `+${data.Total}积分`);
      env.notify("QQ 音乐绿钻成长值签到", "签到成功", `获得 ${data.Total} 积分`);
    } else if (data && data.Msg) {
      const m = String(data.Msg).slice(0, 120);
      const st = /未登录|过期|失效|cookie/i.test(m) ? "expired" : "ok";
      env.reportPulse("qqmusic-checkin", st, m.slice(0, 60));
      env.notify("QQ 音乐绿钻成长值签到", "签到提示", m);
    } else {
      env.reportPulse("qqmusic-checkin", "fail", `HTTP ${resp.status}`);
      env.notify("QQ 音乐签到", "签到失败", `未返回预期字段 (HTTP ${resp.status})`);
    }
  } catch (err) {
    const em = String(err?.error || err?.message || err).slice(0, 120);
    env.reportPulse("qqmusic-checkin", "fail", em.slice(0, 60));
    env.notify("QQ 音乐签到", "请求失败", em);
  }
  env.done();
}

run().catch((err) => {
  const em = String(err?.error || err?.message || err).slice(0, 120);
  env.reportPulse("qqmusic-checkin", "fail", em.slice(0, 60));
  env.notify("QQ 音乐签到", "运行异常", em);
  env.done();
});
