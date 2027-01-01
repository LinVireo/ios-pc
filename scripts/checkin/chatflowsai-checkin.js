/*
 * ChatFlowsAI 站内每日签到（2027-01-01 从零重写，免 MITM）
 *
 * 站点机制（ai.chatflowsai.com，Sub2API 网关 + 站方自建签到模块）：
 *   - 登录：POST /api/v1/auth/login {email, password} -> {code:0, data:{access_token, expires_in:86400, user:{email,id,balance}}}
 *     公开配置 turnstile_enabled=false、totp_enabled=false；若站方后续开启 2FA（requires_2fa=true）显式失败不盲试。
 *     password_reset_enabled=false（站方关闭自助找回密码），密码被拒判 auth 失败，提示核对后更新插件 accounts。
 *   - 签到接口不带 /v1：GET /api/checkin/status、POST /api/checkin（官方页面发无 body 的 POST，Bearer 鉴权）。
 *     成功包络判 HTTP 200 && body.code === 0；本轮已签返回 HTTP 409 / code 409。
 *   - 周期：每天北京时间 12:00（Asia/Shanghai）重置（reset_hour=12）。period_key 是本轮起始日期（12:00 前属于前一天），
 *     严禁按自然日日期判已签，幂等一律以服务端 checked_in / can_checkin / period_key 为准。
 *   - 奖励：读接口 data.amount（当前实测 20，不写死），单位是「额度」，通知不写 $。余额 balance 显示 2 位小数。
 *   - UA：Cloudflare 对非浏览器 UA 弹 403 Error 1010，全部请求固定 iPhone Safari UA 并带 Origin/Referer。
 *   - checked_in_at 带 6 位微秒（...05.278184+00:00），解析前截断到毫秒再转北京时间展示。
 *
 * 鉴权与三段式幂等：
 *   - 不依赖跨天 refresh_token 轮换（站方 RefreshTokenPair 每次刷新立即作废旧 token，零宽限期）。
 *   - 定时跑直接密码登录拿新 token；仅对手动连续点击复用 5 分钟内且剩余有效期 >60s 的缓存 access_token（按邮箱哈希隔离）。
 *     任何接口遇 401 清缓存并用密码重登 1 次，重登后重新走 status 门控。
 *   - 单号流程：读 status（校验 email 身份与 checked_in/can_checkin）-> 可签才发一次 POST -> 再读 status 确认到账。
 *     遇 409 或 POST 超时/5xx 结果未知时绝不盲目重发 POST，而是回读 status 判定真实结果。
 *
 * 推送策略：
 *   - 定时全成功且 notify=false：静默（只写日志、KV 详细报告 chatflowsai_last_report 与脉冲 iospc.pulse.v1）。
 *   - 手动「立即签到」（tag 含「立即」或 $environment.params.trigger === "manual"）：必推且跳过 jitter 等待。
 *   - 部分失败 / 全部失败 / 配置错误一律必推；登录失败点击跳转登录页并提示本站未开放自助找回密码。
 *
 * 配置兼容：
 *   - Loon [Argument]：accounts / cron / jitter_max / notify / enable（前四键名与旧版完全一致，真机已存参数不丢）。
 *     accounts 支持「邮箱:密码」（分号或换行分隔，按首个冒号切分，兼容密码含冒号）或 JSON 数组（email/password/name/node，可选 access_token）。
 *   - QX $prefs 键：chatflowsai_accounts、chatflowsai_jitter_max（兼容旧键 jitter_max）、chatflowsai_notify。
 *   - Node：--config <path>（默认 local/chatflowsai_accounts.json）或环境变量 CHATFLOWSAI_ACCOUNTS；
 *     --check-config 只校验配置不联网，--no-notify 关成功通知，--manual 按手动模式输出。
 *   - 仅做站内每日签到，不调用 Telegram 机器人或任何第三方接口。凭据、token、完整邮箱绝不写入日志/通知/KV 报告。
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
  "use strict";

  const env = createEnv("ChatFlowsAICheckin");
  const ORIGIN = "https://ai.chatflowsai.com";
  const LOGIN_URL = ORIGIN + "/login";
  const CHECKIN_URL = ORIGIN + "/checkin/";
  const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const MAX_ACCOUNTS = 10;
  const BUDGET_MS = 240000;
  const KV_TOKENS = "chatflowsai_token_cache_v1";
  const KV_REPORT = "chatflowsai_last_report";
  const PULSE_ID = "chatflowsai-checkin";

  class CheckinError extends Error {
    constructor(message, opts) {
      super(message);
      this.name = "CheckinError";
      const o = opts || {};
      this.category = o.category || "network";
      this.code = o.code || "";
      this.transient = o.transient === true;
      this.shortText = o.shortText || "";
      this.openUrl = o.openUrl || "";
    }
  }

  /* ---------------- 纯函数：脱敏 / 参数 / 时间 / 数值 ---------------- */

  function maskEmail(raw) {
    const s = String(raw || "").trim();
    const at = s.indexOf("@");
    if (at <= 0) return s ? s[0] + "***" : "未知账号";
    const head = s.slice(0, Math.min(2, at));
    return `${head}***${s.slice(at)}`;
  }

  function redactText(text, secrets) {
    let out = String(text == null ? "" : text);
    for (const sec of secrets || []) {
      const v = String(sec || "");
      if (v.length >= 3) out = out.split(v).join("***");
    }
    out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => maskEmail(m));
    out = out.replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer ***");
    out = out.replace(/((?:access|refresh)?_?token|password|authorization)\s*["']?\s*[:=]\s*["']?[^\s,"'};]+/gi, "$1=***");
    out = out.replace(/\b[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "***");
    return out.slice(0, 600);
  }

  function hashKey(value) {
    let h = 2166136261;
    const s = String(value || "").trim().toLowerCase();
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(36);
  }

  function toBool(value, def) {
    if (value === undefined || value === null || value === "") return def;
    if (typeof value === "boolean") return value;
    if (typeof value === "number") return value !== 0;
    const s = String(value).trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(s)) return true;
    if (["false", "0", "no", "off"].includes(s)) return false;
    return def;
  }

  function toNonNegNum(value, def, max) {
    if (value === undefined || value === null || value === "" || typeof value === "boolean") return def;
    const s = String(value).trim();
    if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(s)) return def;
    const n = Number(s);
    if (!Number.isFinite(n)) return def;
    return Math.min(max == null ? n : max, n);
  }

  function optValue(key, def, extraKeys) {
    const rawArg = typeof $argument !== "undefined" ? $argument : null;
    if (rawArg && typeof rawArg === "object" && !Array.isArray(rawArg)) {
      if (Object.prototype.hasOwnProperty.call(rawArg, key) && rawArg[key] !== null && rawArg[key] !== undefined && rawArg[key] !== "") {
        return rawArg[key];
      }
    }
    if (typeof rawArg === "string" && (rawArg.indexOf("=") >= 0 || rawArg.trim()[0] === "{")) {
      const parsed = env.arg(key, undefined);
      if (parsed !== undefined && parsed !== null && parsed !== "") return parsed;
    }
    const keys = extraKeys || ["chatflowsai_" + key];
    for (const k of keys) {
      const stored = env.get(k);
      if (stored !== undefined && stored !== null && stored !== "") return stored;
    }
    return def;
  }

  function parseAccounts(raw) {
    const errPrefix = "请在 Loon 插件参数 accounts（或 QX 键 chatflowsai_accounts）填写「邮箱:密码」";
    if (raw == null || (typeof raw === "string" && !raw.trim())) {
      throw new CheckinError(`未配置账号：${errPrefix}，多号分号分隔。`, { category: "config", code: "MISSING_ACCOUNTS" });
    }
    let value = raw;
    if (typeof value === "string") {
      const text = value.trim();
      if (text[0] === "[" || text[0] === "{") {
        try {
          value = JSON.parse(text);
        } catch (e) {
          throw new CheckinError("accounts 以 [ 或 { 开头但不是有效 JSON，已拒绝执行", { category: "config" });
        }
      } else {
        const lines = text.split(/[;\r\n]+/).map((s) => s.trim()).filter(Boolean);
        value = lines.map((line, i) => {
          const idx = line.indexOf(":");
          if (idx <= 0 || idx === line.length - 1) {
            throw new CheckinError(`第 ${i + 1} 条账号缺少「邮箱:密码」冒号分隔或密码为空`, { category: "config" });
          }
          return { email: line.slice(0, idx).trim(), password: line.slice(idx + 1).trim() };
        });
      }
    }
    if (value && !Array.isArray(value) && typeof value === "object" && Array.isArray(value.accounts)) {
      value = value.accounts;
    } else if (value && !Array.isArray(value) && typeof value === "object") {
      value = [value];
    }
    if (!Array.isArray(value)) {
      throw new CheckinError("accounts 格式不支持（应为「邮箱:密码」分号串或 JSON 数组）", { category: "config" });
    }
    if (value.length === 0) {
      throw new CheckinError("账号列表为空：" + errPrefix, { category: "config", code: "MISSING_ACCOUNTS" });
    }
    if (value.length > MAX_ACCOUNTS) {
      throw new CheckinError(`账号数 ${value.length} 超过上限 ${MAX_ACCOUNTS}，已拒绝执行`, { category: "config" });
    }
    const seen = new Set();
    const list = value.map((item, i) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new CheckinError(`第 ${i + 1} 个账号不是对象`, { category: "config" });
      }
      const email = String(item.email || item.user || item.username || "").trim();
      const password = item.password == null ? "" : String(item.password);
      const accessToken = String(item.access_token || item.accessToken || "").trim();
      if (!email || email.indexOf("@") < 1 || email.indexOf(":") >= 0) {
        throw new CheckinError(`第 ${i + 1} 个账号 email 缺失或格式不正确`, { category: "config" });
      }
      if (!password && !accessToken) {
        throw new CheckinError(`第 ${i + 1} 个账号缺少 password（未提供密码时也需 access_token）`, { category: "config" });
      }
      const key = email.toLowerCase();
      if (seen.has(key)) {
        throw new CheckinError(`账号重复：${maskEmail(email)}`, { category: "config" });
      }
      seen.add(key);
      const acc = {
        email,
        password,
        accessToken,
        customName: String(item.name || "").trim().slice(0, 24),
        name: "",
      };
      if (item.node != null && String(item.node).trim()) acc.node = String(item.node).trim();
      return acc;
    });
    // 标签去重：默认脱敏邮箱；若前 2 位前缀撞车，自动加长前缀避免两个号同名
    const usedNames = new Set();
    for (const acc of list) {
      const candidate = acc.customName || maskEmail(acc.email);
      let base = candidate;
      if (!acc.customName && usedNames.has(base)) {
        const at = acc.email.indexOf("@");
        const domain = acc.email.slice(at);
        for (let n = 3; n <= Math.min(8, at) && usedNames.has(base); n += 1) {
          base = acc.email.slice(0, n) + "***" + domain;
        }
      }
      let finalName = base;
      let seq = 2;
      while (usedNames.has(finalName)) {
        finalName = `${base}#${seq}`;
        seq += 1;
      }
      usedNames.add(finalName);
      acc.name = finalName;
    }
    return list;
  }

  function parseIsoMs(iso) {
    if (!iso || typeof iso !== "string") return null;
    const ms = Date.parse(iso.replace(/(\.\d{3})\d+/, "$1"));
    return Number.isFinite(ms) ? ms : null;
  }

  function formatBjMdHm(tsMs) {
    if (!Number.isFinite(tsMs)) return "";
    const d = new Date(Number(tsMs) + 8 * 3600 * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }

  function finiteOrNull(v) {
    if (v === undefined || v === null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }

  function firstFinite() {
    for (let i = 0; i < arguments.length; i += 1) {
      const n = finiteOrNull(arguments[i]);
      if (n != null) return n;
    }
    return null;
  }

  function formatAmount(n) {
    if (!Number.isFinite(n)) return "";
    if (Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
    return String(Number(n.toFixed(2)));
  }

  function formatBalance(n) {
    return Number.isFinite(n) ? Number(n).toFixed(2) : "";
  }

  function sleep(ms) {
    if (!(ms > 0) || typeof setTimeout !== "function") return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isManualTrigger() {
    try {
      if (typeof $script !== "undefined" && $script && $script.name && String($script.name).indexOf("立即") >= 0) return true;
    } catch (e) {}
    try {
      if (typeof $environment !== "undefined" && $environment && $environment.params && $environment.params.trigger === "manual") return true;
    } catch (e) {}
    return false;
  }

  /* ---------------- HTTP 层（固定 Safari UA，统一包络校验） ---------------- */

  function withTimeout(promise, ms, label) {
    if (typeof setTimeout !== "function") return promise;
    const clear = (t) => { if (typeof clearTimeout === "function") { try { clearTimeout(t); } catch (e) {} } };
    return new Promise((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        reject(new CheckinError(`${label || "请求"}超时`, { category: "network", code: "TIMEOUT", transient: true, shortText: "网络超时，未确认本轮签到" }));
      }, ms);
      Promise.resolve(promise).then(
        (v) => { if (!done) { done = true; clear(timer); resolve(v); } },
        (e) => { if (!done) { done = true; clear(timer); reject(e); } }
      );
    });
  }

  function isHtmlChallenge(status, bodyText) {
    const t = String(bodyText || "");
    return /error code:\s*1010|<!doctype html|<html[\s>]|cf-error|cloudflare/i.test(t) && (status === 403 || status === 503 || /1010|<html/i.test(t));
  }

  async function rawHttp(method, path, opts) {
    const o = opts || {};
    const timeoutMs = Number(o.timeoutMs) > 0 ? Number(o.timeoutMs) : 12000;
    const headers = {
      "User-Agent": UA,
      "Accept": "application/json, text/plain, */*",
      "Content-Type": "application/json",
      "Origin": ORIGIN,
      "Referer": CHECKIN_URL,
      "Cache-Control": "no-store",
    };
    if (o.token) headers.Authorization = "Bearer " + o.token;
    const reqOpts = { "auto-cookie": false, redirection: false };
    if (o.account && o.account.node) reqOpts.policy = o.account.node;
    const req = {
      url: ORIGIN + path,
      method,
      headers,
      timeout: timeoutMs,
      "auto-cookie": false,
      "auto-redirect": false,
      opts: reqOpts,
    };
    if (o.account && o.account.node) req.node = o.account.node;
    if (o.body !== undefined && method !== "GET" && method !== "HEAD") req.body = JSON.stringify(o.body);
    try {
      const res = await withTimeout(env.http(req), timeoutMs + 2000, `${method} ${path}`);
      const bodyText = String(res.body == null ? "" : res.body);
      let json = null;
      try { json = bodyText ? JSON.parse(bodyText) : null; } catch (e) { json = null; }
      if (!json || typeof json !== "object") {
        if (isHtmlChallenge(res.status, bodyText)) {
          throw new CheckinError(`站点防护拦截（HTTP ${res.status} / Cloudflare 1010）`, { category: "waf", code: "WAF_CHALLENGE", shortText: "触发站点防护，未确认本轮签到" });
        }
        if (res.status >= 500 || res.status === 0) {
          throw new CheckinError(`接口网络异常（HTTP ${res.status || "无响应"}）`, { category: "network", code: "HTTP_" + res.status, transient: true, shortText: "站点服务异常，未确认本轮签到" });
        }
        if (res.status === 429) {
          throw new CheckinError("请求频率受限（HTTP 429）", { category: "network", code: "RATE_LIMIT", transient: true, shortText: "请求过于频繁，稍后补签" });
        }
        throw new CheckinError(`接口未返回 JSON（HTTP ${res.status}）`, { category: "network", code: "BAD_JSON", transient: res.status >= 500 });
      }
      return { status: Number(res.status) || 0, json };
    } catch (err) {
      if (err instanceof CheckinError) throw err;
      const msg = String((err && (err.error || err.message)) || err || "网络请求失败");
      if (/timeout|timed out|超时/i.test(msg)) {
        throw new CheckinError("请求超时：" + path, { category: "network", code: "TIMEOUT", transient: true, shortText: "网络超时，未确认本轮签到" });
      }
      throw new CheckinError("网络连接失败（" + msg.slice(0, 60) + "）", { category: "network", code: "NET_ERROR", transient: true, shortText: "网络异常，未确认本轮签到" });
    }
  }

  function isUnauthorized(res) {
    return res.status === 401 || (res && res.json && Number(res.json.code) === 401);
  }

  function isConflict(res) {
    return res.status === 409 || (res && res.json && Number(res.json.code) === 409);
  }

  function bizMessage(res) {
    const m = res && res.json && res.json.message != null ? String(res.json.message) : "";
    return m.replace(/[\r\n]+/g, " ").slice(0, 80);
  }

  /* ---------------- 鉴权（密码登录 + 短时 token 缓存，不依赖 refresh 轮换） ---------------- */

  function loadTokenCache() {
    try {
      const raw = env.get(KV_TOKENS);
      if (!raw) return {};
      const j = JSON.parse(raw);
      return j && typeof j === "object" && !Array.isArray(j) ? j : {};
    } catch (e) {
      return {};
    }
  }

  function saveTokenCache(map) {
    try {
      const now = Date.now();
      const entries = Object.entries(map || {}).filter(([, v]) => v && v.exp - now > 60 * 1000).slice(0, MAX_ACCOUNTS);
      const next = Object.fromEntries(entries);
      env.set(KV_TOKENS, Object.keys(next).length ? JSON.stringify(next) : null);
    } catch (e) {}
  }

  function getCachedToken(acc) {
    if (!acc.password) return "";
    const key = hashKey(acc.email);
    const entry = loadTokenCache()[key];
    if (!entry || entry.k !== key || typeof entry.t !== "string" || entry.t.length < 20) return "";
    const now = Date.now();
    if (now - Number(entry.at || 0) > 5 * 60 * 1000) return "";
    if (Number(entry.exp || 0) - now <= 60 * 1000) return "";
    return entry.t;
  }

  function putCachedToken(acc, token, expiresIn) {
    if (!acc.password || !token) return;
    const map = loadTokenCache();
    map[hashKey(acc.email)] = {
      k: hashKey(acc.email),
      t: String(token),
      exp: Date.now() + (Number(expiresIn) > 0 ? Number(expiresIn) : 86400) * 1000,
      at: Date.now(),
    };
    saveTokenCache(map);
  }

  function clearCachedToken(acc) {
    try {
      const map = loadTokenCache();
      const key = hashKey(acc.email);
      if (Object.prototype.hasOwnProperty.call(map, key)) {
        delete map[key];
        saveTokenCache(map);
      }
    } catch (e) {}
  }

  async function loginAccount(acc, deadlineMs) {
    const secrets = [acc.password, acc.email];
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const res = await rawHttp("POST", "/api/v1/auth/login", {
          body: { email: acc.email, password: acc.password },
          account: acc,
          timeoutMs: Math.max(5000, Math.min(15000, deadlineMs - Date.now())),
        });
        const j = res.json || {};
        const d = j.data || {};
        if (d.requires_2fa === true || j.requires_2fa === true) {
          throw new CheckinError("账号已开启两步验证（requires_2fa），本脚本不支持 2FA 登录", {
            category: "auth", code: "REQUIRE_2FA", shortText: "需两步验证，请到网页手动签到", openUrl: LOGIN_URL,
          });
        }
        if (res.status === 200 && j.code === 0 && d.access_token) {
          const serverEmail = d.user && d.user.email ? String(d.user.email) : "";
          if (serverEmail && serverEmail.toLowerCase() !== acc.email.toLowerCase()) {
            throw new CheckinError("登录返回账号邮箱与配置不一致，已中止防串号", {
              category: "auth", code: "LOGIN_EMAIL_MISMATCH", shortText: "登录身份与配置不符", openUrl: LOGIN_URL,
            });
          }
          return { token: String(d.access_token), expiresIn: finiteOrNull(d.expires_in) || 86400, userId: d.user ? d.user.id : null };
        }
        const msg = bizMessage(res);
        if (/2fa|two[- ]?factor|totp|两步/i.test(msg)) {
          throw new CheckinError(`登录需要两步验证（${redactText(msg, secrets)}）`, {
            category: "auth", code: "REQUIRE_2FA", shortText: "需两步验证，请到网页手动签到", openUrl: LOGIN_URL,
          });
        }
        if (res.status === 429 || /频繁|rate.?limit|too many/i.test(msg)) {
          throw new CheckinError(`登录触发限流（HTTP ${res.status}）`, { category: "network", code: "RATE_LIMIT", transient: true, shortText: "登录请求过于频繁，稍后补签" });
        }
        if (res.status >= 500 || res.status === 0) {
          throw new CheckinError(`登录服务暂不可用（HTTP ${res.status}）`, { category: "network", code: "LOGIN_5XX", transient: true });
        }
        if (res.status === 403) {
          if (/禁用|封禁|冻结|banned|disabled|suspended/i.test(msg)) {
            throw new CheckinError(`登录被拒（账号状态异常：${redactText(msg, secrets)}）`, {
              category: "auth", code: "ACCOUNT_DISABLED", shortText: "账号受限或被封禁，请网页核查", openUrl: LOGIN_URL,
            });
          }
          throw new CheckinError("登录请求被 HTTP 403 拒绝（非密码错误特征，按防护/拦截处理）", {
            category: "waf", code: "LOGIN_403", shortText: "登录被站点防护拦截，未签到",
          });
        }
        throw new CheckinError(`账号或密码登录被拒：${redactText(msg || ("HTTP " + res.status), secrets) || "凭证错误"}`, {
          category: "auth", code: "LOGIN_REJECTED", shortText: "账号或密码被拒绝", openUrl: LOGIN_URL,
        });
      } catch (e) {
        lastErr = e instanceof CheckinError ? e : new CheckinError(String((e && e.message) || e), { category: "network", transient: true });
        const retryable = lastErr.category === "network" && lastErr.transient && lastErr.code !== "RATE_LIMIT";
        if (!retryable || attempt >= 2 || Date.now() + 1200 >= deadlineMs) throw lastErr;
        await sleep(1200);
      }
    }
    throw lastErr || new CheckinError("登录失败", { category: "network", transient: true });
  }

  /* ---------------- 签到状态与领取（三段式幂等） ---------------- */

  async function fetchStatus(acc, token, deadlineMs) {
    let lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        const timeoutMs = Math.max(5000, Math.min(12000, deadlineMs - Date.now()));
        const res = await rawHttp("GET", "/api/checkin/status", { token, account: acc, timeoutMs });
        if (isUnauthorized(res)) {
          throw new CheckinError("登录令牌已失效（401）", { category: "auth", code: "UNAUTHORIZED", openUrl: LOGIN_URL });
        }
        if (res.status >= 500 || res.status === 429) {
          throw new CheckinError(`查询状态服务异常（HTTP ${res.status}）`, { category: "network", code: "STATUS_HTTP_" + res.status, transient: true });
        }
        if (res.status !== 200 || res.json.code !== 0 || !res.json.data || typeof res.json.data !== "object") {
          throw new CheckinError(`查询签到状态失败（code=${res.json.code != null ? res.json.code : res.status}，${bizMessage(res)}）`, {
            category: "business", code: "STATUS_BIZ", shortText: "状态查询失败，未确认本轮签到",
          });
        }
        const data = res.json.data;
        if (data.email && typeof data.email === "string" && data.email.toLowerCase() !== acc.email.toLowerCase()) {
          throw new CheckinError("status 返回邮箱与当前账号不一致，已中止防串号", {
            category: "auth", code: "STATUS_EMAIL_MISMATCH", shortText: "会话身份与配置不符", openUrl: LOGIN_URL,
          });
        }
        return data;
      } catch (e) {
        lastErr = e instanceof CheckinError ? e : new CheckinError(String((e && e.message) || e), { category: "network", transient: true });
        if (!lastErr.transient || attempt >= 2 || Date.now() + 1500 >= deadlineMs) throw lastErr;
        await sleep(1500);
      }
    }
    throw lastErr;
  }

  async function safePostCheckin(acc, token, deadlineMs) {
    try {
      const timeoutMs = Math.max(5000, Math.min(15000, deadlineMs - Date.now()));
      const res = await rawHttp("POST", "/api/checkin", { token, account: acc, timeoutMs });
      return { res, networkError: null };
    } catch (e) {
      if (e && e.category === "waf") throw e;
      return { res: null, networkError: String((e && e.message) || e || "网络异常") };
    }
  }

  function makeOkResult(acc, kind, data, amountOverride, balanceOverride, fallbackTsMs) {
    const amount = amountOverride !== undefined ? amountOverride : finiteOrNull(data.amount);
    const balance = balanceOverride !== undefined ? balanceOverride : finiteOrNull(data.balance);
    const tsMs = firstFinite(parseIsoMs(data.checked_in_at)) || (kind === "fresh" ? fallbackTsMs || Date.now() : null);
    const labelTime = tsMs ? formatBjMdHm(tsMs) : "";
    const amtPart = amount != null ? `+${formatAmount(amount)} 额度` : "签到额度已到账";
    const balPart = balance != null ? ` · 余额 ${formatBalance(balance)}` : "";
    const line = kind === "fresh"
      ? `✅ ${acc.name}：新领 ${amtPart}${balPart}`
      : `✔️ ${acc.name}：本轮已签${labelTime ? `（${labelTime} 到账）` : ""}${balPart}`;
    const msg = kind === "fresh"
      ? `${acc.name}: 本次新领 ${amtPart}${balPart}`
      : `${acc.name}: 本轮已签${labelTime ? `（北京时间 ${labelTime}）` : ""}${balPart}`;
    return {
      ok: true,
      kind,
      name: acc.name,
      amount,
      balance,
      checkedAtMs: tsMs,
      briefShort: line,
      message: msg,
    };
  }

  function failShortFromError(e) {
    if (e && e.shortText) return e.shortText;
    if (e && e.category === "auth") return e.code === "REQUIRE_2FA" ? "需两步验证，请到网页手动签到" : "账号或密码被拒绝";
    if (e && e.code === "CHECKIN_UNCONFIRMED") return "签到结果未确认，请稍后手动补签";
    if (e && e.category === "waf") return "触发站点防护，未确认本轮签到";
    if (e && /频繁/.test(String(e.message || ""))) return "操作过于频繁，稍后补签";
    return "网络或服务异常，未确认本轮签到";
  }

  async function runFlowWithToken(acc, token, deadlineMs, opts) {
    const settleMs = opts && opts.settleMs != null ? opts.settleMs : 1500;
    const startedMs = Date.now();
    const st1 = await fetchStatus(acc, token, deadlineMs);

    if (st1.enabled === false) {
      throw new CheckinError("站点签到功能当前为暂停状态（enabled=false）", {
        category: "business", code: "CHECKIN_DISABLED", shortText: "站点签到暂停中",
      });
    }
    if (st1.checked_in === true) {
      return makeOkResult(acc, "already", st1);
    }
    if (st1.can_checkin !== true) {
      throw new CheckinError(`当前不可签到但未显示已签（can_checkin=${st1.can_checkin}, checked_in=${st1.checked_in}）`, {
        category: "business", code: "CANNOT_CHECKIN", shortText: "当前不可签到，请到网页查看",
      });
    }

    // 阶段 2：仅 can_checkin === true 时发送一次 POST；409 在回读确认仍未签后重试至多 1 次，网络不确定绝不重发
    let post = await safePostCheckin(acc, token, deadlineMs);
    let conflictRetried = false;

    for (;;) {
      if (post.res) {
        const r = post.res;
        if (isUnauthorized(r)) {
          throw new CheckinError("签到请求返回 401 未授权", { category: "auth", code: "UNAUTHORIZED", openUrl: LOGIN_URL });
        }
        if (isConflict(r)) {
          const stAfter409 = await fetchStatus(acc, token, deadlineMs);
          if (stAfter409.checked_in === true) return makeOkResult(acc, "already", stAfter409);
          if (!conflictRetried && stAfter409.can_checkin === true && Date.now() + 2000 < deadlineMs) {
            conflictRetried = true;
            await sleep(settleMs);
            post = await safePostCheckin(acc, token, deadlineMs);
            continue;
          }
          throw new CheckinError(`签到返回 409 但回读状态仍未签（${bizMessage(r)}）`, {
            category: "business", code: "CONFLICT_UNRESOLVED", shortText: "签到状态冲突，请稍后手动补签",
          });
        }
        if (r.status === 200 && r.json && r.json.code === 0) {
          const postAmount = firstFinite(r.json.data && r.json.data.amount);
          let st2 = await fetchStatus(acc, token, deadlineMs);
          if (st2.checked_in !== true && settleMs > 0) {
            await sleep(Math.min(2500, settleMs));
            st2 = await fetchStatus(acc, token, deadlineMs);
          }
          if (st2.checked_in === true) {
            return makeOkResult(acc, "fresh", st2, firstFinite(postAmount, st2.amount), firstFinite(st2.balance, r.json.data && r.json.data.balance), Date.now());
          }
          throw new CheckinError("签到接口返回 code=0，但两次回读 status 均未确认 checked_in=true", {
            category: "business", code: "CHECKIN_UNCONFIRMED", shortText: "返回成功但未确认到账，请手动核查",
          });
        }
        // 明确的业务拒绝（4xx / 非 0 code 非 409）或 5xx：先回读确认是否已到账
        if (r.status >= 400 && r.status < 500 && !/频繁/.test(bizMessage(r))) {
          const stBiz = await fetchStatus(acc, token, deadlineMs);
          if (stBiz.checked_in === true) return makeOkResult(acc, "already", stBiz);
          const msg = bizMessage(r);
          throw new CheckinError(`签到业务被拒（code=${r.json.code != null ? r.json.code : r.status}，${msg}）`, {
            category: "business", code: "CHECKIN_BIZ_REJECT", shortText: msg ? `签到被拒：${msg.slice(0, 24)}` : "签到请求被拒",
          });
        }
      }

      // 网络超时 / 5xx 结果未知：绝不重发 POST，回读 status（最多 2 次）
      for (let probe = 0; probe < 2; probe += 1) {
        if (probe > 0 && settleMs > 0) await sleep(Math.min(2000, settleMs));
        try {
          const stProbe = await fetchStatus(acc, token, deadlineMs);
          if (stProbe.checked_in === true) {
            const ts = parseIsoMs(stProbe.checked_in_at);
            const isFresh = ts != null ? ts >= startedMs - 60 * 1000 : true;
            return makeOkResult(acc, isFresh ? "fresh" : "already", stProbe, finiteOrNull(stProbe.amount), finiteOrNull(stProbe.balance), Date.now());
          }
        } catch (e) {
          if (e && e.category === "auth") throw e;
        }
      }
      const why = post.networkError ? "请求异常" : `HTTP ${post.res.status}`;
      throw new CheckinError(`签到请求结果不确定（${why}），回读 status 仍未签，未重复提交`, {
        category: "network", code: "CHECKIN_UNCONFIRMED", transient: true, shortText: "签到结果未确认，请稍后手动补签",
      });
    }
  }

  async function checkinAccount(acc, opts) {
    const o = opts || {};
    const deadlineMs = Number(o.deadlineMs) || (Date.now() + BUDGET_MS);
    const secrets = [acc.password, acc.email, acc.accessToken].filter(Boolean);

    const withToken = async () => {
      if (acc.accessToken) return { token: acc.accessToken };
      const cached = o.useCache === false ? "" : getCachedToken(acc);
      if (cached) return { token: cached, fromCache: true };
      const fresh = await loginAccount(acc, deadlineMs);
      putCachedToken(acc, fresh.token, fresh.expiresIn);
      return fresh;
    };

    const auth = await withToken();
    try {
      const r = await runFlowWithToken(acc, auth.token, deadlineMs, o);
      r.usedCache = Boolean(auth.fromCache);
      return r;
    } catch (e) {
      const canRelogin = e && e.category === "auth" && e.code !== "LOGIN_REJECTED" && e.code !== "REQUIRE_2FA" && Boolean(acc.password);
      if (!canRelogin) {
        if (e instanceof CheckinError) {
          e.message = redactText(e.message, secrets);
          e.shortText = failShortFromError(e);
        }
        throw e;
      }
      clearCachedToken(acc);
      const fresh = await loginAccount(acc, deadlineMs);
      putCachedToken(acc, fresh.token, fresh.expiresIn);
      try {
        const r2 = await runFlowWithToken(acc, fresh.token, deadlineMs, o);
        r2.relogged = true;
        return r2;
      } catch (e2) {
        const err2 = e2 instanceof CheckinError ? e2 : new CheckinError(String((e2 && e2.message) || e2), { category: "network" });
        err2.message = redactText(err2.message, secrets);
        err2.shortText = failShortFromError(err2);
        throw err2;
      }
    }
  }

  /* ---------------- 推送文案与详细报告 ---------------- */

  function classifyFailureShort(r) {
    if (r.shortText) return r.shortText;
    if (r.category === "auth") return "账号或密码被拒绝";
    if (r.code === "BUDGET_EXCEEDED") return "超出时间预算未执行";
    if (r.category === "waf") return "触发站点防护，未确认本轮签到";
    return "网络或服务异常，未确认本轮签到";
  }

  function buildNotificationPlan(results, opts) {
    const o = opts || {};
    const manual = Boolean(o.manual);
    const notifySuccess = Boolean(o.notifySuccess);
    const okList = results.filter((r) => r.ok);
    const failList = results.filter((r) => !r.ok);
    const okCount = okList.length;
    const total = results.length;
    const freshList = okList.filter((r) => r.kind === "fresh");
    const alreadyList = okList.filter((r) => r.kind !== "fresh");
    const freshCount = freshList.length;
    const alreadyCount = alreadyList.length;
    const sumFresh = freshList.reduce((acc, r) => acc + (Number.isFinite(r.amount) ? r.amount : 0), 0);

    if (failList.length > 0) {
      const allAuthFail = okCount === 0 && failList.every((r) => r.category === "auth");
      const authFails = failList.filter((r) => r.category === "auth");
      const hasPasswordHint = failList.some((r) => /账号或密码被拒绝/.test(classifyFailureShort(r)));
      const has2fa = failList.some((r) => r.code === "REQUIRE_2FA");
      const lines = results.map((r) => (r.ok ? r.briefShort : `❌ ${r.name}：${classifyFailureShort(r)}`));
      const hints = [];
      if (hasPasswordHint) hints.push("提示：本站未开放自助找回密码，请核对后更新插件 accounts");
      if (has2fa) hints.push("提示：有两步验证账号，请点击通知到网页手动签到");
      const body = lines.concat(hints).join("\n");
      const failNames = failList.map((r) => r.name).join("、");
      const title = allAuthFail
        ? `ChatFlowsAI 签到 🔴 凭证失效 0/${total}`
        : okCount === 0
          ? `ChatFlowsAI 签到 🔴 全部失败 0/${total}`
          : `ChatFlowsAI 签到 ⚠️ 成功 ${okCount}/${total}`;
      const subtitle = authFails.length
        ? `${authFails.map((r) => r.name).join("、")} 登录未通过，点通知处理`
        : `${failNames.slice(0, 48)} 未确认本轮签到`;
      const openUrl = (failList.find((r) => r.openUrl) || {}).openUrl || CHECKIN_URL;
      const brief = okCount > 0 ? `成功 ${okCount}/${total}（${failList.length} 个异常）` : `成功 0/${total}（全部失败）`;
      return {
        send: true,
        pulseStatus: okCount > 0 ? "warn" : "fail",
        brief,
        reportSubtitle: `${title}｜${subtitle}`,
        notifyTitle: title,
        notifySubtitle: subtitle,
        body,
        attach: { openUrl },
      };
    }

    const brief = freshCount > 0 ? `成功 ${okCount}/${total}（新领 ${freshCount}）` : `成功 ${okCount}/${total}（均已签）`;
    if (!manual && !notifySuccess) {
      return {
        send: false,
        pulseStatus: "ok",
        brief,
        reportSubtitle: `本轮签到正常 ${okCount}/${total}（新领 ${freshCount}，已签 ${alreadyCount}）`,
        notifyTitle: "",
        notifySubtitle: "",
        body: okList.map((r) => r.briefShort).join("\n"),
        attach: { openUrl: CHECKIN_URL },
      };
    }

    let title;
    let subtitle;
    if (manual) {
      if (freshCount === 0) {
        title = "ChatFlowsAI 立即签到 ✅ 本轮均已签";
        subtitle = `${total} 个账号本轮均已领取，无需重复操作`;
      } else if (alreadyCount === 0) {
        title = `ChatFlowsAI 立即签到 ✅ 新领 ${freshCount}/${total}`;
        subtitle = `本次新领 +${formatAmount(sumFresh)} 额度`;
      } else {
        title = `ChatFlowsAI 立即签到 ✅ 部分新领 ${freshCount}/${total}`;
        subtitle = `本次新领 +${formatAmount(sumFresh)} 额度 · 其余 ${alreadyCount} 个本轮已签`;
      }
    } else {
      title = `ChatFlowsAI 签到 ✅ ${okCount}/${total}`;
      subtitle = freshCount > 0 ? `本次新领 ${freshCount} 个账号（合计 +${formatAmount(sumFresh)} 额度）` : `本轮 ${okCount} 个账号均已签`;
    }

    return {
      send: true,
      pulseStatus: "ok",
      brief,
      reportSubtitle: title,
      notifyTitle: title,
      notifySubtitle: subtitle,
      body: okList.map((r) => r.briefShort).join("\n"),
      attach: { openUrl: CHECKIN_URL },
    };
  }

  function saveLastReport(status, subtitle, results, startedMs, manual, accountCountOverride) {
    try {
      const okCount = (results || []).filter((r) => r.ok).length;
      env.set(KV_REPORT, JSON.stringify({
        status,
        subtitle: String(subtitle || "").slice(0, 160),
        manual: Boolean(manual),
        accountCount: accountCountOverride != null ? accountCountOverride : (results || []).length,
        okCount,
        lines: (results || []).slice(0, MAX_ACCOUNTS).map((r) => String(r.message || "").slice(0, 300)),
        startedAt: Number(startedMs) || Date.now(),
        finishedAt: Date.now(),
      }));
    } catch (e) {}
  }

  /* ---------------- 入口 ---------------- */

  function loadNodeConfig() {
    const out = { fileText: "", checkOnly: false, quiet: false, forceManual: false };
    if (!env.isNode || typeof require !== "function") return out;
    const fs = require("node:fs");
    const path = require("node:path");
    const argv = typeof process !== "undefined" ? process.argv.slice(2) : [];
    let configPath = "";
    for (let i = 0; i < argv.length; i += 1) {
      const a = argv[i];
      if (a === "--check-config") { out.checkOnly = true; continue; }
      if (a === "--no-notify") { out.quiet = true; continue; }
      if (a === "--manual") { out.forceManual = true; continue; }
      if (a === "--config") {
        const v = argv[i + 1];
        if (!v || v.startsWith("--")) throw new CheckinError("--config 后必须提供文件路径", { category: "config" });
        configPath = v;
        i += 1;
        continue;
      }
      if (a.startsWith("--")) throw new CheckinError(`未知命令行参数：${a}`, { category: "config" });
    }
    if (configPath) {
      const p = path.resolve(configPath);
      if (!fs.existsSync(p)) throw new CheckinError("账号配置文件不存在：" + p, { category: "config" });
      out.fileText = fs.readFileSync(p, "utf8");
      return out;
    }
    const def = path.resolve(typeof __dirname === "string" ? __dirname : process.cwd(), "..", "..", "local", "chatflowsai_accounts.json");
    if (fs.existsSync(def)) out.fileText = fs.readFileSync(def, "utf8");
    return out;
  }

  function failConfig(message) {
    const safe = redactText(message, []);
    env.reportPulse(PULSE_ID, "fail", "配置错误");
    saveLastReport("fail", "配置错误未执行", [{ ok: false, message: safe }], Date.now(), false, 0);
    console.log("[ChatFlowsAICheckin] 配置错误: " + safe);
    env.notify("ChatFlowsAI 签到配置异常", "未执行任何签到请求", safe, { openUrl: CHECKIN_URL });
    if (env.isNode) process.exitCode = 1;
    env.done();
  }

  async function main() {
    const startedMs = Date.now();
    const deadlineMs = startedMs + BUDGET_MS;
    let nodeCfg;
    try {
      nodeCfg = loadNodeConfig();
    } catch (e) {
      failConfig(String((e && e.message) || e));
      return;
    }

    let accounts = [];
    try {
      const rawAccounts = nodeCfg.fileText
        || (env.isNode && typeof process !== "undefined" ? (process.env.CHATFLOWSAI_ACCOUNTS || "") : "")
        || optValue("accounts", "", ["chatflowsai_accounts"]);
      accounts = parseAccounts(rawAccounts);
    } catch (e) {
      const msg = redactText(String((e && e.message) || e), []);
      env.reportPulse(PULSE_ID, "fail", "配置错误");
      saveLastReport("fail", "配置错误未执行", [{ ok: false, message: msg }], Date.now(), false, 0);
      console.log("[ChatFlowsAICheckin] 配置错误: " + msg);
      env.notify("ChatFlowsAI 签到配置异常", "未执行任何签到请求", msg, { openUrl: CHECKIN_URL });
      if (env.isNode) process.exitCode = 1;
      env.done();
      return;
    }

    if (nodeCfg.checkOnly) {
      console.log(`[ChatFlowsAICheckin] 配置有效：${accounts.length} 个账号（--check-config 未发起网络请求）`);
      env.done();
      return;
    }

    const manual = nodeCfg.forceManual || isManualTrigger();
    const jitterMaxSec = toNonNegNum(optValue("jitter_max", 45, ["chatflowsai_jitter_max", "jitter_max"]), 45, 120);
    const notifySuccess = manual ? true : (nodeCfg.quiet ? false : toBool(optValue("notify", false, ["chatflowsai_notify"]), false));
    const secrets = accounts.map((a) => a.password).concat(accounts.map((a) => a.email)).concat(accounts.map((a) => a.accessToken)).filter(Boolean);
    const results = [];

    for (let i = 0; i < accounts.length; i += 1) {
      const acc = accounts[i];
      if (Date.now() - startedMs > BUDGET_MS - 15000) {
        results.push({
          ok: false,
          category: "network",
          code: "BUDGET_EXCEEDED",
          name: acc.name,
          shortText: "超出时间预算未执行",
          message: `${acc.name}: 超出本轮时间预算未执行`,
        });
        continue;
      }
      if (!manual && jitterMaxSec > 0 && i > 0) {
        const remainMs = Math.max(0, deadlineMs - Date.now() - 60000);
        const maxWaitMs = Math.min(jitterMaxSec * 1000, remainMs);
        const waitMs = maxWaitMs > 0 ? Math.floor(Math.random() * maxWaitMs) : 0;
        if (waitMs > 0) await sleep(waitMs);
      }
      try {
        const r = await checkinAccount(acc, { deadlineMs, useCache: manual });
        r.message = redactText(r.message, secrets);
        results.push(r);
      } catch (e) {
        const err = e instanceof CheckinError ? e : new CheckinError(String((e && e.message) || e), { category: "network" });
        const safeMsg = redactText(err.message, secrets);
        results.push({
          ok: false,
          category: err.category || "network",
          code: err.code || "",
          name: acc.name,
          shortText: err.shortText || failShortFromError(err),
          openUrl: err.openUrl || (err.category === "auth" ? LOGIN_URL : ""),
          message: `${acc.name}: ${safeMsg}`,
        });
      }
    }

    const plan = buildNotificationPlan(results, { manual, notifySuccess });
    env.reportPulse(PULSE_ID, plan.pulseStatus, plan.brief);
    saveLastReport(plan.pulseStatus, plan.reportSubtitle, results, startedMs, manual);
    console.log(`[ChatFlowsAICheckin] ${plan.reportSubtitle}\n${results.map((r) => r.message).join("\n")}`);
    if (plan.send) {
      env.notify(plan.notifyTitle, plan.notifySubtitle, plan.body, plan.attach);
    }
    if (env.isNode && plan.pulseStatus !== "ok") process.exitCode = 1;
    env.done();
  }

  globalThis.__CHATFLOWSAI_TEST__ = {
    CheckinError,
    maskEmail,
    redactText,
    parseAccounts,
    parseIsoMs,
    formatBjMdHm,
    formatAmount,
    formatBalance,
    isManualTrigger,
    getCachedToken,
    putCachedToken,
    clearCachedToken,
    loginAccount,
    fetchStatus,
    runFlowWithToken,
    checkinAccount,
    buildNotificationPlan,
    loadTokenCache,
    runMain: main,
  };

  if (!globalThis.__CHATFLOWSAI_TEST_MODE__) {
    main().catch((e) => {
      const msg = String((e && e.message) || e).slice(0, 160);
      try { env.reportPulse(PULSE_ID, "fail", "未捕获异常"); } catch (err) {}
      try { saveLastReport("fail", "脚本异常", [{ ok: false, message: msg }], Date.now(), false); } catch (err) {}
      try { env.notify("ChatFlowsAI 签到异常 🔴", "脚本执行未完成", redactText(msg)); } catch (err) {}
      try { env.done(); } catch (err) {}
      if (env.isNode) process.exitCode = 1;
    });
  }
})();
