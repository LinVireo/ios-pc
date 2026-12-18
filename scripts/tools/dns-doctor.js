/**
 * Loon DNS 全景体检面板（纯本机、零 MITM、零外部 API 依赖）
 * 依赖：Loon Build >= 988 原生 $dns.query(options, callback) 与 $utils.{geoip,ipasn,ipaso}
 * 官方签名核验（docs/Script/script_api §10）：
 *   $dns.query({ domain, protocol?: "auto"|"udp"|"doh"|"doh3"|"quic", server?, timeout? }, cb)
 *   - 无 type 参数，固定同时查询 A 与 AAAA（含 CNAME），返回 { domain, protocol, server, fromCache, answers }
 */
(() => {
  const g = globalThis;

  function parseArgs() {
    const raw = g.$argument;
    if (!raw) return {};
    if (typeof raw === "object") return raw;
    const s = String(raw).trim();
    if (s.startsWith("{")) {
      try { return JSON.parse(s); } catch { return {}; }
    }
    const out = {};
    for (const part of s.split("&")) {
      const i = part.indexOf("=");
      if (i > 0) {
        try {
          out[decodeURIComponent(part.slice(0, i))] = decodeURIComponent(part.slice(i + 1).replace(/\+/g, " "));
        } catch {
          out[part.slice(0, i)] = part.slice(i + 1);
        }
      }
    }
    return out;
  }

  function asBool(v, fallback) {
    if (typeof v === "boolean") return v;
    if (v === undefined || v === null || v === "") return fallback;
    const s = String(v).trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(s)) return true;
    if (["0", "false", "no", "off"].includes(s)) return false;
    return fallback;
  }

  function asStr(v, fallback) {
    if (v === undefined || v === null) return fallback;
    const s = String(v).trim();
    return s || fallback;
  }

  function isFakeIp(ip) {
    if (!ip || !ip.startsWith("198.")) return false;
    const parts = ip.split(".");
    if (parts.length !== 4) return false;
    const b = Number(parts[1]);
    return b === 18 || b === 19;
  }

  const POLLUTED_ASNS = new Set(["13414", "19679", "32934"]);

  function ipInfo(ip) {
    if (!ip) return { cc: "", asn: "", aso: "", text: "" };
    if (isFakeIp(ip)) return { cc: "", asn: "", aso: "", text: "Fake-IP" };
    const u = g.$utils;
    if (!u) return { cc: "", asn: "", aso: "", text: "" };
    let cc = "", asn = "", aso = "";
    const parts = [];
    try {
      if (typeof u.geoip === "function") {
        cc = String(u.geoip(ip) || "");
        if (cc) parts.push(cc);
      }
      if (typeof u.ipasn === "function") {
        asn = String(u.ipasn(ip) || "").replace(/^AS/i, "");
        if (asn) parts.push(`AS${asn}`);
      }
      if (typeof u.ipaso === "function") {
        aso = String(u.ipaso(ip) || "");
        if (aso) parts.push(aso.slice(0, 22));
      }
    } catch (_e) {}
    return { cc, asn, aso, text: parts.join(" ") };
  }

  function queryOne(domain, probeCfg, timeoutMs) {
    return new Promise((resolve) => {
      const t0 = Date.now();
      const opts = { domain, timeout: timeoutMs };
      if (probeCfg.protocol) opts.protocol = probeCfg.protocol;
      if (probeCfg.server) opts.server = probeCfg.server;
      try {
        g.$dns.query(opts, (err, res) => {
          const ms = Date.now() - t0;
          if (err || !res) {
            const code = err?.code || "ERR";
            const msg = err?.message || String(err || "empty result");
            return resolve({ label: probeCfg.label, ok: false, ms, err: `${code}: ${msg}` });
          }
          const answers = Array.isArray(res.answers) ? res.answers : [];
          const v4 = answers.filter((a) => a && a.type === "A").map((a) => a.value);
          const v6 = answers.filter((a) => a && a.type === "AAAA").map((a) => a.value);
          const firstIp = v4[0] || v6[0] || "";
          const info = ipInfo(firstIp);
          resolve({
            label: probeCfg.label,
            ok: true,
            ms,
            protocol: res.protocol || probeCfg.protocol || "auto",
            server: res.server || probeCfg.server || "default",
            fromCache: Boolean(res.fromCache),
            v4,
            v6,
            firstIp,
            cc: info.cc,
            asn: info.asn,
            meta: info.text,
          });
        });
      } catch (e) {
        resolve({ label: probeCfg.label, ok: false, ms: Date.now() - t0, err: e?.message || String(e) });
      }
    });
  }

  function fmtProbe(r) {
    if (!r.ok) return `❌ ${r.label}: ${r.err} (${r.ms}ms)`;
    const tag = r.fromCache ? "缓存" : `${r.ms}ms`;
    const ipShow = r.firstIp || "无A/AAAA";
    const stack = r.v4.length && r.v6.length ? "v4+v6" : (r.v6.length ? "v6" : (r.v4.length ? "v4" : "-"));
    const meta = r.meta ? ` [${r.meta}]` : "";
    return `✅ ${r.label}(${tag}): ${ipShow} (${stack})${meta}`;
  }

  async function run() {
    if (!g.$dns || typeof g.$dns.query !== "function") {
      const msg = "当前环境不支持原生 $dns.query（需 Loon Build >= 988 / iOS 3.5.1+）";
      console.log(`[DNSDoctor] ${msg}`);
      return g.$done({ title: "DNS 体检不可用", content: msg, icon: "exclamationmark.triangle.fill", "icon-color": "#FF9500" });
    }

    const args = parseArgs();
    const domestic = asStr(args.DomesticDomain, "www.taobao.com");
    const globalDom = asStr(args.GlobalDomain, "chatgpt.com");
    const dohServer = asStr(args.DohServer, "https://dns.alidns.com/dns-query");
    const doh3Server = asStr(args.Doh3Server, "h3://223.6.6.6/dns-query");
    const doqServer = asStr(args.DoqServer, "quic://dns.alidns.com:853");
    const timeoutMs = Math.max(1000, Math.min(8000, Number(args.TimeoutMs) || 3000));
    const notifyCopy = asBool(args.NotifyCopy, true);

    const probes = [
      { label: "Loon默认" },
      { label: "System", protocol: "udp", server: "system" },
      { label: "DoH", protocol: "doh", server: dohServer },
      { label: "DoH3", protocol: "doh3", server: doh3Server },
      { label: "DoQ", protocol: "quic", server: doqServer },
    ];

    const [domRes, glbRes] = await Promise.all([
      Promise.all(probes.map((p) => queryOne(domestic, p, timeoutMs))),
      Promise.all(probes.map((p) => queryOne(globalDom, p, timeoutMs))),
    ]);

    const encRows = ["DoH", "DoH3", "DoQ"].map((name) => {
      const a = domRes.find((x) => x.label === name);
      const b = glbRes.find((x) => x.label === name);
      const okCnt = (a?.ok ? 1 : 0) + (b?.ok ? 1 : 0);
      const avgMs = okCnt > 0 ? Math.round(((a?.ok ? a.ms : 0) + (b?.ok ? b.ms : 0)) / okCnt) : -1;
      return { name, okCnt, avgMs, text: `${name}:${okCnt}/2${avgMs >= 0 ? `(${avgMs}ms)` : "(不可用)"}` };
    });
    const bestEnc = encRows
      .filter((x) => x.okCnt === 2 && x.avgMs >= 0)
      .sort((a, b) => a.avgMs - b.avgMs)[0];
    const bestTip = bestEnc ? `本网最优加密DNS: ${bestEnc.name} (${bestEnc.avgMs}ms)` : "本网加密DNS部分异常，建议保留 DoH";

    const loonDom = domRes[0];
    const loonGlb = glbRes[0];
    const pollutedHit = glbRes.some((r) => r.ok && (POLLUTED_ASNS.has(r.asn) || r.cc === "CN"));
    const glbNote = !loonGlb?.ok
      ? "海外域默认解析失败"
      : (pollutedHit
        ? "海外域检测到本地DNS污染（域名代理规则不受影响）"
        : `海外域本地解析正常 (${loonGlb.meta || loonGlb.firstIp})`);
    const domIps = new Set(domRes.filter((r) => r.ok && r.v4[0] && !isFakeIp(r.v4[0])).map((r) => r.v4[0]));
    const summaryLine = `协议测速: ${encRows.map((x) => x.text).join(" | ")}`;

    const reportLines = [
      summaryLine,
      bestTip,
      `状态: ${glbNote} · 国内多路 IP 集合=${domIps.size}`,
      `— 国内: ${domestic} —`,
      ...domRes.map(fmtProbe),
      `— 海外: ${globalDom} —`,
      ...glbRes.map(fmtProbe),
    ];
    const fullReport = reportLines.join("\n");
    console.log(`[DNSDoctor]\n${fullReport}`);

    if (notifyCopy && g.$notification && typeof g.$notification.post === "function") {
      g.$notification.post(
        "DNS 全景体检完成",
        bestTip,
        `${summaryLine}\n${glbNote}（完整报告已附剪贴板）`,
        { clipboard: fullReport }
      );
    }

    const allOk = domRes.filter((r) => r.label === "Loon默认" || r.label === "DoH").every((r) => r.ok);
    const panelLines = [
      summaryLine,
      bestTip,
      `状态: ${glbNote}`,
      `国内(${domestic}): ${loonDom.ok ? `${loonDom.firstIp} (${loonDom.fromCache ? "缓存" : `${loonDom.ms}ms`})` : loonDom.err}`,
      `海外(${globalDom}): ${loonGlb.ok ? `${loonGlb.firstIp} (${loonGlb.fromCache ? "缓存" : `${loonGlb.ms}ms`})` : loonGlb.err}`,
    ];
    g.$done({
      title: "DNS 全景体检",
      content: panelLines.join("\n"),
      icon: allOk ? "checkmark.shield.fill" : "exclamationmark.triangle.fill",
      "icon-color": allOk ? "#34C759" : "#FF9500",
    });
  }

  run();
})();
