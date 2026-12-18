/**
 * Loon 智能网络环境联动（network-changed + generic 状态自检）
 * 能力（经 GPT-6.3 Astra & DeepSeek V4.1 双模型审查加固）：
 *   1. 三态网络判定（WIFI / CELLULAR / UNKNOWN）：默认空 SSID 视为 UNKNOWN 不误切，避免无定位权限或切网瞬态误动作
 *   2. 切网就绪延迟（SettleDelayMs）+ 持久运行代次令牌（runToken）+ 回调快照复核，彻底杜绝旧回调覆盖新网络
 *   3. 可信 Wi-Fi 自动切全局直连（running_model=0），离开自动恢复目标运行模式，写入后强制回读核验
 *   4. 按 SSID / CELLULAR / * 动态切换策略组，写入前后校验候选目标并回读确认
 *   5. 切网后可选对主力策略组经 node 发 204 探活（基于 Loon §7.2 官方 node 参数），异常自动 Failover 至已校验备选策略
 *   6. 自检与故障通知附带 attach.clipboard 状态快照，便于一键复制排查
 * 适用：Loon 3.5.1 (983)+（依赖 network-changed 与 $config API，免 MITM）
 */
(() => {
  const g = globalThis;
  const rawDone = typeof g.$done === "function" ? g.$done : () => {};
  const configApi = g.$config;
  const store = g.$persistentStore;
  const notifyApi = g.$notification;
  const http = g.$httpClient;

  const STATE_KEY = "ios_pc_net_auto_switch_state_v2";
  const TOKEN_KEY = "ios_pc_net_auto_switch_token_v2";
  const MODEL_NAMES = { 0: "全局直连", 1: "自动分流", 2: "全局代理" };

  let finished = false;
  function safeDone() {
    if (finished) return;
    finished = true;
    rawDone();
  }

  function safeClearTimer(id) {
    if (id !== null && id !== undefined && typeof clearTimeout === "function") {
      try {
        clearTimeout(id);
      } catch {}
    }
  }

  function parseArgs() {
    const raw = g.$argument;
    if (raw && typeof raw === "object") return raw;
    const out = {};
    if (typeof raw === "string" && raw.trim()) {
      for (const part of raw.split("&")) {
        const idx = part.indexOf("=");
        if (idx > 0) {
          const k = part.slice(0, idx).trim();
          const vRaw = part.slice(idx + 1).trim();
          try {
            out[k] = decodeURIComponent(vRaw);
          } catch {
            out[k] = vRaw;
          }
        }
      }
    }
    return out;
  }

  function strArg(args, key, fallback = "") {
    const v = args[key];
    if (v === undefined || v === null) return fallback;
    return String(v).trim();
  }

  function boolArg(args, key, fallback = false) {
    const v = args[key];
    if (v === undefined || v === null || v === "") return fallback;
    if (typeof v === "boolean") return v;
    const s = String(v).trim().toLowerCase();
    return s === "true" || s === "1" || s === "yes" || s === "on";
  }

  function numArg(args, key, fallback, min, max) {
    const raw = args[key];
    const n = raw === undefined || raw === null || raw === "" ? fallback : Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  function splitList(text) {
    return text
      .split(/[,，\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
  }

  function parsePolicyRules(text) {
    const rules = [];
    for (const seg of text.split(/[;；\n]/)) {
      const line = seg.trim();
      if (!line) continue;
      const colonIdx = line.indexOf(":");
      if (colonIdx <= 0) continue;
      const matcher = line.slice(0, colonIdx).trim();
      const rhs = line.slice(colonIdx + 1).trim();
      const pairs = [];
      for (const item of rhs.split(/[,，]/)) {
        const eqIdx = item.indexOf("=");
        if (eqIdx <= 0) continue;
        const group = item.slice(0, eqIdx).trim();
        const target = item.slice(eqIdx + 1).trim();
        if (group && target) pairs.push({ group, target });
      }
      if (matcher && pairs.length > 0) rules.push({ matcher, pairs });
    }
    return rules;
  }

  function readJsonStore(key) {
    if (!store || typeof store.read !== "function") return {};
    try {
      const txt = store.read(key);
      return txt ? JSON.parse(txt) : {};
    } catch {
      return {};
    }
  }

  function writeJsonStore(key, obj) {
    if (!store || typeof store.write !== "function") return;
    try {
      store.write(JSON.stringify(obj), key);
    } catch {}
  }

  function readConfigSnapshot() {
    let conf = {};
    try {
      conf = JSON.parse(configApi.getConfig() || "{}");
    } catch {
      conf = {};
    }
    const ssid = typeof conf.ssid === "string" ? conf.ssid.trim() : "";
    const runningModel = typeof conf.running_model === "number" ? conf.running_model : -1;
    const allGroups = Array.isArray(conf.all_policy_groups) ? conf.all_policy_groups : [];
    return { conf, ssid, runningModel, allGroups };
  }

  function readSelected(group) {
    if (!configApi || typeof configApi.getSelectedPolicy !== "function") return "";
    try {
      const val = configApi.getSelectedPolicy(group);
      return val === undefined || val === null ? "" : String(val);
    } catch {
      return "";
    }
  }

  function verifySubPolicy(group, target, timeoutMs, cb) {
    if (!configApi || typeof configApi.getSubPolicies !== "function") {
      return cb({ known: false, valid: true, members: [] });
    }
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cb({ known: false, valid: false, members: [], reason: "查询策略组成员超时" });
    }, timeoutMs);

    try {
      configApi.getSubPolicies(group, (text) => {
        if (settled) return;
        settled = true;
        safeClearTimer(timer);
        if (!text) {
          return cb({ known: true, valid: false, members: [], reason: `策略组「${group}」不存在或为空` });
        }
        try {
          const parsed = JSON.parse(text);
          const members = Array.isArray(parsed) ? parsed.map(String) : [];
          const valid = members.includes(target);
          cb({
            known: true,
            valid,
            members,
            reason: valid ? "" : `目标「${target}」不属于策略组「${group}」`,
          });
        } catch {
          cb({ known: false, valid: false, members: [], reason: "策略组成员列表解析失败" });
        }
      });
    } catch (e) {
      if (!settled) {
        settled = true;
        safeClearTimer(timer);
        cb({ known: false, valid: false, members: [], reason: `查询策略组异常: ${String(e)}` });
      }
    }
  }

  function sendNotify(title, sub, body, clipboardText) {
    if (!notifyApi || typeof notifyApi.post !== "function") return;
    if (clipboardText) {
      notifyApi.post(title, sub, body, { clipboard: clipboardText });
    } else {
      notifyApi.post(title, sub, body);
    }
  }

  if (!configApi || typeof configApi.getConfig !== "function") {
    console.log("[network-auto-switch] $config API 不可用（仅支持 Loon 3.5.1+）");
    return safeDone();
  }

  const args = parseArgs();
  const isManualDebug = strArg(args, "Mode") === "inspect";

  if (isManualDebug) {
    const snap = readConfigSnapshot();
    const netLabel = snap.ssid ? `Wi-Fi: ${snap.ssid}` : "SSID 为空（蜂窝或未获 Wi-Fi 读取权限）";
    const groups = snap.allGroups.slice(0, 10);
    const selectedLines = groups.map((grp) => `${grp} → ${readSelected(grp) || "-"}`);
    const lines = [
      `当前网络：${netLabel}`,
      `运行模式：${MODEL_NAMES[snap.runningModel] || snap.runningModel}`,
      selectedLines.length ? `策略快照：\n${selectedLines.join("\n")}` : "未读取到策略组列表",
      snap.ssid
        ? "提示：Wi-Fi SSID 读取正常，可在插件参数中按需开启「空 SSID 视为蜂窝」。"
        : "提示：若已连 Wi-Fi 仍为空，请先检查系统定位权限；切勿在未确认前开启「空 SSID 视为蜂窝」。",
    ];
    const detail = lines.join("\n");
    console.log(`[network-auto-switch] inspect\n${detail}`);
    sendNotify("网络联动 · 状态自检（点通知复制快照）", netLabel, detail, detail);
    return safeDone();
  }

  const directSsids = new Set(splitList(strArg(args, "DirectSSIDs", "")));
  const defaultModelStr = strArg(args, "DefaultModel", "1");
  const treatEmptyAsCellular = boolArg(args, "TreatEmptySsidAsCellular", false);
  const policyRules = parsePolicyRules(strArg(args, "PolicyRules", ""));
  const settleDelayMs = numArg(args, "SettleDelayMs", 1500, 0, 5000);
  const enableFailover = boolArg(args, "EnableFailover", false);
  const failoverGroup = strArg(args, "FailoverGroup", "🚀 节点选择");
  const failoverTarget = strArg(args, "FailoverTarget", "♻️ 自动选择");
  const checkUrl = strArg(args, "CheckURL", "http://cp.cloudflare.com/generate_204");
  const checkTimeoutMs = numArg(args, "CheckTimeoutMs", 4000, 1500, 12000);
  const notifyMode = strArg(args, "NotifyMode", "change");

  const runToken = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  if (store && typeof store.write === "function") {
    try {
      store.write(runToken, TOKEN_KEY);
    } catch {}
  }

  function isStaleRun() {
    if (!store || typeof store.read !== "function") return false;
    try {
      const latest = store.read(TOKEN_KEY);
      return Boolean(latest) && latest !== runToken;
    } catch {
      return false;
    }
  }

  function classifyNetwork(ssid) {
    if (ssid) return { kind: "WIFI", label: `Wi-Fi: ${ssid}`, id: `WIFI:${ssid}` };
    if (treatEmptyAsCellular) return { kind: "CELLULAR", label: "蜂窝网络", id: "CELLULAR" };
    return { kind: "UNKNOWN", label: "未知网络（SSID 为空）", id: "UNKNOWN" };
  }

  function executeAfterSettle() {
    if (isStaleRun()) {
      console.log("[network-auto-switch] 已有更新切网事件，丢弃过期触发");
      return safeDone();
    }

    const snap = readConfigSnapshot();
    const net = classifyNetwork(snap.ssid);

    // 三态安全保护：SSID 为空且未显式确认可区分蜂窝时，视为 UNKNOWN，不做任何破坏性切换
    if (net.kind === "UNKNOWN") {
      console.log("[network-auto-switch] 当前 SSID 为空且未开启空 SSID 视作蜂窝，跳过本次自动切换");
      if (notifyMode === "always") {
        sendNotify("网络环境联动", net.label, "保持当前运行模式与策略不变（防权限缺失或瞬态误切）");
      }
      return safeDone();
    }

    const actions = [];
    const errors = [];
    let targetModel = null;

    if (net.kind === "WIFI" && directSsids.has(snap.ssid)) {
      targetModel = 0;
    } else if (defaultModelStr === "0" || defaultModelStr === "1" || defaultModelStr === "2") {
      targetModel = Number(defaultModelStr);
    }

    let effectiveModel = snap.runningModel;
    if (targetModel !== null && targetModel !== snap.runningModel) {
      if (typeof configApi.setRunningModel === "function") {
        const accepted = configApi.setRunningModel(targetModel);
        const afterSnap = readConfigSnapshot();
        effectiveModel = afterSnap.runningModel;
        if (accepted && effectiveModel === targetModel) {
          actions.push(`运行模式：${MODEL_NAMES[snap.runningModel] || snap.runningModel} → ${MODEL_NAMES[targetModel]}`);
        } else {
          errors.push(
            `运行模式切换未生效（目标 ${MODEL_NAMES[targetModel]}，当前仍为 ${MODEL_NAMES[effectiveModel] || effectiveModel}）`
          );
        }
      } else {
        errors.push("$config.setRunningModel 不可用");
      }
    }

    // 策略组规则匹配优先级：精确 SSID > CELLULAR > *
    const exactRule = net.kind === "WIFI" ? policyRules.find((r) => r.matcher === snap.ssid) : null;
    const cellularRule = net.kind === "CELLULAR" ? policyRules.find((r) => r.matcher.toUpperCase() === "CELLULAR") : null;
    const wildcardRule = policyRules.find((r) => r.matcher === "*");
    const chosen = exactRule || cellularRule || wildcardRule;
    const matchedPairs = chosen ? chosen.pairs : [];

    for (const { group, target } of matchedPairs) {
      const prev = readSelected(group);
      if (prev === target) continue;
      if (typeof configApi.setSelectPolicy !== "function") {
        errors.push(`$config.setSelectPolicy 不可用（跳过 ${group}）`);
        continue;
      }
      const accepted = configApi.setSelectPolicy(group, target);
      const after = readSelected(group);
      if (accepted && after === target) {
        actions.push(`${group}：${prev || "-"} → ${target}`);
      } else {
        errors.push(`${group} 切换「${target}」未生效（当前仍为 ${after || "-"}）`);
      }
    }

    const stateFingerprint = JSON.stringify({
      netId: net.id,
      model: effectiveModel,
      rules: matchedPairs,
    });
    const prevState = readJsonStore(STATE_KEY);
    const hasChanges = actions.length > 0 || errors.length > 0;
    const networkSwitched = prevState.fingerprint !== stateFingerprint;
    writeJsonStore(STATE_KEY, { fingerprint: stateFingerprint, updatedAt: Date.now() });

    function finish(extraActions, extraErrors) {
      const allActions = actions.concat(extraActions || []);
      const allErrors = errors.concat(extraErrors || []);
      const lines = allActions.concat(allErrors.map((e) => `⚠️ ${e}`));
      const summary = lines.length > 0 ? lines.join("\n") : `保持 ${MODEL_NAMES[effectiveModel] || effectiveModel}`;
      console.log(`[network-auto-switch] ${net.label} | ${summary.replace(/\n/g, "; ")}`);

      const shouldNotify =
        notifyMode === "always" ||
        (notifyMode === "change" && (allActions.length > 0 || allErrors.length > 0 || (networkSwitched && hasChanges)));

      if (shouldNotify) {
        const clip = allErrors.length > 0 ? `[network-auto-switch]\n${net.label}\n${summary}` : "";
        sendNotify("网络环境联动", net.label, summary, clip);
      }
      safeDone();
    }

    if (
      !enableFailover ||
      effectiveModel === 0 ||
      !failoverGroup ||
      !failoverTarget ||
      !http ||
      typeof http.get !== "function"
    ) {
      return finish([], []);
    }

    const selectedBeforeProbe = readSelected(failoverGroup);
    if (!selectedBeforeProbe) {
      return finish([], [`未读取到策略组「${failoverGroup}」当前选项，跳过探活`]);
    }
    if (selectedBeforeProbe === "DIRECT" || selectedBeforeProbe === failoverTarget) {
      return finish([], []);
    }

    // 先校验目标备选策略确实属于 failoverGroup，避免故障时切向不存在的策略名
    verifySubPolicy(failoverGroup, failoverTarget, 2000, (check) => {
      if (isStaleRun()) {
        console.log("[network-auto-switch] 校验策略组期间发生新切网，放弃过期探活");
        return safeDone();
      }
      if (!check.valid) {
        return finish([], [`Failover 配置无效：${check.reason}`]);
      }

      let probeDone = false;
      const probeGuard = setTimeout(() => {
        if (probeDone) return;
        probeDone = true;
        finish([], [`探活本地超时兜底(${checkTimeoutMs + 1500}ms)，未执行切换`]);
      }, checkTimeoutMs + 1500);

      http.get(
        {
          url: checkUrl,
          node: failoverGroup,
          timeout: checkTimeoutMs,
        },
        (err, resp) => {
          if (probeDone) return;
          probeDone = true;
          safeClearTimer(probeGuard);

          // 回调竞态复核：代次过期、网络已变、或用户手动改过该策略组时，一律放弃写入
          if (isStaleRun()) {
            console.log("[network-auto-switch] 探活回调到达时已有新切网事件，丢弃结果");
            return safeDone();
          }
          const nowSnap = readConfigSnapshot();
          const nowNet = classifyNetwork(nowSnap.ssid);
          const nowSelected = readSelected(failoverGroup);
          if (nowNet.id !== net.id || nowSnap.runningModel !== effectiveModel || nowSelected !== selectedBeforeProbe) {
            console.log("[network-auto-switch] 探活期间网络或策略组已变更，跳过 Failover 写入");
            return safeDone();
          }

          const status = (resp && (resp.status || resp.statusCode)) || 0;
          const healthy = !err && status >= 200 && status < 400;
          if (healthy) {
            return finish([], []);
          }

          const reason = err ? String(err) : `HTTP ${status}`;
          if (typeof configApi.setSelectPolicy !== "function") {
            return finish([], [`节点探活异常(${reason})，且 $config.setSelectPolicy 不可用`]);
          }
          const accepted = configApi.setSelectPolicy(failoverGroup, failoverTarget);
          const verified = readSelected(failoverGroup);
          if (accepted && verified === failoverTarget) {
            finish([`探活异常(${reason})，已自动切回：${failoverGroup}（${selectedBeforeProbe} → ${failoverTarget}）`], []);
          } else {
            finish([], [`探活异常(${reason})，切回「${failoverTarget}」未生效（当前仍为 ${verified || "-"}）`]);
          }
        }
      );
    });
  }

  if (settleDelayMs > 0) {
    setTimeout(executeAfterSettle, settleDelayMs);
  } else {
    executeAfterSettle();
  }
})();
