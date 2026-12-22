/**
 * Upstream: https://github.com/ZenmoFeiShi/Qx/blob/main/LaiChong.js
 * Ported to cross-platform (Loon / Quantumult X / Node) via shared/shim.js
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
const __lcEnv = installQXBridge("LaiChong");

(function () {
const LC_NAME = "莱充";
const LC_STORE = "laichon_qx_auth_v1";
const LC_HOST = "https://saas.laichon.com/api/app";
const LC_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 27_2_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.81(0x1800512c) NetType/WIFI Language/zh_CN";
const LC_REFERER = "https://servicewechat.com/wxa68db1dabe823e7e/668/page-frame.html";
const LC_GAP = 2500;
const LC_VIDEO_GAP = 48000;
const LC_VIDEO_TYPE = 5;
const LC_SHARE_TYPE = 8;
const lcIsRequest = typeof $request !== "undefined" && !!$request;

function lcHeader(headers, name) {
    const keys = Object.keys(headers || {});
    for (let i = 0; i < keys.length; i++) {
        if (keys[i].toLowerCase() === name.toLowerCase()) return String(headers[keys[i]] || "");
    }
    return "";
}

function lcLoad() {
    try { return JSON.parse($prefs.valueForKey(LC_STORE) || "{}"); } catch (e) { return {}; }
}

function lcSave(value) { $prefs.setValueForKey(JSON.stringify(value), LC_STORE); }
function lcSleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)); }
function lcNotify(title, body) { $notify(LC_NAME, title, body || ""); }

function lcError(err) {
    return (err && (err.message || err.error)) || String(err || "未知错误");
}

function lcPoints(data) {
    if (!data) return 0;
    const value = data.points !== undefined ? data.points : data.new_points;
    return Number(value) || 0;
}

function lcCstDate() {
    const d = new Date(Date.now() + 8 * 3600 * 1000);
    const z = n => String(n).padStart(2, "0");
    return d.getUTCFullYear() + "-" + z(d.getUTCMonth() + 1) + "-" + z(d.getUTCDate());
}

function lcServerTime(text) {
    if (!text) return 0;
    const value = Date.parse(String(text).replace(" ", "T") + "+08:00");
    return isNaN(value) ? 0 : value;
}

function lcMaybeExpired(err) {
    const text = lcError(err) + " " + ((err && err.code) || "");
    return /401|unauth|token|登录|授权|过期|失效/i.test(text);
}

async function lcApi(auth, path, body) {
    const headers = {
        "content-type": "application/json",
        "Authorization": auth.authorization,
        "Service-Code": auth.serviceCode || "WYC-MI-WEIXIN",
        "openid": auth.openid || "",
        "User-Agent": auth.ua || LC_UA,
        "Referer": LC_REFERER,
        "Accept": "application/json"
    };
    const resp = await $task.fetch({
        url: LC_HOST + path,
        method: "POST",
        headers: headers,
        body: JSON.stringify(body || {})
    });
    let obj;
    try { obj = JSON.parse(resp.body || "{}"); } catch (e) {
        throw new Error("HTTP " + resp.statusCode + "，返回非 JSON");
    }
    if (resp.statusCode !== 200) {
        const error = new Error("HTTP " + resp.statusCode + " " + (obj.msg || ""));
        error.code = obj.code;
        throw error;
    }
    if (Number(obj.code) !== 0) {
        const error = new Error(obj.msg || ("业务错误 " + obj.code));
        error.code = obj.code;
        throw error;
    }
    return obj.data || {};
}

async function lcClaim(auth, task) {
    if (!task || Number(task.unclaimed_points) <= 0) return 0;
    const amount = Number(task.unclaimed_points) || 0;
    await lcApi(auth, "/task/claim", { period_id: task.id });
    return amount;
}

async function lcWaitVideoSlot(lastAt) {
    const wait = LC_VIDEO_GAP - (Date.now() - lastAt);
    if (wait > 0) await lcSleep(wait);
    const lastSlot = Math.floor((lastAt + 8 * 3600 * 1000) / 60000);
    while (Math.floor((Date.now() + 8 * 3600 * 1000) / 60000) <= lastSlot) {
        await lcSleep(500);
    }
    await lcSleep(500);
}

async function lcFinishTask(auth, task, isVideo) {
    let current = task;
    let progress = Number(current.current_progress) || 0;
    const target = Number(current.target_progress) || 0;
    let completed = 0;
    let claimed = 0;
    let lastError = "";
    let lastAt = 0;
    if (isVideo && Number(task.current_progress) > 0) {
        const updated = lcServerTime(task.updated_at);
        if (updated && Date.now() - updated < 300000) lastAt = updated;
    }
    const maxAttempts = Math.max(target - progress, 0) + 2;
    let attempts = 0;
    while (progress < target && attempts < maxAttempts) {
        if (lcBudgetLeft() < (isVideo ? 52000 : 8000)) {
            lastError = "超时保护提前收尾";
            break;
        }
        attempts++;
        if (isVideo && lastAt) await lcWaitVideoSlot(lastAt);
        let result;
        try {
            result = await lcApi(auth, "/task/complete", { period_id: current.id });
        } catch (e) {
            lastError = lcError(e);
            if (isVideo && (Number(e.code) === 500 || /HTTP 500/.test(lcError(e))) && attempts < maxAttempts) {
                lastAt = Date.now();
                continue;
            }
            break;
        }
        completed++;
        lastAt = Date.now();
        current = result || current;
        const newProgress = Number(result.current_progress);
        if (!isNaN(newProgress)) progress = newProgress;
        if (Number(result.unclaimed_points) > 0) {
            try { claimed += await lcClaim(auth, result); }
            catch (e) { lastError = "领取：" + lcError(e); }
        }
        if (!isVideo && progress < target) await lcSleep(LC_GAP);
    }
    return { completed: completed, progress: progress, target: target, claimed: claimed, error: lastError };
}

let lcDeadline = 0;
function lcBudgetLeft() { return lcDeadline ? (lcDeadline - Date.now()) : 150000; }

async function lcRun() {
    lcDeadline = Date.now() + 145000;
    const auth = lcLoad();
    if (!auth.authorization || !auth.openid) {
        __lcEnv.reportPulse("laichong-checkin", "warn", "未获取CK");
        lcNotify("尚未获取 CK", "请打开莱充小程序，进入积分任务页面");
        return;
    }
    const lines = [];
    let hasError = false;
    let beforePoints = null;
    try {
        beforePoints = lcPoints(await lcApi(auth, "/task/pointsInfo", {}));
    } catch (e) {
        if (lcMaybeExpired(e)) { __lcEnv.reportPulse("laichong-checkin", "expired", "CK已失效"); lcNotify("CK 已失效", "请重新打开莱充小程序积分页"); return; }
        throw e;
    }

    try {
        const sign = await lcApi(auth, "/task/signInfo", {});
        if (sign && sign.id) {
            if (sign.is_signed === true || (Number(sign.current_progress) > 0 && String(sign.updated_at || "").slice(0, 10) === lcCstDate())) {
                lines.push("签到：今日已完成");
            } else {
                try {
                    const result = await lcApi(auth, "/task/complete", { period_id: sign.id });
                    if (Number(result.unclaimed_points) > 0) {
                        try { await lcApi(auth, "/task/claim", { period_id: sign.id }); } catch (e) { hasError = true; }
                    }
                    lines.push("签到：成功");
                } catch (e) {
                    const message = lcError(e);
                    if (/已签|重复|已完成/.test(message)) lines.push("签到：今日已完成");
                    else { lines.push("签到：" + message); hasError = true; }
                }
            }
        } else {
            lines.push("签到：未找到签到任务");
        }
    } catch (e) {
        if (lcMaybeExpired(e)) { __lcEnv.reportPulse("laichong-checkin", "expired", "CK已失效"); lcNotify("CK 已失效", "请重新打开莱充小程序积分页"); return; }
        lines.push("签到：" + lcError(e));
        hasError = true;
    }

    async function lcRunKind(type, label, isVideo) {
        let tasks = [];
        try {
            const data = await lcApi(auth, "/task/list", {});
            tasks = (data.doing_tasks || []).filter(t => Number(t.task_type) === type);
        } catch (e) {
            lines.push(label + "：获取任务失败 " + lcError(e));
            hasError = true;
            return;
        }
        if (!tasks.length) { lines.push(label + "：暂无任务"); return; }
        for (let i = 0; i < tasks.length; i++) {
            const task = tasks[i];
            const beforeProgress = Number(task.current_progress) || 0;
            const target = Number(task.target_progress) || 0;
            if (beforeProgress >= target) {
                lines.push(label + "：" + beforeProgress + "/" + target + " 已满");
                continue;
            }
            const result = await lcFinishTask(auth, task, isVideo);
            let line = label + "：" + result.progress + "/" + result.target + "（本轮 " + result.completed + " 次";
            if (result.claimed > 0) line += "，领取 " + result.claimed + " 积分";
            line += "）";
            if (result.progress < result.target) {
                if (result.error) line += " " + result.error;
                hasError = true;
            }
            lines.push(line);
            if (i + 1 < tasks.length) await lcSleep(LC_GAP);
        }
    }

    await lcRunKind(LC_VIDEO_TYPE, "视频任务", true);
    await lcSleep(LC_GAP);
    await lcRunKind(LC_SHARE_TYPE, "分享任务", false);

    try {
        const data = await lcApi(auth, "/task/list", {});
        const pending = (data.doing_tasks || []).filter(t => (Number(t.task_type) === LC_VIDEO_TYPE || Number(t.task_type) === LC_SHARE_TYPE) && Number(t.unclaimed_points) > 0);
        let claimed = 0;
        for (let i = 0; i < pending.length; i++) {
            try { claimed += await lcClaim(auth, pending[i]); } catch (e) { hasError = true; }
        }
        if (claimed > 0) lines.push("补领：" + claimed + " 积分");
    } catch (e) {}

    let afterPoints = beforePoints;
    try { afterPoints = lcPoints(await lcApi(auth, "/task/pointsInfo", {})); } catch (e) {}
    const delta = Math.max(0, afterPoints - beforePoints);
    lines.push("积分：" + beforePoints + " → " + afterPoints + "（+" + delta + "）");
    __lcEnv.reportPulse("laichong-checkin", hasError ? "warn" : "ok", `积分+${delta}`);
    lcNotify(hasError ? "每日任务需要关注" : "每日任务完成", lines.join("\n"));
}

if (lcIsRequest) {
    try {
        const authorization = lcHeader($request.headers, "Authorization");
        const openid = lcHeader($request.headers, "openid");
        const serviceCode = lcHeader($request.headers, "Service-Code");
        const ua = lcHeader($request.headers, "User-Agent");
        if (/^bearer\s+\S+/i.test(authorization)) {
            const old = lcLoad();
            const next = {
                authorization: authorization,
                openid: openid || old.openid || "",
                serviceCode: serviceCode || old.serviceCode || "WYC-MI-WEIXIN",
                ua: ua || old.ua || LC_UA,
                updatedAt: Date.now()
            };
            if (next.authorization !== old.authorization || next.openid !== old.openid || next.serviceCode !== old.serviceCode) {
                lcSave(next);
                lcNotify("CK 已保存", "授权信息已更新，每日任务将自动执行");
            }
        }
    } catch (e) { console.log("[莱充] CK 保存失败：" + lcError(e)); }
    $done({});
} else {
    lcRun().catch(e => {
        const em = lcError(e);
        __lcEnv.reportPulse("laichong-checkin", lcMaybeExpired(e) ? "expired" : "fail", String(em).slice(0, 60));
        lcNotify("任务异常", em);
    }).then(() => $done(), () => $done());
}
})();
