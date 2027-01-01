// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: blue; icon-glyph: shield-alt;

/**
 * iOS 随身代理桌面仪表盘小组件（Loon App Store 3.5.4 + QX TF 1.10.0(982) 双模）
 *
 * 参数用法（桌面长按小组件 -> 编辑小组件 -> Parameter）：
 * 1) 留空或填 `loon`：
 *    读取 Loon 本地控制面 `http://loon.panel/api/state`（当前模式、四大风控出口、今日签到脉搏）
 * 2) 填 `qx|http://127.0.0.1:<port>/mcp|Bearer <token>`（QX TF 1.10.0 Build 982+）：
 *    直连 QX 本机内置 MCP（真实 NE 内存 / 峰值 / 余量 + 四大风控组落地）
 */

const RAW_PARAM = String(args.widgetParameter || "loon").trim();
const IS_QX = RAW_PARAM.toLowerCase().startsWith("qx|");

const C = {
  bg: Color.dynamic(new Color("#FFFFFF"), new Color("#1C1C1E")),
  card: Color.dynamic(new Color("#F5F5F7"), new Color("#2C2C2E")),
  ink: Color.dynamic(new Color("#1D1D1F"), new Color("#F5F5F7")),
  sub: Color.dynamic(new Color("#6E6E73"), new Color("#A1A1A6")),
  blue: Color.dynamic(new Color("#0071E3"), new Color("#2997FF")),
  ok: Color.dynamic(new Color("#1E8E3E"), new Color("#32D74B")),
  warn: Color.dynamic(new Color("#C47A00"), new Color("#FFD60A")),
  bad: Color.dynamic(new Color("#D93025"), new Color("#FF453A")),
};

function fmtMb(bytes) {
  if (typeof bytes !== "number" || !Number.isFinite(bytes)) return "N/A";
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function shortGroup(name) {
  return String(name || "")
    .replace(/^🤖\s*/, "AI ")
    .replace(/^🪙\s*/, "加密 ")
    .replace(/^💳\s*/, "支付 ")
    .replace(/^🎵\s*/, "TT ")
    .replace(/服务|货币|海外/, "")
    .trim();
}

function parseMcpBody(raw) {
  const s = String(raw || "").trim();
  if (s.startsWith("data:") || s.includes("\ndata:")) {
    for (const line of s.split(/\r?\n/)) {
      if (line.startsWith("data:")) return JSON.parse(line.slice(5).trim());
    }
  }
  return s ? JSON.parse(s) : {};
}

async function fetchLoonState() {
  const req = new Request("http://loon.panel/api/state");
  req.timeoutInterval = 4;
  return await req.loadJSON();
}

async function fetchQxMcp(url, auth) {
  const post = async (payload, sid) => {
    const req = new Request(url);
    req.method = "POST";
    req.timeoutInterval = 5;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    if (auth) headers.Authorization = auth.startsWith("Bearer ") ? auth : `Bearer ${auth}`;
    if (sid) headers["Mcp-Session-Id"] = sid;
    req.headers = headers;
    req.body = JSON.stringify(payload);
    const txt = await req.loadString();
    const respHeaders = req.response?.headers || {};
    const newSid = respHeaders["Mcp-Session-Id"] || respHeaders["mcp-session-id"] || sid;
    return { sid: newSid, data: parseMcpBody(txt) };
  };

  const init = await post({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "iospc-scriptable", version: "1.0" },
    },
  });
  const callTool = async (id, name, argumentsObj = {}) => {
    const r = await post({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: argumentsObj },
    }, init.sid);
    const content = r.data?.result?.content || [];
    const txt = content.filter((x) => x.type === "text").map((x) => x.text).join("\n").trim();
    try { return JSON.parse(txt); } catch { return { raw: txt }; }
  };

  const overview = await callTool(2, "get_overview");
  const policies = await callTool(3, "list_policies", { limit: 50 });
  return { overview, policies };
}

function addRow(w, left, right, rightColor = C.ink) {
  const row = w.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  const l = row.addText(left);
  l.font = Font.mediumSystemFont(11.5);
  l.textColor = C.sub;
  l.lineLimit = 1;
  row.addSpacer();
  const r = row.addText(right);
  r.font = Font.semiboldSystemFont(11.5);
  r.textColor = rightColor;
  r.lineLimit = 1;
  r.minimumScaleFactor = 0.75;
}

async function buildWidget() {
  const w = new ListWidget();
  w.backgroundColor = C.bg;
  w.setPadding(12, 14, 12, 14);
  w.refreshAfterDate = new Date(Date.now() + 10 * 60 * 1000);

  if (!IS_QX) {
    w.url = "http://loon.panel/";
    try {
      const st = await fetchLoonState();
      const head = w.addStack();
      head.layoutHorizontally();
      head.centerAlignContent();
      const title = head.addText("Loon 控制面");
      title.font = Font.boldSystemFont(13);
      title.textColor = C.ink;
      head.addSpacer();
      const modePill = head.addText(`${st.modeName || "未知"}${st.ssid ? " · " + st.ssid : ""}`);
      modePill.font = Font.semiboldSystemFont(11);
      modePill.textColor = st.mode === 0 ? C.warn : C.blue;
      modePill.lineLimit = 1;

      w.addSpacer(6);

      const p = st.pulse || { total: 0, okCount: 0, failCount: 0, items: [] };
      const pulseBox = w.addStack();
      pulseBox.backgroundColor = C.card;
      pulseBox.cornerRadius = 8;
      pulseBox.setPadding(5, 8, 5, 8);
      pulseBox.layoutHorizontally();
      const pLabel = p.total === 0
        ? "签到脉搏 · 今日待上报"
        : (p.failCount > 0
          ? `⚠️ ${p.failCount} 项异常：${p.items.filter((x) => x.st !== "ok").slice(0, 2).map((x) => x.id).join("、")}`
          : `✅ 签到脉搏 ${p.okCount}/${p.total} 全绿`);
      const pt = pulseBox.addText(pLabel);
      pt.font = Font.semiboldSystemFont(11);
      pt.textColor = p.failCount > 0 ? C.bad : (p.total > 0 ? C.ok : C.sub);
      pt.lineLimit = 1;
      pt.minimumScaleFactor = 0.75;

      w.addSpacer(6);

      for (const g of (st.groups || []).slice(0, 4)) {
        addRow(w, shortGroup(g.name), g.current || "未读取", g.current ? C.ink : C.sub);
        w.addSpacer(2);
      }
    } catch (e) {
      const t = w.addText("Loon Panel 未连接");
      t.font = Font.boldSystemFont(13);
      t.textColor = C.bad;
      w.addSpacer(4);
      const sub = w.addText("请确认 Loon 已开启且启用了 loon-panel.lpx");
      sub.font = Font.systemFont(11);
      sub.textColor = C.sub;
    }
    return w;
  }

  const [, mcpUrl, mcpAuth] = RAW_PARAM.split("|");
  try {
    if (!mcpUrl) throw new Error("参数格式：qx|http://127.0.0.1:<port>/mcp|<token>");
    const { overview, policies } = await fetchQxMcp(mcpUrl.trim(), (mcpAuth || "").trim());
    const mem = overview.memory || {};
    const curBytes = mem.footprint_bytes;
    const peakBytes = mem.peak_footprint_bytes;
    const remBytes = mem.limit_bytes_remaining;
    const isHighMem = typeof curBytes === "number" && curBytes > 38 * 1024 * 1024;
    const mode = overview.outbound_mode || overview.tunnel?.outbound_mode || "-";

    const head = w.addStack();
    head.layoutHorizontally();
    head.centerAlignContent();
    const title = head.addText("QX TF 实况");
    title.font = Font.boldSystemFont(13);
    title.textColor = C.ink;
    head.addSpacer();
    const m = head.addText(String(mode));
    m.font = Font.semiboldSystemFont(11);
    m.textColor = C.blue;

    w.addSpacer(6);

    const memBox = w.addStack();
    memBox.backgroundColor = C.card;
    memBox.cornerRadius = 8;
    memBox.setPadding(5, 8, 5, 8);
    memBox.layoutHorizontally();
    const mt = memBox.addText(`NE 内存 ${fmtMb(curBytes)} · 峰 ${fmtMb(peakBytes)} · 余 ${fmtMb(remBytes)}`);
    mt.font = Font.semiboldSystemFont(10.5);
    mt.textColor = isHighMem ? C.bad : C.ok;
    mt.lineLimit = 1;
    mt.minimumScaleFactor = 0.72;

    w.addSpacer(6);

    const polList = policies.policies || [];
    const byName = new Map(polList.map((p) => [p.name, p.route || []]));
    for (const rg of ["AI", "Crypto", "Payment", "TikTok"]) {
      const route = byName.get(rg) || [];
      const leaf = route.length > 1 ? route[route.length - 1] : "-";
      addRow(w, rg, leaf, leaf === "-" ? C.sub : C.ink);
      w.addSpacer(2);
    }
  } catch (e) {
    const t = w.addText("QX MCP 未连接");
    t.font = Font.boldSystemFont(13);
    t.textColor = C.bad;
    w.addSpacer(4);
    const sub = w.addText(String(e?.message || e).slice(0, 80));
    sub.font = Font.systemFont(10.5);
    sub.textColor = C.sub;
  }
  return w;
}

const widget = await buildWidget();
if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  await widget.presentMedium();
}
Script.complete();
