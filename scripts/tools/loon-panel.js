/**
 * 随身全能本地控制面 v2（http://loon.panel/）
 * 一脚本三合一：本地控制面 + 三合一网络/网关预检 + 网络时光机（最近 10 次切网延迟基线）
 * 兼容：Loon（request / generic / network-changed）+ Quantumult X（script-echo-response / [http_backend] / event-interaction / event-network）
 *
 * HTTP 路由（全本地内存响应，免 MITM、零密钥、CSRF 同源拦截）：
 *   - GET /                  -> 自适应浅/深色全能网管 Web App（Safari 可「添加到主屏幕」）
 *   - GET /menu.json         -> 动态 JSON 菜单字典（供 iOS 18 控制中心 5 行万能快捷指令拉取）
 *   - GET /api/status        -> 当前平台、运行模式与 Wi-Fi SSID
 *   - GET /api/mode/<mode>   -> 后台静默切换运行模式（direct | filter | proxy，不弹 App 前台）
 *   - GET /api/preflight     -> 并发执行三合一预检（出口纯净度 + 公网 204 基线 + 内网/Tailscale + 自有 AI 网关）
 *   - GET /api/history       -> 读取网络时光机最近 10 次切网匿名指标与基线对比
 *   - GET /api/history/clear -> 清空时光机历史记录
 *
 * 非 HTTP 触发：
 *   - Loon generic / QX event-interaction（Action=preflight 或节点长按）-> 输出三合一预检卡片
 *   - Loon network-changed / QX event-network -> 静默记录最近 10 次匿名切网延迟（10 秒防抖，不弹通知、不存正文）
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

const env = createEnv("LoonPanel");

const DEFAULT_DIRECT_URL = "https://cp.cloudflare.com/generate_204";
const DEFAULT_TIMEOUT_MS = 3500;
const HISTORY_KEY = "loon_panel_net_history";
const HISTORY_MAX = 10;
const HISTORY_DEBOUNCE_MS = 10000;

const MODE_MAP = {
  direct: { loon: 0, qx: "all_direct", name: "全局直连" },
  filter: { loon: 1, qx: "filter", name: "自动分流" },
  proxy: { loon: 2, qx: "all_proxy", name: "全局代理" },
};
const LOON_MODE_NAMES = { 0: "全局直连", 1: "自动分流", 2: "全局代理" };

function isAllowedOrigin(origin) {
  if (!origin) return true;
  return /^http:\/\/(?:loon\.panel|(?:127\.0\.0\.1|localhost):9999)$/i.test(origin);
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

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

function getHeader(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === target) return String(v ?? "").trim();
  }
  return "";
}

function parsePath(rawUrl, rawPath) {
  if (typeof rawPath === "string" && rawPath.startsWith("/")) {
    return rawPath.split("?")[0].split("#")[0];
  }
  const m = String(rawUrl || "").match(/^https?:\/\/[^/?#]+(\/[^?#]*)?/i);
  return (m && m[1]) ? m[1] : "/";
}

function parseUrlList(raw, maxItems = 3) {
  if (!raw) return [];
  const items = [];
  for (const part of String(raw).split(/[\n,;]+/)) {
    const s = part.trim();
    if (!s) continue;
    if (/^https?:\/\/\S+$/i.test(s)) items.push(s);
    if (items.length >= maxItems) break;
  }
  return items;
}

function parseCustomLinks(raw) {
  const out = [];
  if (!raw) return out;
  for (const seg of String(raw).split(/[\n;]+/)) {
    const s = seg.trim();
    if (!s) continue;
    const sep = s.indexOf("|");
    if (sep <= 0) continue;
    const label = s.slice(0, sep).trim();
    const url = s.slice(sep + 1).trim();
    if (!label || !/^(?:https?|loon|quantumult-x|shortcuts):\/\/\S+$/i.test(url)) continue;
    out.push({ label, url });
    if (out.length >= 8) break;
  }
  return out;
}

function shortTargetLabel(url) {
  const m = String(url || "").match(/^https?:\/\/([^/?#]+)(\/[^?#]*)?/i);
  if (!m) return String(url || "").slice(0, 32);
  const full = m[1] + (m[2] && m[2] !== "/" ? m[2] : "");
  return full.length > 34 ? `${full.slice(0, 31)}...` : full;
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
  if ((kind === "gateway" || kind === "intranet") && [401, 403, 404, 405].includes(code)) {
    return { state: "ok", label: code === 401 || code === 403 ? "在线·需鉴权" : `可达(${code})` };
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

function readSettings() {
  const pick = (argKey, storeKey, fallback) => {
    const v1 = env.arg(argKey, "");
    if (v1 !== undefined && v1 !== null && String(v1).trim() !== "") return v1;
    const v2 = env.get(storeKey);
    if (v2 !== undefined && v2 !== null && String(v2).trim() !== "") return v2;
    return fallback;
  };
  return {
    action: String(env.arg("Action", "") || "").trim().toLowerCase(),
    timeoutMs: clampTimeout(pick("TimeoutMs", "loon_panel_timeout", DEFAULT_TIMEOUT_MS)),
    directUrl: String(pick("DirectURL", "loon_panel_direct", DEFAULT_DIRECT_URL) || DEFAULT_DIRECT_URL).trim(),
    intranetUrls: parseUrlList(pick("IntranetURL", "edge_preflight_intranet", ""), 2),
    gatewayUrls: parseUrlList(pick("GatewayURLs", "edge_preflight_gateways", ""), 3),
    maskIp: parseBool(pick("MaskIP", "edge_preflight_mask_ip", false), false),
    recordHistory: parseBool(pick("RecordHistory", "loon_panel_record_history", true), true),
    customLinks: parseCustomLinks(pick("CustomLinks", "loon_panel_custom_links", "")),
  };
}

function buildMenuDict(customLinks) {
  const menu = {
    "🚀 自动分流 (默认)": "loon://flowmodel=filter",
    "💳 全局直连 (银行/刷卡)": "loon://flowmodel=direct",
    "🛡️ 临时断 VPN (过活体检测)": "loon://off",
    "🌐 全局代理": "loon://flowmodel=proxy",
    "🔄 更新全部订阅与插件": "loon://update?sub=all",
    "🎛️ 打开全能网管控制台": "http://loon.panel/",
  };
  for (const item of customLinks) {
    if (!Object.prototype.hasOwnProperty.call(menu, item.label)) {
      menu[item.label] = item.url;
    }
  }
  return menu;
}

function readLoonSnapshot() {
  const cfg = globalThis.$config;
  if (!env.isLoon || !cfg || typeof cfg.getConfig !== "function") {
    return { available: false, mode: -1, modeName: "未知", ssid: "" };
  }
  try {
    const obj = JSON.parse(cfg.getConfig() || "{}");
    const mode = typeof obj.running_model === "number" ? obj.running_model : -1;
    return {
      available: true,
      mode,
      modeName: LOON_MODE_NAMES[mode] || "未知",
      ssid: typeof obj.ssid === "string" ? obj.ssid.trim() : "",
    };
  } catch (_e) {
    return { available: false, mode: -1, modeName: "读取受限", ssid: "" };
  }
}

async function switchMode(modeKey) {
  const spec = MODE_MAP[modeKey];
  if (!spec) return { status: 400, payload: { ok: false, message: `未知模式: ${modeKey}` } };

  if (env.isLoon) {
    const cfg = globalThis.$config;
    if (!cfg || typeof cfg.setRunningModel !== "function") {
      return {
        status: 200,
        payload: {
          ok: false,
          platform: "loon",
          mode: modeKey,
          message: "未开启 Loon 配置权限，请到插件权限开启「访问 Loon 配置」",
        },
      };
    }
    try {
      const accepted = cfg.setRunningModel(spec.loon);
      const after = readLoonSnapshot();
      const matched = after.available ? after.mode === spec.loon : Boolean(accepted);
      return {
        status: 200,
        payload: {
          ok: Boolean(accepted && matched),
          platform: "loon",
          mode: modeKey,
          modeName: spec.name,
          currentMode: after.modeName,
          message: accepted && matched
            ? `已静默切换为：${spec.name}`
            : `切换未生效（当前仍为 ${after.modeName}），请检查插件「访问 Loon 配置」权限`,
        },
      };
    } catch (e) {
      return { status: 200, payload: { ok: false, platform: "loon", mode: modeKey, message: String(e?.message || e) } };
    }
  }

  if (env.isQX) {
    const confApi = globalThis.$configuration;
    if (confApi && typeof confApi.sendMessage === "function") {
      try {
        const res = await confApi.sendMessage({
          action: "set_running_mode",
          content: { running_mode: spec.qx },
        });
        const ok = !res || res.ret !== false;
        return {
          status: 200,
          payload: {
            ok,
            platform: "qx",
            mode: modeKey,
            modeName: spec.name,
            message: ok ? `QX 已静默切换为：${spec.name}` : "QX 模式切换返回失败",
          },
        };
      } catch (e) {
        return { status: 200, payload: { ok: false, platform: "qx", mode: modeKey, message: String(e?.message || e) } };
      }
    }
    return {
      status: 200,
      payload: {
        ok: false,
        platform: "qx",
        mode: modeKey,
        message: "QX 静默切模式需将本脚本挂载至 [http_backend] (127.0.0.1:9999)",
      },
    };
  }

  return {
    status: 200,
    payload: { ok: true, platform: env.platform, mode: modeKey, modeName: spec.name, message: `Mock 切换为 ${spec.name}` },
  };
}

// ============================================================================
// 三合一预检引擎（复用与 edge-preflight 相同的无密钥并发探活标准）
// ============================================================================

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
        };
      }
    } catch (_e) {}
  }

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
      };
    }
  }

  return { state: "fail", ms: main.ms, ip: "不可达", loc: "-", asn: "-", attr: "-", risk: "-", err: main.err || `HTTP ${main.status}` };
}

async function probeEndpoint(url, kind, timeoutMs) {
  const r = await timedHttp(url, timeoutMs, "", false);
  const label = shortTargetLabel(url);
  if (!r.ok) return { kind, label, state: "fail", detail: r.err || "超时", ms: r.ms };
  const cls = classifyHttpStatus(r.status, kind);
  return { kind, label, state: cls.state, detail: cls.label, ms: r.ms };
}

async function runPreflight(cfg, policy = "") {
  const [exitRes, directRes, intranetList, gatewayList] = await Promise.all([
    probeExit(cfg.timeoutMs, policy, cfg.maskIp),
    probeEndpoint(cfg.directUrl, "direct", cfg.timeoutMs),
    Promise.all(cfg.intranetUrls.map((u) => probeEndpoint(u, "intranet", cfg.timeoutMs))),
    Promise.all(cfg.gatewayUrls.map((u) => probeEndpoint(u, "gateway", cfg.timeoutMs))),
  ]);

  let level = "ok", icon = "checkmark.shield.fill", color = "#34C759", badge = "🟢 全部就绪";
  if (exitRes.state === "fail") {
    level = "bad"; icon = "xmark.octagon.fill"; color = "#FF3B30"; badge = "🔴 出口不可达";
  } else {
    const checks = [directRes, ...intranetList, ...gatewayList];
    if (checks.some((c) => c.state === "fail")) {
      level = "warn"; icon = "exclamationmark.triangle.fill"; color = "#FF9500"; badge = "🟡 部分异常";
    } else if (exitRes.state === "warn" || checks.some((c) => c.state === "warn")) {
      level = "warn"; icon = "info.circle.fill"; color = "#FF9500"; badge = "🟡 可用但降级";
    }
  }
  return {
    checkedAt: Date.now(),
    policy,
    verdict: { level, icon, color, badge },
    exit: exitRes,
    direct: directRes,
    intranet: intranetList,
    gateways: gatewayList,
  };
}

function formatPreflightText(pf) {
  const dot = (s) => (s === "ok" ? "🟢" : s === "warn" ? "🟡" : "🔴");
  const lines = [
    `状态: ${pf.verdict.badge}`,
    `出口: ${dot(pf.exit.state)} ${pf.exit.ip} (${pf.exit.ms}ms)`,
  ];
  if (pf.exit.state !== "fail") {
    lines.push(`归属: ${pf.exit.loc} | ${pf.exit.attr} | 风险 ${pf.exit.risk}`);
    lines.push(`ASN: ${pf.exit.asn}`);
  } else if (pf.exit.err) {
    lines.push(`原因: ${pf.exit.err}`);
  }
  lines.push(`基线: ${dot(pf.direct.state)} ${pf.direct.detail} (${pf.direct.ms}ms)`);
  if (pf.intranet.length) {
    for (const it of pf.intranet) lines.push(`内网: ${dot(it.state)} ${it.label} · ${it.detail} (${it.ms}ms)`);
  }
  if (pf.gateways.length) {
    for (const it of pf.gateways) lines.push(`网关: ${dot(it.state)} ${it.label} · ${it.detail} (${it.ms}ms)`);
  }
  return lines.join("\n");
}

// ============================================================================
// 网络时光机（最近 10 次切网匿名指标环形缓存，不存正文/敏感值）
// ============================================================================

function readHistory() {
  const raw = env.get(HISTORY_KEY);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.slice(0, HISTORY_MAX) : [];
  } catch (_e) {
    return [];
  }
}

function saveHistory(items) {
  const trimmed = Array.isArray(items) ? items.slice(0, HISTORY_MAX) : [];
  env.set(HISTORY_KEY, JSON.stringify(trimmed));
  return trimmed;
}

function formatClock(ts) {
  const d = new Date(Number(ts || Date.now()));
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function buildHistorySummary(items) {
  const latest = items[0] || null;
  const prevOk = items.slice(1).find((x) => x && x.ok) || null;
  let comparison = "暂无足够对比基线（切网后将自动记录最近 10 条）";
  if (latest && !latest.ok) {
    comparison = prevOk
      ? `最近切网(${latest.net})连通异常，上一次正常基线为 ${prevOk.net} (${prevOk.ms}ms)`
      : `最近切网(${latest.net})连通异常，请先点上方「立即体检」排查出口`;
  } else if (latest && prevOk) {
    const diff = latest.ms - prevOk.ms;
    const sign = diff >= 0 ? `+${diff}` : `${diff}`;
    comparison = `最近 ${latest.net} (${latest.ms}ms) vs 上次正常 ${prevOk.net} (${prevOk.ms}ms)：${sign}ms`;
  } else if (latest) {
    comparison = `最近切网 ${latest.net} 正常 (${latest.ms}ms)`;
  }
  return { count: items.length, comparison, items };
}

async function recordNetworkSnapshot(cfg) {
  if (!cfg.recordHistory) return { recorded: false, reason: "disabled" };
  const now = Date.now();
  const list = readHistory();
  if (list[0] && now - Number(list[0].ts || 0) < HISTORY_DEBOUNCE_MS) {
    return { recorded: false, reason: "debounced" };
  }
  const snap = readLoonSnapshot();
  const net = snap.ssid ? `Wi-Fi:${snap.ssid}` : (env.isLoon ? "蜂窝/无SSID" : env.platform.toUpperCase());
  const probe = await timedHttp(cfg.directUrl, Math.min(cfg.timeoutMs, 3000), "", false);
  const entry = {
    ts: now,
    time: formatClock(now),
    net: net.slice(0, 32),
    mode: snap.available ? snap.modeName : env.platform.toUpperCase(),
    ok: Boolean(probe.ok && probe.status >= 200 && probe.status < 400),
    status: probe.status || 0,
    ms: probe.ms,
  };
  saveHistory([entry, ...list]);
  return { recorded: true, entry };
}

// ============================================================================
// HTML 全能网管界面（玄水冷银设计系统 · 零外链依赖 · 明暗切换 · 高对比精密仪表）
// ============================================================================

function buildHtml(snap, customLinks, historySummary) {
  const activeMode = snap.available ? (snap.mode === 0 ? "direct" : snap.mode === 1 ? "filter" : snap.mode === 2 ? "proxy" : "") : "";
  const netLabel = snap.available
    ? `${snap.modeName}${snap.ssid ? ` · Wi-Fi ${snap.ssid}` : " · 蜂窝 / 无 SSID"}`
    : `${env.platform.toUpperCase()} 本地控制面`;

  const customHtml = customLinks.length
    ? `<div class="sec"><span>自定义快捷入口</span></div><div class="grid">${customLinks
        .map((it) => `<a class="tile" href="${escapeHtml(it.url)}"><div class="tile-top"><span class="tile-title">${escapeHtml(it.label)}</span></div><small>自定义链接</small></a>`)
        .join("")}</div>`
    : "";

  const historyRowsHtml = historySummary.items.length
    ? historySummary.items
        .map(
          (it) =>
            `<div class="hrow"><span class="dot ${it.ok ? "ok" : "bad"}"></span><span class="ht mono">${escapeHtml(it.time)}</span><span class="hn">${escapeHtml(it.net)} · ${escapeHtml(it.mode)}</span><span class="hm mono ${it.ok ? "" : "bad-txt"}">${it.ok ? `${escapeHtml(it.ms)} ms` : "异常"}</span></div>`
        )
        .join("")
    : `<div class="empty">暂无切网记录（切换 Wi-Fi / 5G 时自动静默采集最近 10 条延迟基线）</div>`;

  return `<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="Loon Panel">
<meta name="theme-color" content="#090B10">
<link rel="icon" type="image/svg+xml" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 128 128'%3E%3Crect width='128' height='128' rx='30' fill='%230B101A'/%3E%3Cline x1='37' y1='88' x2='58' y2='38' stroke='%23F1F5F9' stroke-width='14' stroke-linecap='round'/%3E%3Cline x1='58' y1='94' x2='78' y2='34' stroke='%2338BDF8' stroke-width='14' stroke-linecap='round'/%3E%3Cline x1='78' y1='90' x2='95' y2='49' stroke='%2394A3B8' stroke-width='14' stroke-linecap='round'/%3E%3C/svg%3E">
<link rel="apple-touch-icon" href="https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/assets/apple-touch-icon.png">
<title>随身代理控制台</title>
<style>
:root{
  color-scheme:dark;
  --bg:#090B10;
  --glow-a:rgba(56,189,248,.11);
  --glow-b:rgba(52,211,153,.05);
  --card:rgba(19,24,35,.78);
  --card-2:#151C2B;
  --ink:#F3F6FA;
  --ink-2:#9AA6B8;
  --muted:#67748A;
  --line:rgba(255,255,255,.08);
  --line-hi:rgba(255,255,255,.16);
  --water:#38BDF8;
  --water-ink:#03121E;
  --water-bg:rgba(56,189,248,.13);
  --wood:#34D399;
  --wood-bg:rgba(52,211,153,.12);
  --amber:#EAB308;
  --amber-bg:rgba(234,179,8,.13);
  --bad:#F87171;
  --bad-bg:rgba(248,113,113,.13);
  --shadow:0 18px 44px -18px rgba(0,0,0,.72);
}
html[data-theme="light"]{
  color-scheme:light;
  --bg:#F5F7FA;
  --glow-a:rgba(2,132,199,.08);
  --glow-b:rgba(5,150,105,.05);
  --card:#FFFFFF;
  --card-2:#F1F5F9;
  --ink:#0B1220;
  --ink-2:#475569;
  --muted:#7B879B;
  --line:rgba(15,23,42,.08);
  --line-hi:rgba(15,23,42,.16);
  --water:#0284C7;
  --water-ink:#FFFFFF;
  --water-bg:rgba(2,132,199,.10);
  --wood:#059669;
  --wood-bg:rgba(5,150,105,.10);
  --amber:#B45309;
  --amber-bg:rgba(180,83,9,.10);
  --bad:#DC2626;
  --bad-bg:rgba(220,38,38,.10);
  --shadow:0 14px 36px -18px rgba(15,23,42,.14);
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;padding:0;min-height:100%;overscroll-behavior-y:contain}
body{
  padding:max(16px,env(safe-area-inset-top)) 14px max(42px,env(safe-area-inset-bottom));
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif;
  background:
    radial-gradient(560px 260px at 12% -5%,var(--glow-a),transparent 70%),
    radial-gradient(460px 240px at 95% 2%,var(--glow-b),transparent 70%),
    var(--bg);
  color:var(--ink);line-height:1.45;-webkit-font-smoothing:antialiased;
}
.mono{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;font-variant-numeric:tabular-nums}
.wrap{max-width:560px;margin:0 auto}
.card{
  background:var(--card);border:1px solid var(--line);
  border-radius:18px;padding:15px 16px;margin-bottom:12px;
  box-shadow:var(--shadow);
}
.hero{display:flex;justify-content:space-between;align-items:center;gap:12px}
.brand{display:flex;align-items:center;gap:12px;min-width:0}
.crest{
  width:42px;height:42px;border-radius:12px;flex:0 0 42px;
  display:grid;place-items:center;
  background:linear-gradient(145deg,var(--water-bg),var(--wood-bg));
  border:1px solid var(--line-hi);color:var(--water);
}
.hero h1{margin:0;font-size:19px;font-weight:700;letter-spacing:-.25px}
.status-pill{
  display:inline-flex;align-items:center;gap:7px;margin-top:5px;
  padding:3px 10px;border-radius:999px;font-size:12px;color:var(--ink-2);
  background:var(--card-2);border:1px solid var(--line);max-width:100%;
}
.status-pill span:last-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pulse{width:7px;height:7px;border-radius:50%;background:var(--wood);box-shadow:0 0 8px var(--wood);flex:none}
.icon-btn{
  min-width:44px;min-height:44px;border-radius:12px;
  border:1px solid var(--line);background:var(--card-2);color:var(--ink);
  display:inline-flex;align-items:center;justify-content:center;cursor:pointer;flex:none;
  transition:border-color .16s,transform .14s;
}
.icon-btn:active{transform:scale(.95)}

.sec{
  display:flex;justify-content:space-between;align-items:center;
  font-size:11.5px;font-weight:600;letter-spacing:.35px;color:var(--muted);
  text-transform:uppercase;margin:16px 4px 8px;
}
.mode-seg{
  display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-bottom:10px;
}
.seg-btn{
  min-height:68px;padding:10px 10px;border-radius:14px;
  border:1px solid var(--line);background:var(--card);color:var(--ink);
  display:flex;flex-direction:column;justify-content:center;align-items:center;gap:4px;
  cursor:pointer;transition:all .16s ease;
}
.seg-btn svg{width:18px;height:18px;color:var(--ink-2)}
.seg-btn b{font-size:13.5px;font-weight:650}
.seg-btn small{font-size:10.5px;color:var(--muted)}
.seg-btn:active{transform:scale(.97)}
.seg-btn.active{background:var(--water-bg);border-color:var(--water);box-shadow:inset 0 0 0 1px var(--water)}
.seg-btn.active svg,.seg-btn.active b{color:var(--water)}
.seg-btn.active[data-mode="filter"]{background:var(--wood-bg);border-color:var(--wood);box-shadow:inset 0 0 0 1px var(--wood)}
.seg-btn.active[data-mode="filter"] svg,.seg-btn.active[data-mode="filter"] b{color:var(--wood)}
.seg-btn.active[data-mode="direct"]{background:var(--amber-bg);border-color:var(--amber);box-shadow:inset 0 0 0 1px var(--amber)}
.seg-btn.active[data-mode="direct"] svg,.seg-btn.active[data-mode="direct"] b{color:var(--amber)}

.grid{display:grid;grid-template-columns:1fr 1fr;gap:9px}
.tile{
  display:flex;flex-direction:column;justify-content:center;gap:4px;
  min-height:62px;padding:11px 13px;border-radius:14px;
  border:1px solid var(--line);background:var(--card);color:var(--ink);
  text-decoration:none;cursor:pointer;text-align:left;width:100%;
  transition:border-color .16s,transform .14s;
}
.tile:hover{border-color:var(--line-hi)}
.tile:active{transform:scale(.97)}
.tile-top{display:flex;align-items:center;gap:7px}
.tile-top svg{width:16px;height:16px;flex:none;color:var(--water)}
.tile-title{font-size:14px;font-weight:650}
.tile small{font-size:11px;color:var(--muted)}
.tile.wood .tile-top svg{color:var(--wood)}
.tile.bad .tile-top svg{color:var(--bad)}
.tile.bad{border-color:rgba(248,113,113,.28)}
.tile.wood{border-color:rgba(52,211,153,.28)}

.cta{
  width:100%;min-height:46px;border-radius:12px;border:none;
  background:var(--water);color:var(--water-ink);
  font-size:14px;font-weight:700;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;gap:8px;
  transition:opacity .16s,transform .14s;
}
.cta:disabled{opacity:.65;cursor:wait}
.cta:active{transform:scale(.98)}
.cta svg{width:16px;height:16px}

.mini{
  min-height:30px;padding:0 11px;border-radius:999px;
  border:1px solid var(--line);background:var(--card-2);color:var(--ink-2);
  font-size:11.5px;font-weight:500;cursor:pointer;
}
.mini:hover{border-color:var(--line-hi);color:var(--ink)}

.pf-row{
  display:flex;justify-content:space-between;align-items:center;gap:10px;
  padding:8px 0;border-bottom:1px solid var(--line);font-size:12.5px;
}
.pf-row:last-child{border-bottom:none}
.pf-k{display:inline-flex;align-items:center;gap:7px;color:var(--ink-2);flex:none}
.pf-v{text-align:right;color:var(--ink);word-break:break-all}

.cmp{
  font-size:12px;color:var(--ink-2);background:var(--card-2);
  border:1px solid var(--line);border-radius:10px;padding:8px 10px;margin-bottom:8px;
}
.hrow{
  display:flex;align-items:center;gap:8px;padding:7px 0;
  border-bottom:1px solid var(--line);font-size:12px;
}
.hrow:last-child{border-bottom:none}
.dot{width:8px;height:8px;border-radius:50%;flex:none}
.dot.ok{background:var(--wood)}.dot.warn{background:var(--amber)}.dot.bad{background:var(--bad)}
.ht{color:var(--muted);flex:none;font-size:11.5px}
.hn{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ink)}
.hm{font-weight:650;color:var(--water);flex:none}
.hm.bad-txt{color:var(--bad)}
.empty{font-size:12px;color:var(--muted);padding:6px 0}

.toast{
  position:fixed;left:50%;bottom:max(22px,env(safe-area-inset-bottom));transform:translateX(-50%) translateY(8px);
  background:var(--card-2);color:var(--ink);border:1px solid var(--water);
  padding:9px 16px;border-radius:999px;font-size:13px;font-weight:500;
  opacity:0;transition:opacity .18s,transform .18s;pointer-events:none;max-width:90%;text-align:center;
  box-shadow:var(--shadow);
}
.toast.show{opacity:1;transform:translateX(-50%) translateY(0)}
.foot{margin-top:16px;font-size:11.5px;color:var(--muted);text-align:center;line-height:1.6}
:focus-visible{outline:2px solid var(--water);outline-offset:2px}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
</style>
</head>
<body>
<div class="wrap">
  <div class="card hero">
    <div class="brand">
      <div class="crest" aria-hidden="true">
        <svg width="24" height="24" viewBox="0 0 128 128" fill="none"><line x1="37" y1="88" x2="58" y2="38" stroke="currentColor" stroke-width="14" stroke-linecap="round"/><line x1="58" y1="94" x2="78" y2="34" stroke="var(--water)" stroke-width="14" stroke-linecap="round"/><line x1="78" y1="90" x2="95" y2="49" stroke="var(--muted)" stroke-width="14" stroke-linecap="round"/></svg>
      </div>
      <div style="min-width:0">
        <h1>随身全能网管台</h1>
        <div class="status-pill"><span class="pulse"></span><span id="status">${escapeHtml(netLabel)}</span></div>
      </div>
    </div>
    <div style="display:flex;gap:6px">
      <button class="icon-btn" onclick="refreshStatus()" aria-label="刷新状态" title="刷新状态">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg>
      </button>
      <button class="icon-btn" id="themeBtn" aria-label="切换明暗主题" title="切换明暗主题"></button>
    </div>
  </div>

  <div class="sec"><span>后台静默模式切换 · 不弹 App</span></div>
  <div class="mode-seg" role="group" aria-label="运行模式">
    <button class="seg-btn ${activeMode === "filter" ? "active" : ""}" data-mode="filter" onclick="setMode('filter')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M7 12h10m-7 6h4"/></svg>
      <b>自动分流</b>
      <small>日常规则</small>
    </button>
    <button class="seg-btn ${activeMode === "direct" ? "active" : ""}" data-mode="direct" onclick="setMode('direct')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14m-6-6 6 6-6 6"/></svg>
      <b>全局直连</b>
      <small>银行 / 支付</small>
    </button>
    <button class="seg-btn ${activeMode === "proxy" ? "active" : ""}" data-mode="proxy" onclick="setMode('proxy')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>
      <b>全局代理</b>
      <small>主力出口</small>
    </button>
  </div>

  <div class="sec"><span>三合一并发预检 · 出口 / 基线 / 内网 / AI 网关</span></div>
  <div class="card">
    <button class="cta" id="pfBtn" onclick="runPreflight()">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>
      <span>一键并发体检（3.5s 截止）</span>
    </button>
    <div id="pfBox" style="margin-top:10px"><div class="empty">并发核验代理出口纯净度、公网 204 延迟、Tailscale 内网与自有 AI 网关</div></div>
  </div>

  <div class="sec">
    <span>网络时光机 · 最近 10 次切网</span>
    <span style="display:flex;gap:6px"><button class="mini" onclick="loadHistory()">刷新</button><button class="mini" onclick="clearHistory()">清空</button></span>
  </div>
  <div class="card">
    <div class="cmp mono" id="hCmp">${escapeHtml(historySummary.comparison)}</div>
    <div id="hList">${historyRowsHtml}</div>
  </div>

  <div class="sec"><span>Loon 原生操作</span></div>
  <div class="grid">
    <a class="tile bad" href="loon://off"><div class="tile-top"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/></svg><span class="tile-title">临时断 VPN</span></div><small>过活体 / VPN 检测</small></a>
    <a class="tile wood" href="loon://on"><div class="tile-top"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/></svg><span class="tile-title">恢复开启 VPN</span></div><small>重新拉起隧道</small></a>
    <a class="tile" href="loon://update?sub=all"><div class="tile-top"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36L21 8"/><path d="M21 3v5h-5"/></svg><span class="tile-title">更新全部资源</span></div><small>订阅 / 规则 / 插件</small></a>
    <a class="tile" href="loon://editconfig"><div class="tile-top"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg><span class="tile-title">编辑配置文件</span></div><small>进入 Loon 配置</small></a>
  </div>
  ${customHtml}
  <div class="foot">本地内存响应 · 零外网流量 · 免 MITM<br>Safari「分享 → 添加到主屏幕」即可当作原生控制 App</div>
</div>
<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script>
var ICONS={
  sun:'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>',
  moon:'<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"/></svg>',
  pulse:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>'
};
function esc(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
function applyTheme(t){
  document.documentElement.setAttribute('data-theme',t);
  try{localStorage.setItem('lp_theme',t);}catch(e){}
  document.getElementById('themeBtn').innerHTML=t==='dark'?ICONS.sun:ICONS.moon;
  var m=document.querySelector('meta[name="theme-color"]');if(m)m.setAttribute('content',t==='dark'?'#090B10':'#F5F7FA');
}
applyTheme((function(){try{return localStorage.getItem('lp_theme')||'dark';}catch(e){return 'dark';}})());
document.getElementById('themeBtn').onclick=function(){applyTheme(document.documentElement.getAttribute('data-theme')==='dark'?'light':'dark');};

function showToast(msg){var t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');clearTimeout(window._tt);window._tt=setTimeout(function(){t.classList.remove('show')},2200);}
function markMode(mode){document.querySelectorAll('.seg-btn').forEach(function(b){b.classList.toggle('active',b.getAttribute('data-mode')===mode);});}
async function setMode(m){
  try{var r=await fetch('/api/mode/'+m);var d=await r.json();showToast(d.message||('结果: '+d.ok));if(d.ok){markMode(m);refreshStatus();}}
  catch(e){showToast('切换失败: '+e);}
}
async function refreshStatus(){
  try{
    var r=await fetch('/api/status');var d=await r.json();
    document.getElementById('status').textContent=(d.modeName||d.platform)+(d.ssid?' · Wi-Fi '+d.ssid:' · 蜂窝 / 无 SSID');
    if(d.mode===0)markMode('direct');else if(d.mode===1)markMode('filter');else if(d.mode===2)markMode('proxy');
  }catch(e){}
}
function dotCls(s){return s==='ok'?'ok':s==='warn'?'warn':'bad';}
async function runPreflight(){
  var btn=document.getElementById('pfBtn'),box=document.getElementById('pfBox');
  btn.disabled=true;btn.innerHTML=ICONS.pulse+'<span>并发体检中...</span>';
  try{
    var r=await fetch('/api/preflight');var d=await r.json();
    var rows=[];
    rows.push('<div class="pf-row"><b style="color:var(--ink)">总体判定</b><span class="pf-v" style="font-weight:650">'+esc(d.verdict.badge)+'</span></div>');
    rows.push('<div class="pf-row"><span class="pf-k"><span class="dot '+dotCls(d.exit.state)+'"></span>代理出口</span><span class="pf-v mono">'+esc(d.exit.ip)+' · '+esc(d.exit.loc)+' ('+esc(d.exit.ms)+'ms)</span></div>');
    if(d.exit.state!=='fail')rows.push('<div class="pf-row"><span class="pf-k">属性与风险</span><span class="pf-v">'+esc(d.exit.attr)+' · '+esc(d.exit.risk)+' · '+esc(d.exit.asn)+'</span></div>');
    rows.push('<div class="pf-row"><span class="pf-k"><span class="dot '+dotCls(d.direct.state)+'"></span>公网基线</span><span class="pf-v mono">'+esc(d.direct.detail)+' ('+esc(d.direct.ms)+'ms)</span></div>');
    (d.intranet||[]).forEach(function(it){rows.push('<div class="pf-row"><span class="pf-k"><span class="dot '+dotCls(it.state)+'"></span>内网 '+esc(it.label)+'</span><span class="pf-v mono">'+esc(it.detail)+' ('+esc(it.ms)+'ms)</span></div>');});
    (d.gateways||[]).forEach(function(it){rows.push('<div class="pf-row"><span class="pf-k"><span class="dot '+dotCls(it.state)+'"></span>网关 '+esc(it.label)+'</span><span class="pf-v mono">'+esc(it.detail)+' ('+esc(it.ms)+'ms)</span></div>');});
    box.innerHTML=rows.join('');
  }catch(e){box.innerHTML='<div class="empty">体检失败: '+esc(e)+'</div>';}
  finally{btn.disabled=false;btn.innerHTML=ICONS.pulse+'<span>重新并发体检</span>';}
}
async function loadHistory(){
  try{
    var r=await fetch('/api/history');var d=await r.json();
    document.getElementById('hCmp').textContent=d.comparison||'';
    var h=document.getElementById('hList');
    if(!d.items||!d.items.length){h.innerHTML='<div class="empty">暂无切网记录</div>';return;}
    h.innerHTML=d.items.map(function(it){return '<div class="hrow"><span class="dot '+(it.ok?'ok':'bad')+'"></span><span class="ht mono">'+esc(it.time)+'</span><span class="hn">'+esc(it.net)+' · '+esc(it.mode)+'</span><span class="hm mono '+(it.ok?'':'bad-txt')+'">'+(it.ok?esc(it.ms)+' ms':'异常')+'</span></div>';}).join('');
  }catch(e){}
}
async function clearHistory(){try{await fetch('/api/history/clear');showToast('已清空时光机记录');loadHistory();}catch(e){}}
</script>
</body>
</html>`;
}

function respond(statusCode, contentType, body) {
  const statusText = statusCode === 200 ? "OK" : statusCode === 403 ? "Forbidden" : statusCode === 404 ? "Not Found" : "Bad Request";
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": "no-store, max-age=0",
  };
  if (env.isQX) return env.done({ status: `HTTP/1.1 ${statusCode} ${statusText}`, headers, body });
  if (env.isLoon) return env.done({ response: { status: statusCode, headers, body } });
  return env.done({ status: statusCode, headers, body });
}

async function main() {
  const g = globalThis;
  const cfg = readSettings();
  const isHttpReq = typeof $request !== "undefined" && $request && Boolean($request.url || $request.path);

  // 非 HTTP 请求：区分「长按/手动预检」与「network-changed / event-network 时光机」
  // 注：Loon Script v2 对象参数只允许引用 [Argument] 变量，不能写字面量字段；
  // 因此通过 $script.type / $script.name / 参数集合(是否传了 GatewayURLs) / policy 自动区分入口。
  if (!isHttpReq) {
    const scriptType = String((g.$script && g.$script.type) || "").toLowerCase();
    const scriptName = String((g.$script && g.$script.name) || "");
    const policy = extractPolicy(g);
    const hasPreflightArg = typeof g.$argument === "object" && g.$argument !== null
      && Object.prototype.hasOwnProperty.call(g.$argument, "GatewayURLs");
    const isNetworkEvent = cfg.action === "history"
      || scriptType === "network-changed"
      || /时光机/.test(scriptName);
    const isPreflightEvent = !isNetworkEvent && (
      cfg.action === "preflight"
      || scriptType === "generic"
      || /预检/.test(scriptName)
      || Boolean(policy)
      || hasPreflightArg
    );
    if (isPreflightEvent) {
      const pf = await runPreflight(cfg, policy);
      const title = policy ? `全能预检 · ${policy}` : "随身全能预检";
      const content = formatPreflightText(pf);
      if (env.isQX) return env.done({ title, content });
      if (env.isLoon) return env.done({ title, content, icon: pf.verdict.icon, "icon-color": pf.verdict.color });
      return env.done({ title, content, verdict: pf.verdict.level });
    }
    const rec = await recordNetworkSnapshot(cfg);
    return env.done(rec);
  }

  const req = $request;
  const route = parsePath(req.url, req.path);
  const origin = getHeader(req.headers, "Origin");

  if (route === "/menu.json") {
    return respond(200, "application/json; charset=utf-8", JSON.stringify(buildMenuDict(cfg.customLinks), null, 2));
  }

  if (route.startsWith("/api/")) {
    if (!isAllowedOrigin(origin)) {
      return respond(403, "application/json; charset=utf-8", JSON.stringify({ ok: false, message: "Forbidden Origin" }));
    }
    if (route === "/api/status") {
      const snap = readLoonSnapshot();
      return respond(200, "application/json; charset=utf-8", JSON.stringify({ ok: true, platform: env.platform, ...snap }));
    }
    if (route === "/api/preflight") {
      const pf = await runPreflight(cfg, "");
      return respond(200, "application/json; charset=utf-8", JSON.stringify(pf));
    }
    if (route === "/api/history") {
      return respond(200, "application/json; charset=utf-8", JSON.stringify(buildHistorySummary(readHistory())));
    }
    if (route === "/api/history/clear") {
      saveHistory([]);
      return respond(200, "application/json; charset=utf-8", JSON.stringify({ ok: true, count: 0 }));
    }
    const modeMatch = route.match(/^\/api\/mode\/([a-z]+)\/?$/i);
    if (modeMatch) {
      const out = await switchMode(modeMatch[1].toLowerCase());
      return respond(out.status, "application/json; charset=utf-8", JSON.stringify(out.payload));
    }
  }

  if (route === "/" || route === "/index.html" || route === "/panel" || route === "/panel/") {
    const snap = readLoonSnapshot();
    const historySummary = buildHistorySummary(readHistory());
    return respond(200, "text/html; charset=utf-8", buildHtml(snap, cfg.customLinks, historySummary));
  }

  return respond(404, "application/json; charset=utf-8", JSON.stringify({ ok: false, message: "Not Found", route }));
}

main();
