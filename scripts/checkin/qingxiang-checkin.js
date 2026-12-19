/**
 * 轻享AI (gogogo.aiqingxiang.xyz · Sub2API) 一稿四端合一多账号签到 & 3小时锦鲤卡点
 * 适用平台：Loon / Quantumult X / Surge / 青龙 & 本机 Node.js（零第三方依赖）
 *
 * 特性：
 * - 免 MITM、零验证码、无需节点/设备隔离：邮箱+密码直登，自动持久化 access_token / refresh_token 并静默续期
 * - 锦鲤 3 小时窗口卡点（北京时间 00/03/06/09/12/15/18/21 重置，每段 3 名额，3% 概率）：
 *   1. 默认在每 3 小时重置后第 01 分触发（`1 3,6,9,12,15,18,21,23 * * *`），从源头避开时钟误差；若改 00 分触发，亦会用服务端 Date 校时防提前打进旧窗口
 *   2. 配合 `per_run=1`，按日公平轮转起点，每窗口精准签 1 个今日未签账号
 *   3. 21:01 末窗口自动兜底清完当日剩余未签号，23:01 免费二次兜底（全部签完后零请求静默跳过）
 * - 智能余额防断签补签（auto_makeup）：
 *   1. 严禁自动消耗付费补签卡（card），自动补签仅允许使用签到所得虚拟余额（balance）
 *   2. 默认余额硬封顶 $10（auto_makeup_max_cost）且默认仅自动救昨日单日漏签（auto_makeup_max_days=1），杜绝未知阶梯涨价半途沉没
 *   3. Fail-Closed 单价校验 + 按日持久化实扣余额累计 + 3日回本线校验；多天模式下未补齐则跳过今日签到并强制告警
 * - 锦鲤中奖强制高亮喜报：解析 koi_win { won, amount, day_seq, quota }，中奖必推
 *
 * 参数降级链：
 * 1. Loon 插件 [Argument]：accounts 支持 `email:pass;email2:pass2`（换行/分号分隔）或 JSON 数组
 * 2. Node 配置文件：--config <path> / QINGXIANG_CONFIG / local/qingxiang_accounts.json
 * 3. QX / BoxJs / Node KV 与环境变量：
 *    - qingxiang_accounts / QINGXIANG_ACCOUNTS（JSON 数组或 `email:pass;...`）
 *    - 或分项键 qingxiang_email1..20 + qingxiang_password1..20（及 QINGXIANG_EMAIL1..20）
 * 4. Node / 青龙 CLI：
 *    node scripts/checkin/qingxiang-checkin.js [--config local/qingxiang_accounts.json] [--all | --per-run 1] [--flush-hour 21] [--slot 1,2] [--auto-makeup | --no-auto-makeup] [--max-makeup-cost 10] [--max-makeup-days 1] [--makeup-date YYYY-MM-DD] [--makeup-method balance|card] [--jitter 3] [--dry-run] [--force] [--no-notify]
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
      const qxReq = { url: base.url, method, headers, timeout: timeoutMs };
      if (body !== undefined && body !== null && method !== "GET" && method !== "HEAD") qxReq.body = body;
      if (base.opts) qxReq.opts = base.opts;
      return $task.fetch(qxReq)
        .then((r) => ({ status: r.statusCode ?? r.status ?? 0, headers: r.headers || {}, body: r.body || "" }));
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
      if (attach) $notify(title, subtitle, body, attach);
      else $notify(title, subtitle, body);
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

const env = createEnv("QingxiangCheckin");
const BASE = "https://gogogo.aiqingxiang.xyz/api/v1";

function parseNodeCli() {
  const out = {
    config: "",
    state: "",
    slot: "",
    perRun: null,
    flushHour: null,
    autoMakeup: null,
    maxMakeupCost: null,
    maxMakeupDays: null,
    makeupDate: "",
    makeupMethod: "",
    jitter: null,
    all: false,
    dryRun: false,
    force: false,
    noNotify: false,
  };
  if (!env.isNode || !Array.isArray(process.argv)) return out;
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--dry-run") out.dryRun = true;
    else if (a === "--all") out.all = true;
    else if (a === "--force") out.force = true;
    else if (a === "--no-notify") out.noNotify = true;
    else if (a === "--auto-makeup") out.autoMakeup = true;
    else if (a === "--no-auto-makeup") out.autoMakeup = false;
    else if (a === "--config" && argv[i + 1]) { out.config = String(argv[i + 1]).trim(); i += 1; }
    else if (a === "--state" && argv[i + 1]) { out.state = String(argv[i + 1]).trim(); i += 1; }
    else if (a === "--slot" && argv[i + 1]) { out.slot = String(argv[i + 1]).trim(); i += 1; }
    else if (a === "--per-run" && argv[i + 1]) { out.perRun = Number(argv[i + 1]); i += 1; }
    else if (a === "--flush-hour" && argv[i + 1]) { out.flushHour = Number(argv[i + 1]); i += 1; }
    else if (a === "--max-makeup-cost" && argv[i + 1]) { out.maxMakeupCost = Number(argv[i + 1]); i += 1; }
    else if (a === "--max-makeup-days" && argv[i + 1]) { out.maxMakeupDays = Number(argv[i + 1]); i += 1; }
    else if (a === "--makeup-date" && argv[i + 1]) { out.makeupDate = String(argv[i + 1]).trim(); i += 1; }
    else if (a === "--makeup-method" && argv[i + 1]) { out.makeupMethod = String(argv[i + 1]).trim().toLowerCase(); i += 1; }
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
      || String(process.env.QINGXIANG_STATE_FILE || "").trim()
      || (fs.existsSync(localDir) ? path.join(localDir, "qingxiang_state.json") : path.join(os.homedir(), ".qingxiang_checkin_state.json"));

    const readDiskState = () => {
      try {
        if (fs.existsSync(statePath)) {
          const parsed = JSON.parse(fs.readFileSync(statePath, "utf8"));
          if (parsed && typeof parsed === "object") return parsed;
        }
      } catch {}
      return {};
    };

    let state = readDiskState();

    const saveKey = (k, v) => {
      try {
        // 写前重读磁盘状态做 key 级 merge + PID 独立临时文件，防多进程互相覆盖
        const disk = readDiskState();
        if (v === undefined || v === null) delete disk[k];
        else disk[k] = String(v);
        state = disk;
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        const tmp = `${statePath}.${process.pid}.${Date.now()}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(state, null, 2), "utf8");
        fs.renameSync(tmp, statePath);
        try { fs.chmodSync(statePath, 0o600); } catch {}
      } catch (e) {
        console.log(`[Qingxiang] 状态保存失败: ${e?.message || e}`);
      }
    };

    const readAccountsFile = (explicitPath) => {
      const candidates = [];
      if (explicitPath) candidates.push(path.resolve(explicitPath));
      else if (process.env.QINGXIANG_CONFIG) candidates.push(path.resolve(process.env.QINGXIANG_CONFIG));
      else {
        const defLocal = path.join(localDir, "qingxiang_accounts.json");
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
        saveKey(k, v);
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

function parseBool(v, def = true) {
  if (v === undefined || v === null || v === "") return def;
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  return s !== "false" && s !== "0" && s !== "off" && s !== "no";
}

function parseFiniteNum(v) {
  if (v === undefined || v === null || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function getBeijingFromMs(ms) {
  const bj = new Date(ms + 8 * 3600 * 1000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, "0");
  const d = String(bj.getUTCDate()).padStart(2, "0");
  const hour = bj.getUTCHours();
  const minute = bj.getUTCMinutes();
  const second = bj.getUTCSeconds();
  const dayIndex = Math.floor((ms + 8 * 3600 * 1000) / (86400 * 1000));
  return { date: `${y}-${m}-${d}`, hour, minute, second, dayIndex };
}

function getBeijingNow() {
  return getBeijingFromMs(Date.now());
}

function getHeaderCI(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const target = String(name).toLowerCase();
  for (const k of Object.keys(headers)) {
    if (k.toLowerCase() === target) return String(headers[k] || "");
  }
  return "";
}

function parseServerDateMs(headers) {
  const raw = getHeaderCI(headers, "date");
  if (!raw) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function listDatesBetween(startDateStr, endDateStr) {
  // 返回严格位于 (startDateStr, endDateStr) 之间的日期数组（不含首尾）
  const parseYmd = (s) => {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || "").trim());
    if (!m) return null;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  };
  const sMs = parseYmd(startDateStr);
  const eMs = parseYmd(endDateStr);
  if (sMs === null || eMs === null || eMs <= sMs) return [];
  const out = [];
  const dayMs = 86400 * 1000;
  for (let cur = sMs + dayMs; cur < eMs; cur += dayMs) {
    const dt = new Date(cur);
    const y = dt.getUTCFullYear();
    const mo = String(dt.getUTCMonth() + 1).padStart(2, "0");
    const da = String(dt.getUTCDate()).padStart(2, "0");
    out.push(`${y}-${mo}-${da}`);
    if (out.length >= 31) break;
  }
  return out;
}

function parseAccountsString(raw) {
  const text = String(raw || "").trim();
  if (!text) return [];
  // 1) JSON 数组格式
  if (text.startsWith("[")) {
    try {
      const arr = JSON.parse(text);
      if (Array.isArray(arr)) {
        return arr
          .filter((it) => it && it.email && it.password)
          .map((it, idx) => ({
            label: String(it.label || `账号${idx + 1}`),
            email: String(it.email).trim(),
            password: String(it.password),
          }));
      }
    } catch (e) {
      console.log(`[Qingxiang] accounts JSON 解析失败: ${e?.message || e}`);
    }
  }
  // 2) 简洁分隔格式：仅按换行或分号分隔条目（保留密码内逗号/冒号），条内支持 email:password 或 email|password 或 email 空格 password
  const out = [];
  const entries = text.split(/[\r\n;；]+/).map((s) => s.trim()).filter(Boolean);
  entries.forEach((entry, idx) => {
    const m = /^([^\s:|]+@[^\s:|]+)\s*[:|\s]\s*(.+)$/.exec(entry);
    if (m) {
      out.push({
        label: `账号${out.length + 1}`,
        email: m[1].trim(),
        password: m[2].trim(),
      });
    } else {
      console.log(`[Qingxiang] 警告: 第 ${idx + 1} 条账号格式无效已跳过（若密码含分号请改用 JSON 数组格式）`);
    }
  });
  return out;
}

function parseSlotFilter(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  const set = new Set();
  for (const part of s.split(/[,，\s]+/)) {
    const n = Number(part);
    if (Number.isInteger(n) && n >= 1) set.add(n);
  }
  return set.size ? set : null;
}

function loadConfig() {
  const jitterRaw = NODE_CLI.jitter !== null
    ? NODE_CLI.jitter
    : Number(env.arg("jitter_max", env.get("QINGXIANG_JITTER_MAX") || "3"));
  const maxCap = env.isNode ? 120 : 20;
  const jitterMax = Number.isFinite(jitterRaw) && jitterRaw >= 0 ? Math.min(jitterRaw, maxCap) : 3;

  const notifyOn = NODE_CLI.noNotify
    ? false
    : parseBool(env.arg("notify", env.get("QINGXIANG_NOTIFY") || "true"), true);

  const autoMakeup = NODE_CLI.autoMakeup !== null
    ? NODE_CLI.autoMakeup
    : parseBool(env.arg("auto_makeup", env.get("QINGXIANG_AUTO_MAKEUP") || "true"), true);

  // 默认仅自动补签昨日 1 天：彻底杜绝未知阶梯涨价时的多天半途沉没成本
  const maxMakeupDaysRaw = NODE_CLI.maxMakeupDays !== null
    ? NODE_CLI.maxMakeupDays
    : Number(env.arg("auto_makeup_max_days", env.get("QINGXIANG_AUTO_MAKEUP_MAX_DAYS") || "1"));
  const maxAutoMakeupDays = Number.isFinite(maxMakeupDaysRaw) && maxMakeupDaysRaw >= 1
    ? Math.min(Math.floor(maxMakeupDaysRaw), 7)
    : 1;

  // 单号单日自动余额补签硬封顶（默认 $10）
  const maxMakeupCostRaw = NODE_CLI.maxMakeupCost !== null
    ? NODE_CLI.maxMakeupCost
    : Number(env.arg("auto_makeup_max_cost", env.get("QINGXIANG_AUTO_MAKEUP_MAX_COST") || "10"));
  const maxAutoMakeupCost = Number.isFinite(maxMakeupCostRaw) && maxMakeupCostRaw >= 0
    ? maxMakeupCostRaw
    : 10;

  const paybackDaysRaw = Number(env.arg("auto_makeup_payback_days", env.get("QINGXIANG_AUTO_MAKEUP_PAYBACK_DAYS") || "3"));
  const paybackDays = Number.isFinite(paybackDaysRaw) && paybackDaysRaw >= 1
    ? Math.min(paybackDaysRaw, 30)
    : 3;

  const defaultPerRun = env.isNode ? "0" : "1";
  const perRunRaw = NODE_CLI.all
    ? 0
    : (NODE_CLI.perRun !== null ? NODE_CLI.perRun : Number(env.arg("per_run", env.get("QINGXIANG_PER_RUN") || defaultPerRun)));
  const perRun = Number.isFinite(perRunRaw) && perRunRaw >= 0 ? Math.floor(perRunRaw) : (env.isNode ? 0 : 1);

  const flushHourRaw = NODE_CLI.flushHour !== null
    ? NODE_CLI.flushHour
    : Number(env.arg("flush_hour", env.get("QINGXIANG_FLUSH_HOUR") || "21"));
  const flushHour = Number.isFinite(flushHourRaw) && flushHourRaw >= 0 && flushHourRaw <= 23 ? Math.floor(flushHourRaw) : 21;

  const slotFilter = parseSlotFilter(NODE_CLI.slot || env.arg("slot", env.get("QINGXIANG_SLOT") || ""));
  const makeupDate = NODE_CLI.makeupDate || String(env.arg("makeup_date", env.get("QINGXIANG_MAKEUP_DATE") || "")).trim();
  const makeupMethodRaw = NODE_CLI.makeupMethod || String(env.arg("makeup_method", env.get("QINGXIANG_MAKEUP_METHOD") || "balance")).trim().toLowerCase();
  const makeupMethod = makeupMethodRaw === "card" ? "card" : "balance";
  const dryRun = NODE_CLI.dryRun || parseBool(env.get("QINGXIANG_DRY_RUN"), false);
  const force = NODE_CLI.force || parseBool(env.get("QINGXIANG_FORCE"), false);

  let accounts = [];

  // 1) Loon 插件 [Argument] accounts
  const argAcc = env.arg("accounts", "");
  if (argAcc) accounts = parseAccountsString(argAcc);

  // 2) Node 配置文件（--config / QINGXIANG_CONFIG / local/qingxiang_accounts.json）
  if (!accounts.length && NODE_RT) {
    try {
      const fileArr = NODE_RT.readAccountsFile(NODE_CLI.config);
      if (fileArr) {
        accounts = fileArr
          .filter((it) => it && it.email && it.password)
          .map((it, idx) => ({
            label: String(it.label || `账号${idx + 1}`),
            email: String(it.email).trim(),
            password: String(it.password),
          }));
      }
    } catch (e) {
      console.log(`[Qingxiang] 读取配置文件失败: ${e?.message || e}`);
    }
  }

  // 3) QX / BoxJs / Node KV 或环境变量 JSON/分隔字符串
  if (!accounts.length) {
    const raw = env.arg("qingxiang_accounts", "") || env.get("QINGXIANG_ACCOUNTS") || "";
    if (raw) accounts = parseAccountsString(raw);
  }

  // 4) 分项 KV / 环境变量兜底（支持 1~20 个账号）
  if (!accounts.length) {
    for (let i = 1; i <= 20; i += 1) {
      const email = String(env.arg(`qingxiang_email${i}`, "") || env.get(`QINGXIANG_EMAIL${i}`) || "").trim();
      const password = String(env.arg(`qingxiang_password${i}`, "") || env.get(`QINGXIANG_PASSWORD${i}`) || "");
      if (email && password) accounts.push({ label: `账号${i}`, email, password });
    }
  }

  accounts = accounts.map((a, idx) => ({ ...a, index: idx + 1 }));

  if (slotFilter) {
    accounts = accounts.filter((a) => slotFilter.has(a.index));
  }

  return {
    accounts,
    jitterMax,
    notifyOn,
    autoMakeup,
    maxAutoMakeupDays,
    maxAutoMakeupCost,
    paybackDays,
    perRun,
    flushHour,
    slotFilter,
    makeupDate,
    makeupMethod,
    dryRun,
    force,
  };
}

async function apiReq(path, { method = "GET", token = "", body, timeout = 15000 } = {}) {
  const url = path.startsWith("http") ? path : `${BASE}${path}`;
  const headers = {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const req = { url, method, headers, timeout };
  if (body !== undefined) req.body = body;
  const resp = await env.http(req);
  let data = null;
  try { data = JSON.parse(resp.body || "{}"); } catch { data = null; }
  return {
    status: Number(resp.status || 0),
    headers: resp.headers || {},
    json: data,
    raw: resp.body || "",
  };
}

function loadTokenCache(email) {
  const raw = kvGet(`qx_ai_tok_${keyHash(email)}`);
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
    expires_at: Date.now() + Math.max(300, expiresIn - 300) * 1000,
  };
  kvSet(`qx_ai_tok_${keyHash(email)}`, JSON.stringify(rec));
}

function clearTokenCache(email) {
  kvSet(`qx_ai_tok_${keyHash(email)}`, null);
}

function getLocalCheckinDate(email) {
  return String(kvGet(`qx_ai_day_${keyHash(email)}`) || "").trim();
}

function setLocalCheckinDate(email, dateStr) {
  if (dateStr) kvSet(`qx_ai_day_${keyHash(email)}`, dateStr);
}

function getDailyFailCount(email, dateStr) {
  const raw = kvGet(`qx_ai_fail_${keyHash(email)}`);
  if (!raw) return 0;
  try {
    const obj = JSON.parse(raw);
    return obj && obj.date === dateStr ? Number(obj.count || 0) : 0;
  } catch {
    return 0;
  }
}

function bumpDailyFailCount(email, dateStr) {
  const next = getDailyFailCount(email, dateStr) + 1;
  kvSet(`qx_ai_fail_${keyHash(email)}`, JSON.stringify({ date: dateStr, count: next }));
  return next;
}

function clearDailyFailCount(email) {
  kvSet(`qx_ai_fail_${keyHash(email)}`, null);
}

function getDailyMakeupSpent(email, dateStr) {
  const raw = kvGet(`qx_ai_mkcost_${keyHash(email)}`);
  if (!raw) return 0;
  try {
    const obj = JSON.parse(raw);
    const val = obj && obj.date === dateStr ? parseFiniteNum(obj.spent) : 0;
    return val !== null && val >= 0 ? val : 0;
  } catch {
    return 0;
  }
}

function addDailyMakeupSpent(email, dateStr, delta) {
  const d = parseFiniteNum(delta);
  if (d === null || d <= 0) return getDailyMakeupSpent(email, dateStr);
  const next = Number((getDailyMakeupSpent(email, dateStr) + d).toFixed(4));
  kvSet(`qx_ai_mkcost_${keyHash(email)}`, JSON.stringify({ date: dateStr, spent: next }));
  return next;
}

async function loginAccount(acc) {
  const res = await apiReq("/auth/login", {
    method: "POST",
    body: { email: acc.email, password: acc.password },
  });
  if (res.status === 200 && res.json && res.json.code === 0 && res.json.data?.access_token) {
    saveTokenCache(acc.email, res.json.data);
    return res.json.data.access_token;
  }
  const msg = res.json?.message || res.raw.slice(0, 140) || `HTTP ${res.status}`;
  throw new Error(`登录失败: ${msg}`);
}

async function ensureToken(acc, forceFresh = false) {
  const cached = forceFresh ? null : loadTokenCache(acc.email);
  if (cached && cached.access_token) {
    if (Date.now() < Number(cached.expires_at || 0)) {
      return cached.access_token;
    }
    if (cached.refresh_token) {
      const ref = await apiReq("/auth/refresh", {
        method: "POST",
        body: { refresh_token: cached.refresh_token },
      });
      if (ref.status === 200 && ref.json && ref.json.code === 0 && ref.json.data?.access_token) {
        saveTokenCache(acc.email, {
          access_token: ref.json.data.access_token,
          refresh_token: ref.json.data.refresh_token || cached.refresh_token,
          expires_in: ref.json.data.expires_in,
        });
        return ref.json.data.access_token;
      }
    }
  }
  return loginAccount(acc);
}

async function authedReq(acc, state, path, opts = {}) {
  let res = await apiReq(path, { ...opts, token: state.token });
  if (res.status === 401) {
    clearTokenCache(acc.email);
    state.token = await ensureToken(acc, true);
    res = await apiReq(path, { ...opts, token: state.token });
  }
  return res;
}

function fmtUsd(v) {
  const n = Number(v);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : "$?";
}

async function alignKoiWindowBoundary(serverOffsetMs) {
  // 防设备时钟偏快打进旧 3 小时锦鲤窗口尾巴（如 02:59:55）：用实时偏移算此刻服务端时间，距下一个 3h 整点 <= 15s 则补睡跨过 +1.2s
  if (serverOffsetMs === null) return false;
  const nowSrvMs = Date.now() + serverOffsetMs;
  const threeHoursMs = 3 * 3600 * 1000;
  const bjMs = nowSrvMs + 8 * 3600 * 1000;
  const inWindowMs = ((bjMs % threeHoursMs) + threeHoursMs) % threeHoursMs;
  const toNextBoundaryMs = threeHoursMs - inWindowMs;
  if (toNextBoundaryMs > 0 && toNextBoundaryMs <= 15000) {
    const waitMs = Math.min(toNextBoundaryMs + 1200, 17000);
    console.log(`[Qingxiang] 服务端校时距新锦鲤窗口剩 ${(toNextBoundaryMs / 1000).toFixed(1)}s，等待 ${(waitMs / 1000).toFixed(1)}s 跨过整点再签`);
    await sleep(waitMs);
    return true;
  }
  return false;
}

async function doMakeupDate(acc, state, dateStr, method) {
  const res = await authedReq(acc, state, "/check-in/makeup", {
    method: "POST",
    body: { date: dateStr, method },
  });
  if (res.status === 200 && res.json && res.json.code === 0) {
    return { ok: true, data: res.json.data || {} };
  }
  const msg = res.json?.message || res.raw.slice(0, 120) || `HTTP ${res.status}`;
  return { ok: false, error: msg };
}

function pickLatestHistoryRecord(items) {
  if (!Array.isArray(items) || !items.length) return null;
  let best = null;
  for (const it of items) {
    const d = String(it?.check_in_date || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    if (!best || d > best.date) {
      best = { date: d, streak: parseFiniteNum(it?.streak) ?? 0 };
    }
  }
  return best;
}

async function maybeAutoMakeup(acc, state, st, cfg, srvDate) {
  const logs = [];
  const maxCost = Number(cfg.maxAutoMakeupCost ?? 10);

  // A) 显式手动指定补签日期（仅当用户明确指定 --makeup-method card 时才允许用付费补签卡，否则默认走 balance）
  if (cfg.makeupDate) {
    const method = cfg.makeupMethod === "card" ? "card" : "balance";
    const cost = parseFiniteNum(st.makeup_balance_cost);
    if (method === "balance") {
      if (cost === null || cost < 0) {
        logs.push(`补签${cfg.makeupDate}已拦截(服务端未返回有效单价)`);
        return { madeUp: false, incomplete: false, alert: true, logs };
      }
      const spentToday = getDailyMakeupSpent(acc.email, srvDate);
      if (!cfg.force && (cost > maxCost || spentToday + cost > maxCost)) {
        logs.push(`补签${cfg.makeupDate}已拦截(单价${fmtUsd(cost)}/当日已花${fmtUsd(spentToday)}超封顶${fmtUsd(maxCost)}，加 --force 可覆盖)`);
        return { madeUp: false, incomplete: false, alert: true, logs };
      }
    } else if ((parseFiniteNum(st.makeup_cards) ?? 0) <= 0) {
      logs.push(`补签${cfg.makeupDate}失败(无可用补签卡)`);
      return { madeUp: false, incomplete: false, alert: true, logs };
    }
    if (cfg.dryRun) {
      logs.push(`[演练]将补签 ${cfg.makeupDate} (${method === "card" ? "付费补签卡" : `余额${fmtUsd(cost)}`})`);
      return { madeUp: false, incomplete: false, alert: false, logs };
    }
    const balBefore = parseFiniteNum(st.balance);
    const mr = await doMakeupDate(acc, state, cfg.makeupDate, method);
    if (mr.ok) {
      if (method === "balance") {
        let actualCost = cost;
        const postSt = await authedReq(acc, state, "/check-in/status");
        const balAfter = postSt.status === 200 && postSt.json?.code === 0 ? parseFiniteNum(postSt.json.data?.balance) : null;
        if (balBefore !== null && balAfter !== null && balBefore >= balAfter) {
          actualCost = Number((balBefore - balAfter).toFixed(4));
        }
        addDailyMakeupSpent(acc.email, srvDate, actualCost);
        logs.push(`补签${cfg.makeupDate}(-${fmtUsd(actualCost)})成功`);
      } else {
        logs.push(`补签${cfg.makeupDate}(卡)成功`);
      }
      return { madeUp: true, incomplete: false, alert: false, logs };
    }
    logs.push(`补签${cfg.makeupDate}失败(${mr.error})`);
    return { madeUp: false, incomplete: false, alert: true, logs };
  }

  // B) 自动防断签：仅当今日未签、已断签、站点允许补签且开启 auto_makeup；严禁自动消耗付费补签卡！
  if (!cfg.autoMakeup || st.checked_in_today === true || st.streak_broken !== true || st.makeup_enabled !== true) {
    return { madeUp: false, incomplete: false, alert: false, logs };
  }

  const siteMaxDays = parseFiniteNum(st.makeup_max_days);
  if (siteMaxDays === null || siteMaxDays <= 0) {
    return { madeUp: false, incomplete: false, alert: false, logs };
  }

  // Fail-Closed：服务端单价字段缺失/非法时绝不回落默认值，直接拦截防击穿封顶
  const initCost = parseFiniteNum(st.makeup_balance_cost);
  const initBal = parseFiniteNum(st.balance);
  if (initCost === null || initCost < 0 || initBal === null || initBal < 0) {
    logs.push("断签但服务端未返回有效补签单价/余额，已安全跳过自动补签");
    return { madeUp: false, incomplete: false, alert: true, logs };
  }

  const histRes = await authedReq(acc, state, "/check-in/history?page=1&page_size=10");
  if (histRes.status !== 200 || !histRes.json || histRes.json.code !== 0) {
    return { madeUp: false, incomplete: false, alert: false, logs };
  }
  const latest = pickLatestHistoryRecord(histRes.json.data?.items || []);
  if (!latest) return { madeUp: false, incomplete: false, alert: false, logs };

  const missing = listDatesBetween(latest.date, srvDate);
  const maxAllowed = Math.min(Math.floor(siteMaxDays), cfg.maxAutoMakeupDays);

  if (!missing.length) return { madeUp: false, incomplete: false, alert: false, logs };
  if (missing.length > maxAllowed) {
    logs.push(`断签${missing.length}天(超自动余额补签上限${maxAllowed}天，不自动动用付费补签卡，跳过)`);
    return { madeUp: false, incomplete: false, alert: true, logs };
  }

  const baseReward = parseFiniteNum(st.base_reward) ?? 5;
  const bonusPct = parseFiniteNum(st.streak_bonus_percent) ?? 5;
  const dailyBonusStep = baseReward * (bonusPct / 100);
  const dailyExtraGain = dailyBonusStep * (latest.streak + missing.length);
  const paybackGain = dailyExtraGain * cfg.paybackDays;

  const spentBeforeRun = getDailyMakeupSpent(acc.email, srvDate);
  const estBalanceCost = missing.length * initCost;

  if (initCost > maxCost || spentBeforeRun + estBalanceCost > maxCost) {
    logs.push(`断签${missing.length}天但余额估费${fmtUsd(estBalanceCost)}(当日已花${fmtUsd(spentBeforeRun)})超封顶${fmtUsd(maxCost)}，熔断跳过`);
    return { madeUp: false, incomplete: false, alert: true, logs };
  }
  if (initBal < estBalanceCost) {
    logs.push(`断签${missing.length}天但余额不足(${fmtUsd(initBal)}<${fmtUsd(estBalanceCost)})，不自动动用付费补签卡`);
    return { madeUp: false, incomplete: false, alert: true, logs };
  }
  if (paybackGain < estBalanceCost) {
    logs.push(`断签${missing.length}天(原连签${latest.streak}天，估费${fmtUsd(estBalanceCost)}高于${cfg.paybackDays}日增量${fmtUsd(paybackGain)}，跳过)`);
    return { madeUp: false, incomplete: false, alert: false, logs };
  }

  if (cfg.dryRun) {
    logs.push(`[演练]可自动余额补签 ${missing.join(",")} (仅用余额不动卡；原连签${latest.streak}天，实时单价${fmtUsd(initCost)}/封顶${fmtUsd(maxCost)}，估扣${fmtUsd(estBalanceCost)}，日增~${fmtUsd(dailyExtraGain)})`);
    return { madeUp: false, incomplete: false, alert: false, logs };
  }

  let curBal = initBal;
  let curCost = initCost;
  let spentToday = spentBeforeRun;
  let madeUpCount = 0;
  let latestStatus = null;

  for (let idx = 0; idx < missing.length; idx += 1) {
    const d = missing[idx];
    // 多天补签时，每补完 1 天必须重查实时单价与余额；重查失败直接 fail-closed 停手
    if (idx > 0) {
      const refRes = await authedReq(acc, state, "/check-in/status");
      if (refRes.status !== 200 || !refRes.json || refRes.json.code !== 0 || !refRes.json.data) {
        logs.push(`补签${d}前重查单价失败，已安全熔断`);
        break;
      }
      latestStatus = refRes.json.data;
      const nextCost = parseFiniteNum(refRes.json.data.makeup_balance_cost);
      const nextBal = parseFiniteNum(refRes.json.data.balance);
      if (nextCost === null || nextCost < 0 || nextBal === null || nextBal < 0) {
        logs.push(`补签${d}实时单价非法，已安全熔断`);
        break;
      }
      curCost = nextCost;
      curBal = nextBal;
    }

    if (curCost > maxCost || spentToday + curCost > maxCost) {
      logs.push(`补签${d}已熔断(实时单价${fmtUsd(curCost)}，当日累计将超封顶${fmtUsd(maxCost)})`);
      break;
    }
    if (curBal < curCost) {
      logs.push(`补签${d}余额不足(${fmtUsd(curBal)}<${fmtUsd(curCost)})`);
      break;
    }
    if (spentToday - spentBeforeRun + curCost > paybackGain) {
      logs.push(`补签${d}已熔断(涨价后累计将超${cfg.paybackDays}日回本线${fmtUsd(paybackGain)})`);
      break;
    }

    const mr = await doMakeupDate(acc, state, d, "balance");
    if (!mr.ok) {
      logs.push(`补签${d}失败(${mr.error})`);
      break;
    }
    madeUpCount += 1;

    // 实测扣款差额入账当日封顶账本，同时缓存本次状态供后续直接复用（省一次多余请求）
    let actualDeducted = curCost;
    const postRes = await authedReq(acc, state, "/check-in/status");
    if (postRes.status === 200 && postRes.json?.code === 0 && postRes.json.data) {
      latestStatus = postRes.json.data;
      const postBal = parseFiniteNum(postRes.json.data.balance);
      if (postBal !== null && curBal >= postBal) {
        actualDeducted = Number((curBal - postBal).toFixed(4));
        curBal = postBal;
      } else {
        curBal = Math.max(0, curBal - curCost);
      }
    } else {
      curBal = Math.max(0, curBal - curCost);
    }
    spentToday = addDailyMakeupSpent(acc.email, srvDate, actualDeducted);
    logs.push(`余额补签${d}(-${fmtUsd(actualDeducted)})`);
    if (idx + 1 < missing.length) await sleep(350);
  }

  const incomplete = madeUpCount > 0 && madeUpCount < missing.length;
  return { madeUp: madeUpCount > 0, incomplete, alert: incomplete, latestStatus, logs };
}

async function processAccount(acc, cfg, bjToday) {
  const tag = `${acc.label}(${maskEmail(acc.email)})`;
  const state = { token: await ensureToken(acc) };

  let stRes = await authedReq(acc, state, "/check-in/status");
  if (stRes.status !== 200 || !stRes.json || stRes.json.code !== 0) {
    throw new Error(`查询签到状态失败: ${stRes.json?.message || `HTTP ${stRes.status}`}`);
  }
  let st = stRes.json.data || {};
  let serverDateMs = parseServerDateMs(stRes.headers);
  let serverOffsetMs = serverDateMs !== null ? (serverDateMs - Date.now()) : null;

  // 若用户手动设为 00:00 触发且设备偏快导致服务端仍在 23:59:45~59，先跨过零点重拉新一天状态
  if (!cfg.dryRun && serverOffsetMs !== null) {
    const srvBj = getBeijingFromMs(Date.now() + serverOffsetMs);
    if (srvBj.hour === 23 && srvBj.minute === 59 && srvBj.second >= 45) {
      const waited = await alignKoiWindowBoundary(serverOffsetMs);
      if (waited) {
        const stNew = await authedReq(acc, state, "/check-in/status");
        if (stNew.status === 200 && stNew.json?.code === 0 && stNew.json.data) {
          st = stNew.json.data;
          serverDateMs = parseServerDateMs(stNew.headers);
          if (serverDateMs !== null) serverOffsetMs = serverDateMs - Date.now();
        }
      }
    }
  }

  const srvDate = /^\d{4}-\d{2}-\d{2}$/.test(String(st.check_in_date || "").trim())
    ? String(st.check_in_date).trim()
    : (serverOffsetMs !== null ? getBeijingFromMs(Date.now() + serverOffsetMs).date : bjToday);

  if (st.enabled === false) {
    const line = `${tag}: 站点已关闭签到功能`;
    console.log(`[Qingxiang] ${line}`);
    return { ok: false, didCheckin: false, koiWon: false, alert: true, line };
  }

  // 1) 智能余额补签 / 手动指定补签（复用补签后的最新 status，避免重复请求）
  const mk = await maybeAutoMakeup(acc, state, st, cfg, srvDate);
  if (mk.latestStatus) {
    st = mk.latestStatus;
  } else if (mk.madeUp) {
    const stRes2 = await authedReq(acc, state, "/check-in/status");
    if (stRes2.status === 200 && stRes2.json?.code === 0 && stRes2.json.data) {
      st = stRes2.json.data;
    }
  }

  const mkPrefix = mk.logs.length ? `${mk.logs.join("、")}；` : "";

  // 若多天补签半途熔断未补齐：不急于签今日覆盖缺口，立即推送告警由人工决策
  if (mk.incomplete) {
    const line = `${tag}: ${mkPrefix}未补齐全部缺口，已暂缓今日签到防覆盖历史，请检查余额/单价`;
    console.log(`[Qingxiang] ${line}`);
    return { ok: false, didCheckin: false, koiWon: false, alert: true, line };
  }

  // 2) 检查是否已签到
  if (st.checked_in_today === true) {
    setLocalCheckinDate(acc.email, srvDate);
    clearDailyFailCount(acc.email);
    const line = `${tag}: ${mkPrefix}今日已签 | 连签${st.current_streak}天 | 余额${fmtUsd(st.balance)}`;
    console.log(`[Qingxiang] ${line}`);
    return { ok: true, didCheckin: false, alreadyChecked: true, koiWon: false, alert: mk.alert, line };
  }

  if (cfg.dryRun) {
    const line = `${tag}: ${mkPrefix}[演练]待签(预计+${fmtUsd(st.today_reward)}) | 当前连签${st.current_streak}天 | 余额${fmtUsd(st.balance)}`;
    console.log(`[Qingxiang] ${line}`);
    return { ok: true, didCheckin: true, koiWon: false, alert: mk.alert, line };
  }

  // 3) 服务端整点边界守卫（用动态偏移量算当前服务端时刻，补签后若已跨过整点则零等待直签）
  await alignKoiWindowBoundary(serverOffsetMs);

  // 4) 执行每日签到（同步触发每 3 小时锦鲤抽奖）
  const ckRes = await authedReq(acc, state, "/check-in", { method: "POST" });
  if (ckRes.status !== 200 || !ckRes.json || ckRes.json.code !== 0) {
    const msg = ckRes.json?.message || ckRes.raw.slice(0, 140) || `HTTP ${ckRes.status}`;
    throw new Error(`签到失败: ${msg}`);
  }

  const cd = ckRes.json.data || {};
  setLocalCheckinDate(acc.email, srvDate);
  clearDailyFailCount(acc.email);

  if (cd.already_checked_in) {
    const line = `${tag}: ${mkPrefix}今日已签 | 余额${fmtUsd(cd.balance ?? st.balance)}`;
    console.log(`[Qingxiang] ${line}`);
    return { ok: true, didCheckin: false, alreadyChecked: true, koiWon: false, alert: mk.alert, line };
  }

  const reward = cd.reward_amount ?? st.today_reward ?? 0;
  const streak = cd.current_streak ?? cd.streak ?? ((st.current_streak || 0) + 1);
  const newBal = cd.balance ?? (Number(st.balance || 0) + Number(reward || 0));
  const koi = cd.koi_win && cd.koi_win.won ? cd.koi_win : null;

  let koiText = "";
  if (koi) {
    const seqPart = koi.day_seq && koi.quota ? ` (今日第${koi.day_seq}/${koi.quota}名)` : "";
    koiText = ` | 🐟锦鲤中奖+${fmtUsd(koi.amount)}${seqPart}!`;
  }

  const line = `${tag}: ${mkPrefix}签到+${fmtUsd(reward)} | 连签${streak}天 | 余额${fmtUsd(newBal)}${koiText}`;
  console.log(`[Qingxiang] ${line}`);
  return { ok: true, didCheckin: true, koiWon: Boolean(koi), koi, alert: mk.alert, line };
}

async function dispatchNotify(title, sub, body) {
  env.notify(title, sub, body);
  if (!env.isNode) return;
  const fullTitle = sub ? `${title} · ${sub}` : title;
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
          console.log(`[Qingxiang] sendNotify 推送失败: ${e?.message || e}`);
        }
      }
    }
  }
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
      console.log(`[Qingxiang][${tag}] 推送失败: ${e?.message || e}`);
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
    await postJson(webhook, { title: fullTitle, text: body, msgtype: "text", content: { text: `${fullTitle}\n${body}` } }, "Webhook");
  }
}

function rotateAccountsByDay(list, dayIndex) {
  if (!Array.isArray(list) || list.length <= 1) return list.slice();
  const offset = ((dayIndex % list.length) + list.length) % list.length;
  return list.slice(offset).concat(list.slice(0, offset));
}

async function run() {
  const startMs = Date.now();
  // iOS 端软截止时间（150s，低于 Loon timeout=180s，确保超时前完整发通知并调 $done）
  const softBudgetMs = env.isNode ? 600000 : 150000;
  const cfg = loadConfig();
  const bj = getBeijingNow();

  if (!cfg.accounts.length) {
    const tip = "未配置账号：Loon 请在插件 accounts 参数填写 email:password（多号用分号或换行分隔）；QX 请配置 qingxiang_accounts；Node/青龙请配置 local/qingxiang_accounts.json 或 QINGXIANG_ACCOUNTS";
    console.log(`[Qingxiang] ${tip}`);
    const lastWarn = String(kvGet("qx_ai_noacc_warn_day") || "");
    if (cfg.notifyOn && lastWarn !== bj.date) {
      kvSet("qx_ai_noacc_warn_day", bj.date);
      await dispatchNotify("轻享AI 签到", "未配置账号", tip);
    }
    return env.done();
  }

  // 按日轮转起始账号：避免列表靠后的账号长期挤在末窗口
  const ordered = cfg.slotFilter ? cfg.accounts.slice() : rotateAccountsByDay(cfg.accounts, bj.dayIndex);

  // 决定本次窗口目标数量：末窗口(默认 >=21:00)自动兜底签完当日剩余未签号，绝不断签
  const isFlushWindow = cfg.perRun > 0 && bj.hour >= cfg.flushHour;
  // 23点最终抢救窗口：解除白天“连续失败>=2次”的熔断限制，对未签号做睡前最后一次免费抢救
  const isFinalRescueWindow = cfg.perRun > 0 && bj.hour >= 23;
  const targetQuota = (cfg.perRun <= 0 || isFlushWindow || cfg.makeupDate) ? ordered.length : cfg.perRun;

  const useLocalSkip = !cfg.force && !cfg.dryRun && !cfg.makeupDate && cfg.perRun > 0;
  const candidates = useLocalSkip
    ? ordered.filter((a) => getLocalCheckinDate(a.email) !== bj.date && (isFinalRescueWindow || getDailyFailCount(a.email, bj.date) < 2))
    : ordered.slice();

  if (!candidates.length) {
    console.log(`[Qingxiang] ${bj.date} ${String(bj.hour).padStart(2, "0")}:${String(bj.minute).padStart(2, "0")} 全部 ${cfg.accounts.length} 个账号今日均已处理，本窗口静默跳过`);
    return env.done();
  }

  // 锦鲤窗口极小抖动（默认 0~3s，保证开闸第一时间抢名额）
  if (cfg.jitterMax > 0 && !cfg.dryRun) {
    const delayMs = Math.floor(Math.random() * cfg.jitterMax * 1000);
    if (delayMs > 0) {
      console.log(`[Qingxiang] 窗口微抖动等待 ${(delayMs / 1000).toFixed(2)}s`);
      await sleep(delayMs);
    }
  }

  const results = [];
  let effectiveSigned = 0;
  let truncatedByBudget = false;

  for (let i = 0; i < candidates.length; i += 1) {
    if (effectiveSigned >= targetQuota) break;
    if (Date.now() - startMs >= softBudgetMs) {
      truncatedByBudget = true;
      console.log(`[Qingxiang] 已达软时间预算(${Math.round(softBudgetMs / 1000)}s)，提前汇总已完成结果，剩余号留待下窗口`);
      break;
    }
    const acc = candidates[i];
    if (i > 0) {
      await sleep(600 + Math.floor(Math.random() * 800));
    }
    try {
      const r = await processAccount(acc, cfg, bj.date);
      results.push(r);
      if (r.didCheckin) effectiveSigned += 1;
    } catch (err) {
      const fails = bumpDailyFailCount(acc.email, bj.date);
      const failNote = fails >= 2 ? "(今日已连续失败2次，后续窗口自动跳过)" : "";
      const line = `${acc.label}(${maskEmail(acc.email)}): 失败 - ${err?.message || String(err)}${failNote}`;
      console.log(`[Qingxiang] ${line}`);
      results.push({ ok: false, didCheckin: false, koiWon: false, alert: true, line });
    }
  }

  if (!results.length) return env.done();

  const okCount = results.filter((r) => r.ok).length;
  const koiCount = results.filter((r) => r.koiWon).length;
  const hasAlert = truncatedByBudget || results.some((r) => r.alert);
  const remainingLocal = cfg.accounts.filter((a) => getLocalCheckinDate(a.email) !== bj.date).length;

  let title = "轻享AI 签到";
  let sub = "";
  if (koiCount > 0) {
    title = "🐟 轻享AI 锦鲤中奖!";
    sub = `中锦鲤 ${koiCount} 份 · 本轮 ${okCount}/${results.length}`;
  } else if (results.length === 1) {
    sub = okCount === 1
      ? (remainingLocal > 0 ? `本窗口完成(今日剩${remainingLocal}号待下窗口)` : "今日全部完成")
      : "需关注/执行失败";
  } else {
    sub = `成功 ${okCount}/${results.length}${remainingLocal > 0 ? ` · 剩${remainingLocal}号` : " · 今日全清"}${truncatedByBudget ? "(超时保护截断)" : ""}`;
  }

  const shouldNotify = koiCount > 0 || okCount < results.length || hasAlert || (cfg.notifyOn && (effectiveSigned > 0 || cfg.dryRun || Boolean(cfg.makeupDate)));
  if (shouldNotify) {
    await dispatchNotify(title, sub, results.map((r) => r.line).join("\n"));
  }
  return env.done();
}

run().catch(async (err) => {
  const msg = err?.message || String(err);
  console.log(`[Qingxiang] 未捕获异常: ${msg}`);
  try {
    await dispatchNotify("轻享AI 签到异常", "运行中断", msg);
  } catch {}
  return env.done();
});
