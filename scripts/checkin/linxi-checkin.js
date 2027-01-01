/**
 * 林夕公益站 (k40.shengqainbang.cn · 魔改 Sub2API) 一稿四端合一多账号自动签到
 * 适用平台：Loon / Quantumult X / Surge / 青龙 & 本机 Node.js（零第三方依赖）
 *
 * 特性：
 * - 免 MITM、零验证码：邮箱+密码登录，持久化 access_token / refresh_token，优先静默续期减少高频登录
 * - 独立风控隔离：每账号持久化固定 device_id（UUID）、iOS 端支持独立出口策略（Loon node / QX opts.policy）、非整点错峰 + 随机抖动
 * - 模块化独立开关（兼容 --mode checkin|lottery|full 与单开关）：
 *   1. 灵台每日免费体力砍树（优先执行以增厚当日免费额度，自动适配 <=100 递减批次，自动满包分解白/绿/蓝装，绝不分解紫/橙及锁定装备）
 *   2. 近 3 天智能接桥补签（默认开启：仅在今日未签且断签 1~3 天时，通过 history 跨月核对旧连签，全量 preview 原子预检，满足全 free、余额留 $5 安全垫且 7 日收益 >= 2x 成本才从早到晚补签，绝不扣活跃度）
 *   3. 每日签到（自动检测 Turnstile 开关熔断告警 + 连签天数提示）
 *   4. 免费抽奖券自动消耗（仅消耗签到赠送的 bonus_draws，绝不消耗免费/付费额度或活跃度）
 * - Node / 青龙增强：自动持久化状态文件（Token+device_id）、读取 local/linxi_accounts.json、支持 --dry-run、自动对接青龙 sendNotify.js 及 TG/Bark/Webhook
 *
 * 参数降级链：
 * 1. Loon 插件 [Argument]：两条独立 Cron 槽位（email1/password1/node1 与 email2/password2/node2）实现天然错峰隔离
 * 2. QX / BoxJs 持久化 KV：
 *    - linxi_accounts: JSON 数组 [{"email":"a@x.com","password":"...","node":"🇭🇰 香港节点"}, ...]
 *    - 或分项键 linxi_email1 / linxi_password1 / linxi_node1（1~5）
 *    - 开关：linxi_auto_makeup / linxi_auto_chop / linxi_auto_salvage / linxi_auto_lottery_bonus；安全垫 linxi_makeup_reserve（默认 5）
 * 3. Node / 青龙：
 *    - CLI: node scripts/checkin/linxi-checkin.js [--config local/linxi_accounts.json] [--mode checkin|lottery|full] [--no-makeup] [--dry-run] [--jitter 0] [--no-notify]
 *    - 环境变量: LINXI_ACCOUNTS 或 LINXI_EMAIL1 / LINXI_PASSWORD1（1~20）；LINXI_MODE / LINXI_AUTO_MAKEUP / LINXI_MAKEUP_RESERVE / LINXI_AUTO_CHOP / LINXI_STATE_FILE / TG_BOT_TOKEN / TG_CHAT_ID / BARK_URL / WEBHOOK_URL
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

const env = createEnv("LinxiCheckin");
const BASE = "https://k40.shengqainbang.cn/api/v1";

function parseNodeCli() {
  const out = { mode: "", config: "", state: "", dryRun: false, noNotify: false, noMakeup: false, jitter: null };
  if (!env.isNode || !Array.isArray(process.argv)) return out;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--no-notify") out.noNotify = true;
    else if (a === "--no-makeup") out.noMakeup = true;
    else if (a === "--mode" && argv[i + 1]) { out.mode = String(argv[i + 1]).trim().toLowerCase(); i += 1; }
    else if (a === "--config" && argv[i + 1]) { out.config = String(argv[i + 1]).trim(); i += 1; }
    else if (a === "--state" && argv[i + 1]) { out.state = String(argv[i + 1]).trim(); i += 1; }
    else if (a === "--jitter" && argv[i + 1]) { out.jitter = Number(argv[i + 1]); i += 1; }
  }
  return out;
}

const NODE_CLI = parseNodeCli();

function createNodeRuntime() {
  if (!env.isNode || typeof require !== "function") return null;
  try {
    const fs = require("node:fs");
    const path = require("node:path");
    const os = require("node:os");
    const scriptDir = typeof __dirname === "string" ? __dirname : process.cwd();
    const repoRoot = path.resolve(scriptDir, "..", "..");
    const localDir = path.join(repoRoot, "local");
    const statePath = NODE_CLI.state
      || String(process.env.LINXI_STATE_FILE || "").trim()
      || (fs.existsSync(localDir) ? path.join(localDir, "linxi_state.json") : path.join(os.homedir(), ".linxi_checkin_state.json"));

    let state = {};
    try {
      if (fs.existsSync(statePath)) {
        const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
        if (parsed && typeof parsed === "object") state = parsed;
      }
    } catch {
      state = {};
    }

    const save = () => {
      try {
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        const tmp = `${statePath}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
        fs.renameSync(tmp, statePath);
        try { fs.chmodSync(statePath, 0o600); } catch {}
      } catch (e) {
        console.log(`[Linxi] 状态保存失败: ${e?.message || e}`);
      }
    };

    const readAccountsFile = (explicitPath) => {
      const candidates = [];
      if (explicitPath) candidates.push(path.resolve(explicitPath));
      else if (process.env.LINXI_CONFIG) candidates.push(path.resolve(process.env.LINXI_CONFIG));
      else {
        const defLocal = path.join(localDir, "linxi_accounts.json");
        if (fs.existsSync(defLocal)) candidates.push(defLocal);
      }
      for (const p of candidates) {
        if (!fs.existsSync(p)) throw new Error(`账号配置文件不存在: ${p}`);
        const raw = JSON.parse(fs.readFileSync(p, "utf8"));
        return Array.isArray(raw) ? raw : (Array.isArray(raw?.accounts) ? raw.accounts : []);
      }
      return null;
    };

    return {
      fs,
      path,
      scriptDir,
      get: (k) => (Object.prototype.hasOwnProperty.call(state, k) ? state[k] : undefined),
      set: (k, v) => {
        if (v === undefined || v === null) delete state[k];
        else state[k] = String(v);
        save();
      },
      readAccountsFile,
    };
  } catch {
    return null;
  }
}

const NODE_RT = createNodeRuntime();

function kvGet(key) {
  if (NODE_RT) {
    const v = NODE_RT.get(key);
    if (v !== undefined) return v;
  }
  return env.get(key);
}

function kvSet(key, val) {
  if (NODE_RT) return NODE_RT.set(key, val);
  return env.set(key, val);
}

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

function maskEmail(email) {
  const s = String(email || "").trim();
  const at = s.indexOf("@");
  if (at <= 1) return s ? "***" : "未知账号";
  const head = s.slice(0, Math.min(2, at));
  return `${head}***${s.slice(at)}`;
}

function keyHash(str) {
  let h = 2166136261;
  const s = String(str || "").toLowerCase();
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function genUuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function deterministicUuid(seed) {
  // 无持久化环境（如单次 Node 运行）下的确定性伪 UUID，避免每次请求变化 device_id
  const hexParts = [];
  for (let round = 0; round < 4; round += 1) {
    let h = (2166136261 ^ (round * 2654435761)) >>> 0;
    const s = `${round}:${String(seed || "").toLowerCase()}`;
    for (let i = 0; i < s.length; i += 1) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    hexParts.push(h.toString(16).padStart(8, "0"));
  }
  const hex = hexParts.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function parseBool(v, def = true) {
  if (v === undefined || v === null || v === "") return def;
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  return s !== "false" && s !== "0" && s !== "off" && s !== "no";
}

function normalizeNode(v) {
  const s = String(v || "").trim();
  if (!s || s === "默认规则" || s.toLowerCase() === "default" || s.toLowerCase() === "auto") return "";
  return s;
}

function shiftDate(ymd, deltaDays) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || "").trim());
  if (!m) return "";
  const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

function getDeviceId(acc) {
  if (acc.deviceId) return String(acc.deviceId).trim();
  const key = `linxi_dev_${keyHash(acc.email)}`;
  const cached = kvGet(key);
  if (cached && String(cached).trim().length >= 16) return String(cached).trim();
  const id = deterministicUuid(`linxi-k40:${acc.email}`);
  kvSet(key, id);
  return id;
}

function loadConfig() {
  const g = globalThis;
  const rawArg = (g.$argument && typeof g.$argument === "object") ? g.$argument : null;
  const jitterDefault = env.isNode ? "20" : "25";
  const jitterRaw = NODE_CLI.jitter !== null
    ? NODE_CLI.jitter
    : Number(env.arg("jitter_max", env.get("LINXI_JITTER_MAX") || jitterDefault));
  const maxCap = env.isNode ? 300 : 45;
  const jitterMax = Number.isFinite(jitterRaw) && jitterRaw >= 0 ? Math.min(jitterRaw, maxCap) : 25;
  const notifyOn = NODE_CLI.noNotify ? false : parseBool(env.arg("notify", env.get("LINXI_NOTIFY") || "true"), true);

  const mode = NODE_CLI.mode || String(env.get("LINXI_MODE") || "").trim().toLowerCase();
  const modeChop = mode === "checkin" || mode === "lottery" ? false : true;
  const modeLottery = mode === "checkin" ? false : true;

  const autoChop = mode
    ? modeChop
    : parseBool(env.arg("auto_chop", env.arg("linxi_auto_chop", env.get("LINXI_AUTO_CHOP") || "true")), true);
  const autoSalvage = mode
    ? modeChop
    : parseBool(env.arg("auto_salvage", env.arg("linxi_auto_salvage", env.get("LINXI_AUTO_SALVAGE") || "true")), true);
  const autoLotteryBonus = mode
    ? modeLottery
    : parseBool(env.arg("auto_lottery_bonus", env.arg("linxi_auto_lottery_bonus", env.get("LINXI_AUTO_LOTTERY_BONUS") || "true")), true);
  const autoMakeup = NODE_CLI.noMakeup
    ? false
    : parseBool(env.arg("auto_makeup", env.arg("linxi_auto_makeup", env.get("LINXI_AUTO_MAKEUP") || "true")), true);
  const reserveRaw = Number(env.arg("makeup_reserve", env.arg("linxi_makeup_reserve", env.get("LINXI_MAKEUP_RESERVE") || "5")));
  const makeupReserve = Number.isFinite(reserveRaw) && reserveRaw >= 0 ? reserveRaw : 5;
  const dryRun = NODE_CLI.dryRun;

  const accounts = [];
  const pushAccountList = (arr) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((it, idx) => {
      if (it && it.email && it.password) {
        accounts.push({
          label: String(it.label || `账号${idx + 1}`),
          email: String(it.email).trim(),
          password: String(it.password),
          node: normalizeNode(it.node || it.policy || ""),
          deviceId: String(it.device_id || it.deviceId || "").trim(),
          autoMakeup: !NODE_CLI.noMakeup && it.auto_makeup !== undefined ? parseBool(it.auto_makeup, autoMakeup) : autoMakeup,
          autoChop: !mode && it.auto_chop !== undefined ? parseBool(it.auto_chop, autoChop) : autoChop,
          autoSalvage: !mode && it.auto_salvage !== undefined ? parseBool(it.auto_salvage, autoSalvage) : autoSalvage,
          autoLotteryBonus: !mode && it.auto_lottery_bonus !== undefined ? parseBool(it.auto_lottery_bonus, autoLotteryBonus) : autoLotteryBonus,
        });
      }
    });
  };

  // 1) Loon 独立 Cron 槽位传参（仅执行本条 Cron 对应的单个账号）
  if (rawArg && ("email1" in rawArg || "password1" in rawArg)) {
    const email = String(rawArg.email1 || "").trim();
    const password = String(rawArg.password1 || "");
    const node = normalizeNode(rawArg.node1);
    if (email && password) accounts.push({ label: "账号1", email, password, node });
    return { accounts, jitterMax, notifyOn, autoMakeup, makeupReserve, autoChop, autoSalvage, autoLotteryBonus, dryRun, slotMode: "账号1" };
  }
  if (rawArg && ("email2" in rawArg || "password2" in rawArg)) {
    const email = String(rawArg.email2 || "").trim();
    const password = String(rawArg.password2 || "");
    const node = normalizeNode(rawArg.node2);
    if (email && password) accounts.push({ label: "账号2", email, password, node });
    return { accounts, jitterMax, notifyOn, autoMakeup, makeupReserve, autoChop, autoSalvage, autoLotteryBonus, dryRun, slotMode: "账号2" };
  }

  // 2) Node 配置文件（--config / LINXI_CONFIG / local/linxi_accounts.json）
  if (NODE_RT) {
    try {
      const fileArr = NODE_RT.readAccountsFile(NODE_CLI.config);
      if (fileArr) pushAccountList(fileArr);
    } catch (e) {
      console.log(`[Linxi] 读取配置文件失败: ${e?.message || e}`);
    }
  }

  // 3) QX / BoxJs / Node JSON 数组配置
  if (!accounts.length) {
    const jsonStr = env.arg("linxi_accounts", "") || env.get("LINXI_ACCOUNTS") || "";
    if (jsonStr && String(jsonStr).trim().startsWith("[")) {
      try {
        pushAccountList(JSON.parse(String(jsonStr).trim()));
      } catch (e) {
        console.log(`[Linxi] JSON 解析失败: ${e?.message || e}`);
      }
    }
  }

  // 4) 分项 KV / 环境变量兜底（1~20）
  if (!accounts.length) {
    const maxSlots = env.isNode ? 20 : 5;
    for (let i = 1; i <= maxSlots; i += 1) {
      const email = String(env.arg(`linxi_email${i}`, "") || env.get(`LINXI_EMAIL${i}`) || "").trim();
      const password = String(env.arg(`linxi_password${i}`, "") || env.get(`LINXI_PASSWORD${i}`) || "");
      const node = normalizeNode(env.arg(`linxi_node${i}`, "") || env.get(`LINXI_NODE${i}`) || "");
      const label = String(env.get(`LINXI_LABEL${i}`) || "").trim() || `账号${i}`;
      if (email && password) {
        accounts.push({
          label,
          email,
          password,
          node,
          autoMakeup,
          autoChop,
          autoSalvage,
          autoLotteryBonus,
        });
      }
    }
  }

  return { accounts, jitterMax, notifyOn, autoMakeup, makeupReserve, autoChop, autoSalvage, autoLotteryBonus, dryRun, slotMode: "" };
}

function isTransientNetError(err) {
  const msg = String(err?.message || err || "");
  return /socket closed|connection reset|econnreset|broken pipe|unexpected eof|eof|timed? ?out|network|fetch failed|ssl|tls/i.test(msg);
}

async function apiReq(path, { method = "GET", token = "", body, node = "", timeout = 20000, retry } = {}) {
  const upperMethod = String(method || "GET").toUpperCase();
  // 白名单默认策略：GET 读请求默认允许瞬断重试 1 次；所有写操作默认 0 次（除非调用点显式声明可幂等重试）
  const maxRetries = Number.isInteger(retry) ? Math.max(0, Math.min(retry, 2)) : (upperMethod === "GET" ? 1 : 0);
  const url = path.startsWith("http") ? path : `${BASE}${path}`;
  const headers = {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const req = { url, method: upperMethod, headers, timeout };
  if (body !== undefined) req.body = body;
  if (node) {
    if (env.isLoon) req.node = node;
    else if (env.isSurge) req.policy = node;
    else if (env.isQX) req.opts = { policy: node };
  }
  let attempt = 0;
  while (true) {
    try {
      const resp = await env.http(req);
      let data = null;
      try { data = JSON.parse(resp.body || "{}"); } catch { data = null; }
      return { status: Number(resp.status || 0), json: data, raw: resp.body || "" };
    } catch (err) {
      if (attempt < maxRetries && isTransientNetError(err)) {
        attempt += 1;
        const waitMs = 1500 + Math.floor(Math.random() * 500);
        console.log(`[Linxi] 网络瞬断(${upperMethod} ${path})，${(waitMs / 1000).toFixed(1)}s 后第 ${attempt} 次重试`);
        await sleep(waitMs);
        continue;
      }
      throw err;
    }
  }
}

function loadTokenCache(email) {
  const raw = kvGet(`linxi_tok_${keyHash(email)}`);
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

function saveTokenCache(email, tok) {
  if (!tok || !tok.access_token) return;
  const expiresIn = Number(tok.expires_in || 86400);
  const rec = {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token || "",
    expires_at: Date.now() + Math.max(120, expiresIn - 120) * 1000,
  };
  kvSet(`linxi_tok_${keyHash(email)}`, JSON.stringify(rec));
}

async function ensureToken(acc, forceRelogin = false) {
  const cached = !forceRelogin ? loadTokenCache(acc.email) : null;
  if (cached && cached.access_token && Number(cached.expires_at || 0) > Date.now()) {
    return { token: cached.access_token, source: "cache" };
  }
  if (cached && cached.refresh_token) {
    const r = await apiReq("/auth/refresh", {
      method: "POST",
      body: { refresh_token: cached.refresh_token },
      node: acc.node,
      retry: 1,
    });
    if (r.status === 200 && r.json && r.json.code === 0 && r.json.data?.access_token) {
      saveTokenCache(acc.email, r.json.data);
      return { token: r.json.data.access_token, source: "refresh" };
    }
  }
  const login = await apiReq("/auth/login", {
    method: "POST",
    body: { email: acc.email, password: acc.password },
    node: acc.node,
    retry: 1,
  });
  if (login.status === 200 && login.json && login.json.code === 0 && login.json.data?.access_token) {
    saveTokenCache(acc.email, login.json.data);
    return { token: login.json.data.access_token, source: "login" };
  }
  const msg = login.json?.message || `HTTP ${login.status}`;
  throw new Error(`登录失败 (${msg})`);
}

async function fetchCheckinStatus(acc, token) {
  const stRes = await apiReq("/check-in/status", { method: "GET", token, node: acc.node });
  if (stRes.status === 401) return { unauthorized: true };
  if (stRes.status !== 200 || !stRes.json || stRes.json.code !== 0) {
    throw new Error(`查询签到失败 (${stRes.json?.message || `HTTP ${stRes.status}`})`);
  }
  return { unauthorized: false, info: stRes.json.data || {} };
}

function calcSevenDayMakeupBenefit(info, prevStreak, gapDays) {
  const rewards = Array.isArray(info.rewards) && info.rewards.length
    ? info.rewards.map((x) => Number(x || 0))
    : Array.from({ length: 30 }, (_, idx) => (idx + 1) * 10);
  const p = Number(info.activity_percent ?? 100) / 100;
  const rewardAt = (dayNum) => rewards[Math.min(Math.max(1, dayNum), rewards.length) - 1] || 0;
  let benefit = 0;
  for (let k = 0; k < 7; k += 1) {
    benefit += p * (rewardAt(prevStreak + gapDays + 1 + k) - rewardAt(1 + k));
  }
  return benefit;
}

async function tryAutoMakeup(acc, token, info, reserve = 5, dryRun = false) {
  try {
    if (!info || !info.enabled || !info.makeup_enabled) return { text: "", madeUp: 0 };
    if (info.checked_in_today || !info.streak_broken || info.turnstile_required) return { text: "", madeUp: 0 };

    const today = String(info.check_in_date || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return { text: "", madeUp: 0 };
    const nearMax = Math.max(1, Math.min(7, Number(info.makeup_near_max_days || 3)));

    const hRes = await apiReq("/check-in/history?page=1&page_size=35", { method: "GET", token, node: acc.node });
    if (hRes.status !== 200 || !hRes.json || hRes.json.code !== 0) {
      return { text: `补签跳过(历史查询失败:${hRes.json?.message || hRes.status})`, madeUp: 0 };
    }
    const items = Array.isArray(hRes.json.data) ? hRes.json.data : (hRes.json.data?.items || []);
    const doneSet = new Set(items.map((it) => String(it?.check_in_date || "").trim()).filter(Boolean));

    // 从昨天起倒推缺失区间 G；多查 1 天以区分是否超过近补签窗口
    const gapDesc = [];
    for (let i = 1; i <= nearMax + 1; i += 1) {
      const d = shiftDate(today, -i);
      if (!d || doneSet.has(d)) break;
      gapDesc.push(d);
    }
    if (!gapDesc.length) return { text: "", madeUp: 0 };
    if (gapDesc.length > nearMax) {
      return { text: `补签跳过(断签>${nearMax}天,接桥需扣活跃度)`, madeUp: 0 };
    }

    // 统计断签前连续旧连签 S
    let prevStreak = 0;
    for (let j = gapDesc.length + 1; j <= gapDesc.length + 35; j += 1) {
      const d = shiftDate(today, -j);
      if (!d || !doneSet.has(d)) break;
      prevStreak += 1;
    }
    if (prevStreak <= 0) {
      return { text: "补签跳过(无旧连签)", madeUp: 0 };
    }

    // 从早到晚排序并做全量 preview 原子预检
    const gapAsc = gapDesc.slice().reverse();
    const toBuy = [];
    let totalCost = 0;
    let freeBalance = Number(info.free_balance ?? 0);

    for (const d of gapAsc) {
      const pRes = await apiReq(`/check-in/makeup/preview?date=${encodeURIComponent(d)}`, {
        method: "GET",
        token,
        node: acc.node,
      });
      if (pRes.status !== 200 || !pRes.json || pRes.json.code !== 0) {
        return { text: `补签跳过(预检失败:${pRes.json?.message || pRes.status})`, madeUp: 0 };
      }
      const p = pRes.json.data || {};
      if (p.free_balance !== undefined) freeBalance = Number(p.free_balance);
      if (p.already_checked) continue;
      if (p.cost_kind !== "free") {
        return { text: `补签跳过(${d.slice(5)}需扣活跃度)`, madeUp: 0 };
      }
      if (!p.can_afford) {
        return { text: "补签跳过(免费余额不足)", madeUp: 0 };
      }
      const cost = Number(p.free_cost || 0);
      totalCost += cost;
      toBuy.push({ date: d, cost });
    }

    if (!toBuy.length) return { text: "", madeUp: 0 };
    if (freeBalance - totalCost < reserve) {
      return {
        text: `补签跳过(余额$${freeBalance.toFixed(1)}<保留$${reserve}+$${totalCost})`,
        madeUp: 0,
      };
    }

    const benefit7 = calcSevenDayMakeupBenefit(info, prevStreak, toBuy.length);
    if (benefit7 < 2 * totalCost) {
      return {
        text: `补签跳过(7日收益$${benefit7.toFixed(0)}<2x成本$${totalCost})`,
        madeUp: 0,
      };
    }

    if (dryRun) {
      const ds = toBuy.map((x) => x.date.slice(5)).join(",");
      return {
        text: `[演练]可补签${ds}(-$${totalCost}免费,保${prevStreak}天连签,7日+$${benefit7.toFixed(0)})`,
        madeUp: 0,
      };
    }

    const bought = [];
    let spent = 0;
    for (let idx = 0; idx < toBuy.length; idx += 1) {
      const item = toBuy[idx];
      const mRes = await apiReq("/check-in/makeup", {
        method: "POST",
        token,
        body: { date: item.date },
        node: acc.node,
      });
      if (mRes.status !== 200 || !mRes.json || mRes.json.code !== 0) {
        const msg = mRes.json?.message || `HTTP ${mRes.status}`;
        const partial = bought.length ? `已补${bought.join(",")}(-$${spent}),` : "";
        return { text: `补签中断(${partial}${item.date.slice(5)}:${msg})`, madeUp: bought.length };
      }
      bought.push(item.date.slice(5));
      spent += item.cost;
      if (idx + 1 < toBuy.length) await sleep(350);
    }

    return {
      text: `补签${bought.join(",")}(-$${spent}免费,保住${prevStreak}天连签)`,
      madeUp: bought.length,
    };
  } catch (err) {
    return { text: `补签异常已降级(${err?.message || err})`, madeUp: 0 };
  }
}

async function submitCheckin(acc, token, info, dryRun = false) {
  if (!info.enabled) return { text: "签到未开启", info };
  if (info.checked_in_today) {
    const nextDraw = info.lottery_grant?.enabled ? `，距抽奖券${info.lottery_grant.days_to_next}天` : "";
    return { text: `今日已签(连签${info.current_streak}天${nextDraw})`, info };
  }
  if (info.turnstile_required) {
    return { text: "需人机验证(Turnstile已开启，已跳过)", warn: true, info };
  }
  if (dryRun) {
    return { text: `[演练]可签+$${info.today_reward ?? "?"}(连签${info.current_streak ?? 0}天)`, info };
  }
  let postRes;
  try {
    postRes = await apiReq("/check-in", {
      method: "POST",
      token,
      body: { turnstile_token: "" },
      node: acc.node,
      retry: 0,
    });
  } catch (err) {
    if (!isTransientNetError(err)) throw err;
    // Socket 断连时响应未知：先查 status 确认服务端是否已生效，未签才补发 1 次
    console.log(`[Linxi] 签到回包瞬断，1.8s 后复核状态再决定是否补发`);
    await sleep(1800);
    const recheck = await fetchCheckinStatus(acc, token);
    if (!recheck.unauthorized && recheck.info?.checked_in_today) {
      return {
        text: `签到已生效(断连复核,连签${recheck.info.current_streak ?? "?"}天)`,
        info: recheck.info,
      };
    }
    postRes = await apiReq("/check-in", {
      method: "POST",
      token,
      body: { turnstile_token: "" },
      node: acc.node,
      retry: 0,
    });
  }
  if (postRes.status !== 200 || !postRes.json || postRes.json.code !== 0) {
    throw new Error(`签到提交失败 (${postRes.json?.message || `HTTP ${postRes.status}`})`);
  }
  const after = postRes.json.data || {};
  const reward = after.reward_amount ?? after.today_reward ?? info.today_reward ?? "?";
  const pool = after.pool === "paid" ? "付费" : "免费";
  const grant = Number(after.lottery_draws_granted || 0) > 0 ? ` +${after.lottery_draws_granted}抽奖券` : "";
  return {
    text: `签到+$${reward}${pool}${grant}(连签${after.current_streak ?? "?"}天)`,
    info: after,
  };
}

async function runChop(acc, token, deviceId, autoSalvage, dryRun = false) {
  try {
    const gsRes = await apiReq(`/game/status?device_id=${encodeURIComponent(deviceId)}`, {
      method: "GET",
      token,
      node: acc.node,
    });
    if (gsRes.status !== 200 || !gsRes.json || gsRes.json.code !== 0) {
      return `砍树查询失败(${gsRes.json?.message || gsRes.status})`;
    }
    const g0 = gsRes.json.data || {};
    if (!g0.enabled || !g0.chop?.enabled) return "砍树未开启";
    let remain = Number(g0.chop?.stamina?.remain || 0);
    if (remain <= 0) return "砍树体力已耗尽";

    const bagCap = Number(g0.bag_cap || 80);
    let bagUsed = Number(g0.bag_used || 0);
    if (dryRun) return `[演练]可砍树(余体力${remain}，背包${bagUsed}/${bagCap})`;
    const maxBatch = Math.min(100, Math.max(1, Number(g0.chop?.batch_big || g0.chop?.batch_max || 100)));
    const maxSalvageColor = String(g0.salvage_batch_max_color || "blue");

    let totalChopped = 0;
    let totalWood = 0;
    let totalFree = 0;
    let totalPaid = 0;
    let totalPurple = 0;
    let totalOrange = 0;
    let totalSalvaged = 0;
    let loops = 0;

    const doSalvage = async () => {
      const svRes = await apiReq("/game/salvage-batch", {
        method: "POST",
        token,
        body: { max_color: maxSalvageColor },
        node: acc.node,
      });
      if (svRes.status === 200 && svRes.json && svRes.json.code === 0 && svRes.json.data) {
        totalSalvaged += Number(svRes.json.data.count || 0);
        totalWood += Number(svRes.json.data.wood_gain || 0);
        if (svRes.json.data.status?.bag_used !== undefined) {
          bagUsed = Number(svRes.json.data.status.bag_used);
        }
      }
    };

    // 实测：单次 100 砍掉落约 25~40 件，背包余量 <45 时先分解白/绿/蓝（自动保护紫/橙及锁定）
    while (remain > 0 && loops < 25) {
      if (autoSalvage && bagUsed >= Math.max(10, bagCap - 45)) {
        await doSalvage();
      }
      const cnt = Math.min(maxBatch, remain);
      const chRes = await apiReq("/game/chop", {
        method: "POST",
        token,
        body: { count: cnt, batch_key: genUuid(), device_id: deviceId },
        node: acc.node,
        timeout: 25000,
        retry: 1,
      });
      loops += 1;
      if (chRes.status !== 200 || !chRes.json || chRes.json.code !== 0) {
        return `砍树中断(${chRes.json?.message || `HTTP ${chRes.status}`}，已砍${totalChopped})`;
      }
      const cd = chRes.json.data || {};
      const summ = cd.summary || {};
      const chopped = Number(summ.chopped ?? cd.chopped ?? 0);
      totalChopped += chopped;
      totalWood += Number(summ.wood || 0);
      totalFree += Number(summ.free_amount || 0);
      totalPaid += Number(summ.paid_amount || 0);
      totalPurple += Number(summ.gear_by_color?.purple || 0);
      totalOrange += Math.max(Number(summ.gear_by_color?.orange || 0), Array.isArray(summ.oranges) ? summ.oranges.length : 0);

      const stObj = cd.status || {};
      const nextRemain = Number(stObj.chop?.stamina?.remain ?? Math.max(0, remain - chopped));
      if (stObj.bag_used !== undefined) bagUsed = Number(stObj.bag_used);
      if (chopped <= 0 || nextRemain >= remain) break;
      remain = nextRemain;
      if (remain > 0) await sleep(600 + Math.floor(Math.random() * 500));
    }

    if (autoSalvage && totalChopped > 0 && bagUsed > 0) {
      await doSalvage();
    }

    const parts = [`砍树${totalChopped}次`];
    if (totalFree > 0) parts.push(`+$${totalFree.toFixed(2)}免费`);
    if (totalPaid > 0) parts.push(`+$${totalPaid.toFixed(2)}付费`);
    if (totalWood > 0) parts.push(`+${totalWood}灵木`);
    if (totalOrange > 0) parts.push(`橙装x${totalOrange}`);
    if (totalPurple > 0) parts.push(`紫装x${totalPurple}`);
    if (totalSalvaged > 0) parts.push(`分解${totalSalvaged}件`);
    return parts.join("/");
  } catch (err) {
    return `砍树异常已降级(${err?.message || err})`;
  }
}

async function runBonusLottery(acc, token, deviceId, dryRun = false) {
  try {
    const stRes = await apiReq(`/lottery/status?device_id=${encodeURIComponent(deviceId)}`, {
      method: "GET",
      token,
      node: acc.node,
    });
    if (stRes.status !== 200 || !stRes.json || stRes.json.code !== 0) {
      return `抽奖查询失败(${stRes.json?.message || stRes.status})`;
    }
    const st = stRes.json.data || {};
    if (!st.enabled || !st.window_open || !st.can_draw) return "";
    const bonus = Number(st.bonus_draws || 0);
    const rem = Number(st.today_remaining || 0);
    const todo = Math.min(bonus, rem, 20);
    if (todo <= 0) return "";
    if (dryRun) return `[演练]有免费抽奖券${bonus}张`;

    let drawn = 0;
    const wins = [];
    for (let i = 0; i < todo; i += 1) {
      const r = await apiReq("/lottery", {
        method: "POST",
        token,
        body: { cost_type: "bonus", idempotency_key: genUuid(), boost: false },
        node: acc.node,
        retry: 1,
      });
      if (r.status !== 200 || !r.json || r.json.code !== 0) break;
      drawn += 1;
      const d = r.json.data || {};
      const pType = d.prize_type || d.prize?.type || "none";
      const pAmt = d.prize_amount ?? d.prize?.amount ?? 0;
      if (pType !== "none" && Number(pAmt) > 0) wins.push(`${pType}+${pAmt}`);
      if (i + 1 < todo) await sleep(500 + Math.floor(Math.random() * 400));
    }
    return drawn > 0 ? `免费券抽${drawn}次(${wins.length ? wins.join(",") : "未中奖"})` : "";
  } catch (err) {
    return `抽奖异常已降级(${err?.message || err})`;
  }
}

async function dispatchNotify(title, sub, body) {
  env.notify(title, sub, body);
  if (!env.isNode) return;
  const fullTitle = sub ? `${title} · ${sub}` : title;
  // 1) 青龙面板 sendNotify.js（同目录或上级目录存在时自动对接）
  if (NODE_RT && typeof require === "function") {
    const candidates = [
      NODE_RT.path.join(process.cwd(), "sendNotify.js"),
      NODE_RT.path.join(NODE_RT.scriptDir, "sendNotify.js"),
      NODE_RT.path.join(NODE_RT.scriptDir, "..", "sendNotify.js"),
    ];
    for (const p of candidates) {
      if (NODE_RT.fs.existsSync(p)) {
        try {
          const mod = require(p);
          if (mod && typeof mod.sendNotify === "function") {
            await mod.sendNotify(fullTitle, body);
            break;
          }
        } catch (e) {
          console.log(`[Linxi] sendNotify 推送失败: ${e?.message || e}`);
        }
      }
    }
  }
  // 2) Telegram / Bark / Webhook（零依赖走原生 fetch）
  if (typeof fetch !== "function") return;
  const postJson = async (url, payload, tag) => {
    try {
      await fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(15000) : undefined,
      });
    } catch (e) {
      console.log(`[Linxi][${tag}] 推送失败: ${e?.message || e}`);
    }
  };
  const tgToken = String(process.env.TG_BOT_TOKEN || "").trim();
  const tgChat = String(process.env.TG_CHAT_ID || "").trim();
  if (tgToken && tgChat) {
    await postJson(`https://api.telegram.org/bot${tgToken}/sendMessage`, { chat_id: tgChat, text: `${fullTitle}\n\n${body}` }, "TG");
  }
  const bark = String(process.env.BARK_URL || "").trim().replace(/\/+$/, "");
  if (bark) {
    await postJson(bark, { title: fullTitle, body }, "Bark");
  }
  const webhook = String(process.env.WEBHOOK_URL || "").trim();
  if (webhook) {
    await postJson(webhook, { title: fullTitle, content: body }, "Webhook");
  }
}

async function processAccount(acc, cfg) {
  const masked = maskEmail(acc.email);
  const routeTag = acc.node ? `[${acc.node}]` : "[默认路由]";
  const deviceId = getDeviceId(acc);
  const doMakeup = acc.autoMakeup !== undefined ? acc.autoMakeup : cfg.autoMakeup;
  const doChop = acc.autoChop !== undefined ? acc.autoChop : cfg.autoChop;
  const doSalvage = acc.autoSalvage !== undefined ? acc.autoSalvage : cfg.autoSalvage;
  const doLottery = acc.autoLotteryBonus !== undefined ? acc.autoLotteryBonus : cfg.autoLotteryBonus;

  let { token, source } = await ensureToken(acc, false);
  let st = await fetchCheckinStatus(acc, token);
  if (st.unauthorized) {
    ({ token, source } = await ensureToken(acc, true));
    st = await fetchCheckinStatus(acc, token);
    if (st.unauthorized) throw new Error("重登后仍返回 401");
  }
  let info = st.info || {};

  // 执行顺序：先砍树（增厚当日免费额度） -> 智能接桥补签（今日签到前） -> 今日签到 -> 免费抽奖券
  const chopText = doChop ? await runChop(acc, token, deviceId, doSalvage, cfg.dryRun) : "";

  let makeupText = "";
  if (doMakeup) {
    const mk = await tryAutoMakeup(acc, token, info, cfg.makeupReserve, cfg.dryRun);
    makeupText = mk.text;
    if (mk.madeUp > 0) {
      try {
        const refreshed = await fetchCheckinStatus(acc, token);
        if (!refreshed.unauthorized && refreshed.info) info = refreshed.info;
      } catch {}
    }
  }

  const ci = await submitCheckin(acc, token, info, cfg.dryRun);
  const ltText = doLottery ? await runBonusLottery(acc, token, deviceId, cfg.dryRun) : "";
  const segs = [makeupText, ci.text, chopText, ltText];

  let balText = "";
  const me = await apiReq("/auth/me", { method: "GET", token, node: acc.node });
  if (me.status === 200 && me.json && me.json.code === 0 && me.json.data) {
    const u = me.json.data;
    const paid = Number(u.balance ?? 0).toFixed(2);
    const free = Number(u.free_balance ?? 0).toFixed(2);
    const act = u.activity_score ?? "?";
    balText = ` | 付费$${paid} 免费$${free} 活跃${act}`;
  }

  const line = `${acc.label} (${masked}) ${routeTag}: ${segs.filter(Boolean).join(" · ")}${balText} (${source})`;
  console.log(`[Linxi] ${line}`);
  return { ok: !ci.warn, line };
}

async function run() {
  const cfg = loadConfig();

  if (!cfg.accounts.length) {
    const tip = cfg.slotMode
      ? `${cfg.slotMode} 未配置邮箱或密码，已跳过`
      : "未配置账号：Loon 请在插件参数填写邮箱密码；QX 请通过 BoxJs/KV 配置 linxi_accounts；Node/青龙请配置 local/linxi_accounts.json 或 LINXI_ACCOUNTS";
    console.log(`[Linxi] ${tip}`);
    if (!cfg.slotMode && cfg.notifyOn) await dispatchNotify("林夕公益站签到", "未配置账号", tip);
    env.reportPulse("linxi-checkin", "warn", "未配置账号");
    return env.done();
  }

  if (cfg.jitterMax > 0) {
    const delaySec = Math.floor(Math.random() * cfg.jitterMax);
    if (delaySec > 0) {
      console.log(`[Linxi] 随机错峰等待 ${delaySec}s`);
      await sleep(delaySec * 1000);
    }
  }

  const results = [];
  for (let i = 0; i < cfg.accounts.length; i += 1) {
    const acc = cfg.accounts[i];
    if (i > 0) {
      await sleep((4 + Math.floor(Math.random() * 8)) * 1000);
    }
    try {
      results.push(await processAccount(acc, cfg));
    } catch (err) {
      const line = `${acc.label} (${maskEmail(acc.email)}): 失败 - ${err?.message || String(err)}`;
      console.log(`[Linxi] ${line}`);
      results.push({ ok: false, line });
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const sub = results.length === 1
    ? (okCount === 1 ? "执行完成" : "需关注/失败")
    : `成功 ${okCount}/${results.length}`;
  env.reportPulse(
    "linxi-checkin",
    okCount === results.length ? "ok" : (okCount > 0 ? "warn" : "fail"),
    sub
  );
  if (cfg.notifyOn || okCount < results.length) {
    await dispatchNotify("林夕公益站 (k40)", sub, results.map((r) => r.line).join("\n"));
  }
  if (env.isNode && okCount < results.length) process.exitCode = 1;
  return env.done();
}

run().catch((err) => {
  console.log(`[Linxi] 未捕获异常: ${err?.message || err}`);
  if (env.isNode) process.exitCode = 1;
  env.done();
});
