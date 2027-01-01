// NodeXRay · 节点全科 X 光诊断（Loon generic 长按节点/策略组 + Quantumult X event-interaction 双端共用）
// 合并并升级原 IPPure 纯净度检测 + ChatGPT 可用性检测，免 MITM、零常驻内存、零持久化写入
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
const env = createEnv("NodeXRay");

/* ───────── 通用工具 ───────── */
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const COLOR = { ok: "#34C759", warn: "#FF9500", bad: "#FF3B30" };
const ICON = { ok: "checkmark.shield.fill", warn: "exclamationmark.shield.fill", bad: "xmark.shield.fill" };
const RESTRICTED = new Set(["CN", "HK", "MO", "RU", "IR", "KP", "SY", "CU", "BY", "VE"]);
const ST = ["❌", "⚠️", "✅"];

const str = (v) => (typeof v === "string" ? v.trim() : v && typeof v === "object" && typeof v.name === "string" ? v.name.trim() : "");
const safeJSON = (s) => { try { return typeof s === "string" ? JSON.parse(s) : s && typeof s === "object" ? s : null; } catch (_) { return null; } };
const toBool = (v, d) => (v === undefined || v === null || v === "" ? d : typeof v === "boolean" ? v : !/^(false|0|no|off)$/i.test(String(v).trim()));
const clamp = (n, lo, hi, d) => { const x = Number(n); return Number.isFinite(x) ? Math.min(hi, Math.max(lo, Math.round(x))) : d; };
const hdr = (h, k) => { if (!h || typeof h !== "object") return ""; const key = Object.keys(h).find((x) => x.toLowerCase() === k); return key ? String(h[key]) : ""; };
const flag = (cc) => (/^[A-Z]{2}$/i.test(cc || "") ? String.fromCodePoint(...cc.toUpperCase().split("").map((c) => 0x1f1a5 + c.charCodeAt(0))) : "🏳️");
const parseTrace = (body) => Object.fromEntries(String(body || "").split("\n").map((l) => l.split("=")).filter((p) => p.length >= 2).map(([k, ...v]) => [k.trim(), v.join("=").trim()]));
const normAsn = (a) => (a === undefined || a === null || a === "" ? "" : String(a).replace(/^AS/i, ""));
const isFakeIP = (ip) => /^198\.(18|19)\./.test(ip || "") || /^f[cd][0-9a-f]{2}:/i.test(ip || "");

function expandIPv6(ip) {
  const clean = String(ip || "").split("%")[0].toLowerCase();
  if (!clean.includes(":")) return null;
  const halves = clean.split("::");
  if (halves.length > 2) return null;
  const parsePart = (p) => {
    if (!p) return [];
    const segs = p.split(":");
    const out = [];
    for (const s of segs) {
      if (s.includes(".")) {
        const oct = s.split(".").map(Number);
        if (oct.length !== 4 || oct.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        out.push(((oct[0] << 8) | oct[1]).toString(16), ((oct[2] << 8) | oct[3]).toString(16));
      } else if (/^[0-9a-f]{1,4}$/.test(s)) {
        out.push(s);
      } else {
        return null;
      }
    }
    return out;
  };
  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const fill = 8 - left.length - right.length;
  if (fill < 0) return null;
  return left.concat(Array(fill).fill("0"), right);
}

function maskIP(ip, on) {
  if (!on || !ip) return ip || "";
  const s = String(ip).trim();
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(s)) return s.split(".").slice(0, 3).concat("*").join(".");
  const v6 = expandIPv6(s);
  if (v6) return `${v6.slice(0, 3).join(":")}:*`;
  return s.includes(":") ? `${s.split(":").slice(0, 2).join(":")}:*` : s;
}

function localGeo(ip) {
  const u = globalThis.$utils;
  if (!u || !ip) return { cc: "", asn: "", org: "" };
  const g = (k) => { try { const v = typeof u[k] === "function" ? u[k](ip) : ""; return v ? String(v) : ""; } catch (_) { return ""; } };
  return { cc: g("geoip").toUpperCase(), asn: normAsn(g("ipasn")), org: g("ipaso") };
}

/* ───────── 参数与上下文脱敏 ───────── */
function readOpts() {
  const a = (k, d) => { try { return env.arg(k, d); } catch (_) { return d; } };
  return {
    purity: toBool(a("CheckPurity", true), true),
    ai: toBool(a("CheckAI", true), true),
    dns: toBool(a("CheckDNS", true), true),
    mask: toBool(a("MaskIP", false), false),
    timeout: clamp(a("TimeoutMs", 5500), 2000, 10000, 5500),
  };
}

function sanitizeLabel(raw, maskOn) {
  let s = String(raw || "").trim();
  if (!s) return "";
  s = s.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, "$1***@");
  s = s.replace(/(pass(?:word)?|pwd|psk|uuid|key|token|secret|auth|private)\s*[=:]\s*[^,&;\s"]+/gi, "$1=***");
  s = s.replace(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/gi, "***");
  if (maskOn) {
    s = s.replace(/\[([0-9a-f:]+)\](?::\d{1,5})?/gi, (_, v6) => `[${maskIP(v6, true)}]`);
    s = s.replace(/\b(\d{1,3}(?:\.\d{1,3}){3})(?::\d{1,5})?\b/g, (_, v4) => maskIP(v4, true));
    s = s.replace(/(?::\d{2,5})\b/g, ":*");
  }
  return s.slice(0, 80);
}

function chainText(c, maskOn) {
  if (!c) return "";
  if (typeof c === "string") {
    const j = safeJSON(c);
    return j && typeof j === "object" ? chainText(j, maskOn) : sanitizeLabel(c, maskOn);
  }
  if (Array.isArray(c)) {
    return sanitizeLabel(
      c.map((x) => str(x) || (typeof x === "object" && x ? str(x.node) || str(x.policy) : "")).filter(Boolean).join(" → "),
      maskOn
    );
  }
  if (typeof c === "object") {
    const list = c.chain || c.nodes || c.proxies || c.list;
    if (Array.isArray(list)) return chainText(list, maskOn);
    return sanitizeLabel(str(c) || str(c.node) || str(c.policy), maskOn);
  }
  return "";
}

function parseCtx(maskOn) {
  const ctx = { policy: "", displayPolicy: "", group: "", chain: "", proto: "" };
  let p = null;
  try { p = globalThis.$environment?.params ?? null; } catch (_) { p = null; }
  if (typeof p === "string") {
    const j = safeJSON(p);
    if (j && typeof j === "object") p = j;
    else { ctx.policy = p.trim(); p = null; }
  }
  if (p && typeof p === "object") {
    ctx.policy = str(p.node) || str(p.policy) || str(p.nodeInfo?.name) || ctx.policy;
    ctx.group = sanitizeLabel(str(p.policyGroup) || str(p.policyGroup?.policy), maskOn);
    ctx.chain = chainText(p.proxyChainInfo, maskOn);
    ctx.proto = sanitizeLabel(str(p.nodeInfo?.protocol), false).slice(0, 24);
  }
  let arg;
  try { arg = globalThis.$argument; } catch (_) { arg = undefined; }
  if (!ctx.policy && typeof arg === "string" && arg.trim() && !safeJSON(arg) && !arg.includes("=")) {
    ctx.policy = arg.trim();
  }
  ctx.displayPolicy = sanitizeLabel(ctx.policy, maskOn);
  return ctx;
}

/* ───────── 网络探测（按端隔离路由与重定向控制） ───────── */
async function probe(url, timeout, policy, opts = {}) {
  const t0 = Date.now();
  try {
    const req = {
      url,
      method: "GET",
      timeout,
      headers: Object.assign({ "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" }, opts.headers || {}),
    };
    const noRedirect = opts.noRedirect === true;
    if (env.isLoon) {
      if (policy) req.node = policy;
      if (noRedirect) req["auto-redirect"] = false;
    } else if (env.isQX) {
      const qxOpts = {};
      if (policy) qxOpts.policy = policy;
      if (noRedirect) qxOpts.redirection = false;
      if (Object.keys(qxOpts).length) req.opts = qxOpts;
    } else if (policy) {
      req.node = policy;
    }
    const r = await env.http(req);
    const body = typeof r?.body === "string" ? r.body : r?.body == null ? "" : String(r.body);
    return { status: Number(r?.status) || 0, headers: r?.headers || {}, body, ms: Date.now() - t0 };
  } catch (e) {
    return { status: 0, headers: {}, body: "", ms: Date.now() - t0, err: String(e?.message || e || "error") };
  }
}

/* ───────── 模块一 · 出口身份与纯净度 ───────── */
function parseScore(raw) {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

async function checkPurity(ctx, T) {
  const r = await probe("https://my.ippure.com/v1/info", T, ctx.policy, { headers: { Accept: "application/json" } });
  const j = r.status === 200 ? safeJSON(r.body) : null;
  if (j && typeof j === "object" && j.ip) {
    const ip = String(j.ip), loc = localGeo(ip);
    return {
      src: "IPPure", ip, ms: r.ms,
      cc: String(j.countryCode || j.country_code || loc.cc || "").toUpperCase(),
      place: [j.country, j.region, j.city].filter(Boolean).join(" · "),
      asn: normAsn(j.asn) || loc.asn,
      org: j.asOrganization || j.asOrg || j.org || loc.org,
      residential: typeof j.isResidential === "boolean" ? j.isResidential : null,
      broadcast: typeof j.isBroadcast === "boolean" ? j.isBroadcast : null,
      score: parseScore(j.fraudScore ?? j.fraud_score),
    };
  }
  const t = await probe("https://1.1.1.1/cdn-cgi/trace", T, ctx.policy);
  const kv = t.status === 200 ? parseTrace(t.body) : {};
  if (!kv.ip) return { failed: true, err: r.err || t.err || `HTTP ${r.status}/${t.status}` };
  const loc = localGeo(kv.ip);
  return {
    src: "CF", degraded: true, ip: kv.ip, ms: t.ms,
    cc: String(kv.loc || loc.cc || "").toUpperCase(),
    place: kv.colo ? `CF ${kv.colo}` : "",
    asn: loc.asn, org: loc.org,
    residential: null, broadcast: null, score: null,
  };
}

const riskLabel = (s) => (s === null ? "未知" : s <= 20 ? "极佳" : s <= 50 ? "良好" : s <= 75 ? "偏高" : "高危");

/* ───────── 模块二 · AI 风控与连通矩阵 ───────── */
async function checkAI(ctx, T) {
  const t = Math.min(T, 5500);
  const [trace, web, sess, api, claude, gemini] = await Promise.all([
    probe("https://chatgpt.com/cdn-cgi/trace", t, ctx.policy),
    probe("https://chatgpt.com/", t, ctx.policy, { noRedirect: true }),
    probe("https://chatgpt.com/api/auth/session", t, ctx.policy),
    probe("https://api.openai.com/v1/models", t, ctx.policy),
    probe("https://claude.ai/login", t, ctx.policy, { noRedirect: true }),
    probe("https://gemini.google.com/", t, ctx.policy, { noRedirect: true }),
  ]);

  const kv = trace.status === 200 ? parseTrace(trace.body) : {};
  const out = { loc: String(kv.loc || "").toUpperCase(), colo: kv.colo || "" };
  const blocked = (s) => s === 403 || s === 451;

  if (blocked(sess.status) || blocked(web.status)) {
    out.gpt = { lv: 1, text: `风控受限(${blocked(sess.status) ? sess.status : web.status})` };
  } else if (sess.status === 200 && web.status >= 200 && web.status < 400) {
    out.gpt = { lv: 2, text: "完整可用" };
  } else if (!sess.status && !web.status) {
    out.gpt = { lv: 0, text: "不可达" };
  } else {
    out.gpt = { lv: 1, text: `部分可用(web ${web.status || "×"}/sess ${sess.status || "×"})` };
  }
  if (out.gpt.lv === 2 && RESTRICTED.has(out.loc)) out.gpt = { lv: 1, text: `地区不支持(${out.loc})` };
  out.gpt.ms = Math.max(web.ms, sess.ms);

  const apiUnsup = /unsupported_country/i.test(api.body);
  out.api = api.status === 200 || (api.status === 401 && !apiUnsup)
    ? { lv: 2, text: `可达(${api.status})` }
    : api.status === 403 || apiUnsup
      ? { lv: 1, text: "地区受限(403)" }
      : api.status ? { lv: 1, text: `HTTP ${api.status}` } : { lv: 0, text: "超时" };
  out.api.ms = api.ms;

  const cLoc = hdr(claude.headers, "location");
  const cUnsup = /unavailable|not-available|app-unavailable/i.test(cLoc) || /app-unavailable|not available in your country/i.test(claude.body);
  out.claude = cUnsup || claude.status === 451
    ? { lv: 1, text: "地区受限" }
    : claude.status === 403
      ? { lv: 1, text: "受限/挑战(403)" }
      : [200, 301, 302, 307, 308].includes(claude.status)
        ? { lv: 2, text: "可达" }
        : claude.status ? { lv: 1, text: `HTTP ${claude.status}` } : { lv: 0, text: "不可达" };
  out.claude.ms = claude.ms;

  const gLoc = hdr(gemini.headers, "location");
  const gUnsup = /unsupported|unavailable|\/faq/i.test(gLoc) || /not (yet )?available in your (country|region)/i.test(gemini.body);
  out.gemini = gUnsup || blocked(gemini.status)
    ? { lv: 1, text: `受限${gemini.status ? `(${gemini.status})` : ""}` }
    : [200, 301, 302, 307, 308].includes(gemini.status)
      ? { lv: 2, text: "可达" }
      : gemini.status ? { lv: 1, text: `HTTP ${gemini.status}` } : { lv: 0, text: "不可达" };
  out.gemini.ms = gemini.ms;

  out.allFail = [out.gpt, out.api, out.claude, out.gemini].every((x) => x.lv === 0);
  return out;
}

/* ───────── 模块三 · DNS 与出口落点对照（仅 Loon Build 988+） ───────── */
function pickRecord(res) {
  const r = safeJSON(res) || {};
  const list = [r.answers, r.addresses, r.ips, r.result, r.records, r.data].find(Array.isArray) || [];
  for (const x of list) {
    const ip = typeof x === "string" ? x : x && (x.value || x.data || x.address || x.ip);
    if (typeof ip === "string" && (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip) || ip.includes(":"))) {
      return { ip, cache: !!(r.fromCache ?? r.cache) };
    }
  }
  return null;
}

function checkDNS(T) {
  return new Promise((resolve) => {
    const d = globalThis.$dns;
    if (!d || typeof d.query !== "function") return resolve({ skipped: true });
    let settled = false, timer = null;
    const fin = (v) => { if (settled) return; settled = true; if (timer) clearTimeout(timer); resolve(v); };
    const t = Math.min(T, 3000);
    if (typeof setTimeout === "function") timer = setTimeout(() => fin({ failed: true, err: "timeout" }), t + 800);
    try {
      d.query({ domain: "chatgpt.com", timeout: t }, (...args) => {
        try {
          const rec = args.map(pickRecord).find(Boolean);
          if (!rec) return fin({ failed: true, err: "无 A/AAAA 记录" });
          const fake = isFakeIP(rec.ip);
          fin(Object.assign(rec, { fake }, fake ? {} : localGeo(rec.ip)));
        } catch (e) { fin({ failed: true, err: String(e?.message || e) }); }
      });
    } catch (e) { fin({ failed: true, err: String(e?.message || e) }); }
  });
}

/* ───────── 汇总渲染 ───────── */
function render(ctx, o, P, A, D) {
  const L = [];
  const label = ctx.displayPolicy || "默认路由";
  L.push(`🎯 节点：${label}${ctx.proto ? ` (${ctx.proto})` : ""}${ctx.group ? ` | 组：${ctx.group}` : ""}`);
  if (ctx.chain) L.push(`⛓ 链路：${ctx.chain}`);

  if (P && !P.failed) {
    L.push(`📍 出口：${maskIP(P.ip, o.mask)} ${flag(P.cc)} ${P.cc || "??"}${P.place ? ` · ${P.place}` : ""}`);
    if (P.asn || P.org) L.push(`🏢 ${P.asn ? `AS${P.asn} ` : ""}${P.org || ""}`.trim());
    const type = P.residential === true ? "住宅" : P.residential === false ? "机房" : "类型未知";
    const native = P.broadcast === true ? "广播" : P.broadcast === false ? "原生" : "原生性未知";
    L.push(P.degraded ? "🧪 纯净度：IPPure 不可用，已降级 CF+离线ASN" : `🧪 纯净度：${P.score ?? "-"} ${riskLabel(P.score)} | ${type} | ${native}`);
  } else if (P) {
    L.push(`📍 出口：探测失败（${P.err}）`);
  }

  if (A) {
    const loc = A.loc ? ` · ${A.loc}${A.colo ? "/" + A.colo : ""}` : "";
    L.push(`🤖 ChatGPT ${ST[A.gpt.lv]} ${A.gpt.text}${loc} ${A.gpt.ms}ms | API ${ST[A.api.lv]} ${A.api.text}`);
    L.push(`🧠 Claude ${ST[A.claude.lv]} ${A.claude.text} ${A.claude.ms}ms · Gemini ${ST[A.gemini.lv]} ${A.gemini.text} ${A.gemini.ms}ms`);
  }

  if (D && !D.skipped) {
    if (D.failed) {
      L.push(`🌐 DNS：查询失败（${D.err}）`);
    } else if (D.fake) {
      L.push(`🌐 DNS：Fake-IP ${maskIP(D.ip, o.mask)}${D.cache ? "（缓存）" : ""}，不对照落点`);
    } else {
      const diff = D.cc && P && !P.failed && P.cc && D.cc !== P.cc ? " · 观测差异(Anycast/CDN 常见，非必然泄漏)" : "";
      L.push(`🌐 DNS：${maskIP(D.ip, o.mask)} ${D.cc || "??"}${D.asn ? ` AS${D.asn}` : ""}${D.cache ? "（缓存）" : ""}${diff}`);
    }
  } else if (o.dns && D?.skipped) {
    L.push("🌐 DNS：当前环境无 $dns.query，已跳过");
  }

  const ok = P && !P.failed;
  const cc = ok ? P.cc : (A?.loc || "");
  const regionOk = !!cc && !RESTRICTED.has(cc);
  const lowRisk = ok && (P.score !== null ? P.score <= 50 : P.residential === true);
  const isRes = ok && P.residential === true;
  const aiOk = A ? (A.gpt.lv === 2 || (A.claude.lv === 2 && A.gemini.lv === 2)) : null;

  let tip, lv;
  if ((P ? P.failed : true) && (A ? A.allFail : true)) {
    lv = "bad";
    tip = D && D.failed ? "节点不可用，请优先排查本机 DNS/HostMap" : "节点不可用（出口与 AI 探测均失败）";
  } else if (lowRisk && isRes && aiOk !== false && regionOk) {
    lv = "ok";
    tip = "适合 🤖 AI 服务 / 💳 海外支付";
  } else if (lowRisk && aiOk !== false && regionOk) {
    lv = "ok";
    tip = "适合 🤖 AI 服务（低风险机房，海外支付优选住宅）";
  } else if (aiOk && regionOk) {
    lv = "warn";
    tip = "适合 🤖 AI 服务（纯净度一般，慎用支付）";
  } else if (!regionOk && cc) {
    lv = "bad";
    tip = `仅适合日常浏览（出口 ${cc} 属 AI 受限区）`;
  } else {
    lv = ok && P.score !== null && P.score > 75 ? "bad" : "warn";
    tip = "仅适合日常浏览（机房高风险或 AI 受限）";
  }
  L.push(`💡 建议：${tip}`);

  return { title: `NodeXRay · ${label}`, content: L.join("\n"), icon: ICON[lv], "icon-color": COLOR[lv] };
}

/* ───────── 主流程（严格单次 env.done） ───────── */
let finished = false, watchdog = null;
function finish(p) {
  if (finished) return;
  finished = true;
  if (watchdog) clearTimeout(watchdog);
  if (env.isQX) env.done({ title: p.title, content: p.content });
  else env.done(p);
}

async function main() {
  const o = readOpts(), ctx = parseCtx(o.mask);
  if (typeof setTimeout === "function") {
    watchdog = setTimeout(() => finish({
      title: "NodeXRay ⏱",
      content: "整体检测超时，请稍后重试或调大 TimeoutMs",
      icon: ICON.bad,
      "icon-color": COLOR.bad,
    }), o.timeout * 2 + 3000);
  }
  const [P, A, D] = await Promise.all([
    o.purity ? checkPurity(ctx, o.timeout).catch((e) => ({ failed: true, err: String(e?.message || e) })) : null,
    o.ai ? checkAI(ctx, o.timeout).catch(() => null) : null,
    o.dns ? checkDNS(o.timeout).catch((e) => ({ failed: true, err: String(e?.message || e) })) : null,
  ]);
  if (!o.purity && !o.ai && !o.dns) {
    return { title: "NodeXRay", content: "所有检测项均已关闭（CheckPurity/CheckAI/CheckDNS）", icon: ICON.warn, "icon-color": COLOR.warn };
  }
  return render(ctx, o, P, A, D);
}

main()
  .then(finish)
  .catch((e) => finish({
    title: "NodeXRay ❌",
    content: `脚本异常：${String(e?.message || e).slice(0, 120)}`,
    icon: ICON.bad,
    "icon-color": COLOR.bad,
  }));
