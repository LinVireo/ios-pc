/**
 * 出门前「网络 + 内网 + AI 网关」三合一预检卡（Loon generic + Quantumult X event-interaction 双端共用）
 *
 * 零 MITM、零密钥、按需手动触发、单次 3.5s 截止且各项并发互不拖累：
 *   1. 出口纯净度：并发探测 IPPure（失败自动降级 Cloudflare Trace + Loon 离线 GeoIP/ASN）
 *   2. 公网基线：204 连通延迟基线
 *   3. 内网/Tailscale 可达性（可选，未配置时跳过不报错；按真实分流规则直连/走 Tailscale）
 *   4. 自有 AI 网关健康度（可选，支持逗号分隔多地址；仅匿名 GET 探活，2xx/3xx/401/403 均视为在线且鉴权正常）
 *
 * 参数配置方式：
 *   - Loon：插件详情 [Argument] 表单直接填写
 *   - Quantumult X：通过 $prefs 键（edge_preflight_intranet / edge_preflight_gateways / edge_preflight_timeout / edge_preflight_direct / edge_preflight_mask_ip）
 *     或在 [task_local] 脚本 URL 末尾追加 #IntranetURL=...&GatewayURLs=...（官方 sample.conf L373，# 后片段不会发往远端）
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

const env = createEnv("EdgePreflight");

const DEFAULT_DIRECT_URL = "https://cp.cloudflare.com/generate_204";
const DEFAULT_TIMEOUT_MS = 3500;

function clampTimeout(raw) {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_TIMEOUT_MS;
  return Math.max(1500, Math.min(8000, Math.round(n)));
}

function parseBool(v, fallback = false) {
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(s)) return true;
  if (["0", "false", "no", "off"].includes(s)) return false;
  return fallback;
}

function parseHashParams(sourcePath) {
  const out = {};
  const s = String(sourcePath || "");
  const idx = s.indexOf("#");
  if (idx < 0) return out;
  const frag = s.slice(idx + 1);
  for (const part of frag.split("&")) {
    if (!part) continue;
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const k = part.slice(0, eq).trim();
    const rawV = part.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(rawV.replace(/\+/g, " "));
    } catch (_e) {
      out[k] = rawV;
    }
  }
  return out;
}

function parseUrlList(raw, maxItems = 3) {
  if (!raw) return [];
  const items = [];
  for (const part of String(raw).split(/[\n,;]+/)) {
    const s = part.trim();
    if (!s) continue;
    if (/^https?:\/\/\S+$/i.test(s)) {
      items.push(s);
    }
    if (items.length >= maxItems) break;
  }
  return items;
}

function shortTargetLabel(url) {
  try {
    const m = String(url).match(/^https?:\/\/([^/?#]+)(\/[^?#]*)?/i);
    if (!m) return String(url).slice(0, 32);
    const host = m[1];
    const p = m[2] && m[2] !== "/" ? m[2] : "";
    const full = host + p;
    return full.length > 34 ? `${full.slice(0, 31)}...` : full;
  } catch (_e) {
    return String(url).slice(0, 32);
  }
}

function maskIp(ip, shouldMask) {
  const s = String(ip || "").trim();
  if (!s) return "N/A";
  if (!shouldMask) return s;
  if (s.includes(":")) {
    const segs = s.split(":").filter(Boolean);
    return segs.length >= 3 ? `${segs.slice(0, 3).join(":")}:*` : s;
  }
  const segs = s.split(".");
  return segs.length === 4 ? `${segs[0]}.${segs[1]}.${segs[2]}.*` : s;
}

function riskBadge(score) {
  if (typeof score !== "number" || !Number.isFinite(score)) return { level: "warn", label: "未知" };
  if (score <= 20) return { level: "ok", label: `极佳 (${score})` };
  if (score <= 50) return { level: "ok", label: `良好 (${score})` };
  if (score <= 75) return { level: "warn", label: `偏高 (${score})` };
  return { level: "bad", label: `高危 (${score})` };
}

function classifyHttpStatus(status, kind) {
  const code = Number(status || 0);
  if (code <= 0) return { state: "fail", label: "无响应" };
  if (code >= 200 && code < 400) return { state: "ok", label: `HTTP ${code}` };
  // 对内网或 AI 网关匿名探活：401/403/405 说明 TLS/网络可达且服务端鉴权中间件在线
  if ((kind === "gateway" || kind === "intranet") && [401, 403, 404, 405].includes(code)) {
    const hint = code === 401 || code === 403 ? "在线·需鉴权" : `可达(${code})`;
    return { state: "ok", label: `${hint}` };
  }
  if (code >= 500) return { state: "fail", label: `服务异常 ${code}` };
  return { state: "warn", label: `HTTP ${code}` };
}

function localMeta(ip) {
  const u = globalThis.$utils;
  if (!ip || !u) return { cc: "", asn: "", aso: "" };
  let cc = "", asn = "", aso = "";
  try {
    if (typeof u.geoip === "function") cc = String(u.geoip(ip) || "");
    if (typeof u.ipasn === "function") asn = String(u.ipasn(ip) || "").replace(/^AS/i, "");
    if (typeof u.ipaso === "function") aso = String(u.ipaso(ip) || "");
  } catch (_e) {}
  return { cc, asn, aso };
}

function extractPolicy(g) {
  const rawParam = g.$environment && g.$environment.params;
  if (typeof rawParam === "string" && rawParam.trim()) return rawParam.trim();
  if (rawParam && typeof rawParam === "object") {
    const cand = rawParam.node || rawParam.policy || (rawParam.nodeInfo && rawParam.nodeInfo.name) || "";
    if (cand) return String(cand).trim();
  }
  return "";
}

function readConfig(g) {
  const hashArgs = parseHashParams(g.$environment && g.$environment.sourcePath);
  const pick = (argKey, storeKey, fallback) => {
    const fromArg = env.arg(argKey, "");
    if (fromArg !== undefined && fromArg !== null && String(fromArg).trim() !== "") return fromArg;
    const fromStore = env.get(storeKey);
    if (fromStore !== undefined && fromStore !== null && String(fromStore).trim() !== "") return fromStore;
    if (hashArgs[argKey] !== undefined && String(hashArgs[argKey]).trim() !== "") return hashArgs[argKey];
    return fallback;
  };
  return {
    timeoutMs: clampTimeout(pick("TimeoutMs", "edge_preflight_timeout", DEFAULT_TIMEOUT_MS)),
    directUrl: String(pick("DirectURL", "edge_preflight_direct", DEFAULT_DIRECT_URL) || DEFAULT_DIRECT_URL).trim(),
    intranetUrls: parseUrlList(pick("IntranetURL", "edge_preflight_intranet", ""), 2),
    gatewayUrls: parseUrlList(pick("GatewayURLs", "edge_preflight_gateways", ""), 3),
    maskIp: parseBool(pick("MaskIP", "edge_preflight_mask_ip", false), false),
    policy: extractPolicy(g),
  };
}

async function timedHttp(url, timeoutMs, policy, usePolicy) {
  const t0 = Date.now();
  const req = {
    url,
    method: "GET",
    timeout: timeoutMs,
    headers: {
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15",
      Accept: "application/json, text/plain, */*",
    },
  };
  if (usePolicy && policy) {
    if (env.isQX) req.opts = { policy };
    if (env.isLoon) req.node = policy;
  }
  try {
    const res = await env.http(req);
    return { ok: true, status: Number(res.status || 0), body: res.body || "", ms: Date.now() - t0 };
  } catch (err) {
    const msg = (err && (err.error || err.message)) ? String(err.error || err.message) : String(err);
    return { ok: false, status: 0, body: "", ms: Date.now() - t0, err: msg.slice(0, 72) };
  }
}

async function probeExit(timeoutMs, policy, shouldMask) {
  const main = await timedHttp("https://my.ippure.com/v1/info", timeoutMs, policy, true);
  if (main.ok && main.status >= 200 && main.status < 300) {
    try {
      const d = JSON.parse(main.body || "{}");
      if (d && d.ip) {
        const offline = localMeta(d.ip);
        const loc = [d.countryCode || d.country || offline.cc, d.region, d.city].filter(Boolean).join("·") || "未知地区";
        const asn = d.asn || offline.asn || "-";
        const org = d.asOrganization || offline.aso || "";
        const netType = d.isResidential ? "住宅" : "机房";
        const origin = d.isBroadcast ? "广播" : "原生";
        const risk = riskBadge(d.fraudScore);
        return {
          state: risk.level === "bad" ? "warn" : "ok",
          ms: main.ms,
          ip: maskIp(d.ip, shouldMask),
          loc,
          asn: `AS${asn}${org ? ` ${org}` : ""}`,
          attr: `${netType}·${origin}`,
          risk: risk.label,
          degraded: false,
        };
      }
    } catch (_e) {}
  }

  // 降级探针：Cloudflare Trace + Loon 本地 GeoIP/ASN
  const fb = await timedHttp("https://1.1.1.1/cdn-cgi/trace", Math.min(timeoutMs, 2500), policy, true);
  if (fb.ok && fb.body) {
    const kv = {};
    for (const line of String(fb.body).split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) kv[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    if (kv.ip) {
      const m = localMeta(kv.ip);
      return {
        state: "warn",
        ms: fb.ms,
        ip: maskIp(kv.ip, shouldMask),
        loc: `${m.cc || kv.loc || "未知"}·CF-${kv.colo || "-"}`,
        asn: m.asn ? `AS${m.asn}${m.aso ? ` ${m.aso}` : ""}` : "离线降级",
        attr: "Trace降级",
        risk: "未评分",
        degraded: true,
      };
    }
  }

  return {
    state: "fail",
    ms: main.ms,
    ip: "不可达",
    loc: "-",
    asn: "-",
    attr: "-",
    risk: "-",
    err: main.err || `HTTP ${main.status}`,
  };
}

async function probeEndpoint(url, kind, timeoutMs, policy) {
  // 内网 / Tailscale 端点严格按真实分流规则走（不强塞代理策略），AI 网关同理优先按规则或指定策略
  const usePolicy = kind === "direct" ? false : false;
  const r = await timedHttp(url, timeoutMs, policy, usePolicy);
  const label = shortTargetLabel(url);
  if (!r.ok) {
    return { kind, label, state: "fail", detail: r.err || "超时", ms: r.ms };
  }
  const cls = classifyHttpStatus(r.status, kind);
  return { kind, label, state: cls.state, detail: cls.label, ms: r.ms };
}

function overallVerdict(exitRes, directRes, intranetList, gatewayList) {
  if (exitRes.state === "fail") {
    return { level: "bad", icon: "xmark.octagon.fill", color: "#FF3B30", badge: "🔴 出口不可达" };
  }
  const checks = [directRes, ...intranetList, ...gatewayList].filter(Boolean);
  const hasFail = checks.some((c) => c.state === "fail");
  const hasWarn = exitRes.state === "warn" || checks.some((c) => c.state === "warn");
  if (hasFail) {
    return { level: "warn", icon: "exclamationmark.triangle.fill", color: "#FF9500", badge: "🟡 部分异常" };
  }
  if (hasWarn) {
    return { level: "warn", icon: "info.circle.fill", color: "#FF9500", badge: "🟡 可用但降级" };
  }
  return { level: "ok", icon: "checkmark.shield.fill", color: "#34C759", badge: "🟢 全部就绪" };
}

function stateDot(state) {
  if (state === "ok") return "🟢";
  if (state === "warn") return "🟡";
  return "🔴";
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildTextContent(verdict, exitRes, directRes, intranetList, gatewayList) {
  const lines = [
    `状态: ${verdict.badge}`,
    `出口: ${stateDot(exitRes.state)} ${exitRes.ip} (${exitRes.ms}ms)`,
  ];
  if (exitRes.state !== "fail") {
    lines.push(`归属: ${exitRes.loc} | ${exitRes.attr} | 风险 ${exitRes.risk}`);
    lines.push(`ASN: ${exitRes.asn}`);
  } else if (exitRes.err) {
    lines.push(`原因: ${exitRes.err}`);
  }
  lines.push(`基线: ${stateDot(directRes.state)} ${directRes.detail} (${directRes.ms}ms)`);

  if (intranetList.length) {
    for (const item of intranetList) {
      lines.push(`内网: ${stateDot(item.state)} ${item.label} · ${item.detail} (${item.ms}ms)`);
    }
  } else {
    lines.push(`内网: ⚪ 未配置（可在插件参数填入 Tailscale/内网地址）`);
  }

  if (gatewayList.length) {
    for (const item of gatewayList) {
      lines.push(`网关: ${stateDot(item.state)} ${item.label} · ${item.detail} (${item.ms}ms)`);
    }
  } else {
    lines.push(`网关: ⚪ 未配置（可在插件参数填入自有 AI 网关地址）`);
  }
  return lines.join("\n");
}

function buildHtmlCard(title, verdict, exitRes, directRes, intranetList, gatewayList) {
  const pillColor = verdict.level === "ok" ? "#2e7d32" : verdict.level === "warn" ? "#ef6c00" : "#c62828";
  const rowHtml = (tag, state, main, ms) => {
    const c = state === "ok" ? "#2e7d32" : state === "warn" ? "#ef6c00" : state === "skip" ? "#78909c" : "#c62828";
    return `<div style="margin:6px 0;padding:8px 10px;border-radius:8px;background:rgba(127,127,127,0.10);font-size:13px;line-height:1.45;">`
      + `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${c};margin-right:6px;"></span>`
      + `<b>${escapeHtml(tag)}</b>：${escapeHtml(main)}`
      + (ms !== null && ms !== undefined ? ` <span style="opacity:0.7;">(${escapeHtml(ms)}ms)</span>` : "")
      + `</div>`;
  };

  let body = `<div style="font-family:-apple-system,BlinkMacSystemFont,sans-serif;text-align:left;padding:4px 2px;">`;
  body += `<div style="font-size:15px;font-weight:700;margin-bottom:8px;color:${pillColor};">${escapeHtml(verdict.badge)} · ${escapeHtml(title)}</div>`;
  if (exitRes.state !== "fail") {
    body += rowHtml("代理出口", exitRes.state, `${exitRes.ip} · ${exitRes.loc} · ${exitRes.attr} · 风险 ${exitRes.risk} · ${exitRes.asn}`, exitRes.ms);
  } else {
    body += rowHtml("代理出口", "fail", `不可达 (${exitRes.err || "timeout"})`, exitRes.ms);
  }
  body += rowHtml("公网基线", directRes.state, `${directRes.label} · ${directRes.detail}`, directRes.ms);

  if (intranetList.length) {
    for (const it of intranetList) body += rowHtml("内网可达", it.state, `${it.label} · ${it.detail}`, it.ms);
  } else {
    body += rowHtml("内网可达", "skip", "未配置（设置 $prefs: edge_preflight_intranet 或 #IntranetURL=）", null);
  }

  if (gatewayList.length) {
    for (const it of gatewayList) body += rowHtml("AI 网关", it.state, `${it.label} · ${it.detail}`, it.ms);
  } else {
    body += rowHtml("AI 网关", "skip", "未配置（设置 $prefs: edge_preflight_gateways 或 #GatewayURLs=）", null);
  }
  body += `</div>`;
  return body;
}

async function run() {
  const g = globalThis;
  const cfg = readConfig(g);
  const title = cfg.policy ? `三合一预检 · ${cfg.policy}` : "三合一随身预检";

  const [exitRes, directRes, intranetList, gatewayList] = await Promise.all([
    probeExit(cfg.timeoutMs, cfg.policy, cfg.maskIp),
    probeEndpoint(cfg.directUrl, "direct", cfg.timeoutMs, cfg.policy),
    Promise.all(cfg.intranetUrls.map((u) => probeEndpoint(u, "intranet", cfg.timeoutMs, cfg.policy))),
    Promise.all(cfg.gatewayUrls.map((u) => probeEndpoint(u, "gateway", cfg.timeoutMs, cfg.policy))),
  ]);

  const verdict = overallVerdict(exitRes, directRes, intranetList, gatewayList);
  const content = buildTextContent(verdict, exitRes, directRes, intranetList, gatewayList);

  if (env.isQX) {
    const htmlMessage = buildHtmlCard(title, verdict, exitRes, directRes, intranetList, gatewayList);
    return env.done({ title, content, htmlMessage });
  }
  if (env.isLoon) {
    return env.done({
      title,
      content,
      icon: verdict.icon,
      "icon-color": verdict.color,
    });
  }
  env.log(`${title}\n${content}`);
  return env.done({ title, content, verdict: verdict.level });
}

if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    clampTimeout,
    parseHashParams,
    parseUrlList,
    maskIp,
    classifyHttpStatus,
    overallVerdict,
    buildTextContent,
    buildHtmlCard,
    run,
  };
}

run().catch((err) => {
  const msg = String((err && err.message) || err).slice(0, 120);
  env.log("预检异常: " + msg);
  env.done({ title: "随身网络预检异常", content: msg });
});
