/**
 * NodeSeek 论坛自动签到（跨 Loon / Quantumult X / Node 共用源码）
 * Upstream: https://github.com/ZenmoFeiShi/Qx/blob/main/Nodeseek_NsCheckin.js (2026-04-08)
 * Fixes: 修复原版缺少 return 导致空头仍发请求、移除明文 Cookie 控制台打印、统一跨端 shim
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

const env = createEnv("NodeSeekCheckin");
const NS_HEADER_KEY = "NS_NodeseekHeaders";
const isCapture = globalThis.$request !== undefined;

const NEED_KEYS = [
  "Connection", "Accept-Encoding", "Priority", "Content-Type", "Origin",
  "refract-sign", "User-Agent", "refract-key", "Sec-Fetch-Mode",
  "Cookie", "Host", "Referer", "Accept-Language", "Accept",
];

function pickNeedHeaders(src = {}) {
  const dst = {};
  const lowerMap = Object.create(null);
  for (const [k, v] of Object.entries(src)) lowerMap[k.toLowerCase()] = v;
  for (const k of NEED_KEYS) {
    const v = src[k] ?? lowerMap[k.toLowerCase()];
    if (v !== undefined) dst[k] = v;
  }
  return dst;
}

async function run() {
  if (isCapture) {
    const picked = pickNeedHeaders($request.headers || {});
    if (!picked.Cookie) {
      env.notify("NS 请求头获取失败", "", "未捕获到 Cookie，请登录后点击个人头像进入资料页重试。");
      return env.done({});
    }
    const ok = env.set(NS_HEADER_KEY, JSON.stringify(picked));
    env.notify(
      ok ? "NS 请求头获取成功" : "NS 请求头保存失败",
      env.platform,
      ok ? `已安全保存 ${Object.keys(picked).length} 个字段（无明文日志）。` : "写入持久化存储失败。"
    );
    return env.done({});
  }

  const raw = env.get(NS_HEADER_KEY);
  if (!raw) {
    env.reportPulse("nodeseek-checkin", "warn", "缺少登录态");
    env.notify("NS 签到失败", "缺少登录态", "请先开启抓包并进入 NodeSeek 个人资料页捕获请求头。");
    return env.done();
  }

  let saved;
  try {
    saved = JSON.parse(raw) || {};
  } catch {
    env.reportPulse("nodeseek-checkin", "fail", "本地凭据损坏");
    env.notify("NS 签到失败", "数据损坏", "本地保存的请求头损坏，请重新捕获。");
    return env.done();
  }

  const randomMode = String(env.arg("random", "true")).toLowerCase() !== "false";
  const url = `https://www.nodeseek.com/api/attendance?random=${randomMode}`;
  const headers = {
    Connection: saved.Connection || "keep-alive",
    "Accept-Encoding": saved["Accept-Encoding"] || "gzip, deflate, br",
    Priority: saved.Priority || "u=3, i",
    "Content-Type": saved["Content-Type"] || "text/plain;charset=UTF-8",
    Origin: saved.Origin || "https://www.nodeseek.com",
    "refract-sign": saved["refract-sign"] || "",
    "User-Agent": saved["User-Agent"] || "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7.2 Mobile/15E148 Safari/604.1",
    "refract-key": saved["refract-key"] || "",
    "Sec-Fetch-Mode": saved["Sec-Fetch-Mode"] || "cors",
    Cookie: saved.Cookie || "",
    Host: saved.Host || "www.nodeseek.com",
    Referer: saved.Referer || "https://www.nodeseek.com/sw.js?v=0.3.33",
    "Accept-Language": saved["Accept-Language"] || "zh-CN,zh-Hans;q=0.9",
    Accept: saved.Accept || "*/*",
  };

  try {
    const resp = await env.http({ url, method: "POST", headers, body: "", timeout: 10000 });
    let msg = "";
    try {
      const obj = JSON.parse(resp.body || "{}");
      if (obj?.message) msg = String(obj.message);
    } catch {}

    if (resp.status === 403) {
      env.reportPulse("nodeseek-checkin", "warn", msg.slice(0, 60) || "403风控");
      env.notify("NS 签到结果", "403 风控", msg.slice(0, 120) || "暂时触发风控，稍后再试");
    } else if (resp.status === 401) {
      env.reportPulse("nodeseek-checkin", "expired", "401未登录");
      env.notify("NS 签到结果", "登录态失效", msg.slice(0, 120) || "请重新抓包捕获请求头");
    } else if (resp.status >= 200 && resp.status < 300) {
      env.reportPulse("nodeseek-checkin", "ok", msg.slice(0, 60) || "签到成功");
      env.notify("NS 签到结果", "签到成功", msg.slice(0, 120) || "签到成功");
    } else {
      env.reportPulse("nodeseek-checkin", "fail", `HTTP ${resp.status}`);
      env.notify("NS 签到结果", `异常 ${resp.status}`, msg.slice(0, 120) || `HTTP ${resp.status} 请求异常`);
    }
  } catch (err) {
    const em = String(err?.error || err?.message || err).slice(0, 120);
    env.reportPulse("nodeseek-checkin", "fail", em.slice(0, 60));
    env.notify("NS 签到结果", "请求错误", em);
  }
  env.done();
}

run().catch((err) => {
  const em = String(err?.error || err?.message || err).slice(0, 120);
  env.reportPulse("nodeseek-checkin", "fail", em.slice(0, 60));
  env.notify("NS 签到结果", "运行异常", em);
  env.done();
});
