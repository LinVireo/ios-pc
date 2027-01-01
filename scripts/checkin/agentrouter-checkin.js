/*
 * AgentRouter 每日签到（2027-01-01 从零重写，依据 Loon Script v2 / Script API 官方文档与真机实测）
 *
 * 站点机制（私有 one-api fork，版本 init-20261216-54e56f1d）：
 *   - 登录即签到：POST /api/user/login?turnstile=（turnstile_check=false，与前端一致）成功后服务端发放当日额度。
 *   - 每日重置边界为北京时间 00:00（实测同一账号 20:49 与次日 00:00 相隔 3h10m 均发放 $25）。
 *   - login 响应中的 checked_in 布尔恒为 true（当日二次登录、甚至未发奖请求均返回 true），不能作为到账依据。
 *   - 唯一可靠凭证：GET /api/log/self?type=4（注意无尾斜杠，带 / 会 301）中 created_at >= 北京时间今日 00:00 的签到日志
 *     （content 形如「每日签到成功，增加额度 ＄25.000000 额度」，注意全角＄；amount 在文本内，item.quota 恒为 0）。
 *   - /api/user/self 提供真实余额 quota / used_quota / group（login 响应的 quota 被脱敏恒为 0）。
 *   - 普通用户 GET /api/user/checkin 返回 HTTP 200 但 body.success=false「权限不足」，不可调用。
 *   - OAuth 渠道账号的登录用户名即站方账号名（如 github_xxxxx / linuxdo_xxxxx），
 *     脚本据此自动给默认标签起名 GitHub / Linux.do；也可在 JSON 中用 name 覆盖。
 *
 * 推送策略（横幅简报与 KV 详细报告分离）：
 *   - 定时任务全部成功且均在 default 分组：notify=false 时静默；notify=true 时推每日简报。
 *   - 部分失败/全部失败/凭证失效、任意号进入 probation（倍率翻倍）、手动「立即签到」：一律必推。
 *   - 手动模式区分「本次新领」与「今日已签」；密码被拒点击跳转登录页，probation（含与其他失败并存）点击跳转控制台，
 *     WAF/普通网络失败不跳登录页、不附密码提示。
 *
 * 会话与网络红线（真机踩坑实锤）：
 *   - Loon 的 Set-Cookie 常以「单元素数组 + 逗号拼接多个 Cookie」返回（acw_tc=...;..., session=...;...）。
 *     必须正确拆分逗号边界（排除 Expires/Max-Age 等属性），否则丢掉 session 导致后续请求 401。
 *   - 全部请求显式 "auto-cookie": false，脚本内按账号独立维护 Cookie Jar，杜绝多账号串号。
 *   - 携带与前端 axios 一致的请求头：New-Api-User（登录后请求）、Cache-Control: no-store。
 *   - 业务失败可能返回 HTTP 200 且 body.success=false，必须同时校验 HTTP 状态码与 body.success。
 *   - 阿里云 WAF 可对非浏览器客户端指纹或异常网络出口返回 200 HTML 挑战页（aliyun_waf_aa；代理 IP 是否为单独拦截因子未做受控对照）；不绕过挑战，自动切换备用/主域名，
 *     并建议备用域 ps.air-outer.com 走 DIRECT（已内置于 Loon 插件 [Rule]）。
 *
 * 配置：
 *   Loon 插件 [Argument]：accounts / jitter_max / notify（cron 与 enable 由 [Script] 绑定消费）
 *   QX：BoxJs / $prefs 持久化键 agentrouter_accounts、agentrouter_jitter_max、agentrouter_notify
 *   Node：--config <path>（默认 local/agentrouter_accounts.json）或环境变量 AGENTROUTER_ACCOUNTS
 *         --check-config 仅校验配置不联网；--no-notify 关闭成功通知；--origin <https url> 指定域名
 * 凭据格式：精确登录用户名:密码（分号或换行分隔；密码保留首个冒号后的全部字符）；
 *           或 JSON 数组 [{"user":"...","password":"...","name":"可选昵称"}]。
 * 站方红线（公告 id 9/13）：禁止批量注册、刷量套利；本脚本限自有账号（硬上限 10 个），绝不绕过风控。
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

  const env = createEnv("AgentRouterCheckin");
  const BACKUP = "https://ps.air-outer.com";
  const PRIMARY = "https://agentrouter.org";
  const DEFAULT_ORIGINS = [BACKUP, PRIMARY];
  const MAX_ACCOUNTS = 10;
  const DEFAULT_QPU = 500000;
  const KV_STATE = "agentrouter_state_v1";
  const KV_REPORT = "agentrouter_last_report";
  const KV_ACCOUNTS = "agentrouter_accounts";
  const PULSE_ID = "agentrouter-checkin";
  const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
  const ALLOWED_HOSTS = ["agentrouter.org", "ps.air-outer.com", "air-outer.com"];
  const COOKIE_ATTRS = /^(expires|max-age|path|domain|samesite|secure|httponly|priority|partitioned)$/i;
  const RE_CHECKIN_LOG = /每日签到成功|签到成功|Daily check-in/i;
  const LOGIN_PAGE_URL = BACKUP + "/login";
  const CONSOLE_URL = BACKUP + "/console";

  class CheckinError extends Error {
    constructor(message, opts) {
      super(message);
      this.name = "CheckinError";
      const o = opts || {};
      this.category = o.category || "runtime";
      this.code = o.code || "";
      this.transient = o.transient === true;
    }
  }

  /* ---------------- 纯函数：字符串脱敏 / 参数 / Cookie / 时间 ---------------- */

  function maskAccountLabel(raw) {
    const s = String(raw || "").trim();
    if (!s) return "未知账号";
    const at = s.indexOf("@");
    if (at > 0) {
      const head = s.slice(0, Math.min(2, at));
      const domain = s.slice(at + 1);
      return `${head}***@${domain}`;
    }
    if (s.length <= 3) return s[0] + "**";
    return `${s.slice(0, 2)}***${s.slice(-1)}`;
  }

  // 渠道标签：OAuth 渠道账号的登录名为 github_xxxxx / linuxdo_xxxxx，直接映射为 GitHub / Linux.do 更好认
  function defaultAccountName(user) {
    const s = String(user || "").trim().toLowerCase();
    if (/^github(_|$)/.test(s)) return "GitHub";
    if (/^linux[_-]?do(_|$)/.test(s)) return "Linux.do";
    return maskAccountLabel(user);
  }

  function resolveAccountLabel(account, serverUsername) {
    if (account && account.hasCustomName) return account.name;
    const fromUser = defaultAccountName(account && account.user);
    if (fromUser === "GitHub" || fromUser === "Linux.do") return fromUser;
    const fromServer = defaultAccountName(serverUsername);
    if (fromServer === "GitHub" || fromServer === "Linux.do") return fromServer;
    return account ? account.name : "未知账号";
  }

  function redactText(text, secrets) {
    let out = String(text == null ? "" : text);
    for (const sec of secrets || []) {
      const v = String(sec || "");
      if (v.length >= 3) out = out.split(v).join("***");
    }
    out = out.replace(/(session|acw_tc|access_token|token|cookie)\s*[=:]\s*[^;\s,]+/gi, "$1=***");
    out = out.replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, (m) => maskAccountLabel(m));
    out = out.replace(/\b[A-Za-z0-9_-]{32,}\b/g, "***");
    return out;
  }

  function hashKey(value) {
    let h = 2166136261;
    const s = String(value || "").trim();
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
    const s = typeof value === "number" ? String(value) : String(value).trim();
    if (!/^(0|[1-9]\d*)(\.\d+)?$/.test(s)) return def;
    const n = Number(s);
    if (!Number.isFinite(n)) return def;
    return Math.min(max == null ? n : max, n);
  }

  function optValue(key, def) {
    const rawArg = typeof $argument !== "undefined" ? $argument : null;
    if (rawArg && typeof rawArg === "object" && !Array.isArray(rawArg)) {
      if (Object.prototype.hasOwnProperty.call(rawArg, key) && rawArg[key] !== null && rawArg[key] !== "") {
        return rawArg[key];
      }
    }
    if (typeof rawArg === "string" && (rawArg.indexOf("=") > 0 || rawArg.trim()[0] === "{")) {
      const parsed = env.arg(key, undefined);
      if (parsed !== undefined && parsed !== null && parsed !== "") return parsed;
    }
    const stored = env.get("agentrouter_" + key);
    if (stored !== undefined && stored !== null && stored !== "") return stored;
    return def;
  }

  function parseAccounts(raw) {
    if (raw == null || (typeof raw === "string" && !raw.trim())) {
      throw new CheckinError("未配置账号：请在 Loon 插件参数 accounts 填写「登录用户名:密码」（多号分号分隔），QX 写入键 agentrouter_accounts。", {
        category: "config",
        code: "MISSING_ACCOUNTS",
      });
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
        const lines = text.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean);
        value = lines.map((line, i) => {
          const idx = line.indexOf(":");
          if (idx <= 0 || idx === line.length - 1) {
            throw new CheckinError(`第 ${i + 1} 条账号缺少「用户名:密码」冒号分隔（或密码为空）`, { category: "config" });
          }
          const user = line.slice(0, idx).trim();
          const password = line.slice(idx + 1).trim();
          if (!user || !password.trim()) {
            throw new CheckinError(`第 ${i + 1} 条账号用户名或密码为空`, { category: "config" });
          }
          return { user, password };
        });
      }
    }
    if (value && !Array.isArray(value) && typeof value === "object" && Array.isArray(value.accounts)) {
      value = value.accounts;
    }
    if (!Array.isArray(value)) {
      throw new CheckinError("accounts 格式不支持（应为「用户名:密码」分号串或 JSON 数组）", { category: "config" });
    }
    if (value.length > MAX_ACCOUNTS) {
      throw new CheckinError(`账号数 ${value.length} 超过上限 ${MAX_ACCOUNTS}（站方反刷量红线），已拒绝执行`, { category: "config" });
    }
    const seen = new Set();
    const seenNames = new Set();
    return value.map((item, i) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new CheckinError(`第 ${i + 1} 个账号不是对象`, { category: "config" });
      }
      const user = String(item.user || item.username || item.email || "").trim();
      const password = item.password == null ? "" : String(item.password);
      if (!user || !password) {
        throw new CheckinError(`第 ${i + 1} 个账号缺少 user/username 或 password`, { category: "config" });
      }
      if (seen.has(user)) {
        throw new CheckinError(`账号重复：${maskAccountLabel(user)}`, { category: "config" });
      }
      seen.add(user);
      let name = String(item.name || "").trim().slice(0, 20) || defaultAccountName(user);
      if (seenNames.has(name)) name = maskAccountLabel(user);
      seenNames.add(name);
      // 本站不提供每号独立节点：忽略输入中的 node 字段，统一走默认路由与插件内置 DIRECT 规则
      return { user, password, name, hasCustomName: Boolean(String(item.name || "").trim()) };
    });
  }

  function validateOrigin(raw) {
    // 不依赖运行环境的 URL 全局（Loon JSC 不保证内置 URL），仅接受精确 https 域名/端口白名单
    const s = String(raw || "").trim();
    if (!s) return "";
    const m = /^https:\/\/([^/?#@\s]+)(?:\/.*)?$/i.exec(s);
    if (!m) return "";
    const authority = m[1].toLowerCase();
    let host = authority;
    let port = "";
    if (authority.startsWith("[")) return "";
    const colon = authority.lastIndexOf(":");
    if (colon >= 0) {
      host = authority.slice(0, colon);
      port = authority.slice(colon + 1);
      if (!/^\d{1,5}$/.test(port)) return "";
    }
    const allowed = ALLOWED_HOSTS.some((h) => host === h || host.endsWith("." + h));
    if (!allowed) return "";
    return "https://" + host + (port && port !== "443" ? ":" + port : "");
  }

  function mergeCookies(jar, incoming) {
    for (const k of Object.keys(incoming || {})) {
      const v = String(incoming[k] || "");
      if (!v) continue;
      const val = v.slice(v.indexOf("=") + 1);
      // 后续响应可能下发空 session= 触发登出；仅非空值才覆盖已有 Cookie
      if (val !== "") jar[k] = v;
    }
    return jar;
  }

  function buildOriginCandidates(originOverride) {
    const custom = validateOrigin(originOverride);
    if (custom) return [custom, ...DEFAULT_ORIGINS.filter((o) => o !== custom)];
    return DEFAULT_ORIGINS.slice();
  }

  function getHeader(headers, name) {
    const target = String(name).toLowerCase();
    for (const k of Object.keys(headers || {})) {
      if (k.toLowerCase() === target) return headers[k];
    }
    return undefined;
  }

  function extractSetCookies(headers) {
    const rawHeader = getHeader(headers, "set-cookie");
    const list = [];
    if (rawHeader != null) {
      if (Array.isArray(rawHeader)) list.push(...rawHeader.map((x) => String(x)));
      else list.push(String(rawHeader));
    }
    const pairs = Object.create(null);
    for (const raw of list) {
      const segments = raw.split(/,(?=\s*(?!expires=|max-age=|path=|domain=|samesite=|secure=|httponly=|priority=|partitioned=)[A-Za-z][A-Za-z0-9_!#$%&'*+\-.^`|~]*=)/gi);
      for (const seg of segments) {
        const semi = seg.indexOf(";");
        const pair = (semi >= 0 ? seg.slice(0, semi) : seg).trim();
        const eq = pair.indexOf("=");
        if (eq <= 0) continue;
        const name = pair.slice(0, eq).trim();
        if (COOKIE_ATTRS.test(name)) continue;
        pairs[name] = pair;
      }
    }
    return pairs;
  }

  function cookieHeaderFrom(jar) {
    const keys = Object.keys(jar || {}).filter((k) => {
      const v = String(jar[k] || "");
      return v && v.slice(v.indexOf("=") + 1) !== "";
    });
    // session 放最前，与单 Cookie 请求形态一致
    keys.sort((a, b) => (a === "session" ? -1 : b === "session" ? 1 : 0));
    return keys.map((k) => jar[k]).join("; ");
  }

  function bjDateKeyFromSec(tsSec) {
    const d = new Date(Number(tsSec) * 1000 + 8 * 3600 * 1000);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  }

  function bjDayStartSec(dateKey) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateKey || ""));
    if (!m) throw new Error("invalid Beijing date key");
    return Math.floor(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0) / 1000) - 8 * 3600;
  }

  function formatBjTime(tsSec) {
    const d = new Date(Number(tsSec) * 1000 + 8 * 3600 * 1000);
    return `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}:${String(d.getUTCSeconds()).padStart(2, "0")}`;
  }

  function formatBjHm(tsSec) {
    const s = formatBjTime(tsSec);
    return s.slice(0, 5);
  }

  function sumUsdAmounts(items) {
    let sum = 0;
    let has = false;
    for (const r of items || []) {
      if (r && typeof r.amountUsd === "number" && Number.isFinite(r.amountUsd)) {
        sum += r.amountUsd;
        has = true;
      }
    }
    return has ? sum.toFixed(2) : null;
  }

  function sumBalanceUsd(results, qpu) {
    let sum = 0;
    let count = 0;
    for (const r of results || []) {
      if (r && r.ok && typeof r.quota === "number" && Number.isFinite(r.quota)) {
        const unit = Number(r.qpu) > 0 ? Number(r.qpu) : qpu;
        sum += r.quota / unit;
        count += 1;
      }
    }
    return count > 0 ? sum.toFixed(2) : null;
  }

  // 横幅只写「可行动短句」，完整链路仍保留在 message（日志与 KV 报告）里
  function classifyFailureReason(r) {
    const msg = String((r && r.message) || "");
    const code = (r && r.code) || "";
    // hint 仅在「该 reason 自身的 openUrl 被采用」时使用；若外层覆盖跳转目标（如 probation），必须使用外层专属文案
    if (code === "WAF_CHALLENGE" || /WAF|挑战页|安全验证/.test(msg)) {
      return { kind: "waf", text: "触发站点安全验证，未确认到账", openUrl: "", hint: "切换已验证可访问的出口（确认备用域 DIRECT 分流生效）后，在 App 点「AgentRouter 立即签到」重试" };
    }
    if ((r && r.category === "auth") || /账号或密码被拒绝|登录返回 HTTP 403|凭证/.test(msg)) {
      return { kind: "auth", text: "账号或密码被拒绝", openUrl: LOGIN_PAGE_URL, hint: "点通知去网页核对登录状态与密码，或检查更新插件 accounts" };
    }
    if (/时间预算/.test(msg)) return { kind: "budget", text: "超出时间预算未执行", openUrl: "", hint: "稍后手动补签（在 App 点「AgentRouter 立即签到」）" };
    if (code === "CHECKIN_UNCONFIRMED" || /无签到到账日志/.test(msg)) {
      return { kind: "unconfirmed", text: "登录成功但今日未确认到账", openUrl: CONSOLE_URL, hint: "点通知去控制台核对签到记录与额度，确认未到账后手动补签" };
    }
    if (code === "FORBIDDEN_403" || /访问权限不足/.test(msg)) {
      return { kind: "forbidden", text: "日志接口权限不足", openUrl: LOGIN_PAGE_URL, hint: "点通知去网页登录查看权限状态" };
    }
    return { kind: "network", text: "网络异常，未确认今日到账", openUrl: "", hint: "稍后手动重试（在 App 点「AgentRouter 立即签到」）" };
  }

  function buildNotificationPlan(results, opts) {
    const o = opts || {};
    const manual = Boolean(o.manual);
    const qpu = Number(o.qpu) > 0 ? Number(o.qpu) : DEFAULT_QPU;
    const okList = results.filter((r) => r.ok);
    const failList = results.filter((r) => !r.ok);
    const probationList = okList.filter((r) => r.warn);
    const okCount = okList.length;
    const total = results.length;
    const allOk = failList.length === 0;
    const allAuthFail = failList.length > 0 && okCount === 0 && failList.every((r) => r.category === "auth");

    // 1. 掉入 probation（签到成功但模型倍率翻倍）：必推告警，副标题绝不写「全部成功」
    if (probationList.length > 0 && allOk) {
      const names = probationList.map((r) => r.name).join("、");
      const lines = [
        `⚠️ ${names}：已进入 probation 分组，模型倍率翻倍扣费`,
        "原因：近期可能用了非白名单客户端或非编程调用",
        "建议：改用 codex / claude-code / pi 等白名单客户端",
      ];
      const normal = okList.filter((r) => !r.warn);
      if (normal.length > 0) lines.push(`✅ ${normal.map((r) => r.name).join("、")}：状态正常`);
      const brief = `分组告警：${names} 进入 probation`;
      return {
        send: true,
        pulseStatus: "warn",
        brief,
        reportSubtitle: `全部成功 ${okCount}/${total}（含分组告警）`,
        notifyTitle: "AgentRouter 分组告警 🟠 probation",
        notifySubtitle: `${names} 模型倍率翻倍（签到 $25 已正常到账）`,
        body: lines.join("\n"),
        attach: { openUrl: CONSOLE_URL },
      };
    }

    // 2. 有失败：必推
    if (failList.length > 0) {
      const failReasons = failList.map((r) => classifyFailureReason(r));
      const lines = [];
      let failIdx = 0;
      for (const r of results) {
        if (r.ok) lines.push(`✅ ${r.name}：${r.briefShort || "签到已确认"}`);
        else lines.push(`❌ ${r.name}：${failReasons[failIdx++].text}`);
      }
      const failNames = failList.map((r) => r.name).join("、");
      const probNames = probationList.map((r) => r.name).join("、");
      const title = allAuthFail
        ? `AgentRouter 签到 🔴 凭证失效 0/${total}`
        : okCount === 0
          ? `AgentRouter 签到 🔴 全部失败 0/${total}`
          : `AgentRouter 签到 ⚠️ 成功 ${okCount}/${total}`;

      let openUrl = "";
      let subtitle;
      const actionLines = [];
      if (probationList.length > 0) {
        // probation 告警优先：无论其他账号为何失败，点击一律去控制台，且文案与链接保持一致
        openUrl = CONSOLE_URL;
        subtitle = `${probNames.slice(0, 30)} probation 告警，点通知去控制台（另 ${failNames.slice(0, 20)} 未签）`;
        actionLines.push("处理：点通知去控制台查看分组与倍率");
        if (failReasons.some((fr) => fr.kind === "auth")) {
          actionLines.push("· 密码被拒账号：核对精确用户名与密码后更新插件 accounts");
        }
        if (failReasons.some((fr) => fr.kind === "waf")) {
          actionLines.push("· 安全验证拦截账号：切换已验证可访问出口后点「AgentRouter 立即签到」重试");
        }
        if (failReasons.some((fr) => fr.kind !== "auth" && fr.kind !== "waf")) {
          actionLines.push("· 其余未确认账号：稍后点「AgentRouter 立即签到」补签");
        }
        lines.push(`⚠️ ${probNames}：处于 probation 分组，模型倍率翻倍`);
      } else {
        // 无 probation：openUrl 与提示语统一取自同一个主失败原因，避免串配
        const firstLinked = failReasons.findIndex((fr) => Boolean(fr.openUrl));
        const primaryReason = failReasons[firstLinked >= 0 ? firstLinked : 0];
        openUrl = primaryReason.openUrl || "";
        subtitle = allAuthFail
          ? "全部账号登录被拒，今日尚未签到"
          : openUrl
            ? `${failNames.slice(0, 32)} ${primaryReason.text}，点通知去处理`
            : `${failNames.slice(0, 40)} 未确认到账，建议稍后手动补签`;
        actionLines.push(`处理：${primaryReason.hint}`);
      }
      lines.push(...actionLines);
      const pulseStatus = allAuthFail ? "expired" : okCount > 0 ? "warn" : "fail";
      const reportSubtitle = okCount === 0 ? `全部失败 0/${total}` : `部分失败（成功 ${okCount}/${total}）`;
      return {
        send: true,
        pulseStatus,
        brief: reportSubtitle,
        reportSubtitle,
        notifyTitle: title,
        notifySubtitle: subtitle,
        body: lines.join("\n"),
        attach: openUrl ? { openUrl } : undefined,
      };
    }

    // 3. 全部成功（无 probation）
    const allFresh = okList.every((r) => r.kind === "fresh");
    const anyFresh = okList.some((r) => r.kind === "fresh");
    const totalAmount = sumUsdAmounts(okList);
    const totalBal = sumBalanceUsd(okList, qpu);
    const freshAmt = okList.filter((r) => r.kind === "fresh").reduce((s, r) => s + (Number(r.amountUsd) || 0), 0).toFixed(2);
    let notifyTitle;
    let notifySubtitle;
    let briefLines;
    if (manual) {
      notifyTitle = allFresh
        ? `AgentRouter 立即签到 ✅ 新领 ${okCount}/${total}`
        : anyFresh
          ? `AgentRouter 立即签到 ✅ 部分新领 ${okCount}/${total}`
          : "AgentRouter 立即签到 ✅ 今日均已签";
      notifySubtitle = allFresh
        ? `本次到账 $${totalAmount || "?"} · 合计余额 $${totalBal || "?"}`
        : anyFresh
          ? `本次新领 $${freshAmt} · 合计余额 $${totalBal || "?"}`
          : `${total} 个号今日 $25.00 均已到账，无需重签`;
      briefLines = okList.map((r) => {
        const bal = typeof r.quota === "number" ? ` · 余额 $${(r.quota / (Number(r.qpu) > 0 ? Number(r.qpu) : qpu)).toFixed(2)}` : "";
        return r.kind === "fresh"
          ? `✅ ${r.name}：+$${Number(r.amountUsd || 0).toFixed(2)} 已到账（${formatBjHm(r.ts)}）${bal}`
          : `✔️ ${r.name}：${formatBjHm(r.ts)} 已到账 $${Number(r.amountUsd || 0).toFixed(2)}${bal}`;
      });
    } else {
      notifyTitle = `AgentRouter 签到 ✅ ${okCount}/${total}`;
      notifySubtitle = totalAmount != null
        ? `今日已领 $${totalAmount} · 合计余额 $${totalBal || "?"}`
        : `全部成功 ${okCount}/${total}`;
      briefLines = okList.map((r) => {
        const amt = typeof r.amountUsd === "number" ? `$${Number(r.amountUsd).toFixed(2)}` : "";
        const bal = typeof r.quota === "number" ? ` · 余额 $${(r.quota / (Number(r.qpu) > 0 ? Number(r.qpu) : qpu)).toFixed(2)}` : "";
        return `✅ ${r.name}：已签（${formatBjHm(r.ts)} 到账 ${amt}）${bal}`;
      });
    }
    return {
      send: manual || Boolean(o.notifySuccess),
      pulseStatus: "ok",
      brief: `签到 ${okCount}/${total} 成功`,
      reportSubtitle: `全部成功 ${okCount}/${total}`,
      notifyTitle,
      notifySubtitle,
      body: briefLines.join("\n"),
      attach: undefined,
    };
  }

  function isCheckinLog(item) {
    return Boolean(item && Number(item.type) === 4 && typeof item.content === "string" && RE_CHECKIN_LOG.test(item.content));
  }

  function parseCheckinAmountUsd(item) {
    const content = item && typeof item.content === "string" ? item.content : "";
    const m = /[＄$]\s*([0-9]+(?:\.[0-9]+)?)/.exec(content);
    if (!m) return null;
    const n = Number(m[1]);
    return Number.isFinite(n) ? n : null;
  }

  function formatUsdFromQuota(quota, qpu) {
    const n = Number(quota);
    const unit = Number(qpu) > 0 ? Number(qpu) : DEFAULT_QPU;
    if (!Number.isFinite(n)) return "?";
    return "$" + (n / unit).toFixed(2);
  }

  function formatMoney(v) {
    return v == null || !Number.isFinite(Number(v)) ? "金额见日志" : "$" + Number(v).toFixed(2);
  }

  /* ---------------- 网络层：显式 Cookie Jar + JS 兜底超时 + 错误分类 ---------------- */

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isWafHtml(status, headers, rawBody) {
    const ct = String(getHeader(headers, "content-type") || "").toLowerCase();
    const body = String(rawBody || "").slice(0, 2000);
    // 阿里云 WAF 挑战页有明确 meta（aliyun_waf_aa 等）。严禁把所有 text/html 一律判为 WAF：
    // 301/302 跳转页 Content-Type 也是 text/html（<a href=...>），误判会放弃健康直连域名去切代理主域。
    if (/aliyun_waf|aliyunwaf|aliyun-waf|<meta\s+name=["']aliyun/i.test(body)) return true;
    if (status === 200 && ct.indexOf("text/html") >= 0 && /<html[\s>]|<!doctype html|<head[\s>]|<script[\s>]/i.test(body)) {
      return true;
    }
    return false;
  }

  function reqPathLabel(url) {
    const m = /^https?:\/\/[^/]+(\/[^?]*)/i.exec(String(url || ""));
    return m ? m[1] : String(url || "").slice(0, 30);
  }

  function isTransientStatus(status) {
    // 403 单独处理：可能是密码/风控业务拒绝，也可能是瞬时 WAF，不能在 login 阶段盲目跨域重试放大风控
    return status === 0 || status === 408 || status === 409 || status === 429 || status >= 500;
  }

  function isAuthFailureMessage(msg) {
    return /未登录|未提供 access token|登录已过期|无权进行此操作/.test(String(msg || ""));
  }

  function isBadCredentialMessage(msg) {
    return /用户名或密码|密码错误|用户不存在|incorrect|invalid.*(username|password)|banned|已被封禁|disabled/i.test(String(msg || ""));
  }

  async function requestJson(url, opts) {
    const o = opts || {};
    const timeoutMs = Number(o.timeout) > 0 ? Number(o.timeout) : 12000;
    const reqOpts = {
      url,
      method: String(o.method || "GET").toUpperCase(),
      headers: Object.assign({ "User-Agent": UA, Accept: "application/json, text/plain, */*", "Cache-Control": "no-store" }, o.headers || {}),
      timeout: timeoutMs,
      "auto-cookie": false,
      "auto-redirect": false,
      opts: { "auto-cookie": false, redirection: false },
    };
    if (o.body !== undefined && reqOpts.method !== "GET" && reqOpts.method !== "HEAD") {
      reqOpts.body = typeof o.body === "string" ? o.body : JSON.stringify(o.body);
      if (!getHeader(reqOpts.headers, "content-type")) reqOpts.headers["Content-Type"] = "application/json";
    }
    let timer = null;
    const guard = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new CheckinError("请求回调超时（平台未返回 callback）", {
        category: "network",
        code: "GUARD_TIMEOUT",
        transient: true,
      })), timeoutMs + 2000);
    });
    let resp;
    try {
      resp = await Promise.race([env.http(reqOpts), guard]);
    } catch (e) {
      if (e instanceof CheckinError) throw e;
      throw new CheckinError(`网络请求失败 ${reqPathLabel(url)}（${timeoutMs}ms 超时或连接异常）`, { category: "network", code: "NETWORK_ERROR", transient: true });
    } finally {
      if (timer !== null && typeof clearTimeout === "function") {
        try { clearTimeout(timer); } catch (e) {}
      }
    }

    const status = Number(resp && resp.status) || 0;
    const headers = (resp && resp.headers) || {};
    const rawBody = resp && typeof resp.body === "string" ? resp.body : "";

    if (isWafHtml(status, headers, rawBody)) {
      throw new CheckinError(`WAF 挑战页拦截（${reqPathLabel(url)} HTTP ${status}）`, { category: "network", code: "WAF_CHALLENGE", transient: true });
    }
    if (status >= 300 && status < 400) {
      throw new CheckinError(`${reqPathLabel(url)} 返回重定向（HTTP ${status}）`, { category: "network", code: "HTTP_" + status, transient: false });
    }
    if (isTransientStatus(status)) {
      throw new CheckinError(`${reqPathLabel(url)} 服务暂不可用（HTTP ${status}）`, { category: "network", code: "HTTP_" + status, transient: true });
    }

    let body = null;
    try { body = JSON.parse(rawBody); } catch (e) { body = null; }
    if (!body || typeof body !== "object") {
      throw new CheckinError(`${reqPathLabel(url)} 非 JSON 响应（HTTP ${status}）`, { category: "network", code: "NON_JSON", transient: true });
    }
    return { status, headers, body };
  }

  function parseServerNowMs(headers) {
    const d = getHeader(headers, "date");
    if (d) {
      const t = Date.parse(Array.isArray(d) ? d[0] : d);
      if (Number.isFinite(t)) return t;
    }
    return null;
  }

  function classifyAuthError(status, body, url) {
    const msg = String((body && body.message) || "");
    const isSelfAuth = status === 401 || isAuthFailureMessage(msg);
    if (isSelfAuth) {
      return new CheckinError("登录态未生效或会话被拒绝（HTTP " + status + "）", { category: "auth", code: "AUTH_REJECTED", transient: true });
    }
    if (status === 403 || /权限不足/.test(msg)) {
      return new CheckinError(`${url && url.indexOf("/api/log/") >= 0 ? "日志" : "接口"}访问权限不足（HTTP ${status}）`, { category: "business", code: "FORBIDDEN_403", transient: false });
    }
    return null;
  }

  /* ---------------- API 调用 ---------------- */

  async function loginOnce(origin, account) {
    const resp = await requestJson(origin + "/api/user/login?turnstile=", {
      method: "POST",
      timeout: 12000,
      headers: {
        "Content-Type": "application/json",
        Origin: origin,
        Referer: origin + "/login",
      },
      body: { username: account.user, password: account.password },
    });
    const b = resp.body;
    const wafJson = /waf|安全验证|滑块|challenge/i.test(String(b.message || ""));
    if (wafJson) {
      throw new CheckinError(`WAF 风控拦截（HTTP ${resp.status}）`, { category: "network", code: "WAF_CHALLENGE", transient: true });
    }
    if (resp.status === 401 || (b.success !== true && isBadCredentialMessage(b.message))) {
      throw new CheckinError("账号或密码被拒绝（" + (b.message || "HTTP " + resp.status) + "），请核对精确登录用户名与密码", {
        category: "auth",
        code: "BAD_CREDENTIALS",
        transient: false,
      });
    }
    if (resp.status === 403) {
      throw new CheckinError(`登录返回 HTTP 403（${String(b.message || "禁止访问").slice(0, 40)}）`, {
        category: "business",
        code: "LOGIN_FORBIDDEN",
        transient: false,
      });
    }
    if (resp.status !== 200 || b.success !== true || !b.data || typeof b.data !== "object" || !b.data.id) {
      if (b.success !== true && /turnstile|验证|稍后|频繁|rate/i.test(String(b.message || ""))) {
        throw new CheckinError(`登录被风控拦截（${b.message}）`, { category: "business", code: "LOGIN_BLOCKED", transient: false });
      }
      throw new CheckinError(`登录失败（HTTP ${resp.status}${b.message ? "：" + String(b.message).slice(0, 40) : "，无有效 data"}）`, {
        category: isTransientStatus(resp.status) ? "network" : "business",
        code: "LOGIN_FAILED",
        transient: isTransientStatus(resp.status),
      });
    }
    const jar = extractSetCookies(resp.headers);
    if (!jar.session) {
      throw new CheckinError("登录成功响应缺少 session Cookie，无法建立会话", { category: "auth", code: "NO_SESSION_COOKIE", transient: false });
    }
    return {
      uid: b.data.id,
      username: String(b.data.username || ""),
      checkedInFlag: b.data.checked_in === true,
      jar,
      serverNowMs: parseServerNowMs(resp.headers),
    };
  }

  async function fetchSelf(origin, account, jar, uid, clock) {
    const headers = { Cookie: cookieHeaderFrom(jar), "New-Api-User": String(uid) };
    const resp = await requestJson(origin + "/api/user/self", { method: "GET", timeout: 12000, headers });
    mergeCookies(jar, extractSetCookies(resp.headers));
    const authErr = classifyAuthError(resp.status, resp.body, "/api/user/self");
    if (authErr) throw authErr;
    const b = resp.body;
    if (resp.status !== 200 || b.success !== true || !b.data || typeof b.data.quota !== "number" || !Number.isFinite(b.data.quota)) {
      // 会话级业务失败（如 session 已失效返回 200 success:false）也归为 auth 触发整号重登，但不改 pulse expired（login 密码本身仍有效）
      if (b.success === false && isAuthFailureMessage(b.message)) {
        throw new CheckinError(`会话失效（HTTP ${resp.status}：${String(b.message || "").slice(0, 24)}）`, {
          category: "auth",
          code: "SESSION_EXPIRED",
          transient: true,
        });
      }
      throw new CheckinError(`余额查询失败（HTTP ${resp.status}${b.message ? "：" + String(b.message).slice(0, 30) : "，quota 非数字"}）`, {
        category: "business",
        code: "SELF_INVALID",
        transient: resp.status >= 500,
      });
    }
    if (clock) clock.updateFromHeaders(resp.headers);
    return {
      quota: b.data.quota,
      usedQuota: Number.isFinite(b.data.used_quota) ? b.data.used_quota : null,
      group: String(b.data.group || "?"),
      serverNowMs: parseServerNowMs(resp.headers),
    };
  }

  async function fetchTodayCheckinLogs(origin, account, jar, uid, dayStartSec, clock) {
    const endSec = Math.max(dayStartSec + 1, clock.nowSec() + 120);
    // 无尾斜杠直接 200 JSON（约 200ms）；带 / 会返回 301（Content-Type 为 text/html 的 <a href> 跳转页）
    const url = `${origin}/api/log/self?p=1&page_size=20&type=4&token_name=&model_name=&start_timestamp=${dayStartSec}&end_timestamp=${endSec}&group=`;
    const headers = { Cookie: cookieHeaderFrom(jar), "New-Api-User": String(uid) };
    const resp = await requestJson(url, { method: "GET", timeout: 20000, headers });
    mergeCookies(jar, extractSetCookies(resp.headers));
    if (clock) clock.updateFromHeaders(resp.headers);
    const authErr = classifyAuthError(resp.status, resp.body, url);
    if (authErr) throw authErr;
    const b = resp.body;
    const d = b.data;
    const items = Array.isArray(d) ? d : (d && Array.isArray(d.items) ? d.items : null);
    if (resp.status !== 200 || b.success !== true || !items) {
      throw new CheckinError(`签到日志查询失败（HTTP ${resp.status}${b.message ? "：" + String(b.message).slice(0, 30) : "，结构异常"}）`, {
        category: "business",
        code: "LOG_QUERY_FAILED",
        transient: isTransientStatus(resp.status),
      });
    }
    return items
      .filter((it) => isCheckinLog(it) && Number(it.created_at) >= dayStartSec)
      .sort((a, b2) => Number(a.created_at) - Number(b2.created_at))
      .map((it) => ({ ts: Number(it.created_at), amountUsd: parseCheckinAmountUsd(it) }));
  }

  async function fetchQuotaPerUnit(origin, account) {
    try {
      const resp = await requestJson(origin + "/api/status", { method: "GET", timeout: 8000 });
      const q = resp.body && resp.body.data && Number(resp.body.data.quota_per_unit);
      return Number.isFinite(q) && q > 0 ? q : DEFAULT_QPU;
    } catch (e) {
      return DEFAULT_QPU;
    }
  }

  /* ---------------- 单账号签到主流程 ---------------- */

  function makeClock(serverNowMs, monoStartMs) {
    let serverBase = Number(serverNowMs) > 0 ? Number(serverNowMs) : null;
    let monoBase = Number(monoStartMs) || Date.now();
    const sync = (hdrMs) => {
      if (Number(hdrMs) > 0) {
        serverBase = Number(hdrMs);
        monoBase = Date.now();
      }
    };
    return {
      nowSec() {
        return serverBase != null ? Math.floor((serverBase + (Date.now() - monoBase)) / 1000) : Math.floor(Date.now() / 1000);
      },
      updateFromHeaders(headers) {
        const ms = parseServerNowMs(headers);
        if (ms) sync(ms);
      },
    };
  }

  async function runOnOrigin(origin, account, opts, state) {
    const o = opts || {};
    const settleMs = o.settleMs != null ? o.settleMs : 1500;
    const startedMs = Date.now();

    const login1 = await loginOnce(origin, account);
    const label = resolveAccountLabel(account, login1.username);
    const jar = Object.assign({}, login1.jar);
    let lastCheckedFlag = login1.checkedInFlag;
    const clock = makeClock(login1.serverNowMs, startedMs);
    const todayKey = bjDateKeyFromSec(clock.nowSec());
    const dayStartSec = bjDayStartSec(todayKey);
    let freshAnchorSec = Math.floor(startedMs / 1000) - 5;

    let logs = await fetchTodayCheckinLogs(origin, account, jar, login1.uid, dayStartSec, clock);
    let didSecondLogin = false;

    if (logs.length === 0) {
      if (settleMs > 0) await sleep(settleMs);
      logs = await fetchTodayCheckinLogs(origin, account, jar, login1.uid, dayStartSec, clock);
    }
    if (logs.length === 0 && !o.skipRelogin) {
      freshAnchorSec = clock.nowSec() - 5;
      const login2 = await loginOnce(origin, account);
      didSecondLogin = true;
      lastCheckedFlag = login2.checkedInFlag;
      mergeCookies(jar, login2.jar);
      if (settleMs > 0) await sleep(settleMs);
      logs = await fetchTodayCheckinLogs(origin, account, jar, login2.uid, dayStartSec, clock);
    }

    if (logs.length === 0) {
      throw new CheckinError(
        `已登录${didSecondLogin ? "并重登 1 次" : ""}，但北京时间 ${todayKey} 无签到到账日志（checked_in=${lastCheckedFlag}，不作数），判定未到账`,
        { category: "business", code: "CHECKIN_UNCONFIRMED", transient: false }
      );
    }

    let selfAfter = null;
    try {
      selfAfter = await fetchSelf(origin, account, jar, login1.uid, clock);
    } catch (e) {
      if (e && e.category === "auth" && !didSecondLogin) {
        try {
          const login3 = await loginOnce(origin, account);
          mergeCookies(jar, login3.jar);
          selfAfter = await fetchSelf(origin, account, jar, login3.uid, clock);
        } catch (e2) {
          selfAfter = null;
        }
      }
    }
    const qpu = await fetchQuotaPerUnit(origin, account);

    // 以本次实际触发登录的时刻（含重登基准）界定「本次新发奖」，避免本地与服务器毫秒差误判
    const freshCutoffSec = freshAnchorSec;
    const newLogs = logs.filter((l) => l.ts >= freshCutoffSec);
    const chosen = newLogs.length > 0 ? newLogs[newLogs.length - 1] : logs[logs.length - 1];
    const kind = newLogs.length > 0 ? "fresh" : "already";

    const accKey = hashKey(account.user);
    const prevState = state.accounts[accKey] || null;
    state.accounts[accKey] = {
      quota: selfAfter ? selfAfter.quota : (prevState ? prevState.quota ?? null : null),
      usedQuota: selfAfter ? selfAfter.usedQuota : (prevState ? prevState.usedQuota ?? null : null),
      lastRunTs: Date.now(),
      lastCheckinTs: chosen.ts,
      todayCount: logs.length,
    };

    const detail = [];
    if (kind === "fresh") {
      detail.push(`本次签到成功，${formatMoney(chosen.amountUsd)} 已到账（北京时间 ${formatBjTime(chosen.ts)}）`);
    } else {
      detail.push(`今日已签（${formatMoney(chosen.amountUsd)} 已于 ${formatBjTime(chosen.ts)} 到账）`);
    }
    if (selfAfter) {
      detail.push(`余额 ${formatUsdFromQuota(selfAfter.quota, qpu)}`);
      if (prevState && typeof prevState.quota === "number") {
        const deltaUsd = (selfAfter.quota - prevState.quota) / qpu;
        detail.push(`较上次余额净变化 ${deltaUsd >= 0 ? "+" : "-"}$${Math.abs(deltaUsd).toFixed(2)}`);
      }
      if (selfAfter.usedQuota != null) detail.push(`已用 ${formatUsdFromQuota(selfAfter.usedQuota, qpu)}`);
      if (selfAfter.group) detail.push(`分组 ${selfAfter.group}`);
    } else {
      detail.push("余额读取降级未取到（不影响到账日志核验）");
    }

    const probation = selfAfter && selfAfter.group === "probation";
    return {
      ok: true,
      kind,
      name: label,
      origin,
      ts: chosen.ts,
      message: `${label}: ${detail.join(" · ")}${probation ? " · ⚠️ 当前在 probation 分组（倍率翻倍，注意合规客户端）" : ""}`,
      briefShort: `已签（${formatBjHm(chosen.ts)} 到账 $${Number(chosen.amountUsd || 0).toFixed(2)}）${selfAfter ? ` · 余额 $${(selfAfter.quota / qpu).toFixed(2)}` : ""}`,
      warn: Boolean(probation),
      qpu,
      amountUsd: chosen.amountUsd,
      quota: selfAfter ? selfAfter.quota : (prevState ? prevState.quota ?? null : null),
    };
  }

  async function checkinAccount(account, origins, opts, state) {
    let lastErr = null;
    const chain = [];
    for (let i = 0; i < origins.length; i += 1) {
      const origin = origins[i];
      try {
        const res = await runOnOrigin(origin, account, opts, state);
        if (chain.length) res.failoverNote = chain.join(" → ");
        return res;
      } catch (e) {
        lastErr = e instanceof CheckinError ? e : new CheckinError(String(e && e.message || e), { category: "runtime" });
        const hostLabel = origin.replace(/^https?:\/\//, "").slice(0, 30);
        chain.push(`${hostLabel} 失败（${lastErr.code || lastErr.category}：${String(lastErr.message || "").slice(0, 60)}）`);
        if (!lastErr.transient || i === origins.length - 1) {
          if (chain.length > 1 && lastErr.message.indexOf("前序域名") < 0) {
            lastErr.message = `${lastErr.message}（前序域名尝试：${chain.slice(0, -1).join("；")}）`;
          }
          throw lastErr;
        }
      }
    }
    throw lastErr || new CheckinError("无可用域名", { category: "network", transient: true });
  }

  /* ---------------- 状态与运行入口 ---------------- */

  function loadState() {
    try {
      const raw = env.get(KV_STATE);
      if (!raw) return { version: 1, accounts: {} };
      const j = JSON.parse(raw);
      if (!j || typeof j !== "object" || !j.accounts || typeof j.accounts !== "object") return { version: 1, accounts: {} };
      return { version: 1, accounts: j.accounts };
    } catch (e) {
      return { version: 1, accounts: {} };
    }
  }

  function saveState(state) {
    try {
      const entries = Object.entries(state.accounts || {}).slice(0, MAX_ACCOUNTS);
      return env.set(KV_STATE, JSON.stringify({ version: 1, accounts: Object.fromEntries(entries) }));
    } catch (e) {
      return false;
    }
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

  function loadNodeConfig(args) {
    const out = { fileText: "", checkOnly: false, quiet: false, origin: "" };
    if (!env.isNode || typeof require !== "function") return out;
    const fs = require("node:fs");
    const path = require("node:path");
    const argv = args || (typeof process !== "undefined" ? process.argv.slice(2) : []);
    let configPath = "";
    for (let i = 0; i < argv.length; i += 1) {
      const a = argv[i];
      if (a === "--check-config") { out.checkOnly = true; continue; }
      if (a === "--no-notify") { out.quiet = true; continue; }
      if (a === "--config" || a === "--origin") {
        const v = argv[i + 1];
        if (!v || v.startsWith("--")) throw new CheckinError(`${a} 后必须提供参数值`, { category: "config" });
        if (a === "--config") configPath = v;
        else out.origin = v;
        i += 1;
        continue;
      }
      throw new CheckinError(`未知命令行参数：${a}`, { category: "config" });
    }
    if (out.origin && !validateOrigin(out.origin)) {
      throw new CheckinError(`--origin 非法（仅允许 https://agentrouter.org、ps.air-outer.com 或其子域）：${out.origin}`, { category: "config" });
    }
    if (configPath) {
      const p = path.resolve(configPath);
      if (!fs.existsSync(p)) throw new CheckinError(`账号配置文件不存在：${p}`, { category: "config" });
      out.fileText = fs.readFileSync(p, "utf8");
      return out;
    }
    const repoRoot = path.resolve(typeof __dirname === "string" ? __dirname : process.cwd(), "..", "..");
    const def = path.join(repoRoot, "local", "agentrouter_accounts.json");
    if (fs.existsSync(def)) out.fileText = fs.readFileSync(def, "utf8");
    return out;
  }

  async function main() {
    let nodeCfg;
    try {
      nodeCfg = loadNodeConfig();
    } catch (e) {
      const msg = redactText(e.message || e, []);
      env.reportPulse(PULSE_ID, "fail", "参数错误");
      saveLastReport("fail", msg, [msg]);
      env.notify("AgentRouter 参数错误", "未执行", msg);
      if (env.isNode) process.exitCode = 1;
      env.done();
      return;
    }

    let accounts = [];
    try {
      const rawAccounts = nodeCfg.fileText
        || (env.isNode ? env.get("AGENTROUTER_ACCOUNTS") : "")
        || optValue("accounts", "")
        || env.get(KV_ACCOUNTS)
        || "";
      accounts = parseAccounts(rawAccounts);
    } catch (e) {
      const msg = redactText(e.message || e, []);
      env.reportPulse(PULSE_ID, "fail", "配置错误");
      saveLastReport("fail", msg, [msg]);
      env.notify("AgentRouter 配置错误", "未执行", msg);
      console.log(`[AgentRouter] 配置错误: ${msg}`);
      if (env.isNode) process.exitCode = 1;
      env.done();
      return;
    }

    if (nodeCfg.checkOnly) {
      const msg = `配置有效：${accounts.length} 个账号（--check-config 未发起任何网络请求）`;
      console.log(`[AgentRouter] ${msg}`);
      env.done();
      return;
    }

    const manual = isManualTrigger();
    const jitterMaxSec = toNonNegNum(optValue("jitter_max", 30), 30, 120);
    const notifySuccess = nodeCfg.quiet ? false : (manual ? true : toBool(optValue("notify", false), false));
    const originRaw = nodeCfg.origin || optValue("origin", "");
    if (originRaw && !validateOrigin(originRaw)) {
      env.log("origin 参数非白名单 https 域名，已忽略（防凭据外泄）");
    }
    const origins = buildOriginCandidates(originRaw);
    const state = loadState();
    const secrets = [];
    accounts.forEach((a) => { secrets.push(a.password, a.user); });

    const startedMs = Date.now();
    const BUDGET_MS = 240000;
    const results = [];

    for (let i = 0; i < accounts.length; i += 1) {
      const acc = accounts[i];
      if (Date.now() - startedMs > BUDGET_MS) {
        results.push({ ok: false, category: "network", code: "BUDGET_EXCEEDED", name: acc.name, message: `${acc.name}: 超出本轮时间预算未执行` });
        continue;
      }
      if (!manual && jitterMaxSec > 0 && i > 0) {
        const maxMs = Math.min(jitterMaxSec * 1000, Math.max(0, 60000 - (Date.now() - startedMs)));
        const waitMs = Math.floor(Math.random() * maxMs);
        if (waitMs > 0) await sleep(waitMs);
      }
      try {
        results.push(await checkinAccount(acc, origins, {}, state));
      } catch (e) {
        const category = e && e.category ? e.category : "runtime";
        const safe = redactText(e && e.message ? e.message : String(e), secrets);
        results.push({
          ok: false,
          category,
          code: e && e.code ? e.code : "",
          name: acc.name,
          message: `${acc.name}: ${safe}`,
        });
      }
    }

    saveState(state);

    const plan = buildNotificationPlan(results, { manual, notifySuccess });
    const failResults = results.filter((r) => !r.ok);
    env.reportPulse(PULSE_ID, plan.pulseStatus, plan.brief.slice(0, 64));
    saveLastReport(plan.pulseStatus, plan.reportSubtitle, results.map((r) => r.message), startedMs);
    console.log(`[AgentRouter] ${plan.reportSubtitle}\n${results.map((r) => r.message).join("\n")}`);
    if (plan.send) {
      env.notify(plan.notifyTitle, plan.notifySubtitle, plan.body, plan.attach);
    }
    if (env.isNode && (failResults.length > 0 || plan.pulseStatus === "warn")) process.exitCode = 1;
    env.done();
  }

  function saveLastReport(status, subtitle, lines, startedMs) {
    try {
      env.set(KV_REPORT, JSON.stringify({
        status,
        subtitle: String(subtitle || "").slice(0, 120),
        lines: (lines || []).slice(0, MAX_ACCOUNTS).map((s) => String(s).slice(0, 400)),
        startedAt: Number(startedMs) || Date.now(),
        finishedAt: Date.now(),
      }));
    } catch (e) {}
  }

  globalThis.__AGENTROUTER_TEST__ = {
    CheckinError,
    maskAccountLabel,
    defaultAccountName,
    resolveAccountLabel,
    buildNotificationPlan,
    redactText,
    parseAccounts,
    validateOrigin,
    buildOriginCandidates,
    extractSetCookies,
    cookieHeaderFrom,
    bjDateKeyFromSec,
    bjDayStartSec,
    isCheckinLog,
    parseCheckinAmountUsd,
    isWafHtml,
    requestJson,
    runOnOrigin,
    checkinAccount,
    loadState,
    saveState,
    runMain: main,
  };

  if (!globalThis.__AGENTROUTER_TEST_MODE__) {
    main().catch((e) => {
      const msg = redactText(e && e.message ? e.message : String(e), []);
      try { env.reportPulse(PULSE_ID, "fail", msg.slice(0, 60)); } catch (err) {}
      try { saveLastReport("fail", "未捕获异常", [msg]); } catch (err) {}
      try { env.notify("AgentRouter 签到异常", "未捕获异常", msg); } catch (err) {}
      try { env.done(); } catch (err) {}
      if (env.isNode) process.exitCode = 1;
    });
  }
})();
