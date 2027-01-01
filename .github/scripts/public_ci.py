#!/usr/bin/env python3
"""Public-only CI, dual-platform rule sync, and upstream health checker for LinVireo/ios-pc.

Pure Python 3 stdlib (zero external dependencies). Never imports private local tools.
Subcommands:
  sync   : Compile rules/src/*.txt -> loon/rules/*.list & qx/rules/*.list
  check  : Run privacy scan, rule lint/mutex/sync check, Loon 14-section & QX baseline checks
  health : Probe external rule/plugin URLs referenced by loon/loon.conf & qx/baseline.conf
"""

from __future__ import annotations

import argparse
import concurrent.futures
import fnmatch
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
RULES_SRC = ROOT / "rules" / "src"
LOON_RULES = ROOT / "loon" / "rules"
QX_RULES = ROOT / "qx" / "rules"
LOON_CONF = ROOT / "loon" / "loon.conf"
QX_CONF = ROOT / "qx" / "baseline.conf"
REPO_RAW_PREFIX = "https://raw.githubusercontent.com/LinVireo/ios-pc/main/"

LOON_TYPE_MAP = {
    "IP6-CIDR": "IP-CIDR6",
}

QX_TYPE_MAP = {
    "DOMAIN": "host",
    "DOMAIN-SUFFIX": "host-suffix",
    "DOMAIN-KEYWORD": "host-keyword",
    "USER-AGENT": "user-agent",
    "IP-CIDR": "ip-cidr",
    "IP-CIDR6": "ip6-cidr",
    "IP6-CIDR": "ip6-cidr",
    "IP-ASN": "ip-asn",
    "GEOIP": "geoip",
}

RULE_POLICY = {
    "ai": ("AI", "AI"),
    "direct": ("DIRECT", "direct"),
    "geoip-cn": ("DIRECT", "direct"),
    "reject": ("REJECT", "reject"),
    "forum-direct": ("DIRECT", "direct"),
    "forum-proxy": ("PROXY", "Forum"),
}

EXPECTED_LOON_SECTIONS = [
    "[General]", "[Proxy]", "[Remote Proxy]", "[Remote Filter]",
    "[Proxy Group]", "[Proxy Chain]", "[Rule]", "[Remote Rule]",
    "[Rewrite]", "[Host]", "[Script]", "[Remote Script]",
    "[Plugin]", "[MITM]",
]

PUBLIC_SCAN_DIRS = ("loon", "qx", "rules", "scripts", "boxjs", "intent", "policy", "evals", "memory", ".github")
PUBLIC_SCAN_FILES = ("README.md",)

PRIVACY_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("CA private key (ca-p12)", re.compile(r"(?im)^\s*ca-p12\s*=\s*\S+")),
    ("CA passphrase", re.compile(r"(?im)^\s*ca-passphrase\s*=\s*\S+")),
    ("Base64 PKCS12 blob", re.compile(r"MII[A-Za-z0-9+/=]{40,}")),
    ("Tailscale auth-key", re.compile(r"tskey-auth-[A-Za-z0-9_-]{12,}")),
    ("Private tailnet hostname", re.compile(r"(?i)tail[a-f0-9]{6,}\.ts\.net")),
    ("Private sync domain", re.compile(r"(?i)sync\.0xlin\.uk")),
    ("URnetwork hosted proxy host", re.compile(r"(?i)\.bringyour\.com\b")),
    ("PEM private key", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("OpenAI/Anthropic key", re.compile(r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}\b")),
    ("GitHub PAT", re.compile(r"\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b")),
    ("NVIDIA key", re.compile(r"\bnvapi-[A-Za-z0-9_-]{20,}\b")),
    ("Google API key", re.compile(r"\bAIza[0-9A-Za-z_-]{30,}\b")),
    ("Subscription token query", re.compile(r"(?i)https?://(?!example\.com\b)[^/\s]+/[^\s,]*[?&]token=[A-Za-z0-9._-]{8,}")),
    (
        "Raw RSA/asymmetric key hex literal",
        re.compile(
            r"""(?i)\b[A-Z0-9_]*(?:PRIV(?:ATE)?|DEC_D|DEC_N|ENC_N|RSA_?[A-Z0-9_]*|PRIVATE_EXPONENT|V2_DEC|V2_ENC)[A-Z0-9_]*\s*[:=]\s*['"`][0-9a-fA-F]{64,}['"`]"""
        ),
    ),
    (
        "Hardcoded crypto/signing key literal",
        re.compile(
            r"""(?i)\b(?:AES|DES|RSA|HMAC|SIGN|ENCRYPT|DECRYPT|CIPHER|PRIV|PRIVATE)_?(?:KEY|SECRET|PRIV|D|N)\s*[:=]\s*['"`](?!<REDACTED|\{\{|example|dummy|test|placeholder)[A-Za-z0-9+/=_-]{16,}['"`]"""
        ),
    ),
]

# 公开侧第二道防线：与 intent/invariants.yaml 同步的金融/支付/身份认证 never_mitm 禁区 + 禁止宽通配符
NEVER_MITM_PATTERNS: tuple[str, ...] = (
    "*.icbc.com.cn", "*.ccb.com", "*.abchina.com", "*.boc.cn", "*.cmbchina.com",
    "*.bankcomm.com", "*.spdb.com.cn", "*.pingan.com", "*.citicbank.com", "*.cebbank.com",
    "*.cgbchina.com.cn", "*.95516.com", "*.unionpay.com",
    "*.alipay.com", "*.alipayobjects.com", "*.tenpay.com", "pay.weixin.qq.com",
    "*.paypal.com", "*.stripe.com", "*.adyen.com", "*.wise.com",
    "*.binance.com", "*.okx.com", "*.coinbase.com", "*.kraken.com",
    "appleid.apple.com", "idmsa.apple.com", "gsa.apple.com", "*.applepay.apple.com",
    "*.1password.com", "*.bitwarden.com", "*.keepassxc.org", "*.okta.com", "*.auth0.com",
    "*.gov.cn",
)
FORBIDDEN_MITM_WILDCARDS: frozenset[str] = frozenset({
    "*", "*.*", "*.com", "*.cn", "*.net", "*.org", "*.io", "*.app", "*.top", "*.com.cn",
})


def _norm_mitm_host(raw: str) -> str:
    h = raw.strip().strip('"').strip("'")
    h = re.sub(r"^(?:%append%|%insert%)\s+", "", h, flags=re.I).strip()
    if h.lower() in ("%append%", "%insert%") or h.startswith("-"):
        return ""
    return h.split(":", 1)[0].rstrip(".").lower()


def _mitm_hits_never(host: str, pat: str) -> bool:
    p = pat.strip().lower().rstrip(".")
    if p.startswith("*."):
        suf = p[2:]
        if host == suf or host.endswith("." + suf):
            return True
        if host.startswith("*.") and (host[2:] == suf or suf.endswith("." + host[2:])):
            return True
        if "*" in host and (fnmatch.fnmatchcase(suf, host) or fnmatch.fnmatchcase("sub." + suf, host)):
            return True
        return fnmatch.fnmatchcase(host, p) or fnmatch.fnmatchcase(host, suf)
    if host == p:
        return True
    if host.startswith("*.") and (p == host[2:] or p.endswith("." + host[2:])):
        return True
    return "*" in host and fnmatch.fnmatchcase(p, host)


def check_public_never_mitm() -> int:
    """公开仓全量扫描 .lpx / .snippet / loon.conf / baseline.conf 的 MITM 域，拦截金融/认证禁区与宽通配符。"""
    targets: list[Path] = [LOON_CONF, QX_CONF]
    targets.extend(sorted((ROOT / "loon" / "plugins").rglob("*.lpx")))
    targets.extend(sorted((ROOT / "qx" / "rewrites").rglob("*.snippet")))
    checked = 0
    for fp in targets:
        if not fp.is_file():
            continue
        checked += 1
        rel = fp.relative_to(ROOT).as_posix()
        for raw in fp.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = raw.strip()
            if not s or s.startswith("#") or s.startswith(";"):
                continue
            m = re.match(r"^hostname\s*=\s*(.+)$", s, re.I)
            if not m:
                continue
            for tok in m.group(1).split(","):
                h = _norm_mitm_host(tok)
                if not h:
                    continue
                if h in FORBIDDEN_MITM_WILDCARDS:
                    fail(f"MITM wildcard violation [{h}] in {rel}")
                for pat in NEVER_MITM_PATTERNS:
                    if _mitm_hits_never(h, pat):
                        fail(f"never_mitm violation [{h}] matches [{pat}] in {rel}")
    return checked


def fail(msg: str) -> None:
    print(f"FAIL: {msg}", file=sys.stderr)
    sys.exit(1)


def convert_line(line: str, target: str, policy: str) -> str:
    stripped = line.strip()
    if not stripped or stripped.startswith("#") or stripped.startswith(";"):
        return stripped
    parts = [p.strip() for p in stripped.split(",")]
    if len(parts) < 2:
        raise ValueError(f"Malformed rule line: {line!r}")

    raw_type = parts[0].upper()
    value = parts[1]
    if not value:
        raise ValueError(f"Empty rule value: {line!r}")
    extras = [p for p in parts[2:] if p]
    has_no_resolve = any(e.lower() == "no-resolve" for e in extras)
    other_extras = [e for e in extras if e.lower() != "no-resolve"]

    if raw_type not in QX_TYPE_MAP:
        raise ValueError(f"Unsupported rule type: {raw_type!r} in {line!r}")

    if target == "loon":
        loon_type = LOON_TYPE_MAP.get(raw_type, raw_type)
        out_extras = list(other_extras)
        if loon_type in ("IP-CIDR", "IP-CIDR6") or has_no_resolve:
            out_extras.append("no-resolve")
        return ",".join([loon_type, value, *out_extras])

    if target == "qx":
        qx_type = QX_TYPE_MAP[raw_type]
        out = [qx_type, value, policy]
        if qx_type in ("ip-cidr", "ip6-cidr"):
            out.append("no-resolve")
        elif has_no_resolve:
            if qx_type == "ip-asn":
                raise ValueError("QX ip-asn does not support no-resolve")
            out.append("no-resolve")
        return ", ".join(out)

    raise ValueError(f"Unknown target: {target}")


def render_pair(src: Path) -> tuple[str, str]:
    stem = src.stem
    loon_pol, qx_pol = RULE_POLICY.get(stem, ("PROXY", "proxy"))
    lines = src.read_text(encoding="utf-8").splitlines()
    loon_out = "\n".join([
        f"# Generated from rules/src/{src.name} — DO NOT EDIT DIRECTLY",
        *[convert_line(l, "loon", loon_pol) for l in lines],
        "",
    ])
    qx_out = "\n".join([
        f"# Generated from rules/src/{src.name} — DO NOT EDIT DIRECTLY",
        *[convert_line(l, "qx", qx_pol) for l in lines],
        "",
    ])
    return loon_out, qx_out


def cmd_sync() -> None:
    LOON_RULES.mkdir(parents=True, exist_ok=True)
    QX_RULES.mkdir(parents=True, exist_ok=True)
    files = sorted(RULES_SRC.glob("*.txt"))
    if not files:
        fail(f"No source rule files found in {RULES_SRC}")
    for src in files:
        loon_out, qx_out = render_pair(src)
        (LOON_RULES / f"{src.stem}.list").write_text(loon_out, encoding="utf-8", newline="\n")
        (QX_RULES / f"{src.stem}.list").write_text(qx_out, encoding="utf-8", newline="\n")
        print(f"Synced rules/src/{src.name} -> loon/rules/{src.stem}.list & qx/rules/{src.stem}.list")


def split_sections(path: Path) -> tuple[list[str], dict[str, list[str]]]:
    order: list[str] = []
    secs: dict[str, list[str]] = {}
    cur: str | None = None
    for raw in path.read_text(encoding="utf-8").splitlines():
        s = raw.strip()
        if not s or s.startswith("#") or s.startswith(";"):
            continue
        if s.startswith("[") and s.endswith("]"):
            cur = s
            if cur in secs:
                fail(f"{path.relative_to(ROOT)} has duplicate section {cur}")
            order.append(cur)
            secs[cur] = []
        elif cur is not None:
            secs[cur].append(s)
    return order, secs


def cmd_check() -> None:
    # 1. Privacy & secret scan on public tree (skip this script itself which holds regex patterns)
    self_path = Path(__file__).resolve()
    scan_targets: list[Path] = []
    for fn in PUBLIC_SCAN_FILES:
        p = ROOT / fn
        if p.is_file():
            scan_targets.append(p)
    for d in PUBLIC_SCAN_DIRS:
        dp = ROOT / d
        if dp.is_dir():
            scan_targets.extend(p for p in dp.rglob("*") if p.is_file() and p.resolve() != self_path)

    for fp in sorted(scan_targets):
        try:
            text = fp.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        for label, pat in PRIVACY_PATTERNS:
            if pat.search(text):
                fail(f"Privacy leak [{label}] detected in {fp.relative_to(ROOT).as_posix()}")

    # 2. Rule source lint, deduplication, mutex (forum-direct vs forum-proxy), and exact sync check
    rule_sets: dict[str, set[str]] = {}
    for src in sorted(RULES_SRC.glob("*.txt")):
        seen_vals: set[tuple[str, str]] = set()
        vals_only: set[str] = set()
        for lineno, raw in enumerate(src.read_text(encoding="utf-8").splitlines(), 1):
            s = raw.strip()
            if not s or s.startswith("#") or s.startswith(";"):
                continue
            parts = [p.strip() for p in s.split(",")]
            if len(parts) < 2:
                fail(f"{src.relative_to(ROOT)}:{lineno} malformed rule: {s}")
            key = (parts[0].upper(), parts[1].lower())
            if key in seen_vals:
                fail(f"{src.relative_to(ROOT)}:{lineno} duplicate rule: {s}")
            seen_vals.add(key)
            vals_only.add(parts[1].lower())
        rule_sets[src.stem] = vals_only

        exp_loon, exp_qx = render_pair(src)
        for target_path, exp in ((LOON_RULES / f"{src.stem}.list", exp_loon), (QX_RULES / f"{src.stem}.list", exp_qx)):
            if not target_path.is_file():
                fail(f"Missing generated rule file: {target_path.relative_to(ROOT).as_posix()}")
            actual = target_path.read_text(encoding="utf-8").replace("\r\n", "\n")
            if actual != exp:
                fail(f"Rule drift: {target_path.relative_to(ROOT).as_posix()} out of sync with rules/src/{src.name}")

    overlap = rule_sets.get("forum-direct", set()) & rule_sets.get("forum-proxy", set())
    if overlap:
        fail(f"forum-direct and forum-proxy have overlapping domains: {sorted(overlap)}")

    # 3. Loon 14-section skeleton & public safety gates
    l_order, l_secs = split_sections(LOON_CONF)
    if l_order != EXPECTED_LOON_SECTIONS:
        fail(f"loon/loon.conf section order mismatch: {l_order}")
    for line in l_secs["[Plugin]"]:
        url = line.split(",", 1)[0].strip()
        if url.startswith(REPO_RAW_PREFIX):
            rel = url[len(REPO_RAW_PREFIX):]
            if not (ROOT / rel).is_file():
                fail(f"loon/loon.conf [Plugin] missing local file: {rel}")
        if not re.search(r"\benabled\s*=\s*false\b", line, re.I):
            fail(f"loon/loon.conf [Plugin] must default to enabled=false: {line}")
    for line in l_secs["[Remote Rule]"]:
        url = line.split(",", 1)[0].strip()
        if url.startswith(REPO_RAW_PREFIX):
            rel = url[len(REPO_RAW_PREFIX):]
            if not (ROOT / rel).is_file():
                fail(f"loon/loon.conf [Remote Rule] missing local file: {rel}")
    for line in l_secs["[MITM]"]:
        if re.match(r"^\s*h2\s*=", line, re.I):
            fail("loon/loon.conf [MITM] must not contain h2=")

    # 4. QX baseline public safety gates
    q_order, q_secs = split_sections(QX_CONF)
    for req_sec in ("[general]", "[dns]", "[policy]", "[filter_remote]", "[rewrite_remote]", "[filter_local]"):
        if req_sec not in q_secs:
            fail(f"qx/baseline.conf missing section {req_sec}")
    for sec in ("[filter_remote]", "[rewrite_remote]"):
        for line in q_secs[sec]:
            url = line.split(",", 1)[0].strip()
            if url.startswith(REPO_RAW_PREFIX):
                rel = url[len(REPO_RAW_PREFIX):]
                if not (ROOT / rel).is_file():
                    fail(f"qx/baseline.conf {sec} missing local file: {rel}")
            if not re.search(r"\benabled\s*=\s*false\b", line, re.I):
                fail(f"qx/baseline.conf {sec} must default to enabled=false: {line}")

    # 5. Panel size redline gate (<= 35KB compiled)
    panel_js = ROOT / "scripts" / "tools" / "loon-panel.js"
    if panel_js.is_file():
        panel_bytes = panel_js.stat().st_size
        if panel_bytes > 35 * 1024:
            fail(f"scripts/tools/loon-panel.js exceeds 35KB redline: {panel_bytes} bytes")

    # 6. Public-side never_mitm & broad wildcard gate (defense-in-depth independent of private tools/)
    mitm_checked = check_public_never_mitm()

    print(
        f"PUBLIC CI PASS: scanned={len(scan_targets)} files, "
        f"rules_src={len(rule_sets)}, loon_sections=14, qx_sections={len(q_order)}, "
        f"mitm_checked={mitm_checked}, 0 leaks, 0 drift"
    )


def extract_external_urls() -> list[tuple[str, str]]:
    urls: dict[str, str] = {}
    for src_file, target_secs in (
        (LOON_CONF, ("[Remote Rule]", "[Plugin]")),
        (QX_CONF, ("[filter_remote]", "[rewrite_remote]")),
    ):
        _, secs = split_sections(src_file)
        for sec in target_secs:
            for line in secs.get(sec, []):
                u = line.split(",", 1)[0].strip()
                if u.startswith("https://") and not u.startswith(REPO_RAW_PREFIX) and "example.com" not in u:
                    urls.setdefault(u, f"{src_file.name}:{sec}")
    return sorted(urls.items())


def probe_url(item: tuple[str, str], timeout: float) -> tuple[str, str, str, str]:
    """Return (url, where, status, detail) where status is 'ok' | 'waf' | 'fail'."""
    url, where = item
    headers = {"User-Agent": "Loon/3.5.4 (ios-pc-healthcheck)"}
    last_err = ""
    for method in ("HEAD", "GET"):
        for _ in range(2):
            try:
                req = urllib.request.Request(url, method=method, headers=headers)
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    code = getattr(resp, "status", 200)
                    if 200 <= code < 400:
                        return (url, where, "ok", f"HTTP {code}")
                    last_err = f"HTTP {code}"
            except urllib.error.HTTPError as e:
                last_err = f"HTTP {e.code}"
                hdrs = {k.lower(): v.lower() for k, v in (e.headers.items() if e.headers else [])}
                is_cf_waf = e.code == 403 and (
                    "cloudflare" in hdrs.get("server", "")
                    or "cf-ray" in hdrs
                    or "cf-mitigated" in hdrs
                )
                if is_cf_waf:
                    return (url, where, "waf", "HTTP 403 (Cloudflare WAF)")
                if e.code in (405, 403) and method == "HEAD":
                    break
            except Exception as e:
                last_err = f"{type(e).__name__}: {str(e)[:80]}"
        if last_err in ("HTTP 404", "HTTP 410"):
            break
    return (url, where, "fail", last_err or "unknown error")


def cmd_health(report_path: str | None, timeout: float) -> None:
    items = extract_external_urls()
    failures: list[tuple[str, str, str]] = []
    waf_items: list[tuple[str, str, str]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=8) as ex:
        for url, where, status, detail in ex.map(lambda it: probe_url(it, timeout), items):
            if status == "fail":
                failures.append((url, where, detail))
            elif status == "waf":
                waf_items.append((url, where, detail))

    lines = [
        "## 上游规则与插件外链巡检报告",
        "",
        f"- 检测外链总数：**{len(items)}**",
        f"- 正常（2xx/3xx）：**{len(items) - len(failures) - len(waf_items)}**",
        f"- Cloudflare WAF 质询跳过（非 404）：**{len(waf_items)}**",
        f"- 真异常/死链：**{len(failures)}**",
        "",
    ]
    if failures:
        lines.append("| 来源位置 | 外链 URL | 状态/错误 |")
        lines.append("| --- | --- | --- |")
        for url, where, detail in failures:
            lines.append(f"| `{where}` | {url} | `{detail}` |")
    else:
        lines.append("所有可直测上游外链均正常（0 真死链）。")

    report_text = "\n".join(lines) + "\n"
    if report_path:
        Path(report_path).write_text(report_text, encoding="utf-8", newline="\n")
    print(f"HEALTH CHECK: total={len(items)} ok={len(items)-len(failures)-len(waf_items)} waf={len(waf_items)} failed={len(failures)}")
    if failures:
        for url, where, detail in failures:
            print(f"  DEAD [{where}] {url} -> {detail}", file=sys.stderr)
        sys.exit(1)


def main() -> None:
    ap = argparse.ArgumentParser(description="Public CI & rule sync tool for LinVireo/ios-pc")
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("sync", help="Compile rules/src/*.txt to loon/rules and qx/rules")
    sub.add_parser("check", help="Run public privacy, rule, Loon & QX checks")
    hp = sub.add_parser("health", help="Check external upstream URLs")
    hp.add_argument("--report", default="", help="Write Markdown summary report to path")
    hp.add_argument("--timeout", type=float, default=12.0, help="Per-request timeout seconds")
    args = ap.parse_args()

    if args.cmd == "sync":
        cmd_sync()
    elif args.cmd == "check":
        cmd_check()
    elif args.cmd == "health":
        cmd_health(args.report or None, args.timeout)


if __name__ == "__main__":
    main()
