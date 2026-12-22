#!/usr/bin/env python3
"""云端（GitHub Actions）免电脑签到插件生成器（零第三方依赖，不依赖私有 tools/ 或 shared/）。

自动从本仓已有编译产物提取标准 SHIM:BEGIN..SHIM:END 块，生成零依赖跨平台三件套：
  - scripts/checkin/<slug>-checkin.js
  - loon/plugins/checkin/<slug>-checkin.lpx
  - qx/rewrites/checkin/<slug>-checkin.snippet
"""

from __future__ import annotations

import argparse
import datetime
import json
import re
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
SHIM_BLOCK_RE = re.compile(r"// === SHIM:BEGIN.*?// === SHIM:END ===", re.S)


def extract_canonical_shim(root: Path = ROOT) -> str:
    local_shim = root / "shared" / "shim.js"
    if local_shim.is_file():
        return local_shim.read_text(encoding="utf-8").strip()
    for p in sorted((root / "scripts").rglob("*.js")):
        txt = p.read_text(encoding="utf-8", errors="ignore")
        m = SHIM_BLOCK_RE.search(txt)
        if m:
            return m.group(0).strip()
    raise RuntimeError("未找到可用的 SHIM:BEGIN..SHIM:END 块")


def _escape_regex(s: str) -> str:
    return re.sub(r"([.^$*+?()[\]{}\\|/])", r"\\\1", s)


DEFAULT_ICON_URL = "https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/assets/brand-icon-512.png"


def generate_public_checkin(
    *,
    slug: str,
    title: str,
    url: str,
    method: str = "POST",
    cron: str = "30 8 * * *",
    default_body: str = "",
    body_match_key: str = "",
    body_match_val: str = "",
    icon: str = "",
    root: Path = ROOT,
) -> dict[str, str]:
    slug = slug.strip().lower()
    if not re.fullmatch(r"[a-z0-9][a-z0-9-]{1,40}", slug):
        raise ValueError(f"非法 slug（仅允许小写字母/数字/连字符）: {slug!r}")
    title = (title or "").strip()
    if not title or len(title) > 40 or re.search(r"[\r\n\t\x00-\x1f\"'\\\[\],;#=]", title):
        raise ValueError(f"非法 title（非空且≤40字符，禁止换行/控制字符/引号/配置分隔符）: {title!r}")
    method = method.strip().upper()
    if method not in ("GET", "POST"):
        raise ValueError(f"仅支持 GET 或 POST: {method!r}")
    if not re.fullmatch(r"[\d*/,\-]+\s+[\d*/,\-]+\s+[\d*/,\-]+\s+[\d*/,\-]+\s+[\d*/,\-]+", cron.strip()):
        raise ValueError(f"非法 5 位 Cron 表达式: {cron!r}")

    parsed = urllib.parse.urlsplit(url.strip())
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError(f"非法目标 URL: {url!r}")
    icon = (icon or "").strip() or DEFAULT_ICON_URL
    if not re.match(r"^https?://\S+$", icon):
        raise ValueError(f"非法图标 URL（须为 http(s):// 图片地址）: {icon!r}")
    host = parsed.hostname
    path_prefix = parsed.path or "/"
    regex_pattern = f"^https:\\/\\/{_escape_regex(host)}{_escape_regex(path_prefix)}"
    store_key = f"{slug.replace('-', '_')}_sign_req"
    today = datetime.date.today().isoformat()
    requires_body = method == "POST"
    qx_action = "script-request-body" if requires_body else "script-request-header"
    loon_req_with = (
        f'enable=${{capture}}, requires_body=true, timeout=10, tag="{title}捕获签到请求"'
        if requires_body
        else f'enable=${{capture}}, timeout=10, tag="{title}捕获签到请求"'
    )
    script_raw_url = f"https://raw.githubusercontent.com/LinVireo/ios-pc/main/scripts/checkin/{slug}-checkin.js"
    shim = extract_canonical_shim(root)

    body_filter_js = ""
    if body_match_key.strip():
        body_filter_js = f"""
    let matched = false;
    try {{
      matched = JSON.parse(body)[{json.dumps(body_match_key.strip())}] === {json.dumps(body_match_val)};
    }} catch {{
      matched = false;
    }}
    if (!matched) {{
      env.done({{}});
      return;
    }}"""

    body_store = f"      body: body || {json.dumps(default_body)},\n" if requires_body else ""
    body_send = f"          body: saved.body || {json.dumps(default_body)},\n" if requires_body else ""

    js_code = f"""/**
 * {title}每日签到（请求重放型，跨平台：Loon / Quantumult X / Surge / Node）
 * 由云端手机工作流自动生成，遵循 shared/shim.js 与 ios-pc 双端规范。
 * 用法：首次开启抓包开关并手动签到一次以保存请求，抓完即关；此后每日定时直连重放。
 */
{shim}
(function () {{
  const env = createEnv({json.dumps(title + "签到", ensure_ascii=False)});
  const STORE_KEY = {json.dumps(store_key)};
  const DROP_HEADERS = new Set([
    "host",
    "content-length",
    "accept-encoding",
    "connection",
    "proxy-connection",
    "keep-alive",
    "transfer-encoding",
  ]);

  function sanitizeHeaders(raw) {{
    const out = {{}};
    if (!raw || typeof raw !== "object") return out;
    for (const k of Object.keys(raw)) {{
      const lk = k.toLowerCase();
      if (lk.startsWith(":") || DROP_HEADERS.has(lk)) continue;
      out[k] = raw[k];
    }}
    return out;
  }}

  function isNotifyEnabled() {{
    const v = env.arg("notify", true);
    return !(v === false || v === "false" || v === "0" || v === 0);
  }}

  function notifyIf(sub, body, force = false) {{
    if (force || isNotifyEnabled()) env.notify({json.dumps(title + "签到", ensure_ascii=False)}, sub, body);
  }}

  function sleep(ms) {{
    return new Promise((r) => setTimeout(r, ms));
  }}

  async function capture() {{
    const req = globalThis.$request;
    const reqMethod = String((req && req.method) || {json.dumps(method)}).toUpperCase();
    if (reqMethod !== {json.dumps(method)}) {{
      env.done({{}});
      return;
    }}
    const body = (req && req.body) || "";{body_filter_js}
    const first = !env.get(STORE_KEY);
    env.set(
      STORE_KEY,
      JSON.stringify({{
        url: req.url,
        method: reqMethod,
        headers: sanitizeHeaders(req.headers),
{body_store}        savedAt: new Date().toISOString(),
      }})
    );
    env.notify(
      {json.dumps(title + "签到", ensure_ascii=False)},
      first ? "请求已保存" : "请求已刷新",
      "可关闭抓包开关，后续每日定时直连签到"
    );
    env.done({{}});
  }}

  async function checkin() {{
    const raw = env.get(STORE_KEY);
    if (!raw) {{
      notifyIf("未保存请求", "请先开启抓包开关并手动签到一次", true);
      env.done();
      return;
    }}
    let saved;
    try {{
      saved = JSON.parse(raw);
    }} catch {{
      saved = null;
    }}
    if (!saved || !saved.url) {{
      notifyIf("保存的数据已损坏", "请重新开启抓包开关并手动签到一次", true);
      env.done();
      return;
    }}

    let resp = null;
    let lastErr = null;
    for (let attempt = 1; attempt <= 3; attempt++) {{
      try {{
        resp = await env.http({{
          url: saved.url,
          method: {json.dumps(method)},
          headers: sanitizeHeaders(saved.headers),
{body_send}          timeout: 15000,
          node: "DIRECT",
          opts: {{ policy: "DIRECT" }},
        }});
        lastErr = null;
        if (resp.status >= 500 && attempt < 3) {{
          await sleep(1500 * attempt);
          continue;
        }}
        break;
      }} catch (e) {{
        lastErr = e;
        if (attempt < 3) await sleep(1500 * attempt);
      }}
    }}

    if (lastErr || !resp) {{
      notifyIf("网络失败", String((lastErr && lastErr.message) || lastErr || "unknown"), true);
      env.done();
      return;
    }}

    let json = null;
    try {{
      json = JSON.parse(resp.body || "");
    }} catch {{
      json = null;
    }}

    if (json && (json.code === 0 || json.status === 0 || json.success === true)) {{
      const msg = String(json.message || json.msg || "签到完成").slice(0, 120);
      notifyIf("签到成功", msg);
    }} else if (json) {{
      const code = json.code ?? json.status ?? resp.status;
      const msg = String(json.message || json.msg || JSON.stringify(json)).slice(0, 120);
      const already = /已签|已领|重复|already/i.test(msg);
      const expired = /登录|过期|失效|token|auth|sign/i.test(msg);
      notifyIf(
        already ? "今日已签" : expired ? "凭据已失效" : `结果 ${{code}}`,
        expired ? `${{msg}}（请重开抓包刷新）` : msg,
        !already
      );
    }} else {{
      notifyIf(`完成 ${{resp.status}}`, String(resp.body || "").slice(0, 120), resp.status >= 400);
    }}
    env.done();
  }}

  (async () => {{
    if (typeof $request !== "undefined" && $request && $request.url) {{
      await capture();
    }} else {{
      await checkin();
    }}
  }})().catch((err) => {{
    env.notify({json.dumps(title + "签到", ensure_ascii=False)}, "运行异常", String((err && err.message) || err));
    env.done({{}});
  }});
}})();
"""

    lpx_code = f"""#!name = {title}每日签到
#!desc = 开启抓包开关后在 {title} 手动签到一次保存请求，抓完即关；此后每日定时直连自动签到（跨平台同步 QX）。
#!author = LinVireo
#!homepage = https://github.com/LinVireo/ios-pc
#!icon = {icon}
#!system = iOS,iPadOS,macOS
#!loon_version = 3.5.1(983)
#!tag = 签到
#!date = {today}

[Argument]
capture = switch, false, type=boolean, tag = 抓包开关, desc = 默认关闭以节省日常内存；首次捕获凭据或凭据失效时手动开启一次，抓完即关
cron = input, {json.dumps(cron.strip())}, type=string, tag = 定时任务 (Cron), desc = 默认 {cron.strip()}
notify = switch, true, type=boolean, tag = 成功通知, desc = 开启后每日签到成功也推送通知；关闭则仅失败或凭据过期时告警

[Script]
request if ${{url}} ~= /{regex_pattern}/i then script({json.dumps(script_raw_url)}) with {loon_req_with}
cron ${{cron}} then script({json.dumps(script_raw_url)}, {{${{notify}}}}) with timeout=30, tag="{title}每日签到"

[Mitm]
hostname = {host}
"""

    snippet_code = f"""#!name = {title}每日签到
#!desc = 首次手动签到捕获请求，每日按 Cron 自动直连签到（与 Loon 同源同步）
#!task_local = {cron.strip()} {script_raw_url}, tag={title}每日签到, enabled=true
#!author = LinVireo

{regex_pattern} url {qx_action} {script_raw_url}

hostname = {host}
"""

    return {
        f"scripts/checkin/{slug}-checkin.js": js_code,
        f"loon/plugins/checkin/{slug}-checkin.lpx": lpx_code,
        f"qx/rewrites/checkin/{slug}-checkin.snippet": snippet_code,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Cloud zero-PC checkin generator")
    ap.add_argument("--slug", required=True)
    ap.add_argument("--title", required=True)
    ap.add_argument("--url", required=True)
    ap.add_argument("--method", default="POST", choices=["GET", "POST"])
    ap.add_argument("--cron", default="30 8 * * *")
    ap.add_argument("--body", default="")
    ap.add_argument("--body-match-key", default="")
    ap.add_argument("--body-match-val", default="")
    ap.add_argument("--icon", default="")
    ap.add_argument("--out-dir", type=Path, default=ROOT)
    args = ap.parse_args()

    files = generate_public_checkin(
        slug=args.slug,
        title=args.title,
        url=args.url,
        method=args.method,
        cron=args.cron,
        default_body=args.body,
        body_match_key=args.body_match_key,
        body_match_val=args.body_match_val,
        icon=args.icon,
    )
    for rel, content in files.items():
        dst = args.out_dir / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        dst.write_text(content, encoding="utf-8", newline="\n")
        print(f"WROTE: {dst}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
