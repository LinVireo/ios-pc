/**
 * 轻享AI (gogogo.aiqingxiang.xyz · Sub2API) 一稿四端合一多账号签到 & 3小时锦鲤卡点
 * 适用平台：Loon / Quantumult X / Surge / 青龙 & 本机 Node.js（零第三方依赖）
 *
 * 源码模块结构（经 tools/build_script.py 编为单一产物）：
 *   01_config.js    — 跨平台参数解析、账号解析与严格校验（slot/per_run/makeup_date fail-closed）
 *   02_store.js     — 状态契约（STATE_KEYS + schema v1 + Node 原子写盘/失败不污染内存 + 显式 persist）
 *   03_api.js       — 错误分类与脱敏（ClassifiedError/redactText）、HTTP 封装、服务端校时与 Token 续期
 *   04_makeup.js    — 补签纯决策 planMakeup() + 执行 executeMakeup()（禁自动动卡、写盘失败停手、双差对账）
 *   05_scheduler.js — 北京时间/整点对齐、按日轮转与纯规划 planWindow()（8 个锦鲤窗口动态均摊）
 *   06_main.js      — 单号流程、纯报告 buildReport()、通知派发与 run(deps) 组合根
 *
 * 特性：
 * - 免 MITM、零验证码、无需节点/设备隔离：邮箱+密码直登，自动持久化 access_token / refresh_token 并静默续期
 * - 锦鲤 3 小时窗口卡点（北京时间 00/03/06/09/12/15/18/21 共 8 段，每段 3 名额，3% 概率）：
 *   1. 默认 cron `1 0,3,6,9,12,15,18,21,23 * * *` 覆盖全天 8 个锦鲤窗口 + 23:01 睡前抢救
 *   2. per_run 默认 auto（Loon/QX；Node/青龙默认 0 全签）= 按“剩余未签号 / 剩余锦鲤窗口数（不含 23 点抢救槽）”动态均摊，未尝试优先，按账号续跑，已满额窗口不重复执行
 *   3. 21:01 末窗口与 23:01 抢救窗口在时间预算内处理剩余未签号；网络类瞬时失败不计熔断，429/503 或连续网络异常暂停整轮
 * - 智能余额防断签补签（auto_makeup）：
 *   1. 严禁自动消耗付费补签卡（card），自动补签仅允许使用签到所得虚拟余额（balance）
 *   2. 默认余额硬封顶 $10（auto_makeup_max_cost）且默认仅自动救昨日单日漏签（auto_makeup_max_days=1）
 *   3. Fail-Closed 单价校验 + 账本写盘先落盘后改内存 + 双差对账 + 3 日回本线校验
 * - 锦鲤中奖强制高亮喜报：解析 koi_win { won, amount, day_seq, quota }，中奖必推；日常常规成功默认静默（可开 notify）
 *
 * 参数降级链：
 * 1. Loon 插件 [Argument]：accounts 支持 `email:pass;email2:pass2`（换行/分号分隔）或 JSON 数组
 * 2. Node 配置文件：--config <path> / QINGXIANG_CONFIG / local/qingxiang_accounts.json
 * 3. QX / BoxJs / Node KV 与环境变量：
 *    - qingxiang_accounts / QINGXIANG_ACCOUNTS（JSON 数组或 `email:pass;...`）
 *    - 分项键 qingxiang_emailN / qingxiang_passwordN 从 1 起扫描，连续 100 个空位停止；稀疏列表请用 JSON 数组
 *    - 手机端显式 [] 停用并阻止备份回退；留空保留重导后从本地备份恢复的兼容行为
 * 4. Node / 青龙 CLI：
 *    node scripts/checkin/qingxiang-checkin.js [--config local/qingxiang_accounts.json] [--all | --per-run auto|0|N] [--flush-hour 21] [--slot 1,2] [--auto-makeup | --no-auto-makeup] [--max-makeup-cost 10] [--max-makeup-days 1] [--makeup-date YYYY-MM-DD] [--makeup-method balance|card] [--jitter 3] [--dry-run] [--force] [--no-notify]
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
// ============================================================================
// Module 01: config — 跨平台参数解析、账号解析与严格校验（纯函数）
// ============================================================================

const BASE = "https://gogogo.aiqingxiang.xyz/api/v1";

function maskEmail(email) {
  const s = String(email || "").trim();
  const at = s.indexOf("@");
  if (at <= 1) return s ? "***" : "未知账号";
  const head = s.slice(0, Math.min(2, at));
  return `${head}***${s.slice(at)}`;
}

function parseBool(v, def = true) {
  if (v === undefined || v === null || v === "") return def;
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  return s !== "false" && s !== "0" && s !== "off" && s !== "no";
}

function parseFiniteNum(v) {
  // Fail-Closed：只接受 number 或十进制数字字符串（拒绝空白、[]、{}、布尔、十六进制、NaN、Infinity）
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const s = v.trim();
    if (!/^-?(0|[1-9]\d*)(\.\d+)?$/.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function parseNodeCli(argvList) {
  const out = {
    config: "",
    state: "",
    slot: "",
    perRunRaw: null,
    flushHourRaw: null,
    autoMakeup: null,
    maxMakeupCostRaw: null,
    maxMakeupDaysRaw: null,
    makeupDate: "",
    makeupMethod: "",
    jitterRaw: null,
    all: false,
    dryRun: false,
    force: false,
    noNotify: false,
    missingValue: "",
  };
  if (!Array.isArray(argvList)) return out;
  const VALUE_FLAGS = new Set([
    "--config", "--state", "--slot", "--per-run", "--flush-hour",
    "--max-makeup-cost", "--max-makeup-days", "--makeup-date", "--makeup-method", "--jitter",
  ]);
  for (let i = 0; i < argvList.length; i += 1) {
    const a = String(argvList[i] || "");
    if (a === "--dry-run") { out.dryRun = true; continue; }
    if (a === "--all") { out.all = true; continue; }
    if (a === "--force") { out.force = true; continue; }
    if (a === "--no-notify") { out.noNotify = true; continue; }
    if (a === "--auto-makeup") { out.autoMakeup = true; continue; }
    if (a === "--no-auto-makeup") { out.autoMakeup = false; continue; }
    if (VALUE_FLAGS.has(a)) {
      const next = argvList[i + 1];
      if (next === undefined || String(next).startsWith("--")) {
        out.missingValue = a;
        continue;
      }
      const val = String(next).trim();
      i += 1;
      if (a === "--config") out.config = val;
      else if (a === "--state") out.state = val;
      else if (a === "--slot") out.slot = val;
      else if (a === "--per-run") out.perRunRaw = val;
      else if (a === "--flush-hour") out.flushHourRaw = val;
      else if (a === "--max-makeup-cost") out.maxMakeupCostRaw = val;
      else if (a === "--max-makeup-days") out.maxMakeupDaysRaw = val;
      else if (a === "--makeup-date") out.makeupDate = val;
      else if (a === "--makeup-method") out.makeupMethod = val.toLowerCase();
      else if (a === "--jitter") out.jitterRaw = val;
    }
  }
  return out;
}

function parseAccountsString(raw, counts = {}) {
  const text = String(raw ?? "").trim();
  let entries;
  const json = Array.isArray(raw) || text.startsWith("[");
  if (json) {
    try { entries = Array.isArray(raw) ? raw : JSON.parse(text); }
    catch { throw new Error("账号 JSON 无效，未使用旧备份"); }
  } else {
    entries = text.split(/[\r\n;；]+/).map((s) => s.trim()).filter(Boolean);
  }
  const out = [];
  counts.invalid = 0;
  for (const entry of entries) {
    const m = json ? null : /^([^\s:|]+@[^\s:|]+)\s*[:|\s]\s*(.+)$/.exec(entry);
    const email = String((json ? entry?.email : m?.[1]) ?? "").trim();
    const pass = json ? entry?.password : m?.[2]?.trim();
    if (!/^[^\s@]+@[^\s@]+$/.test(email) || !pass) {
      counts.invalid += 1;
      continue;
    }
    out.push({ label: String((json && entry.label) || `账号${out.length + 1}`), email, password: String(pass) });
  }
  if (!out.length && (entries.length || !json)) throw new Error("账号列表无有效条目，未使用旧备份");
  return out;
}

function parseSlotFilter(raw) {
  const s = String(raw || "").trim();
  if (!s) return { set: null, invalid: [] };
  const set = new Set();
  const invalid = [];
  for (const part of s.split(/[,，\s]+/)) {
    if (!part) continue;
    const n = parseFiniteNum(part);
    if (n !== null && Number.isInteger(n) && n >= 1) set.add(n);
    else invalid.push(part);
  }
  return { set: set.size ? set : null, invalid };
}

function parsePerRunSpec(raw, isNode) {
  const s = String(raw ?? "").trim();
  const effective = s === "" ? (isNode ? "0" : "auto") : s;
  if (effective.toLowerCase() === "auto") {
    return { perRunMode: "auto", perRun: 1 };
  }
  const n = parseFiniteNum(effective);
  if (n !== null && Number.isInteger(n) && n >= 0) {
    return { perRunMode: "fixed", perRun: n };
  }
  throw new Error(`per_run 参数无效: ${effective}（只接受 auto、0 或正整数；已拒绝执行）`);
}

function loadConfig({ envObj, cli, nodeRt }) {
  if (cli.missingValue) {
    throw new Error(`参数 ${cli.missingValue} 缺少取值（已拒绝执行）`);
  }

  const readArg = (k, envKey, fallback) => {
    const v = envObj.arg(k, "");
    if (v !== undefined && v !== null && v !== "") return v;
    const e = envKey ? envObj.get(envKey) : "";
    if (e !== undefined && e !== null && e !== "") return e;
    return fallback;
  };

  const jitterVal = parseFiniteNum(cli.jitterRaw !== null ? cli.jitterRaw : readArg("jitter_max", "QINGXIANG_JITTER_MAX", "3"));
  const maxCap = envObj.isNode ? 120 : 20;
  const jitterMax = jitterVal !== null && jitterVal >= 0 ? Math.min(jitterVal, maxCap) : 3;

  // 默认仅异常/中奖告警或按平台插件参数决定
  const notifyDefault = envObj.isNode ? "true" : "false";
  const notifyOn = cli.noNotify ? false : parseBool(readArg("notify", "QINGXIANG_NOTIFY", notifyDefault), notifyDefault === "true");

  const autoMakeup = cli.autoMakeup !== null
    ? cli.autoMakeup
    : parseBool(readArg("auto_makeup", "QINGXIANG_AUTO_MAKEUP", "true"), true);

  // 默认仅自动补签昨日 1 天：杜绝未知阶梯涨价时的多天半途沉没成本
  const maxDaysVal = parseFiniteNum(cli.maxMakeupDaysRaw !== null ? cli.maxMakeupDaysRaw : readArg("auto_makeup_max_days", "QINGXIANG_AUTO_MAKEUP_MAX_DAYS", "1"));
  const maxAutoMakeupDays = maxDaysVal !== null && maxDaysVal >= 1 ? Math.min(Math.floor(maxDaysVal), 7) : 1;

  // 单号单日自动余额补签硬封顶（默认 $10）
  const maxCostVal = parseFiniteNum(cli.maxMakeupCostRaw !== null ? cli.maxMakeupCostRaw : readArg("auto_makeup_max_cost", "QINGXIANG_AUTO_MAKEUP_MAX_COST", "10"));
  const maxAutoMakeupCost = maxCostVal !== null && maxCostVal >= 0 ? maxCostVal : 10;

  const paybackVal = parseFiniteNum(readArg("auto_makeup_payback_days", "QINGXIANG_AUTO_MAKEUP_PAYBACK_DAYS", "3"));
  const paybackDays = paybackVal !== null && paybackVal >= 1 ? Math.min(paybackVal, 30) : 3;

  // per_run: Node 默认 0（全签），Loon/QX 默认 auto（动态铺满剩余锦鲤窗口）；非法值 fail-closed 报错
  const perRunSource = cli.all
    ? "0"
    : (cli.perRunRaw !== null ? cli.perRunRaw : readArg("per_run", "QINGXIANG_PER_RUN", ""));
  const { perRunMode, perRun } = parsePerRunSpec(perRunSource, envObj.isNode);

  const flushVal = parseFiniteNum(cli.flushHourRaw !== null ? cli.flushHourRaw : readArg("flush_hour", "QINGXIANG_FLUSH_HOUR", "21"));
  const flushHour = flushVal !== null && flushVal >= 0 && flushVal <= 23 ? Math.floor(flushVal) : 21;

  const slotRaw = cli.slot || String(readArg("slot", "QINGXIANG_SLOT", "")).trim();
  const slotParsed = parseSlotFilter(slotRaw);
  if (String(slotRaw || "").trim() && (!slotParsed.set || slotParsed.invalid.length)) {
    throw new Error(`slot 参数无效: ${String(slotRaw).trim()}（只接受逗号/空格分隔的正整数，如 1,3；已拒绝执行避免误签全部账号）`);
  }
  const slotFilter = slotParsed.set;

  const makeupDate = cli.makeupDate || String(readArg("makeup_date", "QINGXIANG_MAKEUP_DATE", "")).trim();
  if (makeupDate && !/^\d{4}-\d{2}-\d{2}$/.test(makeupDate)) {
    throw new Error(`makeup_date 参数无效: ${makeupDate}（应为 YYYY-MM-DD）`);
  }
  const makeupMethodRaw = cli.makeupMethod || String(readArg("makeup_method", "QINGXIANG_MAKEUP_METHOD", "balance")).trim().toLowerCase();
  if (makeupMethodRaw !== "balance" && makeupMethodRaw !== "card") {
    throw new Error(`makeup_method 参数无效: ${makeupMethodRaw}（只接受 balance 或 card）`);
  }
  const makeupMethod = makeupMethodRaw;
  const dryRun = cli.dryRun || parseBool(envObj.get("QINGXIANG_DRY_RUN"), false);
  const force = cli.force || parseBool(envObj.get("QINGXIANG_FORCE"), false);

  // 明确指定的列表（包括 []）优先于备份。错误输入不能触发另一组账号。
  let source = "";
  let raw = envObj.arg("accounts", "");
  if (Array.isArray(raw) || raw) source = "accounts";
  if (!source && nodeRt) {
    try { raw = nodeRt.readAccountsFile(cli.config); }
    catch { throw new Error("账号配置文件不可读或 JSON 无效，已停止"); }
    if (raw != null) source = "配置文件";
  }
  if (!source) {
    raw = envObj.arg("qingxiang_accounts", "") || envObj.get("QINGXIANG_ACCOUNTS");
    if (Array.isArray(raw) || raw) source = "qingxiang_accounts";
  }
  if (!source) {
    // $prefs 没有枚举接口。保留旧版稀疏键兼容，100 是连续空位数，不是账号总数。
    const parts = [];
    for (let i = 1, gap = 0; gap < 100; i += 1) {
      const email = String(envObj.arg(`qingxiang_email${i}`, "") || envObj.get(`QINGXIANG_EMAIL${i}`) || "").trim();
      const password = String(envObj.arg(`qingxiang_password${i}`, "") || envObj.get(`QINGXIANG_PASSWORD${i}`) || "");
      if (!email && !password) { gap += 1; continue; }
      gap = 0;
      parts.push({ label: `账号${i}`, email, password });
    }
    if (parts.length) { raw = parts; source = "分项键"; }
  }
  if (!source && !envObj.isNode && envObj.get(STATE_KEYS.backupDisabled()) !== "1") {
    raw = envObj.get(STATE_KEYS.accountsBackup());
    if (raw) source = "本地备份";
  }

  const counts = {};
  let accounts = source ? parseAccountsString(raw, counts) : [];
  const explicitEmpty = Boolean(source && accounts.length === 0);
  const accountsFromArgRaw = source === "accounts" && accounts.length && !counts.invalid
    ? (Array.isArray(raw) ? JSON.stringify(raw) : String(raw).trim()) : "";

  accounts = accounts.map((a, idx) => ({ ...a, index: idx + 1 }));

  if (slotFilter) {
    const total = accounts.length;
    const over = [...slotFilter].filter((n) => n > total);
    if (over.length) {
      throw new Error(`slot 编号超出账号总数: ${over.join(",")}（当前共 ${total} 个账号，已拒绝执行）`);
    }
    accounts = accounts.filter((a) => slotFilter.has(a.index));
  }

  // 按原列表编号解析 --slot，随后按与存储键一致的身份去重，重排不会串号。
  const unique = new Map();
  for (const acc of accounts) {
    const id = acc.email.toLowerCase();
    if (!unique.has(id)) unique.set(id, acc);
    else if (unique.get(id).password !== acc.password) throw new Error("同一账号存在冲突配置，请检查重复条目");
  }
  const accountStats = { source: source || "未配置", invalid: counts.invalid || 0, duplicates: accounts.length - unique.size };
  return {
    accounts: Array.from(unique.values()),
    accountStats,
    explicitEmpty,
    accountsFromArgRaw,
    perRun,
    perRunMode,
    silent: Boolean(cli.noNotify),
    jitterMax,
    notifyOn,
    autoMakeup,
    maxAutoMakeupDays,
    maxAutoMakeupCost,
    paybackDays,
    flushHour,
    slotFilter,
    makeupDate,
    makeupMethod,
    dryRun,
    force,
  };
}
// ============================================================================
// Module 02: store — 状态契约（KEYS + schema 版本 + Node 原子写盘/失败回滚 + 显式 persist）
// ============================================================================

const STATE_SCHEMA_VERSION = 1;

function keyHash(str) {
  let h = 2166136261;
  const s = String(str || "").toLowerCase();
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

const STATE_KEYS = {
  schema: () => "qx_ai_schema_v",
  accountsBackup: () => "qx_ai_accounts_bak",
  backupDisabled: () => "qx_ai_backup_disabled",
  progress: (email) => `qx_ai_progress_${keyHash(email)}`,
  pauseUntil: () => "qx_ai_pause_until",
  token: (email) => `qx_ai_tok_${keyHash(email)}`,
  checkinDate: (email) => `qx_ai_day_${keyHash(email)}`,
  dailyFail: (email) => `qx_ai_fail_${keyHash(email)}`,
  makeupCost: (email) => `qx_ai_mkcost_${keyHash(email)}`,
  noAccWarn: () => "qx_ai_noacc_warn_day",
  fuseWarn: () => "qx_ai_fuse_warn",
};

function createNodeRuntime(envObj, cli) {
  if (!envObj.isNode || typeof require !== "function") return null;
  try {
    const fs = require("node:fs");
    const path = require("node:path");
    const os = require("node:os");
    const scriptDir = typeof __dirname === "string" ? __dirname : process.cwd();
    const repoRoot = path.resolve(scriptDir, "..", "..");
    const localDir = path.join(repoRoot, "local");
    const statePath = cli.state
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

    // 先写盘再更新内存，写盘失败返回 false 且不污染内存 state（保证上层写后校验真实有效）
    const saveKey = (k, v) => {
      try {
        const disk = readDiskState();
        if (v === undefined || v === null) delete disk[k];
        else disk[k] = String(v);
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        const tmp = `${statePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
        fs.writeFileSync(tmp, JSON.stringify(disk, null, 2), "utf8");
        fs.renameSync(tmp, statePath);
        try { fs.chmodSync(statePath, 0o600); } catch {}
        state = disk;
        return true;
      } catch (e) {
        console.log(`[Qingxiang] 状态保存失败: ${e?.message || e}`);
        return false;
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
      statePath,
      get: (k) => (Object.prototype.hasOwnProperty.call(state, k) ? state[k] : undefined),
      set: (k, v) => saveKey(k, v),
      readAccountsFile,
    };
  } catch {
    return null;
  }
}

function createStore({ envObj, nodeRt, persist = true }) {
  const rawGet = (key) => {
    if (nodeRt) {
      const v = nodeRt.get(key);
      if (v !== undefined) return v;
    }
    return envObj.get(key);
  };

  const rawSet = (key, val) => {
    if (nodeRt) return Boolean(nodeRt.set(key, val));
    return envObj.set(key, val) !== false;
  };

  // 成功返回值和同步回读必须同时成立。只记录类别，不把键、原始值或底层异常写进日志。
  const warnings = new Set();
  const bizSet = (key, val, kind = "业务状态") => {
    if (!persist) return true;
    try {
      if (rawSet(key, val) && (val == null || rawGet(key) === val)) return true;
    } catch {}
    warnings.add(kind);
    return false;
  };

  const ensureSchema = () => {
    if (!persist) return;
    const target = String(STATE_SCHEMA_VERSION);
    if (String(rawGet(STATE_KEYS.schema()) || "") !== target) {
      bizSet(STATE_KEYS.schema(), target, "存储权限");
    }
  };

  const setAccountsBackup = (raw) => {
    if (!persist || nodeRt || !raw) return true;
    const text = String(raw).trim();
    if (rawGet(STATE_KEYS.accountsBackup()) !== text && !bizSet(STATE_KEYS.accountsBackup(), text, "列表备份")) return false;
    if (rawGet(STATE_KEYS.backupDisabled()) === "1") return bizSet(STATE_KEYS.backupDisabled(), "0", "备份标志");
    return true;
  };

  const disableBackup = () => bizSet(STATE_KEYS.backupDisabled(), "1", "备份标志");

  // 队列仅保存本地账号键下的时间/状态；不记录列表下标、邮箱或认证信息。
  const getProgress = (email, date) => {
    const raw = rawGet(STATE_KEYS.progress(email));
    if (!raw) return null;
    try {
      const item = JSON.parse(raw);
      if (item?.date === date && Number.isFinite(item.at)) return item;
    } catch {}
    return null;
  };
  const setProgress = (email, item) => bizSet(STATE_KEYS.progress(email), JSON.stringify(item), "调度进度");
  const getPauseUntil = () => Number(rawGet(STATE_KEYS.pauseUntil()) || 0);
  const setPauseUntil = (ms) => bizSet(STATE_KEYS.pauseUntil(), String(ms), "站点暂停时间");

  const getToken = (email) => {
    let raw;
    try { raw = rawGet(STATE_KEYS.token(email)); }
    catch { throw makeClassifiedError("登录态持久化读取失败，请检查存储权限", { category: "storage" }); }
    if (!raw) return null;
    try {
      const obj = JSON.parse(raw);
      if (typeof obj?.access_token === "string" || typeof obj?.refresh_token === "string") return obj;
    } catch {}
    console.log("[Qingxiang] 持久化登录态格式异常，无法复用");
    return null;
  };

  const setToken = (email, tok, nowMs = Date.now()) => {
    if (!tok || !tok.access_token) return false;
    const expiresIn = parseFiniteNum(tok.expires_in);
    const ttl = expiresIn !== null && expiresIn > 0 ? expiresIn : 86400;
    const skew = Math.min(60, ttl / 4);
    const rec = {
      access_token: tok.access_token,
      refresh_token: tok.refresh_token || "",
      expires_at: nowMs + Math.max(1, ttl - skew) * 1000,
    };
    return bizSet(STATE_KEYS.token(email), JSON.stringify(rec), "登录态");
  };

  const clearToken = (email) => bizSet(STATE_KEYS.token(email), null, "登录态");

  const getCheckinDate = (email) => String(rawGet(STATE_KEYS.checkinDate(email)) || "").trim();

  const setCheckinDate = (email, dateStr) => {
    if (!dateStr) return true;
    return bizSet(STATE_KEYS.checkinDate(email), dateStr);
  };

  const getDailyFailCount = (email, dateStr) => {
    const raw = rawGet(STATE_KEYS.dailyFail(email));
    if (!raw) return 0;
    try {
      const obj = JSON.parse(raw);
      return obj && obj.date === dateStr ? Number(obj.count || 0) : 0;
    } catch {
      return 0;
    }
  };

  const bumpDailyFailCount = (email, dateStr) => {
    const next = getDailyFailCount(email, dateStr) + 1;
    bizSet(STATE_KEYS.dailyFail(email), JSON.stringify({ date: dateStr, count: next }));
    return next;
  };

  const clearDailyFailCount = (email) => bizSet(STATE_KEYS.dailyFail(email), null);

  const getDailyMakeupSpent = (email, dateStr) => {
    const raw = rawGet(STATE_KEYS.makeupCost(email));
    if (!raw) return 0;
    try {
      const obj = JSON.parse(raw);
      const val = obj && obj.date === dateStr ? parseFiniteNum(obj.spent) : 0;
      return val !== null && val >= 0 ? val : 0;
    } catch {
      return 0;
    }
  };

  const addDailyMakeupSpent = (email, dateStr, delta) => {
    const d = parseFiniteNum(delta);
    const cur = getDailyMakeupSpent(email, dateStr);
    if (d === null || d <= 0) return { ok: true, spent: cur };
    const next = Number((cur + d).toFixed(4));
    const ok = bizSet(STATE_KEYS.makeupCost(email), JSON.stringify({ date: dateStr, spent: next }));
    return { ok, spent: ok ? next : cur };
  };

  const adjustDailyMakeupSpent = (email, dateStr, delta) => {
    const d = parseFiniteNum(delta);
    const cur = getDailyMakeupSpent(email, dateStr);
    if (d === null || d === 0) return { ok: true, spent: cur };
    const next = Math.max(0, Number((cur + d).toFixed(4)));
    const ok = bizSet(STATE_KEYS.makeupCost(email), JSON.stringify({ date: dateStr, spent: next }));
    return { ok, spent: ok ? next : cur };
  };

  const getWarnDay = (kind) => {
    const k = kind === "noacc" ? STATE_KEYS.noAccWarn() : STATE_KEYS.fuseWarn();
    return String(rawGet(k) || "").trim();
  };

  const setWarnDay = (kind, dateStr) => {
    const k = kind === "noacc" ? STATE_KEYS.noAccWarn() : STATE_KEYS.fuseWarn();
    return bizSet(k, dateStr);
  };

  return {
    persist,
    warnings,
    ensureSchema,
    setAccountsBackup,
    disableBackup,
    getProgress,
    setProgress,
    getPauseUntil,
    setPauseUntil,
    getToken,
    setToken,
    clearToken,
    getCheckinDate,
    setCheckinDate,
    getDailyFailCount,
    bumpDailyFailCount,
    clearDailyFailCount,
    getDailyMakeupSpent,
    addDailyMakeupSpent,
    adjustDailyMakeupSpent,
    getWarnDay,
    setWarnDay,
  };
}
// ============================================================================
// Module 03: api — 错误分类与脱敏、HTTP 封装、服务端校时与 Token 续期
// ============================================================================

function redactText(v) {
  let s = String(v === undefined || v === null ? "" : v);
  s = s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi, "Bearer ***");
  s = s.replace(/[A-Za-z0-9_+/=-]{32,}/g, "***");
  s = s.replace(/([A-Za-z0-9._+-])[A-Za-z0-9._+-]*@([A-Za-z0-9.-]+)/g, "$1***@$2");
  return s.length > 200 ? `${s.slice(0, 200)}…` : s;
}

function describeError(e) {
  if (e === null || e === undefined) return "unknown error";
  if (typeof e !== "object") return redactText(e);
  const parts = [];
  const push = (v) => {
    if (v === undefined || v === null || typeof v === "object") return;
    const s = redactText(String(v).trim());
    if (s && !parts.includes(s)) parts.push(s);
  };
  if (e.name && e.name !== "Error") push(e.name);
  push(e.message);
  push(e.code);
  push(e.errno);
  push(e.error);
  if (e.cause) {
    if (typeof e.cause === "string") push(e.cause);
    else if (typeof e.cause === "object") {
      push(e.cause.code);
      push(e.cause.errno);
      push(e.cause.message);
    }
  }
  // 未知对象不序列化，防止 token/响应体泄进日志与通知
  if (!parts.length) push(Object.prototype.toString.call(e));
  return parts.join(" / ") || "unknown error";
}

function isTransientNetworkError(e) {
  // 显式布尔标记优先（防止 4xx 业务报错文案碰巧含 timeout/network 等词被误判成瞬时网络错）
  if (e && typeof e.transient === "boolean") return e.transient;
  const text = describeError(e).toLowerCase();
  return /fetch failed|network|timeout|timed out|econnreset|econnrefused|etimedout|enotfound|eai_again|ehostunreach|socket|tls|ssl|aborted|dns|other side closed/.test(text);
}

function makeClassifiedError(message, { category = "runtime", transient = false, status = 0 } = {}) {
  const err = new Error(redactText(message));
  err.category = category;
  err.transient = Boolean(transient);
  err.status = Number(status) || 0;
  return err;
}

function httpFail(message, status) {
  const s = Number(status);
  const transient = !Number.isFinite(s) || s === 0 || s === 408 || s === 429 || s >= 500;
  const category = transient ? "network" : (s === 401 || s === 403 ? "auth" : "business");
  return makeClassifiedError(message, { category, transient, status: s });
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

function isRetryableRequest(method, path) {
  const m = String(method || "GET").toUpperCase();
  if (m === "GET" || m === "HEAD") return true;
  // 扣款类接口（/check-in/makeup）严禁超时自动重试防重复扣费；登录/续期/幂等每日签到允许瞬时网络重试 1 次
  const p = String(path || "");
  return p === "/auth/login" || p === "/auth/refresh" || p === "/check-in";
}

const REQUEST_TIMEOUT_MS = 15000;

function createApi({ httpFn, store, nowMs = () => Date.now(), baseUrl = BASE, sleepFn, retryDelayMs = 2000, deadlineMs = Infinity }) {
  const wait = typeof sleepFn === "function"
    ? sleepFn
    : ((ms) => (ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve()));

  const request = async (path, { method = "GET", token = "", body, timeout = REQUEST_TIMEOUT_MS } = {}) => {
    const url = path.startsWith("http") ? path : `${baseUrl}${path}`;
    const headers = {
      Accept: "application/json, text/plain, */*",
      "Accept-Language": "zh-CN,zh;q=0.9",
      "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = { url, method, headers, timeout };
    if (body !== undefined) req.body = body;
    const maxAttempts = isRetryableRequest(method, path) ? 2 : 1;
    // 必须留足一次完整请求的时间，尤其不能在扣款请求发出后人为缩短超时。
    const checkBudget = (start, delay = 0, cause = "") => {
      if (start + delay + timeout > deadlineMs) {
        throw makeClassifiedError(`${method} ${path} ${cause}剩余时间不足，暂停本轮`, { category: "budget" });
      }
    };
    let resp;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const startedAt = nowMs();
      checkBudget(startedAt);
      try {
        resp = await httpFn(req);
        break;
      } catch (e) {
        const transient = isTransientNetworkError(e);
        const endedAt = nowMs();
        const desc = describeError(e);
        const detail = /LNHTTPClientDomain Code=1\b.*Request timeout/i.test(desc)
          ? `LNHTTPClientDomain Code=1 Request timeout (耗时${endedAt - startedAt}ms/限时${timeout}ms)`
          : desc;
        if (transient && attempt < maxAttempts) {
          checkBudget(endedAt, retryDelayMs, `${detail}；`);
          console.log(`[Qingxiang] ${method} ${path} 瞬时网络异常(${detail})，${retryDelayMs}ms 后自动重试(${attempt}/${maxAttempts - 1})`);
          await wait(retryDelayMs);
          continue;
        }
        throw makeClassifiedError(`${method} ${path} 请求异常: ${detail}`, {
          category: transient ? "network" : "runtime",
          transient,
        });
      }
    }
    // 站点限流/不可用时整个队列停手，不能换下一个账号继续请求。
    const status = Number(resp.status || 0);
    if (status === 429 || status === 503) {
      const err = httpFail(`${method} ${path} HTTP ${status}`, status);
      const after = getHeaderCI(resp.headers, "retry-after").trim();
      const until = /^\d+$/.test(after) ? nowMs() + Number(after) * 1000 : Date.parse(after);
      err.retryAt = Number.isFinite(until) ? until : 0;
      err.pauseSite = true;
      throw err;
    }
    let data = null;
    try { data = JSON.parse(resp.body || "{}"); } catch { data = null; }
    return {
      status,
      headers: resp.headers || {},
      json: data,
      raw: resp.body || "",
    };
  };

  const authLog = (acc, msg) => console.log(`[Qingxiang] 账号${acc.index ?? ""} 登录态：${msg}`);
  const saveToken = (acc, data, action) => {
    const ok = store.setToken(acc.email, data, nowMs());
    const saved = store.persist === false ? "演练不写入" : ok ? "持久化写入并回读通过" : "持久化写入或回读失败，仅本次可用";
    authLog(acc, `${action}成功，${saved}，${data.refresh_token ? "有" : "无"}续期凭据`);
    return data.access_token;
  };

  const loginAccount = async (acc) => {
    const res = await request("/auth/login", {
      method: "POST",
      body: { email: acc.email, password: acc.password },
    });
    if (res.status === 200 && res.json && res.json.code === 0 && res.json.data?.access_token) {
      return saveToken(acc, res.json.data, "登录");
    }
    throw httpFail(`登录失败 (HTTP ${res.status})`, res.status);
  };

  const ensureToken = async (acc, forceRefresh = false) => {
    const cached = store.getToken(acc.email);
    const remaining = Number(cached?.expires_at || 0) - nowMs();
    if (cached?.access_token && !forceRefresh && remaining > 0) {
      authLog(acc, `命中持久化缓存，距续期约 ${Math.ceil(remaining / 1000)}s`);
      return cached.access_token;
    }
    // 断网或网关异常不代表凭据失效。请求异常直接上抛，不删缓存、不额外发送密码。
    if (cached && cached.refresh_token) {
      authLog(acc, forceRefresh ? "收到 401，使用缓存续期" : "已到续期时间，使用缓存续期");
      const ref = await request("/auth/refresh", {
        method: "POST",
        body: { refresh_token: cached.refresh_token },
      });
      if (ref.status === 200 && ref.json?.code === 0 && ref.json.data?.access_token) {
        return saveToken(acc, {
          access_token: ref.json.data.access_token,
          refresh_token: ref.json.data.refresh_token || cached.refresh_token,
          expires_in: ref.json.data.expires_in,
        }, "续期");
      }
      // 区分 API 拒绝续期和网关返回的 HTML 错误页。
      const rejected = ref.status === 401 || ([400, 403].includes(ref.status) && ref.json?.code != null && ref.json.code !== 0);
      if (!rejected) throw httpFail(`POST /auth/refresh 续期失败 (HTTP ${ref.status})`, ref.status);
      authLog(acc, "续期被拒绝，重新登录");
      store.clearToken(acc.email);
    } else {
      authLog(acc, cached ? "缓存无可用续期凭据，重新登录" : "未命中持久化缓存，开始登录");
    }
    return loginAccount(acc);
  };

  const authed = async (acc, state, path, opts = {}) => {
    let res = await request(path, { ...opts, token: state.token });
    if (res.status === 401) {
      state.token = await ensureToken(acc, true);
      res = await request(path, { ...opts, token: state.token });
    }
    return res;
  };

  return { request, loginAccount, ensureToken, authed };
}
// ============================================================================
// Module 04: makeup — 补签纯决策 planMakeup() + 执行 executeMakeup()
// ============================================================================

function fmtUsd(v) {
  const n = Number(v);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : "$?";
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

/**
 * 纯决策：不碰网络、不碰存储、不碰时钟。
 * 返回：{ mode, action: "skip"|"dry"|"execute", method, dates, initCost, initBal, maxCost, paybackGain, alert, logs }
 */
function planMakeup({ status: st, historyItems, cfg, spentToday, srvDate }) {
  const maxCost = Number(cfg.maxAutoMakeupCost ?? 10);
  const logs = [];

  // A) 手动指定补签日期
  if (cfg.makeupDate) {
    const method = cfg.makeupMethod === "card" ? "card" : "balance";
    const cost = parseFiniteNum(st.makeup_balance_cost);
    const bal = parseFiniteNum(st.balance);
    if (method === "balance") {
      if (cost === null || cost < 0) {
        logs.push(`补签${cfg.makeupDate}已拦截(服务端未返回有效单价)`);
        return { mode: "manual", action: "skip", method, dates: [], initCost: 0, initBal: bal, maxCost, paybackGain: 0, alert: true, logs };
      }
      if (!cfg.force && (cost > maxCost || spentToday + cost > maxCost)) {
        logs.push(`补签${cfg.makeupDate}已拦截(单价${fmtUsd(cost)}/当日已花${fmtUsd(spentToday)}超封顶${fmtUsd(maxCost)}，加 --force 可覆盖)`);
        return { mode: "manual", action: "skip", method, dates: [], initCost: cost, initBal: bal, maxCost, paybackGain: 0, alert: true, logs };
      }
    } else if ((parseFiniteNum(st.makeup_cards) ?? 0) <= 0) {
      logs.push(`补签${cfg.makeupDate}失败(无可用补签卡)`);
      return { mode: "manual", action: "skip", method, dates: [], initCost: 0, initBal: bal, maxCost, paybackGain: 0, alert: true, logs };
    }
    if (cfg.dryRun) {
      logs.push(`[演练]将补签 ${cfg.makeupDate} (${method === "card" ? "付费补签卡" : `余额${fmtUsd(cost)}`})`);
      return { mode: "manual", action: "dry", method, dates: [cfg.makeupDate], initCost: cost ?? 0, initBal: bal, maxCost, paybackGain: 0, alert: false, logs };
    }
    return { mode: "manual", action: "execute", method, dates: [cfg.makeupDate], initCost: cost ?? 0, initBal: bal, maxCost, paybackGain: 0, alert: false, logs };
  }

  // B) 自动防断签（严禁自动消耗付费补签卡）
  if (!cfg.autoMakeup || st.checked_in_today === true || st.streak_broken !== true || st.makeup_enabled !== true) {
    return { mode: "auto", action: "skip", method: "balance", dates: [], initCost: 0, initBal: null, maxCost, paybackGain: 0, alert: false, logs };
  }
  const siteMaxDays = parseFiniteNum(st.makeup_max_days);
  if (siteMaxDays === null || siteMaxDays <= 0) {
    return { mode: "auto", action: "skip", method: "balance", dates: [], initCost: 0, initBal: null, maxCost, paybackGain: 0, alert: false, logs };
  }

  const initCost = parseFiniteNum(st.makeup_balance_cost);
  const initBal = parseFiniteNum(st.balance);
  if (initCost === null || initCost < 0 || initBal === null || initBal < 0) {
    logs.push("断签但服务端未返回有效补签单价/余额，已安全跳过自动补签");
    return { mode: "auto", action: "skip", method: "balance", dates: [], initCost: 0, initBal: null, maxCost, paybackGain: 0, alert: true, logs };
  }

  const latest = pickLatestHistoryRecord(historyItems || []);
  if (!latest) {
    return { mode: "auto", action: "skip", method: "balance", dates: [], initCost, initBal, maxCost, paybackGain: 0, alert: false, logs };
  }
  const missing = listDatesBetween(latest.date, srvDate);
  const maxAllowed = Math.min(Math.floor(siteMaxDays), cfg.maxAutoMakeupDays);
  if (!missing.length) {
    return { mode: "auto", action: "skip", method: "balance", dates: [], initCost, initBal, maxCost, paybackGain: 0, alert: false, logs };
  }
  if (missing.length > maxAllowed) {
    logs.push(`断签${missing.length}天(超自动余额补签上限${maxAllowed}天，不自动动用付费补签卡，跳过)`);
    return { mode: "auto", action: "skip", method: "balance", dates: [], initCost, initBal, maxCost, paybackGain: 0, alert: true, logs };
  }

  const baseReward = parseFiniteNum(st.base_reward) ?? 5;
  const bonusPct = parseFiniteNum(st.streak_bonus_percent) ?? 5;
  const dailyBonusStep = baseReward * (bonusPct / 100);
  const dailyExtraGain = dailyBonusStep * (latest.streak + missing.length);
  const paybackGain = dailyExtraGain * cfg.paybackDays;
  const estBalanceCost = missing.length * initCost;

  if (initCost > maxCost || spentToday + estBalanceCost > maxCost) {
    logs.push(`断签${missing.length}天但余额估费${fmtUsd(estBalanceCost)}(当日已花${fmtUsd(spentToday)})超封顶${fmtUsd(maxCost)}，熔断跳过`);
    return { mode: "auto", action: "skip", method: "balance", dates: [], initCost, initBal, maxCost, paybackGain, alert: true, logs };
  }
  if (initBal < estBalanceCost) {
    logs.push(`断签${missing.length}天但余额不足(${fmtUsd(initBal)}<${fmtUsd(estBalanceCost)})，不自动动用付费补签卡`);
    return { mode: "auto", action: "skip", method: "balance", dates: [], initCost, initBal, maxCost, paybackGain, alert: true, logs };
  }
  if (paybackGain < estBalanceCost) {
    logs.push(`断签${missing.length}天(原连签${latest.streak}天，估费${fmtUsd(estBalanceCost)}高于${cfg.paybackDays}日增量${fmtUsd(paybackGain)}，跳过)`);
    return { mode: "auto", action: "skip", method: "balance", dates: [], initCost, initBal, maxCost, paybackGain, alert: false, logs };
  }

  if (cfg.dryRun) {
    logs.push(`[演练]可自动余额补签 ${missing.join(",")} (仅用余额不动卡；原连签${latest.streak}天，实时单价${fmtUsd(initCost)}/封顶${fmtUsd(maxCost)}，估扣${fmtUsd(estBalanceCost)}，日增~${fmtUsd(dailyExtraGain)})`);
    return { mode: "auto", action: "dry", method: "balance", dates: missing, initCost, initBal, maxCost, paybackGain, alert: false, logs };
  }
  return { mode: "auto", action: "execute", method: "balance", dates: missing, initCost, initBal, maxCost, paybackGain, alert: false, logs };
}

async function doMakeupDate(api, acc, state, dateStr, method) {
  const res = await api.authed(acc, state, "/check-in/makeup", {
    method: "POST",
    body: { date: dateStr, method },
  });
  if (res.status === 200 && res.json && res.json.code === 0) {
    return { ok: true, data: res.json.data || {} };
  }
  const msg = res.json?.message || res.raw.slice(0, 120) || `HTTP ${res.status}`;
  return { ok: false, error: msg };
}

async function executeMakeup({ api, store, sleepFn, acc, state, st, cfg, srvDate }) {
  // 只有自动防断签且有资格时才拉历史，避免给正常账号多发一次请求
  let historyItems = null;
  const needHistory = !cfg.makeupDate && cfg.autoMakeup && st.checked_in_today !== true && st.streak_broken === true && st.makeup_enabled === true;
  if (needHistory) {
    const histRes = await api.authed(acc, state, "/check-in/history?page=1&page_size=10");
    if (histRes.status !== 200 || !histRes.json || histRes.json.code !== 0) {
      return { madeUp: false, incomplete: false, alert: false, latestStatus: null, logs: [] };
    }
    historyItems = histRes.json.data?.items || [];
  }

  const spentBeforeRun = store.getDailyMakeupSpent(acc.email, srvDate);
  const plan = planMakeup({ status: st, historyItems, cfg, spentToday: spentBeforeRun, srvDate });
  const logs = plan.logs.slice();

  if (plan.action !== "execute") {
    return { madeUp: false, incomplete: false, alert: plan.alert, latestStatus: null, logs };
  }

  // A) 手动指定单日补签
  if (plan.mode === "manual") {
    const dateStr = plan.dates[0];
    const mr = await doMakeupDate(api, acc, state, dateStr, plan.method);
    if (!mr.ok) {
      logs.push(`补签${dateStr}失败(${mr.error})`);
      return { madeUp: false, incomplete: false, alert: true, latestStatus: null, logs };
    }
    let latestStatus = null;
    if (plan.method === "balance") {
      const wrote = store.addDailyMakeupSpent(acc.email, srvDate, plan.initCost);
      let actualCost = plan.initCost;
      if (!wrote.ok) {
        logs.push(`补签${dateStr}账本写盘失败(估扣${fmtUsd(plan.initCost)})，已停手防超封顶`);
        return { madeUp: true, incomplete: true, alert: true, latestStatus: null, logs };
      }
      try {
        const postSt = await api.authed(acc, state, "/check-in/status");
        if (postSt.status === 200 && postSt.json?.code === 0 && postSt.json.data) {
          latestStatus = postSt.json.data;
          const balAfter = parseFiniteNum(postSt.json.data.balance);
          if (plan.initBal !== null && balAfter !== null && plan.initBal >= balAfter) {
            actualCost = Number((plan.initBal - balAfter).toFixed(4));
            const diff = Number((actualCost - plan.initCost).toFixed(4));
            if (diff !== 0) store.adjustDailyMakeupSpent(acc.email, srvDate, diff);
          }
        }
      } catch (e) {
        if (e?.pauseSite || e?.category === "budget") throw e;
        logs.push(`补签对账异常(${describeError(e)})，已按单价${fmtUsd(plan.initCost)}记账`);
      }
      logs.push(`补签${dateStr}(-${fmtUsd(actualCost)})成功`);
    } else {
      logs.push(`补签${dateStr}(卡)成功`);
    }
    return { madeUp: true, incomplete: false, alert: false, latestStatus, logs };
  }

  // B) 自动余额补签循环（含写盘真实失败熔断 + 每步重查单价）
  let curBal = plan.initBal;
  let curCost = plan.initCost;
  let spentToday = spentBeforeRun;
  let madeUpCount = 0;
  let latestStatus = null;
  let ledgerFailed = false;

  for (let idx = 0; idx < plan.dates.length; idx += 1) {
    const d = plan.dates[idx];
    if (idx > 0) {
      const refRes = await api.authed(acc, state, "/check-in/status");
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

    if (curCost > plan.maxCost || spentToday + curCost > plan.maxCost) {
      logs.push(`补签${d}已熔断(实时单价${fmtUsd(curCost)}，当日累计将超封顶${fmtUsd(plan.maxCost)})`);
      break;
    }
    if (curBal < curCost) {
      logs.push(`补签${d}余额不足(${fmtUsd(curBal)}<${fmtUsd(curCost)})`);
      break;
    }
    if (spentToday - spentBeforeRun + curCost > plan.paybackGain) {
      logs.push(`补签${d}已熔断(涨价后累计将超${cfg.paybackDays}日回本线${fmtUsd(plan.paybackGain)})`);
      break;
    }

    const mr = await doMakeupDate(api, acc, state, d, "balance");
    if (!mr.ok) {
      logs.push(`补签${d}失败(${mr.error})`);
      break;
    }
    madeUpCount += 1;

    // 先写盘落账；store.addDailyMakeupSpent 写盘失败会返回 ok:false 且不污染内存，立即停手防超封顶
    const preBal = curBal;
    const rec = store.addDailyMakeupSpent(acc.email, srvDate, curCost);
    if (!rec.ok) {
      ledgerFailed = true;
      logs.push(`补签${d}账本写盘失败，已停止后续补签防超封顶`);
      break;
    }
    spentToday = rec.spent;

    let actualDeducted = curCost;
    curBal = Math.max(0, preBal - curCost);
    try {
      const postRes = await api.authed(acc, state, "/check-in/status");
      if (postRes.status === 200 && postRes.json?.code === 0 && postRes.json.data) {
        latestStatus = postRes.json.data;
        const postBal = parseFiniteNum(postRes.json.data.balance);
        if (postBal !== null) {
          if (preBal >= postBal) {
            actualDeducted = Number((preBal - postBal).toFixed(4));
            const diff = Number((actualDeducted - curCost).toFixed(4));
            if (diff !== 0) {
              const adj = store.adjustDailyMakeupSpent(acc.email, srvDate, diff);
              if (adj.ok) spentToday = adj.spent;
            }
          }
          curBal = Math.max(0, postBal);
        }
      }
    } catch (e) {
      if (e?.pauseSite || e?.category === "budget") throw e;
      logs.push(`补签${d}对账异常(${describeError(e)})，已按单价${fmtUsd(curCost)}记账`);
    }
    logs.push(`余额补签${d}(-${fmtUsd(actualDeducted)})`);
    if (idx + 1 < plan.dates.length) await sleepFn(350);
  }

  const incomplete = ledgerFailed || (madeUpCount > 0 && madeUpCount < plan.dates.length);
  return { madeUp: madeUpCount > 0, incomplete, alert: incomplete, latestStatus, logs };
}
// ============================================================================
// Module 05: scheduler — 时钟计算、锦鲤窗口边界、轮转与纯规划 planWindow()
// ============================================================================

const KOI_WINDOW_HOURS = [0, 3, 6, 9, 12, 15, 18, 21];

function beijingFromMs(ms) {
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

function calcBoundaryWaitMs(serverOffsetMs, nowMs) {
  // 防设备时钟偏快打进旧 3 小时锦鲤窗口尾巴（如 02:59:55）：距下一个 3h 整点 <= 15s 则补睡跨过 +1.2s
  if (serverOffsetMs === null || serverOffsetMs === undefined) return 0;
  const nowSrvMs = nowMs + serverOffsetMs;
  const threeHoursMs = 3 * 3600 * 1000;
  const bjMs = nowSrvMs + 8 * 3600 * 1000;
  const inWindowMs = ((bjMs % threeHoursMs) + threeHoursMs) % threeHoursMs;
  const toNextBoundaryMs = threeHoursMs - inWindowMs;
  if (toNextBoundaryMs > 0 && toNextBoundaryMs <= 15000) {
    return Math.min(toNextBoundaryMs + 1200, 17000);
  }
  return 0;
}

function rotateAccountsByDay(list, dayIndex) {
  if (!Array.isArray(list) || list.length <= 1) return list.slice();
  const offset = ((dayIndex % list.length) + list.length) % list.length;
  return list.slice(offset).concat(list.slice(0, offset));
}

function remainingKoiWindows(currentHour, flushHour = 21) {
  // 只计入锦鲤 8 段且不超过 flushHour 的有效窗口；23 点属于兜底抢救槽，不稀释白天配额
  const windows = KOI_WINDOW_HOURS.filter((h) => h >= currentHour && h <= flushHour);
  return Math.max(1, windows.length);
}

function calcAutoQuota(pendingCount, currentHour, flushHour = 21) {
  if (pendingCount <= 0) return 0;
  return Math.max(1, Math.ceil(pendingCount / remainingKoiWindows(currentHour, flushHour)));
}

/**
 * 纯调度规划：不碰网络、不写状态、不读全局时钟。
 */
function planWindow({ accounts, store, bj, cfg, now = Infinity }) {
  const ordered = cfg.slotFilter ? accounts.slice() : rotateAccountsByDay(accounts, bj.dayIndex);
  const localSkipEligible = !cfg.force && !cfg.dryRun && !cfg.makeupDate;
  const pending = localSkipEligible
    ? ordered.filter((a) => store.getCheckinDate(a.email) !== bj.date)
    : ordered.slice();

  // 普通定时任务用实际的三小时窗口；23 点是独立的抢救槽。
  const isFlushWindow = (cfg.perRunMode === "auto" || cfg.perRun > 0) && bj.hour >= cfg.flushHour;
  const windowHour = bj.hour >= 23 ? 23 : Math.max(3 * Math.floor(bj.hour / 3), isFlushWindow ? cfg.flushHour : 0);
  const remainingWin = remainingKoiWindows(windowHour, cfg.flushHour);
  const useLocalSkip = localSkipEligible && (cfg.perRunMode === "auto" || cfg.perRun > 0);
  const trackQueue = localSkipEligible && !cfg.slotFilter;
  const guardWindow = trackQueue && useLocalSkip;
  const progress = new Map();
  let signedHere = 0;
  let active = false;
  if (trackQueue) {
    for (const acc of ordered) {
      const item = store.getProgress?.(acc.email, bj.date);
      if (!item) continue;
      progress.set(acc.email, item);
      if (guardWindow && item.window === windowHour) {
        if (item.signed) signedHere += 1;
        if (item.busyUntil > now) active = true;
      }
    }
  }

  // 同窗口重入时扣除已消耗的额度；增删账号则按当前名单重算。
  const baseQuota = cfg.perRunMode === "auto"
    ? calcAutoQuota(pending.length + signedHere, windowHour, cfg.flushHour)
    : cfg.perRun;
  const targetQuota = cfg.dryRun || (!cfg.perRun && cfg.perRunMode !== "auto") || isFlushWindow || cfg.makeupDate
    ? ordered.length : Math.max(0, baseQuota - signedHere);
  const eligible = useLocalSkip
    ? pending.filter((a) => isFlushWindow || store.getDailyFailCount(a.email, bj.date) < 2)
    : ordered.slice();
  const candidates = guardWindow
    ? eligible.filter((a) => progress.get(a.email)?.window !== windowHour)
    : eligible.slice();
  // 先处理从未尝试的账号，其次是最早尝试的。相同时间保留每日轮转的顺序。
  if (trackQueue) {
    const last = (a) => progress.get(a.email)?.at ?? -1;
    candidates.sort((a, b) => last(a) - last(b));
  }

  return {
    ordered,
    pending,
    candidates,
    targetQuota,
    isFlushWindow,
    fuseBypass: isFlushWindow,
    windowHour,
    trackQueue,
    guardWindow,
    active,
    signedHere,
    remainingWindows: remainingWin,
    signedCount: Math.max(0, ordered.length - pending.length),
    fuseSkipped: Math.max(0, pending.length - eligible.length),
    triedHere: eligible.length - candidates.length,
  };
}
// ============================================================================
// Module 06: main — 单号流程、纯报告构建、通知派发与 run(deps) 组合根
// ============================================================================

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

async function alignKoiWindowBoundary(serverOffsetMs, { nowMs, sleepFn }) {
  const waitMs = calcBoundaryWaitMs(serverOffsetMs, nowMs());
  if (waitMs > 0) {
    console.log(`[Qingxiang] 服务端校时将跨过整点，等待 ${(waitMs / 1000).toFixed(1)}s 再签`);
    await sleepFn(waitMs);
    return true;
  }
  return false;
}

async function processAccount({ acc, cfg, bjToday, api, store, nowMs, sleepFn }) {
  const tag = `${acc.label}(${maskEmail(acc.email)})`;
  const state = { token: await api.ensureToken(acc) };

  let stRes = await api.authed(acc, state, "/check-in/status");
  if (stRes.status !== 200 || !stRes.json || stRes.json.code !== 0) {
    throw httpFail(`查询签到状态失败: ${stRes.json?.message || `HTTP ${stRes.status}`}`, stRes.status);
  }
  let st = stRes.json.data || {};
  let serverDateMs = parseServerDateMs(stRes.headers);
  let serverOffsetMs = serverDateMs !== null ? (serverDateMs - nowMs()) : null;

  // 若 00:00 附近触发且设备偏快导致服务端仍在 23:59:45~59，先跨过零点重拉新一天状态
  if (!cfg.dryRun && serverOffsetMs !== null) {
    const srvBj = beijingFromMs(nowMs() + serverOffsetMs);
    if (srvBj.hour === 23 && srvBj.minute === 59 && srvBj.second >= 45) {
      const waited = await alignKoiWindowBoundary(serverOffsetMs, { nowMs, sleepFn });
      if (waited) {
        const stNew = await api.authed(acc, state, "/check-in/status");
        if (stNew.status === 200 && stNew.json?.code === 0 && stNew.json.data) {
          st = stNew.json.data;
          serverDateMs = parseServerDateMs(stNew.headers);
          if (serverDateMs !== null) serverOffsetMs = serverDateMs - nowMs();
        }
      }
    }
  }

  const srvDate = /^\d{4}-\d{2}-\d{2}$/.test(String(st.check_in_date || "").trim())
    ? String(st.check_in_date).trim()
    : (serverOffsetMs !== null ? beijingFromMs(nowMs() + serverOffsetMs).date : bjToday);

  if (st.enabled === false) {
    const line = `${tag}: 站点已关闭签到功能`;
    console.log(`[Qingxiang] ${line}`);
    return { ok: false, didCheckin: false, alreadyChecked: false, koiWon: false, alert: true, line };
  }

  // 1) 智能余额补签 / 手动指定补签
  const mk = await executeMakeup({ api, store, sleepFn, acc, state, st, cfg, srvDate });
  if (mk.latestStatus) {
    st = mk.latestStatus;
  } else if (mk.madeUp) {
    const stRes2 = await api.authed(acc, state, "/check-in/status");
    if (stRes2.status === 200 && stRes2.json?.code === 0 && stRes2.json.data) {
      st = stRes2.json.data;
    }
  }

  const mkPrefix = mk.logs.length ? `${mk.logs.join("、")}；` : "";

  if (mk.incomplete) {
    const line = `${tag}: ${mkPrefix}未补齐全部缺口，已暂缓今日签到防覆盖历史，请检查余额/单价`;
    console.log(`[Qingxiang] ${line}`);
    return { ok: false, didCheckin: false, alreadyChecked: false, koiWon: false, alert: true, line };
  }

  // 2) 检查是否已签到
  if (st.checked_in_today === true) {
    store.setCheckinDate(acc.email, srvDate);
    store.clearDailyFailCount(acc.email);
    const line = `${tag}: ${mkPrefix}今日已签 | 连签${st.current_streak}天 | 余额${fmtUsd(st.balance)}`;
    console.log(`[Qingxiang] ${line}`);
    return { ok: true, didCheckin: false, alreadyChecked: true, koiWon: false, alert: mk.alert, line };
  }

  if (cfg.dryRun) {
    const line = `${tag}: ${mkPrefix}[演练]待签(预计+${fmtUsd(st.today_reward)}) | 当前连签${st.current_streak}天 | 余额${fmtUsd(st.balance)}`;
    console.log(`[Qingxiang] ${line}`);
    return { ok: true, didCheckin: true, alreadyChecked: false, koiWon: false, alert: mk.alert, line };
  }

  // 3) 服务端整点边界守卫
  await alignKoiWindowBoundary(serverOffsetMs, { nowMs, sleepFn });

  // 4) 执行每日签到（同步触发每 3 小时锦鲤抽奖）
  const ckRes = await api.authed(acc, state, "/check-in", { method: "POST" });
  if (ckRes.status !== 200 || !ckRes.json || ckRes.json.code !== 0) {
    const msg = ckRes.json?.message || ckRes.raw.slice(0, 140) || `HTTP ${ckRes.status}`;
    throw httpFail(`签到失败: ${msg}`, ckRes.status);
  }

  const cd = ckRes.json.data || {};
  store.setCheckinDate(acc.email, srvDate);
  store.clearDailyFailCount(acc.email);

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
  return { ok: true, didCheckin: true, alreadyChecked: false, koiWon: Boolean(koi), koi, alert: mk.alert, line };
}

/**
 * 纯报告汇总：不碰通知 IO。
 */
function buildReport(results, { totalOrdered, remainingLocal, truncatedByBudget, cfg, paused = "", warnings = [], unstarted = 0 }) {
  const okCount = results.filter((r) => r.ok).length;
  const koiCount = results.filter((r) => r.koiWon).length;
  const effectiveSigned = results.filter((r) => r.didCheckin).length;
  const alreadyCount = results.filter((r) => r.alreadyChecked).length;
  const deferred = results.filter((r) => r.deferred).length;
  const failed = results.length - okCount - deferred;
  const hasAlert = truncatedByBudget || Boolean(paused) || warnings.length > 0 || results.some((r) => r.alert);

  // dryRun 不写本地日期，按“总数 - 本轮已签 - 本轮待签”计算真实剩余（避免已签号被算进剩 N 号）
  const remaining = cfg.dryRun
    ? Math.max(0, totalOrdered - effectiveSigned - alreadyCount)
    : remainingLocal;

  let title = "轻享AI 签到";
  let sub = "";
  if (koiCount > 0) {
    title = "🐟 轻享AI 锦鲤中奖!";
    sub = `中锦鲤 ${koiCount} 份 · 本轮 ${okCount}/${results.length}`;
  } else if (!results.length) {
    sub = "本轮未执行";
  } else if (results.length === 1 && !truncatedByBudget) {
    sub = okCount === 1
      ? (remaining > 0 ? `本窗口完成(今日剩${remaining}号待下窗口)` : "今日全部完成")
      : "需关注/执行失败";
  } else {
    sub = `成功 ${okCount}/${results.length}${remaining > 0 ? ` · 剩${remaining}号` : " · 今日全清"}`;
  }
  if (truncatedByBudget) sub += "(超时保护截断)";
  if (paused) sub += " · " + paused;
  if (warnings.length) sub += " · 持久化异常";
  if (cfg.dryRun) sub = `[演练] ${sub}`;

  const shouldNotify = koiCount > 0
    || okCount < results.length
    || hasAlert
    || (cfg.notifyOn && (effectiveSigned > 0 || cfg.dryRun || Boolean(cfg.makeupDate)));

  const summary = `${cfg.dryRun ? "演练待签" : "本轮新增"}${effectiveSigned}，已签${alreadyCount}，失败${failed}，暂缓${deferred}，本轮未尝试${unstarted}，今日剩余${remaining}`;
  const lines = [summary];
  if (warnings.length) lines.push(`持久化写入或回读失败（${warnings.join("、")}），请检查脚本存储权限与空间`);
  return {
    title,
    sub,
    summary,
    body: lines.concat(results.map((r) => r.line)).join("\n"),
    shouldNotify,
    okCount,
    koiCount,
    remaining,
  };
}

function createNotifier({ envObj, nodeRt, silent }) {
  return async (title, sub, body) => {
    if (silent) return;
    envObj.notify(title, sub, body);
    if (!envObj.isNode) return;
    const fullTitle = sub ? `${title} · ${sub}` : title;
    if (nodeRt && typeof require === "function") {
      const candidates = [
        nodeRt.path.join(process.cwd(), "sendNotify.js"),
        nodeRt.path.join(nodeRt.scriptDir, "sendNotify.js"),
        nodeRt.path.join(nodeRt.scriptDir, "..", "sendNotify.js"),
      ];
      for (const p of candidates) {
        if (nodeRt.fs.existsSync(p)) {
          try {
            const mod = require(p);
            if (mod && typeof mod.sendNotify === "function") {
              await mod.sendNotify(fullTitle, body);
              break;
            }
          } catch (e) {
            console.log(`[Qingxiang] sendNotify 推送失败: ${describeError(e)}`);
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
        console.log(`[Qingxiang][${tag}] 推送失败: ${describeError(e)}`);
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
  };
}

async function run(deps = {}) {
  const envObj = deps.env || createEnv("QingxiangCheckin");
  const nowMs = deps.nowMs || (() => Date.now());
  const sleepFn = deps.sleepFn || sleep;
  const randomFn = deps.randomFn || Math.random;
  const argvList = deps.argv || (envObj.isNode && Array.isArray(process.argv) ? process.argv.slice(2) : []);
  const cli = parseNodeCli(argvList);
  const nodeRt = deps.nodeRt !== undefined ? deps.nodeRt : createNodeRuntime(envObj, cli);
  const startMs = nowMs();
  // iOS 端软截止时间（150s，低于 Loon timeout=180s，确保超时前完整发通知并调 $done）
  const softBudgetMs = deps.softBudgetMs ?? (envObj.isNode ? 600000 : 150000);
  const deadlineMs = startMs + softBudgetMs;

  let dryRun = cli.dryRun;
  let notifyFn = deps.notifyFn || createNotifier({ envObj, nodeRt, silent: Boolean(cli.noNotify) });

  try {
    dryRun = dryRun || parseBool(envObj.get("QINGXIANG_DRY_RUN"), false);
    const cfg = loadConfig({ envObj, cli, nodeRt });
    notifyFn = deps.notifyFn || createNotifier({ envObj, nodeRt, silent: Boolean(cfg.silent) });
    const store = deps.store || createStore({ envObj, nodeRt, persist: !cfg.dryRun });
    store.ensureSchema();
    const { source, invalid, duplicates } = cfg.accountStats;
    console.log(`[Qingxiang] 来源=${source}，有效${cfg.accounts.length}，重复${duplicates}，无效${invalid}`);
    if (cfg.explicitEmpty) {
      // 空占位符仍兼容重导配置；显式 [] 表示停用，不能因备份回退重新启用。
      if (!envObj.isNode && !store.disableBackup()) throw new Error("停用标记持久化失败，未执行");
      console.log("[Qingxiang] 账号列表显式为空，已停用本轮");
      return envObj.done();
    }
    if (cfg.accountsFromArgRaw && typeof store.setAccountsBackup === "function") {
      store.setAccountsBackup(cfg.accountsFromArgRaw);
    }
    const api = deps.api || createApi({ httpFn: envObj.http, store, nowMs, sleepFn, deadlineMs });
    const bj = beijingFromMs(nowMs());

    if (!cfg.accounts.length) {
      const tip = "未配置账号：Loon 请在插件 accounts 参数填写 email:password（多号用分号或换行分隔）；QX 请配置 qingxiang_accounts；Node/青龙请配置 local/qingxiang_accounts.json 或 QINGXIANG_ACCOUNTS";
      console.log(`[Qingxiang] ${tip}`);
      if (cfg.notifyOn && !cfg.silent && store.getWarnDay("noacc") !== bj.date) {
        store.setWarnDay("noacc", bj.date);
        await notifyFn("轻享AI 签到", "未配置账号", tip);
      }
      return envObj.done();
    }

    const pauseUntil = store.getPauseUntil?.() || 0;
    if (pauseUntil > nowMs()) {
      console.log(`[Qingxiang] 站点暂停中，剩余 ${Math.ceil((pauseUntil - nowMs()) / 1000)}s，不发请求`);
      return envObj.done();
    }
    const getPlan = () => planWindow({ accounts: cfg.accounts, store, bj, cfg, now: nowMs() });
    let plan = getPlan();
    console.log(`[Qingxiang] 今日已签${plan.signedCount}，待签${plan.pending.length}，熔断${plan.fuseSkipped}，本窗口已新增${plan.signedHere}，本轮目标${Math.min(plan.candidates.length, plan.targetQuota)}`);
    if (plan.active || !plan.targetQuota || !plan.candidates.length) {
      const reason = plan.active ? "已有任务执行中" : !plan.pending.length ? "今日已完成"
        : !plan.targetQuota ? "本窗口额度已完成" : `本窗口无新候选，已尝试${plan.triedHere}，熔断${plan.fuseSkipped}`;
      console.log(`[Qingxiang] ${reason}，跳过`);
      if (store.warnings?.size) {
        await notifyFn("轻享AI 签到", "持久化异常", Array.from(store.warnings).join("、"));
      } else if (!plan.active && plan.fuseSkipped && !plan.candidates.length && !cfg.silent && store.getWarnDay("fuse") !== bj.date) {
        store.setWarnDay("fuse", bj.date);
        await notifyFn("轻享AI 签到", `剩${plan.pending.length}号未签`, `熔断跳过${plan.fuseSkipped}，留待兜底窗口`);
      }
      return envObj.done();
    }

    // 锦鲤窗口微抖动（默认 0~3s）
    if (cfg.jitterMax > 0 && !cfg.dryRun) {
      const delayMs = Math.floor(randomFn() * cfg.jitterMax * 1000);
      if (delayMs > 0) {
        console.log(`[Qingxiang] 窗口微抖动等待 ${(delayMs / 1000).toFixed(2)}s`);
        await sleepFn(delayMs);
        if (plan.guardWindow) {
          plan = getPlan();
          if (plan.active || !plan.targetQuota || !plan.candidates.length || store.getPauseUntil() > nowMs()) return envObj.done();
        }
      }
    }

    const results = [];
    let effectiveSigned = 0;
    let truncatedByBudget = false;

    let consecutiveNetwork = 0;
    let paused = "";
    for (const acc of plan.candidates) {
      if (effectiveSigned >= plan.targetQuota) break;
      const delay = results.length ? 600 + Math.floor(randomFn() * 800) : 0;
      // 未发出请求的任务不标为已尝试。不能为赶截止时间缩短请求超时。
      const minMs = deps.api ? 1 : REQUEST_TIMEOUT_MS;
      if (nowMs() + delay + minMs > deadlineMs) { truncatedByBudget = true; break; }
      if (delay) await sleepFn(delay);
      const at = nowMs();
      if (at + minMs > deadlineMs) { truncatedByBudget = true; break; }
      const progress = { date: bj.date, window: plan.windowHour, at };
      if (plan.trackQueue && !store.setProgress(acc.email, { ...progress, busyUntil: deadlineMs })) {
        paused = "调度进度不可写，暂停";
        break;
      }
      let result;
      try {
        result = await processAccount({ acc, cfg, bjToday: bj.date, api, store, nowMs, sleepFn });
        consecutiveNetwork = 0;
        if (result.didCheckin) effectiveSigned += 1;
      } catch (err) {
        const transient = isTransientNetworkError(err);
        consecutiveNetwork = transient ? consecutiveNetwork + 1 : 0;
        truncatedByBudget = err?.category === "budget";
        const storageFailure = err?.category === "storage";
        const deferred = transient || truncatedByBudget || storageFailure;
        let note = deferred ? "（不计入账号熔断）" : "";
        if (!deferred && store.bumpDailyFailCount(acc.email, bj.date) >= 2) note = "（今日已失败至少2次，留待兜底）";
        const line = `${acc.label}(${maskEmail(acc.email)}): ${deferred ? "暂缓" : "失败"} - ${describeError(err)}${note}`;
        console.log(`[Qingxiang] ${line}`);
        result = { ok: false, deferred, alert: true, line };
        if (storageFailure) paused = "存储读取异常，暂停";
        if (err?.pauseSite || consecutiveNetwork >= 3) {
          paused = err?.pauseSite ? `HTTP ${err.status} 站点暂停` : "连续网络异常暂停";
          const nextHour = KOI_WINDOW_HOURS.concat(23, 24).find((h) => h > bj.hour);
          const nextWindow = bj.dayIndex * 86400000 + (nextHour - 8) * 3600000;
          store.setPauseUntil(Math.max(nextWindow, err.retryAt || 0));
        }
      }
      results.push(result);
      if (plan.trackQueue && !store.setProgress(acc.email, { ...progress, signed: Boolean(result.didCheckin) })) {
        paused = "调度进度写入失败，暂停";
      }
      if (truncatedByBudget || paused) break;
    }

    const remainingLocal = cfg.accounts.filter((a) => store.getCheckinDate(a.email) !== bj.date).length;
    const report = buildReport(results, {
      totalOrdered: plan.ordered.length,
      remainingLocal,
      truncatedByBudget,
      paused,
      warnings: Array.from(store.warnings || []),
      unstarted: Math.max(0, (plan.guardWindow ? plan.pending.length : plan.candidates.length) - results.length),
      cfg,
    });
    console.log(`[Qingxiang] ${report.summary} | ${report.sub}`);

    if (report.shouldNotify) {
      await notifyFn(report.title, report.sub, report.body);
    }
    if (!cfg.dryRun && typeof envObj.reportPulse === "function") {
      const complete = !truncatedByBudget && !paused && !store.warnings?.size && report.okCount === results.length;
      const pStatus = complete ? "ok" : (report.okCount > 0 ? "warn" : "fail");
      envObj.reportPulse("qingxiang-checkin", pStatus, report.sub);
    }
    if (envObj.isNode && report.okCount === 0 && typeof process !== "undefined") {
      process.exitCode = 1;
    }
    return envObj.done();
  } catch (err) {
    const msg = describeError(err);
    if (envObj.isNode && typeof process !== "undefined") process.exitCode = 1;
    console.log(`[Qingxiang] 未捕获异常: ${msg}`);
    if (!dryRun && typeof envObj.reportPulse === "function") {
      envObj.reportPulse("qingxiang-checkin", "fail", msg.slice(0, 60));
    }
    try {
      await notifyFn("轻享AI 签到异常", "运行中断", msg);
    } catch {}
    return envObj.done();
  }
}

if (!globalThis.__QINGXIANG_TEST__) {
  run();
}
