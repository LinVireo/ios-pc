/**
 * 节点流媒体解锁与纯净度雷达（Loon generic + Quantumult X event-interaction 双端共用 · 免 MITM）
 * 一键并发探测：Netflix（完整/仅自制）、Disney+、YouTube Premium（含送中检测）、TikTok 地区与 IPPure 出口纯净度。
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

const env = createEnv("MediaUnlock");

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.4 Mobile/15E148 Safari/604.1";
const TIMEOUT_MS = 5000;

function pickHeader(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === target) return String(v || "");
  }
  return "";
}

async function httpGet(url, policy, extraHeaders = {}, redirect = true) {
  const t0 = Date.now();
  const req = {
    url,
    method: "GET",
    timeout: TIMEOUT_MS,
    headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9", ...extraHeaders },
    "auto-redirect": redirect,
    "auto-cookie": false,
  };
  if (env.isQX) req.opts = policy ? { policy, redirection: redirect } : { redirection: redirect };
  if (env.isLoon && policy) req.node = policy;
  try {
    const r = await env.http(req);
    return {
      ok: true,
      status: Number(r.status || 0),
      headers: r.headers || {},
      body: String(r.body || "").slice(0, 65536),
      ms: Math.max(1, Date.now() - t0),
    };
  } catch (e) {
    return {
      ok: false,
      status: 0,
      headers: {},
      body: "",
      ms: Math.max(1, Date.now() - t0),
      err: String(e?.error || e?.message || e || "超时").slice(0, 48),
    };
  }
}

async function checkNetflix(policy) {
  const [fullR, origR] = await Promise.all([
    httpGet("https://www.netflix.com/title/70143836", policy, {}, true),
    httpGet("https://www.netflix.com/title/81280792", policy, {}, true),
  ]);
  const extractRegion = (r) => {
    const origUrl = pickHeader(r.headers, "x-originating-url") || pickHeader(r.headers, "location");
    const m1 = origUrl.match(/netflix\.com\/([a-z]{2}(?:-[a-z]{2})?)\//i);
    if (m1) return m1[1].split("-")[0].toUpperCase();
    const m2 = r.body.match(/"country"\s*:\s*"([A-Z]{2})"/);
    return m2 ? m2[1] : "";
  };
  if (!fullR.ok && !origR.ok) return { level: 0, text: `❌ 失败 (${fullR.err || "超时"})` };
  if (fullR.status === 403 || origR.status === 403) return { level: 0, text: "❌ 不可用 (403 封锁)" };
  if (fullR.status === 200) {
    const cc = extractRegion(fullR) || "US";
    return { level: 2, text: `✅ 完整解锁 (${cc}) · ${fullR.ms}ms` };
  }
  if (origR.status === 200) {
    const cc = extractRegion(origR);
    return { level: 1, text: `🟡 仅自制剧${cc ? ` (${cc})` : ""} · ${origR.ms}ms` };
  }
  return { level: 0, text: `❌ 不支持 (HTTP ${fullR.status || origR.status})` };
}

async function checkDisney(policy) {
  const r = await httpGet("https://www.disneyplus.com/", policy, {}, false);
  if (!r.ok) return { level: 0, text: `❌ 失败 (${r.err || "超时"})` };
  const loc = pickHeader(r.headers, "location");
  if (/unavailable|not-available/i.test(loc) || /unavailable/i.test(r.body) || r.status === 403) {
    return { level: 0, text: "❌ 地区不支持" };
  }
  const m = loc.match(/disneyplus\.com\/([a-z]{2}-[a-z]{2})\b/i) || r.body.match(/"countryCode"\s*:\s*"([A-Z]{2})"/);
  const cc = m ? m[1].split("-").pop().toUpperCase() : "";
  if (r.status >= 200 && r.status < 400) {
    return { level: 2, text: `✅ 已解锁${cc ? ` (${cc})` : ""} · ${r.ms}ms` };
  }
  return { level: 0, text: `❌ 异常 (HTTP ${r.status})` };
}

async function checkYouTube(policy) {
  const r = await httpGet("https://www.youtube.com/premium", policy, {}, true);
  if (!r.ok) return { level: 0, text: `❌ 失败 (${r.err || "超时"})` };
  const gl = (r.body.match(/"GL"\s*:\s*"([A-Z]{2})"/) || [])[1] || "";
  if (gl === "CN" || /YouTube Premium is not available in your country/i.test(r.body)) {
    return { level: 0, text: gl === "CN" ? "🔴 已送中 (CN)" : `❌ 地区不支持${gl ? ` (${gl})` : ""}` };
  }
  if (r.status === 200 && gl) {
    return { level: 2, text: `✅ 已解锁 (${gl}) · ${r.ms}ms` };
  }
  return r.status === 200
    ? { level: 1, text: `🟡 可访问 (地区未显) · ${r.ms}ms` }
    : { level: 0, text: `❌ HTTP ${r.status}` };
}

async function checkTikTok(policy) {
  const r = await httpGet("https://www.tiktok.com/", policy, {}, true);
  if (!r.ok) return { level: 0, text: `❌ 失败 (${r.err || "超时"})` };
  const m = r.body.match(/"region"\s*:\s*"([A-Z]{2})"/) || r.body.match(/"countryCode"\s*:\s*"([A-Z]{2})"/);
  const cc = m ? m[1] : "";
  if (cc === "CN" || r.status === 403 || r.status === 451) {
    return { level: 0, text: `❌ 地区受限${cc ? ` (${cc})` : ""}` };
  }
  if (r.status === 200 && cc) return { level: 2, text: `✅ 已解锁 (${cc}) · ${r.ms}ms` };
  return r.status >= 200 && r.status < 400
    ? { level: 1, text: `🟡 可达 (待验证地区) · ${r.ms}ms` }
    : { level: 0, text: `❌ HTTP ${r.status}` };
}

async function checkExit(policy) {
  const r = await httpGet("https://my.ippure.com/v1/info", policy, {}, true);
  if (r.ok && r.status === 200) {
    try {
      const d = JSON.parse(r.body);
      if (d?.ip) {
        const attr = `${d.isResidential ? "住宅" : "机房"}·${d.isBroadcast ? "广播" : "原生"}`;
        const loc = [d.countryCode || "", d.city || ""].filter(Boolean).join("·") || "未知";
        const score = typeof d.fraudScore === "number" ? `风控 ${d.fraudScore}` : "未评级";
        return `${loc} · ${attr} · ${score}`;
      }
    } catch (_e) {}
  }
  const cf = await httpGet("https://www.cloudflare.com/cdn-cgi/trace", policy, {}, true);
  if (cf.ok && cf.body) {
    const loc = (cf.body.match(/^loc=(.+)$/m) || [])[1] || "-";
    const colo = (cf.body.match(/^colo=(.+)$/m) || [])[1] || "-";
    return `CF ${loc} (${colo}) · ${cf.ms}ms`;
  }
  return "出口探测失败";
}

async function run() {
  const g = globalThis;
  const rawParam = g.$environment?.params;
  const policy = (typeof rawParam === "string" ? rawParam : rawParam?.node)
    || (typeof g.$argument === "string" ? g.$argument : "") || "";

  const [nf, dp, yt, tt, exitStr] = await Promise.all([
    checkNetflix(policy),
    checkDisney(policy),
    checkYouTube(policy),
    checkTikTok(policy),
    checkExit(policy),
  ]);

  const fullCount = [nf, dp, yt, tt].filter((x) => x.level === 2).length;
  const anyCount = [nf, dp, yt, tt].filter((x) => x.level >= 1).length;
  const icon = fullCount >= 3 ? "play.tv.fill" : anyCount >= 2 ? "tv.circle.fill" : "exclamationmark.triangle.fill";
  const color = fullCount >= 3 ? "#34C759" : anyCount >= 2 ? "#FF9500" : "#FF3B30";

  const lines = [
    `出口画像: ${exitStr}`,
    `Netflix : ${nf.text}`,
    `Disney+ : ${dp.text}`,
    `YouTube : ${yt.text}`,
    `TikTok  : ${tt.text}`,
  ];
  const title = policy ? `流媒体雷达 · ${policy}` : "流媒体解锁与纯净度雷达";
  if (env.isQX) return env.done({ title, content: lines.join("\n") });
  return env.done({ title, content: lines.join("\n"), icon, "icon-color": color });
}

run().catch((e) => env.done({ title: "流媒体雷达异常", content: String(e?.message || e || "未知错误") }));
