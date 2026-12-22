/**
 * 夸克扫描王每日签到（请求重放型，跨平台：Loon / Quantumult X / Surge / Node）
 * 思路与接口源自：Xiang-0925/Loon-Plugins (quark-scan-sign.js)
 * 过滤要点：仅保存 POST 且 body.product === "welfare_create" 的签到请求，避免 OPTIONS / product=filter 覆盖。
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
(function () {
  const env = createEnv("夸克扫描王签到");
  const STORE_KEY = "quark_scan_sign_req";
  const DROP_HEADERS = new Set([
    "host",
    "content-length",
    "accept-encoding",
    "connection",
    "proxy-connection",
    "keep-alive",
    "transfer-encoding",
  ]);

  function sanitizeHeaders(raw) {
    const out = {};
    if (!raw || typeof raw !== "object") return out;
    for (const k of Object.keys(raw)) {
      const lk = k.toLowerCase();
      if (lk.startsWith(":") || DROP_HEADERS.has(lk)) continue;
      out[k] = raw[k];
    }
    return out;
  }

  function isNotifyEnabled() {
    const v = env.arg("notify", true);
    return !(v === false || v === "false" || v === "0" || v === 0);
  }

  function notifyIf(sub, body, force = false) {
    env.reportPulse("quark-scan-checkin", force ? "fail" : "ok", `${sub}${body ? " · " + body : ""}`);
    if (force || isNotifyEnabled()) env.notify("夸克扫描王签到", sub, body);
  }

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  async function capture() {
    const req = globalThis.$request;
    const method = String((req && req.method) || "POST").toUpperCase();
    const body = (req && req.body) || "";
    let isSign = false;
    try {
      isSign = JSON.parse(body).product === "welfare_create";
    } catch {
      isSign = false;
    }
    if (method === "POST" && isSign) {
      const first = !env.get(STORE_KEY);
      env.set(
        STORE_KEY,
        JSON.stringify({
          url: req.url,
          headers: sanitizeHeaders(req.headers),
          body,
          savedAt: new Date().toISOString(),
        })
      );
      env.notify(
        "夸克扫描王签到",
        first ? "请求已保存" : "请求已刷新",
        "已精确捕获 welfare_create 请求，可关闭抓包开关"
      );
    }
    env.done({});
  }

  async function checkin() {
    const raw = env.get(STORE_KEY);
    if (!raw) {
      notifyIf("未保存请求", "请先开启抓包开关，在夸克扫描王手动签到一次", true);
      env.done();
      return;
    }
    let saved;
    try {
      saved = JSON.parse(raw);
    } catch {
      saved = null;
    }
    if (!saved || !saved.url) {
      notifyIf("保存的数据已损坏", "请重新开启抓包开关并手动签到一次", true);
      env.done();
      return;
    }

    let resp = null;
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        resp = await env.http({
          url: saved.url,
          method: "POST",
          headers: sanitizeHeaders(saved.headers),
          body: saved.body || "",
          timeout: 15000,
          node: "DIRECT",
          opts: { policy: "DIRECT" },
        });
        lastErr = null;
        if (resp.status >= 500 && attempt < 3) {
          await sleep(1500 * attempt);
          continue;
        }
        break;
      } catch (e) {
        lastErr = e;
        if (attempt < 3) await sleep(1500 * attempt);
      }
    }

    if (lastErr || !resp) {
      notifyIf("网络失败", String((lastErr && lastErr.message) || lastErr || "unknown"), true);
      env.done();
      return;
    }

    let json = null;
    try {
      json = JSON.parse(resp.body || "");
    } catch {
      json = null;
    }

    if (json && (json.code === 0 || json.status === 200 || json.success === true)) {
      const msg = String(json.message || json.msg || "").slice(0, 120);
      notifyIf("签到成功", msg || `HTTP ${resp.status}`);
    } else if (json) {
      const code = json.code ?? json.status ?? resp.status;
      const msg = String(json.message || json.msg || JSON.stringify(json)).slice(0, 120);
      const already = /已签|重复|already/i.test(msg);
      notifyIf(already ? "今日已签" : `结果 ${code}`, msg, !already);
    } else {
      notifyIf(`完成 ${resp.status}`, String(resp.body || "").slice(0, 120), resp.status >= 400);
    }
    env.done();
  }

  (async () => {
    if (typeof $request !== "undefined" && $request && $request.url) {
      await capture();
    } else {
      await checkin();
    }
  })().catch((err) => {
    const m = String((err && err.message) || err);
    env.reportPulse("quark-scan-checkin", "fail", m.slice(0, 60));
    env.notify("夸克扫描王签到", "运行异常", m);
    env.done({});
  });
})();
