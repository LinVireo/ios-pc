/**
 * QQ 音乐绿钻成长值每日签到（由原版 JJEncode 反混淆审计还原为 100% 明文源码）
 * Upstream: https://github.com/ZenmoFeiShi/Qx/blob/main/QQMusic.js (2024-09-04)
 * Audit: 已全量反混淆审计，确认仅与 u6.y.qq.com 通信、无私货外传
 * Fixes: 修复首次未抓包 JSON.parse(undefined) 崩溃、兼容小写 cookie 头、统一 shared/shim.js
 */
// === SHIM:BEGIN (single source: shared/shim.js — do not hand-edit inlined copies) ===
function createEnv(name) {
  const g = globalThis;
  const isLoon = g.$loon !== undefined;
  const isSurge = g.$httpClient !== undefined && !isLoon;
  const isQX = !isLoon && !isSurge && g.$task !== undefined;
  const isNode = g.process !== undefined && !!g.process.versions?.node && !isQX && !isLoon && !isSurge;
  let platform = "Unknown";
  if (isLoon) platform = "Loon";
  else if (isQX) platform = "QX";
  else if (isSurge) platform = "Surge";
  else if (isNode) platform = "Node";
  const memStore = Object.create(null);

  const safeDecode = (s) => {
    try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; }
  };

  const parseArgs = () => {
    const rawArg = g.$argument;
    if (rawArg === undefined || rawArg === null || rawArg === "") return {};
    if (typeof rawArg === "object") return rawArg;
    const raw = String(rawArg).trim();
    if (raw.startsWith("{")) {
      try { return JSON.parse(raw); } catch { return {}; }
    }
    const out = {};
    for (const part of raw.split("&")) {
      const idx = part.indexOf("=");
      if (idx > 0) out[safeDecode(part.slice(0, idx))] = safeDecode(part.slice(idx + 1));
    }
    return out;
  };
  const args = parseArgs();

  const get = (key) => {
    if (isQX) return $prefs.valueForKey(key);
    if (isLoon || isSurge) return $persistentStore.read(key);
    return key in memStore ? memStore[key] : process.env[key];
  };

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

  // 参数降级链: Loon $argument -> KV/BoxJs 持久化 -> Node env -> 默认值
  const arg = (key, fallback = "") => {
    if (args[key] !== undefined && args[key] !== null && args[key] !== "") return args[key];
    const stored = get(key);
    if (stored !== undefined && stored !== null && stored !== "") return stored;
    return fallback;
  };

  // timeout 统一使用毫秒（默认 10000ms）；内部按平台换算：Loon(毫秒，官方文档 §7.2)、Surge(秒)、QX(毫秒)、Node AbortSignal
  const http = (opts) => {
    const base = typeof opts === "string" ? { url: opts, method: "GET" } : { method: "GET", ...opts };
    const method = String(base.method || "GET").toUpperCase();
    const timeoutMs = Number(base.timeout) > 0 ? Number(base.timeout) : 10000;
    const headers = { ...(base.headers || {}) };
    let body = base.body;
    if (body !== undefined && body !== null && typeof body === "object" && !(body instanceof Uint8Array)) {
      body = JSON.stringify(body);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/json";
      }
    }
    if (isQX) {
      // 官方 sample.conf L362 / sample-task.js：QX 默认 HTTP 超时 10s 且无公开单次 timeout 字段，
      // 此处保留 timeout 字段透传并以 JS 侧 setTimeout 兜底防止无限挂起；
      // 注意：iOS JSC 下可能无 clearTimeout（见 bili-checkin.js 实锤），必须做 typeof 守卫，
      // 且用 settled 锁避免超时后底层晚到 reject 引发 UnhandledPromiseRejection。
      const qxReq = { url: base.url, method, headers, timeout: timeoutMs };
      if (body !== undefined && body !== null && method !== "GET" && method !== "HEAD") qxReq.body = body;
      if (base.opts) qxReq.opts = base.opts;
      return new Promise((resolve, reject) => {
        let settled = false;
        let timerId = null;
        const clear = () => {
          if (timerId !== null && typeof clearTimeout === "function") {
            try { clearTimeout(timerId); } catch {}
            timerId = null;
          }
        };
        if (typeof setTimeout === "function") {
          timerId = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new Error(`QX fetch timeout after ${timeoutMs}ms`));
          }, timeoutMs);
        }
        $task.fetch(qxReq).then(
          (r) => {
            if (settled) return;
            settled = true;
            clear();
            resolve({ status: r.statusCode ?? r.status ?? 0, headers: r.headers || {}, body: r.body || "" });
          },
          (e) => {
            if (settled) return;
            settled = true;
            clear();
            reject(e);
          }
        );
      });
    }
    if (isLoon || isSurge) {
      const fn = $httpClient[method.toLowerCase()];
      if (typeof fn !== "function") {
        return Promise.reject(new Error(`Unsupported HTTP method on ${platform}: ${method}`));
      }
      const req = {
        url: base.url,
        headers,
        timeout: isLoon ? timeoutMs : Math.max(1, Math.ceil(timeoutMs / 1000)),
      };
      if (body !== undefined && body !== null && method !== "GET" && method !== "HEAD") req.body = body;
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
        fn.call($httpClient, req, (err, resp, respBody) => {
          if (err) reject(err);
          else resolve({ status: resp?.status ?? resp?.statusCode ?? 0, headers: resp?.headers || {}, body: respBody ?? resp?.body ?? "" });
        });
      });
    }
    if (isNode && typeof fetch === "function") {
      const init = {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : body,
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
      };
      return fetch(base.url, init)
        .then(async (r) => ({ status: r.status, headers: Object.fromEntries(r.headers.entries()), body: await r.text() }));
    }
    return Promise.reject(new Error(`Unsupported runtime: ${platform}`));
  };

  const notify = (title, subtitle = "", body = "", attach) => {
    if (isQX) {
      if (attach && typeof attach === "object") {
        const opt = {};
        for (const [k, v] of Object.entries(attach)) {
          if (v === undefined || v === null || v === "") continue;
          if (k === "openUrl") opt["open-url"] = v;
          else if (k === "mediaUrl") opt["media-url"] = v;
          else if (k === "clipboard") opt["update-pasteboard"] = v;
          else opt[k] = v;
        }
        $notify(title, subtitle, body, Object.keys(opt).length ? opt : undefined);
      } else if (attach) {
        $notify(title, subtitle, body, attach);
      } else {
        $notify(title, subtitle, body);
      }
    } else if (isLoon || isSurge) {
      if (attach && typeof attach === "object") {
        const media = attach["media-url"] || attach.mediaUrl;
        const open = attach["open-url"] || attach.openUrl;
        const clip = attach.clipboard || attach["update-pasteboard"];
        const opt = {};
        if (media) opt.mediaUrl = media;
        if (open) opt.openUrl = open;
        if (clip) opt.clipboard = clip;
        $notification.post(title, subtitle, body, Object.keys(opt).length ? opt : undefined);
      } else {
        $notification.post(title, subtitle, body);
      }
    } else {
      console.log(`[NOTIFY:${name}] ${[title, subtitle, body].filter(Boolean).join(" | ")}`);
    }
  };

  const done = (val = {}) => {
    if (typeof g.$done === "function") g.$done(val);
    else console.log(`[DONE:${name}]`, typeof val === "string" ? val : JSON.stringify(val));
  };

  return { name, platform, isQX, isLoon, isSurge, isNode, get, set, arg, http, notify, done };
}

function installQXBridge(name) {
  const env = createEnv(name);
  const g = globalThis;
  if (!env.isQX) {
    g.$prefs = {
      valueForKey: (k) => env.get(k),
      setValueForKey: (v, k) => env.set(k, v),
    };
    g.$notify = (t, s = "", b = "", attach) => env.notify(t, s, b, attach);
    g.$task = {
      fetch: (req) => env.http(req).then(
        (r) => ({ status: r.status, statusCode: r.status, headers: r.headers, body: r.body }),
        (err) => Promise.reject({ error: err?.message || String(err) })
      ),
    };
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
    env.notify("QQ 音乐签到", "缺少签到参数", "请先在 QQ 音乐「我的 → 会员 → 每日签到」手动签到一次");
    return env.done();
  }
  if (!savedCookie) {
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
      env.notify("QQ 音乐签到", "响应解析失败", e.message);
      return env.done();
    }

    const data = obj?.req_0?.data;
    if (data && data.Total !== undefined && data.Total !== null) {
      env.notify("QQ 音乐绿钻成长值签到", "签到成功", `获得 ${data.Total} 积分`);
    } else if (data && data.Msg) {
      env.notify("QQ 音乐绿钻成长值签到", "签到提示", String(data.Msg));
    } else {
      env.notify("QQ 音乐签到", "签到失败", `未返回预期字段 (HTTP ${resp.status})`);
    }
  } catch (err) {
    env.notify("QQ 音乐签到", "请求失败", err?.error || err?.message || String(err));
  }
  env.done();
}

run();
