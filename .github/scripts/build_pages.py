#!/usr/bin/env python3
"""构建 24/7 免电脑 GitHub Pages 手机装机商店静态站（零第三方依赖，仅读公开目录）。

设计语言：Apple App Store × Things 3 原生独立付费 App 质感——
自动跟随 iOS 昼夜切换（白天温润浅灰纸面 + 纯白卡片微影，夜间真黑 OLED + 深石墨层次），
克制单强调色 (#0071E3)，剔除彩虹标签与霓虹渐变噪音，支持 Loon/QX 一键装机与纯浏览器离线工坊。
用法：
  python3 .github/scripts/build_pages.py --out dist/site
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
REPO_SLUG = "LinVireo/ios-pc"
RAW_PREFIX = f"https://raw.githubusercontent.com/{REPO_SLUG}/main/"
SITE_URL = "https://linvireo.github.io/ios-pc/"
CATEGORY_LABELS = {
    "adblock": "去广告",
    "tools": "工具",
    "checkin": "签到",
}

SUBGROUP_DEFS: list[tuple[str, str, int]] = [
    ("ai-relay", "AI 与公益站", 10),
    ("commerce-life", "电商外卖与生活", 11),
    ("media-community", "影音网盘与社区", 12),
    ("travel-telecom", "出行通信与充电", 13),
    ("zerojs-clean", "零 JS 轻量净化", 20),
    ("deep-clean", "深度脚本净化", 21),
    ("panel-diag", "控制面与诊断", 30),
    ("route-enhance", "路由隐私与增强", 31),
]
SUBGROUP_LABEL = {k: lbl for k, lbl, _ in SUBGROUP_DEFS}
SUBGROUP_RANK = {k: rk for k, _, rk in SUBGROUP_DEFS}

PLUGIN_SUBGROUP_MAP: dict[str, str] = {
    # checkin: AI & relay
    "checkin/qingxiang-checkin": "ai-relay",
    "checkin/linxi-checkin": "ai-relay",
    "checkin/apikey-casa-checkin": "ai-relay",
    # checkin: commerce & life
    "checkin/taobao-coin-checkin": "commerce-life",
    "checkin/pdd-checkin": "commerce-life",
    "checkin/meituan-coupon-checkin": "commerce-life",
    "checkin/gqsh-checkin": "commerce-life",
    "checkin/mixc-checkin": "commerce-life",
    "checkin/wmbwc-checkin": "commerce-life",
    "checkin/tea-milk-checkin": "commerce-life",
    "checkin/lkxdyf-checkin": "commerce-life",
    # checkin: media, cloud & community
    "checkin/bili-checkin": "media-community",
    "checkin/bili-hot-rank": "media-community",
    "checkin/qqmusic-checkin": "media-community",
    "checkin/quark-drive-checkin": "media-community",
    "checkin/quark-scan-checkin": "media-community",
    "checkin/nodeseek-checkin": "media-community",
    "checkin/hongze-checkin": "media-community",
    "checkin/sly-checkin": "media-community",
    # checkin: travel, telecom & charging
    "checkin/tongcheng-checkin": "travel-telecom",
    "checkin/nio-checkin": "travel-telecom",
    "checkin/pingme-checkin": "travel-telecom",
    "checkin/wetalk-checkin": "travel-telecom",
    "checkin/laichong-checkin": "travel-telecom",
    "checkin/wxnwhchd-checkin": "travel-telecom",
    "checkin/calshot-checkin": "travel-telecom",
    # tools: panel & diag
    "tools/loon-panel": "panel-diag",
    "tools/dns-doctor": "panel-diag",
    "tools/chatgpt-check": "panel-diag",
    "tools/loon-speedtest": "panel-diag",
    "tools/edge-preflight": "panel-diag",
    "tools/ippure-check": "panel-diag",
    # tools: route & enhance
    "tools/apple-intelligence-route": "route-enhance",
    "tools/tg-redirect": "route-enhance",
    "tools/url-tracking-clean": "route-enhance",
    "tools/google-rewrite": "route-enhance",
    "tools/network-auto-switch": "route-enhance",
    "tools/siri-llm": "route-enhance",
}

def resolve_subgroup(rel_sub: str, cat: str, zero_js: bool, text_hint: str = "") -> str:
    if rel_sub in PLUGIN_SUBGROUP_MAP:
        return PLUGIN_SUBGROUP_MAP[rel_sub]
    if cat == "adblock":
        return "zerojs-clean" if zero_js else "deep-clean"
    hint = text_hint.lower()
    if cat == "checkin":
        if any(k in hint for k in ("ai", "公益", "gpt", "api", "llm", "sub2api")):
            return "ai-relay"
        if any(k in hint for k in ("b站", "bili", "音乐", "网盘", "夸克", "论坛", "视频", "读书", "影视")):
            return "media-community"
        if any(k in hint for k in ("出行", "旅行", "航空", "车", "充电", "话费", "通信", "电话", "短信")):
            return "travel-telecom"
        return "commerce-life"
    if cat == "tools":
        if any(k in hint for k in ("面板", "panel", "检测", "诊断", "测速", "体检", "dns", "ip")):
            return "panel-diag"
    return "route-enhance"


SHIM_BLOCK_RE = re.compile(r"// === SHIM:BEGIN ===.*?// === SHIM:END ===", re.S)


def read_business_js(script_urls: list[str], root: Path = ROOT) -> str:
    """读取插件引用的业务 JS（优先 shared/ 源码，否则剥离 SHIM 段，防误报五项权限）。"""
    chunks: list[str] = []
    seen: set[str] = set()
    for url in script_urls:
        if not url.startswith(RAW_PREFIX):
            continue
        rel = url[len(RAW_PREFIX):]
        if rel in seen:
            continue
        seen.add(rel)
        shared_rel = f"shared/{rel}" if rel.startswith("scripts/") else ""
        src_path = (root / shared_rel) if (shared_rel and (root / shared_rel).is_file()) else (root / rel)
        if not src_path.is_file():
            continue
        raw = src_path.read_text(encoding="utf-8", errors="ignore")
        # 若入口通过 //#include 引入模块目录，一并读入业务模块
        for inc in re.findall(r"^//#include\s+(\S+)", raw, re.M):
            if inc == "shared/shim.js":
                continue
            inc_p = root / inc
            if inc_p.is_file():
                chunks.append(inc_p.read_text(encoding="utf-8", errors="ignore"))
        chunks.append(SHIM_BLOCK_RE.sub("", raw))
    return "\n".join(chunks)


def derive_loon_permissions(
    *,
    zero_js: bool,
    has_redirect_rewrite: bool,
    js_body: str,
    rel_sub: str,
) -> tuple[str, list[dict[str, str]]]:
    """静态派生 Loon 3.5.4 五项最小权限建议（网络/改目标/存储/通知/配置）。"""
    if zero_js:
        perms = [
            {"key": "network", "label": "网络访问", "state": "off"},
            {"key": "redirect", "label": "修改请求目标", "state": "on" if has_redirect_rewrite else "off"},
            {"key": "storage", "label": "持久化存储", "state": "off"},
            {"key": "notification", "label": "通知", "state": "off"},
            {"key": "config", "label": "访问 Loon 设置", "state": "off"},
        ]
    else:
        has_net = bool(re.search(r"(?<![A-Za-z0-9_$])(?:[A-Za-z0-9_$]*[eE]nv\w*\.http|\$httpClient|\$task\.fetch|\$dns\.query|fetch\s*\()", js_body))
        has_redir = has_redirect_rewrite or ("siri-llm" in rel_sub)
        has_store = bool(re.search(r"(?<![A-Za-z0-9_$])(?:[A-Za-z0-9_$]*[eE]nv\w*\.(?:get|set|reportPulse)|\$persistentStore|\$prefs)\b", js_body))
        has_notify = bool(re.search(r"(?<![A-Za-z0-9_$])(?:[A-Za-z0-9_$]*[eE]nv\w*\.notify|\$notification|\$notify)\b", js_body))
        has_cfg = bool(re.search(r"(?<![A-Za-z0-9_$])\$config\b", js_body))
        perms = [
            {"key": "network", "label": "网络访问", "state": "on" if has_net else "off"},
            {"key": "redirect", "label": "修改请求目标", "state": "on" if has_redir else "off"},
            {"key": "storage", "label": "持久化存储", "state": "on" if has_store else "off"},
            {"key": "notification", "label": "通知", "state": "optional" if has_notify else "off"},
            {"key": "config", "label": "访问 Loon 设置", "state": "on" if has_cfg else "off"},
        ]

    must_on = [p["label"] for p in perms if p["state"] == "on"]
    opt_on = [p["label"] for p in perms if p["state"] == "optional"]
    if not must_on and not opt_on:
        summary = "建议 5 项全关"
    elif must_on and opt_on:
        summary = f"建议开启：{'、'.join(must_on)}（{'、'.join(opt_on)}按需）"
    elif must_on:
        summary = f"建议开启：{'、'.join(must_on)}，其余关闭"
    else:
        summary = f"仅{'、'.join(opt_on)}按需开启，其余关闭"
    return summary, perms

SUPERSEDED_BY_PANEL: dict[str, str] = {
    "tools/edge-preflight": "已整合进「随身全能网管台 (loon-panel)」，仅需独立长按单测时选用",
    "tools/ippure-check": "出口纯净度探测已内置于「随身全能网管台 (loon-panel)」，仅需单测 IPPure 时选用",
}


def git_last_modified(path: Path, root: Path = ROOT) -> tuple[str, str]:
    """构建期查询该插件文件最近一次 git 提交日期与摘要（无 git 或浅克隆时安全回退）。"""
    try:
        rel = path.relative_to(root).as_posix()
        proc = subprocess.run(
            ["git", "log", "-n", "1", "--format=%cs\t%s", "--", rel],
            cwd=root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=3,
        )
        if proc.returncode == 0 and "\t" in proc.stdout.strip():
            dt, subj = proc.stdout.strip().split("\t", 1)
            return dt.strip(), subj.strip()[:80]
    except Exception:
        pass
    return "", ""


def git_recent_commits(root: Path = ROOT, limit: int = 8) -> list[dict[str, str]]:
    """构建期读取最近公开提交摘要，供 Pages「更新雷达」静默展示。"""
    out: list[dict[str, str]] = []
    try:
        proc = subprocess.run(
            ["git", "log", f"-n{limit}", "--format=%h\t%cs\t%s"],
            cwd=root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=3,
        )
        if proc.returncode == 0:
            for line in proc.stdout.splitlines():
                parts = line.split("\t", 2)
                if len(parts) == 3:
                    out.append({"sha": parts[0], "date": parts[1], "subject": parts[2][:96]})
    except Exception:
        pass
    return out


def qx_add_resource_url(snippet_raw: str, tag: str, *, universal: bool = False) -> str:
    payload = json.dumps({"rewrite_remote": [f"{snippet_raw}, tag={tag}"]}, ensure_ascii=False, separators=(",", ":"))
    enc = urllib.parse.quote(payload, safe="")
    if universal:
        return f"https://quantumult.app/x/open-app/add-resource?remote-resource={enc}"
    return f"quantumult-x:///add-resource?remote-resource={enc}"


def qx_gallery_import_url(gallery_raw: str, *, universal: bool = False) -> str:
    payload = json.dumps([gallery_raw], ensure_ascii=False, separators=(",", ":"))
    enc = urllib.parse.quote(payload, safe="")
    if universal:
        return f"https://quantumult.app/x/open-app/ui?module=gallery&type=task&action=add&content={enc}"
    return f"quantumult-x:///ui?module=gallery&type=task&action=add&content={enc}"


def snippet_has_url_rewrite(path: Path) -> bool:
    if not path.is_file():
        return False
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip()
        if s and not s.startswith(("#", ";")) and re.match(r"^\S+\s+url\s+\S+", s, re.I):
            return True
    return False


def parse_lpx(path: Path, root: Path = ROOT) -> dict[str, object]:
    txt = path.read_text(encoding="utf-8", errors="ignore")
    meta: dict[str, str] = {}
    hosts: list[str] = []
    args: list[str] = []
    arg_defaults: dict[str, str] = {}
    script_lines: list[str] = []
    rewrite_lines: list[str] = []
    cur_sec: str | None = None

    for raw in txt.splitlines():
        s = raw.strip()
        if not s:
            continue
        if s.startswith("#!"):
            m = re.match(r"^#!([a-zA-Z0-9_-]+)\s*=\s*(.+)$", s)
            if m:
                meta[m.group(1).lower()] = m.group(2).strip()
            continue
        if s.startswith("#") or s.startswith(";"):
            continue
        if s.startswith("[") and s.endswith("]"):
            cur_sec = s[1:-1].strip().lower()
            continue
        if cur_sec == "mitm":
            hm = re.match(r"^hostname\s*=\s*(.+)$", s, re.I)
            if hm:
                for h in hm.group(1).split(","):
                    h = h.strip()
                    if h:
                        hosts.append(h)
        elif cur_sec == "argument":
            am = re.match(r"^([A-Za-z0-9_]+)\s*=\s*(.+)$", s)
            if am:
                k = am.group(1)
                args.append(k)
                parts = [p.strip() for p in am.group(2).split(",")]
                if len(parts) >= 2:
                    arg_defaults[k] = parts[1].strip("\"'").lower()
        elif cur_sec == "script":
            script_lines.append(s)
        elif cur_sec == "rewrite":
            rewrite_lines.append(s)

    rel = path.relative_to(root).as_posix()
    rel_sub = path.relative_to(root / "loon" / "plugins").with_suffix("").as_posix()
    cat = rel_sub.split("/", 1)[0] if "/" in rel_sub else "other"
    qx_rel = f"qx/rewrites/{rel_sub}.snippet"
    qx_path = root / qx_rel
    has_qx = qx_path.is_file()
    loon_raw = f"{RAW_PREFIX}{rel}"
    qx_raw = f"{RAW_PREFIX}{qx_rel}" if has_qx else None
    qx_is_rewrite = snippet_has_url_rewrite(qx_path) if has_qx else False
    name = meta.get("name") or path.stem
    qx_tag = re.sub(r"[,\s]+", "", name)[:24] or path.stem
    pos_hosts = [h for h in hosts if not h.startswith("-")]
    has_script = bool(script_lines)
    zero_js = not has_script

    # 解析脚本触发特征与引用 URL
    has_cron = False
    has_generic = False
    has_net_change = False
    has_hot_req = False
    has_capture_off = False
    script_urls: list[str] = []
    for sl in script_lines:
        script_urls.extend(re.findall(r"https?://[^\s,\"')]+", sl))
        low = sl.lower()
        if low.startswith("cron "):
            has_cron = True
        elif low.startswith("generic "):
            has_generic = True
        elif low.startswith("network-changed"):
            has_net_change = True
        elif low.startswith(("request ", "response ", "http-request ", "http-response ")):
            # 若受 capture 参数门控且 capture 默认关闭，则不计为常驻热路径请求
            if re.search(r"enable\s*=\s*(?:\$\{capture\}|false)", low) and arg_defaults.get("capture", "false") == "false":
                has_capture_off = True
            else:
                has_hot_req = True

    if "capture" in arg_defaults and arg_defaults["capture"] == "false":
        has_capture_off = True

    has_redirect_rw = any(
        re.search(r"\b(?:redirect|url\.replace)\s*\(|\b30[1278]\b", rl, re.I)
        for rl in rewrite_lines
    )

    runtime_tags: list[str] = []
    if zero_js:
        runtime_tags.append("零 JS")
    else:
        if rel_sub == "tools/loon-panel":
            runtime_tags.extend(["本地页面", "手动", "切网"])
        else:
            if has_cron:
                runtime_tags.append("定时")
            if has_hot_req:
                runtime_tags.append("常驻请求")
            if has_capture_off:
                runtime_tags.append("抓包默认关")
            if has_generic:
                runtime_tags.append("手动")
            if has_net_change:
                runtime_tags.append("切网")
            if not runtime_tags:
                runtime_tags.append("脚本")

    js_body = "" if zero_js else read_business_js(script_urls, root)
    perm_summary, permissions = derive_loon_permissions(
        zero_js=zero_js,
        has_redirect_rewrite=has_redirect_rw,
        js_body=js_body,
        rel_sub=rel_sub,
    )

    weight = 1 if (zero_js and len(pos_hosts) == 0) else (2 if zero_js else (3 if len(pos_hosts) == 0 else 4))
    sub_group = resolve_subgroup(rel_sub, cat, zero_js, f"{name} {meta.get('tag', '')} {meta.get('desc', '')}")
    git_date, git_msg = git_last_modified(path, root)
    updated_at = git_date or meta.get("date") or ""

    return {
        "id": rel_sub,
        "category": cat,
        "categoryLabel": CATEGORY_LABELS.get(cat, cat),
        "subGroup": sub_group,
        "subGroupLabel": SUBGROUP_LABEL.get(sub_group, CATEGORY_LABELS.get(cat, cat)),
        "subGroupRank": SUBGROUP_RANK.get(sub_group, 99),
        "name": name,
        "desc": meta.get("desc") or "",
        "author": meta.get("author") or "",
        "icon": meta.get("icon") or "",
        "tag": meta.get("tag") or "",
        "date": meta.get("date") or "",
        "updatedAt": updated_at,
        "lastCommit": git_msg,
        "weight": weight,
        "runtimeTags": runtime_tags,
        "hasCron": has_cron,
        "hasHotReq": has_hot_req,
        "hasCaptureOff": has_capture_off,
        "permSummary": perm_summary,
        "permissions": permissions,
        "supersededBy": "tools/loon-panel" if rel_sub in SUPERSEDED_BY_PANEL else "",
        "loonUrl": loon_raw,
        "loonWebImportUrl": f"https://www.nsloon.com/openloon/import?plugin={urllib.parse.quote(loon_raw, safe='')}",
        "loonSchemeUrl": f"loon://import?plugin={urllib.parse.quote(loon_raw, safe='')}",
        "qxUrl": qx_raw,
        "qxImportUrl": qx_add_resource_url(qx_raw, qx_tag, universal=True) if (qx_raw and qx_is_rewrite) else None,
        "qxSchemeUrl": qx_add_resource_url(qx_raw, qx_tag, universal=False) if (qx_raw and qx_is_rewrite) else None,
        "qxTaskOnly": bool(qx_raw and not qx_is_rewrite),
        "supersededNote": SUPERSEDED_BY_PANEL.get(rel_sub, ""),
        "zeroJs": zero_js,
        "noMitm": len(pos_hosts) == 0,
        "posMitmCount": len(pos_hosts),
        "hasCaptureSwitch": "capture" in args,
        "args": args,
        "mitmHosts": hosts,
    }


def build_public_catalog(root: Path = ROOT) -> dict[str, object]:
    items: list[dict[str, object]] = []
    plugins_dir = root / "loon" / "plugins"
    if plugins_dir.is_dir():
        for p in sorted(plugins_dir.rglob("*.lpx")):
            items.append(parse_lpx(p, root))
    cat_rank = {"checkin": 0, "adblock": 1, "tools": 2}
    items.sort(key=lambda x: (
        bool(x["supersededNote"]),
        cat_rank.get(str(x["category"]), 9),
        int(x.get("subGroupRank", 99)),
        int(x.get("weight", 2)),
        str(x["name"]).casefold(),
        str(x["id"]),
    ))

    boxjs_rel = "boxjs/ios-pc.boxjs.json"
    boxjs_url = f"{RAW_PREFIX}{boxjs_rel}" if (root / boxjs_rel).is_file() else None
    gallery_rel = "qx/gallery.json"
    gallery_url = f"{RAW_PREFIX}{gallery_rel}" if (root / gallery_rel).is_file() else None
    widget_rel = "scripts/tools/iospc-widget.scriptable.js"
    widget_url = f"{RAW_PREFIX}{widget_rel}" if (root / widget_rel).is_file() else None
    loon_conf_url = f"{RAW_PREFIX}loon/loon.conf"
    qx_conf_url = f"{RAW_PREFIX}qx/baseline.conf"
    commits = git_recent_commits(root, limit=8)
    build_ver = f"{datetime.now(timezone.utc).strftime('%Y%m%d')}-{(commits[0]['sha'] if commits else 'dev')}"

    return {
        "repo": f"https://github.com/{REPO_SLUG}",
        "builtAt": datetime.now(timezone.utc).strftime("%Y-%m-%d"),
        "buildVersion": build_ver,
        "recentCommits": commits,
        "loonConfUrl": loon_conf_url,
        "loonConfImportUrl": f"https://www.nsloon.com/openloon/import?sub={urllib.parse.quote(loon_conf_url, safe='')}",
        "loonConfSchemeUrl": f"loon://import?sub={urllib.parse.quote(loon_conf_url, safe='')}",
        "qxConfUrl": qx_conf_url,
        "qxGalleryUrl": gallery_url,
        "qxGalleryImportUrl": qx_gallery_import_url(gallery_url, universal=True) if gallery_url else None,
        "qxGallerySchemeUrl": qx_gallery_import_url(gallery_url, universal=False) if gallery_url else None,
        "boxjsUrl": boxjs_url,
        "widgetUrl": widget_url,
        "counts": {
            "total": len(items),
            "active": sum(1 for x in items if not x["supersededNote"]),
            "archived": sum(1 for x in items if x["supersededNote"]),
            "zeroJs": sum(1 for x in items if x["zeroJs"]),
            "noMitm": sum(1 for x in items if x["noMitm"]),
            "adblock": sum(1 for x in items if x["category"] == "adblock"),
            "tools": sum(1 for x in items if x["category"] == "tools"),
            "checkin": sum(1 for x in items if x["category"] == "checkin"),
        },
        "plugins": items,
    }


PAGES_HTML = r"""<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="iOS">
<meta name="theme-color" media="(prefers-color-scheme: light)" content="#F5F5F7">
<meta name="theme-color" media="(prefers-color-scheme: dark)" content="#000000">
<meta property="og:title" content="iOS · Loon & QX 插件中心">
<meta property="og:description" content="明文可审计 · 一键装机 · 随身离线工坊">
<meta property="og:image" content="https://linvireo.github.io/ios-pc/icon-512.png">
<link rel="icon" type="image/svg+xml" href="./favicon.svg">
<link rel="icon" type="image/png" sizes="64x64" href="./favicon.png">
<link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png">
<link rel="manifest" href="./manifest.webmanifest">
<title>iOS</title>
<style>
/* Apple Human Interface × Things 3 Design Tokens */
:root{
  color-scheme:light;
  --bg:#F5F5F7;
  --surface:#FFFFFF;
  --surface-2:#F2F2F7;
  --surface-hover:#FAFAFC;
  --ink:#1D1D1F;
  --ink-2:#6E6E73;
  --muted:#86868B;
  --sep:rgba(0,0,0,.075);
  --sep-strong:rgba(0,0,0,.13);
  --blue:#0071E3;
  --blue-hover:#0077ED;
  --blue-tint:rgba(0,113,227,.10);
  --green:#248A3D;
  --amber:#B25000;
  --pill-bg:rgba(0,0,0,.045);
  --code-bg:#F5F5F7;
  --shadow-card:0 1px 2px rgba(0,0,0,.04), 0 8px 24px -16px rgba(0,0,0,.12);
  --shadow-sheet:0 -12px 48px rgba(0,0,0,.18);
  --nav-bg:rgba(245,245,247,.78);
}
html[data-theme="dark"]{
  color-scheme:dark;
  --bg:#000000;
  --surface:#1C1C1E;
  --surface-2:#2C2C2E;
  --surface-hover:#242426;
  --ink:#F5F5F7;
  --ink-2:#A1A1A6;
  --muted:#787880;
  --sep:rgba(255,255,255,.09);
  --sep-strong:rgba(255,255,255,.16);
  --blue:#0A84FF;
  --blue-hover:#2997FF;
  --blue-tint:rgba(10,132,255,.16);
  --green:#30D158;
  --amber:#FF9F0A;
  --pill-bg:rgba(255,255,255,.08);
  --code-bg:#141416;
  --shadow-card:0 1px 0 rgba(255,255,255,.04) inset, 0 10px 28px -18px rgba(0,0,0,.75);
  --shadow-sheet:0 -12px 54px rgba(0,0,0,.65);
  --nav-bg:rgba(0,0,0,.76);
}

*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;padding:0;min-height:100%;max-width:100%;overflow-x:clip;background:var(--bg);color:var(--ink)}
body{
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","SF Pro Display","PingFang SC","Helvetica Neue",sans-serif;
  font-size:15px;line-height:1.47;letter-spacing:-.011em;
  -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
}
.mono{font-family:ui-monospace,"SF Mono",Menlo,monospace;font-variant-numeric:tabular-nums}
.num{font-variant-numeric:tabular-nums}

/* Top Translucent Bar — Pure iOS Navigation Bar */
.nav{
  position:sticky;top:0;z-index:30;
  background:var(--nav-bg);
  backdrop-filter:saturate(180%) blur(24px);-webkit-backdrop-filter:saturate(180%) blur(24px);
  border-bottom:.5px solid var(--sep);
}
.nav-in{
  max-width:980px;margin:0 auto;
  padding:max(10px,env(safe-area-inset-top)) 20px 10px;
  display:flex;align-items:center;justify-content:space-between;gap:12px;
}
.brand{display:flex;align-items:center;gap:10px;text-decoration:none;color:var(--ink)}
.brand img{width:28px;height:28px;border-radius:7px;box-shadow:0 1px 4px rgba(0,0,0,.18)}
.brand-name{font-size:16px;font-weight:600;letter-spacing:-.022em}

/* Native iOS Segmented Control */
.seg{
  display:inline-flex;padding:2px;border-radius:9px;
  background:var(--pill-bg);
}
.seg button{
  border:none;background:transparent;color:var(--ink-2);
  padding:5px 13px;border-radius:7px;font-size:13px;font-weight:600;
  cursor:pointer;transition:background .18s,color .18s,box-shadow .18s;
}
.seg button.active{
  background:var(--surface);color:var(--ink);
  box-shadow:0 1px 3px rgba(0,0,0,.12), 0 .5px 1px rgba(0,0,0,.06);
}
.nav-r{display:flex;align-items:center;gap:8px}
.icon-btn{
  width:34px;height:34px;border-radius:50%;border:none;
  background:var(--pill-bg);color:var(--ink);
  display:grid;place-items:center;cursor:pointer;transition:transform .14s,background .15s;
}
.icon-btn:active{transform:scale(.92)}
.nav-pill{
  height:32px;padding:0 11px;border-radius:999px;border:none;
  background:var(--pill-bg);color:var(--ink);font-size:12.5px;font-weight:600;
  cursor:pointer;display:inline-flex;align-items:center;gap:5px;white-space:nowrap;
  transition:background .15s,transform .12s;
}
.nav-pill:active{transform:scale(.95)}
.nav-pill.has-n{background:var(--blue-tint);color:var(--blue)}

/* Main Container */
.wrap{max-width:980px;margin:0 auto;padding:24px 20px max(72px,env(safe-area-inset-bottom))}

/* Large Editorial Title (Apple App Store / Things 3 header) */
.header{
  display:flex;align-items:flex-end;justify-content:space-between;gap:20px;
  margin-bottom:18px;
}
.header h1{
  margin:0;font-size:clamp(28px,5vw,38px);font-weight:700;
  letter-spacing:-.035em;line-height:1.1;color:var(--ink);
}
.header p{margin:6px 0 0;font-size:14.5px;color:var(--ink-2);letter-spacing:-.01em}
.header-meta{
  display:flex;gap:18px;flex-shrink:0;padding-bottom:3px;
}
.metric{text-align:right}
.metric b{display:block;font-size:20px;font-weight:650;letter-spacing:-.03em;line-height:1.15}
.metric span{font-size:12px;color:var(--muted)}

/* Quiet What's New & Device Stack Strip */
.quiet-bar{
  display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;
  padding:10px 14px;border-radius:13px;background:var(--surface);box-shadow:var(--shadow-card);
  margin-bottom:16px;font-size:13px;color:var(--ink-2);
}
.quiet-bar b{color:var(--ink);font-weight:600}
.quiet-link{
  border:none;background:transparent;color:var(--blue);font-size:12.5px;font-weight:600;
  cursor:pointer;padding:2px 0;white-space:nowrap;
}
.stack-btn{
  border:none;background:var(--pill-bg);color:var(--ink-2);font-size:11.5px;font-weight:600;
  padding:3px 9px;border-radius:999px;cursor:pointer;transition:background .14s,color .14s;
}
.stack-btn.on{background:var(--blue-tint);color:var(--blue)}
.archived-wrap{margin-top:20px;background:var(--surface);border-radius:16px;padding:12px 16px;box-shadow:var(--shadow-card)}
.archived-wrap summary{list-style:none;cursor:pointer;display:flex;justify-content:space-between;align-items:center;font-size:13px;font-weight:600;color:var(--ink-2)}
.archived-wrap .grid{margin-top:12px}
.danger-note{
  padding:10px 12px;border-radius:11px;background:rgba(215,0,21,.08);color:#C41E3A;
  font-size:12.5px;line-height:1.5;margin-bottom:12px;
}
html[data-theme="dark"] .danger-note{background:rgba(255,69,58,.15);color:#FF6961}
.budget-bar{height:6px;border-radius:99px;background:var(--surface-2);overflow:hidden;margin:8px 0 4px}
.budget-fill{height:100%;border-radius:99px;background:var(--green);transition:width .2s}
.budget-fill.warn{background:var(--amber)}
.budget-fill.bad{background:#D70015}

/* Search + Category Row */
.toolbar{
  display:flex;align-items:center;gap:12px;flex-wrap:wrap;
  margin-bottom:16px;min-width:0;
}
.search{position:relative;flex:1 1 240px;min-width:0;max-width:100%}
.search input{
  width:100%;height:38px;padding:0 34px 0 36px;border-radius:11px;border:none;
  background:var(--pill-bg);color:var(--ink);font-size:16px;outline:none;
  transition:box-shadow .16s,background .16s;
}
@media(min-width:761px){.search input{font-size:14.5px}}
.search input::placeholder{color:var(--muted)}
.search input:focus{background:var(--surface);box-shadow:0 0 0 3px var(--blue-tint),var(--shadow-card)}
.search .s-ico{position:absolute;left:11px;top:50%;transform:translateY(-50%);color:var(--muted);pointer-events:none}
.search .s-clr{
  position:absolute;right:8px;top:50%;transform:translateY(-50%);
  width:20px;height:20px;border-radius:50%;border:none;
  background:var(--muted);color:var(--surface);font-size:13px;line-height:1;
  display:none;place-items:center;cursor:pointer;
}
.search .s-clr.show{display:grid}

.tabs{
  display:flex;gap:6px;max-width:100%;min-width:0;
  overflow-x:auto;-webkit-overflow-scrolling:touch;scrollbar-width:none;padding:2px 0;
}
.tabs::-webkit-scrollbar{display:none}
.tab{
  flex-shrink:0;height:34px;padding:0 13px;border-radius:999px;border:none;
  background:transparent;color:var(--ink-2);font-size:13.5px;font-weight:500;
  cursor:pointer;transition:background .15s,color .15s;
}
.tab:hover{background:var(--pill-bg);color:var(--ink)}
.tab.active{background:var(--ink);color:var(--bg);font-weight:600}

.section-bar{
  display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;
  margin:14px 2px 10px;font-size:12.5px;color:var(--muted);
}

/* App Store Style Clean Plugin Grid — Zero Rainbow Pill Noise */
.grid{
  display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;
}
.row-card{
  background:var(--surface);border-radius:16px;padding:15px 16px;min-width:0;max-width:100%;
  box-shadow:var(--shadow-card);
  display:flex;align-items:flex-start;gap:13px;
  transition:transform .16s cubic-bezier(.22,1,.36,1),background .08s;
}
.row-card:hover{background:var(--surface-hover)}
.row-card.dim{opacity:.56}
.app-ico{
  width:48px;height:48px;border-radius:12px;object-fit:cover;flex-shrink:0;
  background:var(--surface-2);cursor:pointer;
  box-shadow:0 0 0 .5px var(--sep) inset, 0 2px 6px rgba(0,0,0,.06);
}
.app-ico.fb{
  display:grid;place-items:center;font-weight:700;font-size:18px;
  color:var(--ink-2);background:var(--surface-2);
}
.row-body{min-width:0;flex:1;cursor:pointer}
.row-top{display:flex;align-items:baseline;justify-content:space-between;gap:10px}
.app-name{
  font-size:15.5px;font-weight:600;color:var(--ink);letter-spacing:-.018em;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}
.app-desc{
  font-size:13px;color:var(--ink-2);margin-top:3px;line-height:1.45;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
}
/* Subtle typographic metadata line instead of noisy colored badges */
.app-meta{
  display:flex;align-items:center;gap:8px;margin-top:8px;
  font-size:11.5px;color:var(--muted);flex-wrap:wrap;
}
.dot{width:5px;height:5px;border-radius:50%;display:inline-block;vertical-align:middle;margin-right:4px}
.dot.ok{background:var(--green)}
.dot.blue{background:var(--blue)}
.dot.warn{background:var(--amber)}

/* App Store "GET" Pill Button */
.row-act{
  display:flex;flex-direction:column;align-items:flex-end;gap:6px;flex-shrink:0;padding-top:2px;
}
.get-btn{
  display:inline-flex;align-items:center;justify-content:center;
  min-width:68px;height:30px;padding:0 15px;border-radius:999px;border:none;
  background:var(--blue-tint);color:var(--blue);
  font-size:13px;font-weight:700;letter-spacing:-.01em;text-decoration:none;cursor:pointer;
  transition:background .15s,color .15s,transform .12s;
}
.get-btn:hover{background:var(--blue);color:#FFFFFF}
.get-btn:active{transform:scale(.95)}
.more-link{
  border:none;background:transparent;color:var(--muted);font-size:11.5px;
  padding:2px 4px;cursor:pointer;text-decoration:none;
}
.more-link:hover{color:var(--ink)}

/* Native iOS Sheet Drawer */
.backdrop{
  position:fixed;inset:0;z-index:80;
  background:rgba(0,0,0,.38);backdrop-filter:blur(8px);-webkit-backdrop-filter:blur(8px);
  display:none;align-items:flex-end;justify-content:center;
}
.backdrop.open{display:flex;animation:fadeIn .18s ease}
@keyframes fadeIn{from{opacity:0}to{opacity:1}}
.sheet{
  width:100%;max-width:680px;max-height:90dvh;overflow-y:auto;-webkit-overflow-scrolling:touch;
  overscroll-behavior:contain;
  background:var(--surface);border-radius:22px 22px 0 0;
  padding:10px 22px max(26px,env(safe-area-inset-bottom));
  box-shadow:var(--shadow-sheet);
  animation:slideUp .26s cubic-bezier(.22,1,.36,1);
}
@keyframes slideUp{from{transform:translateY(28px);opacity:.6}to{transform:translateY(0);opacity:1}}
.handle{width:36px;height:4.5px;border-radius:99px;background:var(--sep-strong);margin:0 auto 14px}
.sheet-head{display:flex;align-items:center;gap:14px;margin-bottom:16px}
.sheet-title{font-size:19px;font-weight:700;letter-spacing:-.025em;line-height:1.2}
.sheet-sub{font-size:12.5px;color:var(--muted);margin-top:2px}
.sheet-desc{font-size:14px;color:var(--ink-2);line-height:1.6;margin:0 0 16px;white-space:pre-line}

.btn-grid{display:grid;grid-template-columns:1fr 1fr;gap:9px;margin-bottom:16px}
.btn{
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  height:42px;padding:0 14px;border-radius:12px;border:none;
  background:var(--surface-2);color:var(--ink);
  font-size:14px;font-weight:600;text-decoration:none;cursor:pointer;
  transition:transform .12s,background .15s;
}
.btn:active{transform:scale(.97)}
.btn.primary{background:var(--blue);color:#FFFFFF}
.btn.primary:hover{background:var(--blue-hover)}

.box{
  background:var(--code-bg);border-radius:12px;padding:12px 14px;
  margin-bottom:12px;font-size:12.5px;color:var(--ink-2);
}
.box-head{
  display:flex;align-items:center;justify-content:space-between;
  font-size:11.5px;font-weight:600;color:var(--muted);
  letter-spacing:.02em;text-transform:uppercase;margin-bottom:6px;
}
.code{
  margin:0;white-space:pre-wrap;word-break:break-word;
  max-height:280px;overflow:auto;font-size:11.5px;line-height:1.58;color:var(--ink);
}

/* Studio Form Controls (16px hard floor prevents iOS Safari / PWA auto-zoom) */
.field{margin-bottom:12px}
.field label{display:block;font-size:12px;font-weight:600;color:var(--ink-2);margin-bottom:5px}
.field input,.field textarea,.field select{
  width:100%;padding:10px 12px;border-radius:11px;border:1px solid var(--sep);
  background:var(--code-bg);color:var(--ink);font-size:16px;outline:none;font-family:inherit;
  touch-action:manipulation;
  transition:border-color .15s,box-shadow .15s;
}
.field textarea{min-height:92px;resize:vertical;font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:16px;line-height:1.45}
.field input[type="file"]{padding:9px 10px;font-size:16px}
.field input:focus,.field textarea:focus,.field select:focus{
  border-color:var(--blue);box-shadow:0 0 0 3px var(--blue-tint);background:var(--surface);
}
.audit-item{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:9px 11px;border-radius:10px;background:var(--surface);border:.5px solid var(--sep);margin-bottom:6px}
.audit-item.off{opacity:.55}
.audit-chk{flex-shrink:0;height:28px;padding:0 10px;border-radius:999px;border:none;font-size:12px;font-weight:600;cursor:pointer;background:var(--surface-2);color:var(--ink-2)}
.audit-chk.on{background:rgba(215,0,21,.12);color:#D70015}
.field-2{display:grid;grid-template-columns:1fr 1fr;gap:10px}

.radar-row{
  display:flex;align-items:center;justify-content:space-between;gap:12px;
  padding:11px 13px;border-radius:12px;background:var(--code-bg);margin-bottom:8px;
}
.radar-host{font-size:13px;font-weight:600;color:var(--ink);word-break:break-all}
.radar-sub{font-size:12px;color:var(--muted);margin-top:2px}
.badge-n{font-size:11.5px;font-weight:600;color:var(--amber);flex-shrink:0}
.badge-ok{font-size:11.5px;font-weight:600;color:var(--green);flex-shrink:0}

.empty{grid-column:1/-1;text-align:center;color:var(--muted);padding:64px 16px;font-size:15px}
.group-hdr{
  grid-column:1/-1;display:flex;align-items:baseline;justify-content:space-between;
  padding:12px 2px 4px;margin-top:4px;border-bottom:.5px solid var(--sep);
}
.group-hdr:first-child{margin-top:0;padding-top:2px}
.group-title{font-size:13px;font-weight:700;color:var(--ink-2);letter-spacing:-.01em}
.group-cnt{font-size:11.5px;color:var(--muted);font-variant-numeric:tabular-nums}
.perm-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:6px;margin-top:8px}
.perm-chip{display:flex;align-items:center;justify-content:space-between;padding:5px 8px;border-radius:8px;background:var(--surface);border:.5px solid var(--sep);font-size:11.5px}
.perm-st.on{color:var(--blue);font-weight:600}
.perm-st.optional{color:var(--amber);font-weight:600}
.perm-st.off{color:var(--muted)}
.batch-btn{
  border:none;background:var(--blue-tint);color:var(--blue);
  font-size:11.5px;font-weight:600;padding:4px 10px;border-radius:999px;cursor:pointer;
}
.batch-btn:hover{opacity:.85}
.foot{
  margin-top:44px;padding-top:20px;border-top:.5px solid var(--sep);
  display:flex;justify-content:space-between;flex-wrap:wrap;gap:10px;
  font-size:12.5px;color:var(--muted);
}
.foot a{color:var(--ink-2);text-decoration:none}
.foot a:hover{color:var(--blue)}

.toast{
  position:fixed;left:50%;bottom:max(26px,env(safe-area-inset-bottom));
  transform:translate(-50%,14px);
  background:var(--ink);color:var(--bg);
  padding:10px 18px;border-radius:999px;font-size:13.5px;font-weight:600;
  opacity:0;pointer-events:none;transition:all .22s cubic-bezier(.22,1,.36,1);z-index:120;
  box-shadow:0 8px 28px rgba(0,0,0,.22);
}
.toast.show{opacity:1;transform:translate(-50%,0)}

/* Native iOS PWA Banners & Bottom Tab Bar */
.pwa-banner{
  display:none;align-items:center;justify-content:space-between;gap:10px;
  padding:10px 13px;border-radius:12px;margin-bottom:12px;
  background:var(--blue-tint);color:var(--ink);font-size:12.5px;
  border:.5px solid rgba(0,113,227,.22);
}
.pwa-banner.show{display:flex}
.pwa-banner .b-acts{display:flex;gap:6px;flex-shrink:0}
.pwa-banner button{
  height:28px;padding:0 10px;border-radius:999px;border:none;font-size:12px;font-weight:600;cursor:pointer;
}
.pwa-banner .b-ok{background:var(--blue);color:#FFF}
.pwa-banner .b-no{background:var(--surface);color:var(--ink-2)}

.tabbar{
  display:none;position:fixed;left:0;right:0;bottom:0;z-index:35;
  background:var(--nav);backdrop-filter:saturate(180%) blur(24px);-webkit-backdrop-filter:saturate(180%) blur(24px);
  border-top:.5px solid var(--sep);
  padding:6px 8px max(8px,env(safe-area-inset-bottom));
}
.tabbar-in{
  display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:4px;max-width:520px;margin:0 auto;
}
.tb-btn{
  position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;
  min-height:44px;border:none;background:none;color:var(--muted);
  font-size:10.5px;font-weight:600;cursor:pointer;border-radius:10px;padding:3px 2px;
  touch-action:manipulation;
}
.tb-btn.active{color:var(--blue)}
.tb-btn svg{width:20px;height:20px}
.tb-dot{
  position:absolute;top:4px;right:calc(50% - 17px);min-width:16px;height:16px;padding:0 4px;
  border-radius:999px;background:var(--blue);color:#FFF;font-size:10px;font-weight:700;
  display:none;align-items:center;justify-content:center;
}
.tb-dot.show{display:inline-flex}

@media(min-width:740px){
  .backdrop{align-items:center}
  .sheet{border-radius:20px;max-height:84dvh}
  .handle{display:none}
}
@media(max-width:760px),(display-mode:standalone){
  .nav-pill.m-hide{display:none}
  .tabbar{display:block}
  .wrap{padding:18px 14px max(96px,calc(78px + env(safe-area-inset-bottom)))}
  .toast{bottom:max(78px,calc(68px + env(safe-area-inset-bottom)))}
}
@media(max-width:760px){
  .nav-in{padding:max(10px,env(safe-area-inset-top)) 14px 10px;gap:8px}
  .nav-r{gap:6px}
  .nav-pill{padding:0 9px;font-size:12px}
  .seg button{padding:5px 10px;font-size:12.5px}
  .header{flex-direction:column;align-items:flex-start;gap:10px;margin-bottom:14px}
  .header-meta{gap:18px}
  .metric{text-align:left}
  .toolbar{flex-direction:column;align-items:stretch;gap:10px}
  .search{flex:none;width:100%}
  .tabs{width:100%}
  .grid{grid-template-columns:minmax(0,1fr)}
  .row-card{padding:13px 14px;gap:11px}
  .app-ico{width:44px;height:44px;border-radius:11px}
  .get-btn{min-width:58px;padding:0 12px;font-size:12.5px}
  .btn-grid,.field-2{grid-template-columns:1fr}
}
</style>
</head>
<body>

<nav class="nav">
  <div class="nav-in">
    <a class="brand" href="./">
      <img src="./apple-touch-icon.png" alt="iOS">
      <span class="brand-name">iOS</span>
    </a>
    <div class="nav-r">
      <div class="seg" role="group" aria-label="目标客户端">
        <button class="cs-btn" data-client="loon">Loon</button>
        <button class="cs-btn" data-client="qx">QX</button>
      </div>
      <button class="nav-pill m-hide" id="stackNavBtn" onclick="openStack()">设备栈</button>
      <button class="nav-pill" onclick="openSetup()">配置</button>
      <button class="nav-pill m-hide" onclick="openStudio('jq')">工坊</button>
      <button class="icon-btn" id="themeBtn" aria-label="切换浅色或深色外观" title="切换外观">
        <svg id="themeIco" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>
      </button>
    </div>
  </div>
</nav>

<main class="wrap">
  <header class="header">
    <div>
      <h1>插件中心</h1>
      <p>明文可审计 · Loon 与 Quantumult X 随身一键装机</p>
    </div>
    <div class="header-meta" id="metrics"></div>
  </header>

  <div class="pwa-banner" id="swUpdateBanner" role="status">
    <span>发现新版静态壳与插件目录</span>
    <div class="b-acts">
      <button class="b-ok" onclick="applySwUpdate()">立即刷新</button>
      <button class="b-no" onclick="dismissSwBanner()">稍后</button>
    </div>
  </div>
  <div class="pwa-banner" id="returnBanner" role="status">
    <span id="returnMsg"></span>
    <div class="b-acts">
      <button class="b-ok" onclick="confirmPendingAction()">已完成</button>
      <button class="b-no" onclick="dismissPendingAction()">稍后</button>
    </div>
  </div>

  <section class="quiet-bar" id="whatsNewBar"></section>

  <section class="toolbar">
    <div class="search">
      <svg class="s-ico" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input id="q" type="search" placeholder="搜索插件、应用或域名" autocomplete="off">
      <button class="s-clr" id="qClr" aria-label="清空">×</button>
    </div>
    <div class="tabs" id="tabs" role="tablist"></div>
  </section>

  <div class="section-bar">
    <span id="countLabel"></span>
    <span class="hint-r" id="sectionRight">点卡片看源码与权限 · 右下加方案</span>
  </div>

  <section class="grid" id="grid"></section>
  <section id="archivedWrap"></section>

  <footer class="foot">
    <span>LinVireo/ios-pc · 纯明文规则与脚本</span>
    <span>
      <a href="https://github.com/LinVireo/ios-pc" target="_blank" rel="noopener">GitHub</a>
      &nbsp;·&nbsp;
      <a href="./catalog.json" target="_blank" rel="noopener">Catalog JSON</a>
    </span>
  </footer>
</main>

<!-- Setup / Rescue Sheet (Cold-start configs & high-risk full conf moved off fold) -->
<div class="backdrop" id="setupBackdrop" aria-hidden="true">
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="setupTitle">
    <div class="handle"></div>
    <div class="sheet-head">
      <div style="min-width:0;flex:1">
        <div class="sheet-title" id="setupTitle">首次配置与救砖</div>
        <div class="sheet-sub">低频初始化动作统一收纳 · 日常请直接刷新单个插件</div>
      </div>
      <button class="icon-btn" id="setupClose" aria-label="关闭配置">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="danger-note">
      <strong>高危提醒：</strong>全量导入 <code>loon.conf</code> 会覆盖真机插件/CA 并导致 Loon 3.5.4+ 内置 Tailscale 登录态重置。<strong>仅限新机初始化或救砖时使用</strong>，日常更新请直接在下方单选插件或 Loon 内点「更新远程资源」。
    </div>
    <div class="btn-grid" id="setupActions"></div>
    <div class="box" style="margin-bottom:0">
      <div class="box-head"><span>近期更新雷达（构建期 Git 摘要）</span></div>
      <div id="commitRadar"></div>
    </div>
  </div>
</div>

<!-- Install Draft / Device Stack Sheet -->
<div class="backdrop" id="stackBackdrop" aria-hidden="true">
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="stackTitle">
    <div class="handle"></div>
    <div class="sheet-head">
      <div style="min-width:0;flex:1">
        <div class="sheet-title" id="stackTitle">安装方案草案</div>
        <div class="sheet-sub">保存在本机 localStorage（不代表真机全部外部插件）· 结构统计与同域提示</div>
      </div>
      <button class="icon-btn" id="stackClose" aria-label="关闭方案">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="box" id="stackBudget"></div>
    <div class="box" id="stackConflicts"></div>
    <div id="stackList"></div>
    <div class="btn-grid" style="margin-top:12px;margin-bottom:0">
      <button class="btn primary" onclick="copyStackLoonSnippet()">复制 Loon [Plugin]（默认停用）</button>
      <button class="btn" onclick="copyStackUrls()">复制兼容链接清单</button>
      <button class="btn" onclick="clearStack()">清空方案</button>
    </div>
  </div>
</div>

<!-- Detail Sheet -->
<div class="backdrop" id="backdrop" aria-hidden="true">
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle">
    <div class="handle"></div>
    <div class="sheet-head">
      <div id="sheetIcon"></div>
      <div style="min-width:0;flex:1">
        <div class="sheet-title" id="sheetTitle"></div>
        <div class="sheet-sub mono" id="sheetMeta"></div>
      </div>
      <button class="icon-btn" id="sheetClose" aria-label="关闭">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <p class="sheet-desc" id="sheetDesc"></p>
    <div class="btn-grid" id="sheetActions"></div>
    <div class="box" id="sheetPerms" hidden></div>
    <div class="box" id="sheetMitm" hidden></div>
    <div class="box" style="margin-bottom:0">
      <div class="box-head"><span>完整源码</span></div>
      <pre class="code mono" id="sheetCode">加载中...</pre>
    </div>
  </div>
</div>

<!-- Mobile Offline Studio Sheet -->
<div class="backdrop" id="studioBackdrop" aria-hidden="true">
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="studioTitle">
    <div class="handle"></div>
    <div class="sheet-head">
      <div style="min-width:0;flex:1">
        <div class="sheet-title" id="studioTitle">手机离线工坊</div>
        <div class="sheet-sub">纯浏览器本地运算 · 零数据上传</div>
      </div>
      <button class="icon-btn" id="studioClose" aria-label="关闭工坊">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>

    <div class="seg" style="margin-bottom:16px" role="tablist">
      <button class="active" data-stab="jq" onclick="switchStudioTab('jq')">去广告</button>
      <button data-stab="checkin" onclick="switchStudioTab('checkin')">抓包签到</button>
      <button data-stab="audit" onclick="switchStudioTab('audit')">配置体检</button>
      <button data-stab="radar" onclick="switchStudioTab('radar')">MitM</button>
    </div>

    <div id="stab-jq">
      <div class="field-2">
        <div class="field"><label>插件名称</label><input id="jqName" value="自定义页面净化"></div>
        <div class="field"><label>目标接口 URL</label><input id="jqUrl" placeholder="https://api.example.com/v1/home"></div>
      </div>
      <div class="field"><label>要删掉的 JSON 路径（逗号分隔）</label><input id="jqKeys" placeholder="data.banner, data.popup, ads"></div>
      <div class="field"><label>可选：粘贴响应 JSON 样例（本机离线试跑预览）</label><textarea id="jqSample" placeholder='{"code":0,"data":{"banner":[{"ad":1}],"items":["ok"]}}'></textarea></div>
      <div class="btn-grid">
        <button class="btn primary" onclick="runJqForge()">生成 Loon + QX 双端代码</button>
        <button class="btn" onclick="copyStudioOut('jqOutLoon', 'Loon .lpx')">复制 Loon .lpx</button>
      </div>
      <div class="box" id="jqPreviewBox" hidden>
        <div class="box-head"><span>离线试跑结果</span></div>
        <pre class="code mono" id="jqPreview"></pre>
      </div>
      <div class="box">
        <div class="box-head"><span>Loon Rewrite v2 (.lpx)</span></div>
        <pre class="code mono" id="jqOutLoon">填写接口与要删除的字段后点击生成...</pre>
      </div>
      <div class="box" style="margin-bottom:0">
        <div class="box-head">
          <span>Quantumult X (.snippet)</span>
          <button class="more-link" onclick="copyStudioOut('jqOutQx', 'QX .snippet')">复制</button>
        </div>
        <pre class="code mono" id="jqOutQx"></pre>
      </div>
    </div>

    <div id="stab-checkin" hidden>
      <div class="field"><label>粘贴 URL、curl 命令或请求头（本机脱敏解析，绝不上传凭据）</label><textarea id="ckRaw" placeholder="粘贴 Loon 抓包复制的 URL 或 curl 'https://api.example.com/v1/sign' -X POST ..."></textarea></div>
      <div class="field-2">
        <div class="field"><label>英文短名 (slug)</label><input id="ckSlug" placeholder="my-app"></div>
        <div class="field"><label>中文名称</label><input id="ckTitle" placeholder="我的应用"></div>
      </div>
      <div class="field-2">
        <div class="field"><label>请求方法</label><select id="ckMethod"><option value="POST">POST</option><option value="GET">GET</option></select></div>
        <div class="field"><label>定时 Cron</label><input id="ckCron" value="30 8 * * *"></div>
      </div>
      <div class="btn-grid">
        <button class="btn primary" onclick="runCheckinAnalyze()">本机脱敏解析并评级</button>
        <a class="btn" href="https://github.com/LinVireo/ios-pc/actions/workflows/forge-checkin.yml" target="_blank" rel="noopener">打开 GitHub 一键建 PR</a>
      </div>
      <div class="box" id="ckGradeBox" hidden>
        <div class="box-head"><span>重放可行性评级</span></div>
        <div id="ckGrade"></div>
      </div>
      <div class="box" style="margin-bottom:0">
        <div class="box-head"><span>云端 Forge 脱敏参数</span></div>
        <pre class="code mono" id="ckOut">粘贴 URL / curl 后点击解析...</pre>
      </div>
    </div>

    <div id="stab-audit" hidden>
      <div class="box">
        <div class="box-head"><span>纯本地 .conf 体检台（100% 浏览器内存解析）</span></div>
        <div class="radar-sub" style="margin-top:0">导入你手机导出的 Loon / QX <code>.conf</code>，离线盘点已启用插件（含全部外部社区插件）、揪出重复/互斥项与高负载项。<strong>绝不上传任何字节到网络，关闭页面即清空。</strong></div>
      </div>
      <div class="field">
        <label>选择本地 .conf 文件（手机「文件」或电脑直选）</label>
        <input id="confFile" type="file" accept=".conf,.txt" onchange="loadConfFile(this)">
      </div>
      <div class="field">
        <label>或直接粘贴 .conf 中的 [Plugin] / [rewrite_remote] 片段</label>
        <textarea id="confRaw" placeholder="粘贴 Loon [Plugin] 或完整 .conf 内容..."></textarea>
      </div>
      <div class="btn-grid">
        <button class="btn primary" onclick="runConfAudit()">开始本机离线体检</button>
        <button class="btn" id="confSyncBtn" onclick="syncAuditedToStack()" disabled>将已启用本仓项同步到方案</button>
      </div>
      <div id="confAuditOut"></div>
    </div>

    <div id="stab-radar" hidden>
      <div class="box">
        <div class="box-head"><span>全仓 MitM 域名覆盖与重叠扫描</span></div>
        <div>同域名被多插件同时启用时可能争抢响应体，建议按需开启或确认路径无交集。</div>
      </div>
      <div id="radarList"></div>
    </div>
  </div>
</div>

<nav class="tabbar" id="tabbar" aria-label="主导航">
  <div class="tabbar-in">
    <button class="tb-btn active" data-nav="discover" onclick="goNav('discover')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polygon points="16.24 7.76 14.12 14.12 7.76 16.24 9.88 9.88 16.24 7.76"/></svg>
      <span>发现</span>
    </button>
    <button class="tb-btn" data-nav="stack" onclick="goNav('stack')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 2 9 5-9 5-9-5 9-5Z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/></svg>
      <span>方案</span>
      <i class="tb-dot" id="tbStackDot"></i>
    </button>
    <button class="tb-btn" data-nav="audit" onclick="goNav('audit')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/></svg>
      <span>体检</span>
    </button>
    <button class="tb-btn" data-nav="studio" onclick="goNav('studio')">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m15 4-1 3-3 1 3 1 1 3 1-3 3-1-3-1-1-3Z"/><path d="M4 20 13 11"/></svg>
      <span>工坊</span>
    </button>
  </div>
</nav>

<div class="toast" id="toast" role="status" aria-live="polite"></div>

<script>
const CATALOG = __CATALOG_JSON__;
const CAT_RANK = { checkin: 0, adblock: 1, tools: 2 };
const ZH_COLLATOR = (typeof Intl !== 'undefined' && Intl.Collator)
  ? new Intl.Collator('zh-Hans-CN-u-co-pinyin', { numeric: true, sensitivity: 'base' })
  : null;
const cmpName = (a, b) => ZH_COLLATOR ? ZH_COLLATOR.compare(a || '', b || '') : String(a || '').localeCompare(String(b || ''));
const ACTIVE_BY_ID = new Map(CATALOG.plugins.filter(p => !p.supersededNote).map(p => [p.id, p]));

const STATE = {
  tab: 'all',
  q: '',
  client: localStorage.getItem('iospc_client') || 'loon',
  stack: new Set((() => { try { const a = JSON.parse(localStorage.getItem('iospc_stack') || '[]'); return Array.isArray(a) ? a.filter(id => ACTIVE_BY_ID.has(id)) : []; } catch { return []; } })()),
};

const IS_STANDALONE = Boolean(
  (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
  || window.navigator.standalone
);
const loonImportHref = p => (IS_STANDALONE && p.loonSchemeUrl) ? p.loonSchemeUrl : p.loonWebImportUrl;
const qxImportHref = p => (IS_STANDALONE && p.qxSchemeUrl) ? p.qxSchemeUrl : p.qxImportUrl;
const qxGalleryHref = () => (IS_STANDALONE && CATALOG.qxGallerySchemeUrl) ? CATALOG.qxGallerySchemeUrl : CATALOG.qxGalleryImportUrl;
const loonConfHref = () => (IS_STANDALONE && CATALOG.loonConfSchemeUrl) ? CATALOG.loonConfSchemeUrl : CATALOG.loonConfImportUrl;

function markPending(label, client){
  try {
    localStorage.setItem('iospc_pending', JSON.stringify({
      label: String(label || '导入操作'),
      client: client || (STATE.client === 'qx' ? 'QX' : 'Loon'),
      ts: Date.now(),
      hash: location.hash || '#/discover',
    }));
  } catch {}
}
function checkPendingReturn(){
  try {
    const raw = localStorage.getItem('iospc_pending');
    if (!raw) return;
    const rec = JSON.parse(raw);
    if (!rec || Date.now() - (+rec.ts || 0) > 30 * 60 * 1000) {
      localStorage.removeItem('iospc_pending');
      return;
    }
    const el = document.getElementById('returnBanner');
    const msg = document.getElementById('returnMsg');
    if (el && msg) {
      msg.textContent = `刚才跳转 ${rec.client} 执行「${rec.label}」，已完成吗？`;
      el.classList.add('show');
    }
  } catch {}
}
function confirmPendingAction(){
  try { localStorage.removeItem('iospc_pending'); } catch {}
  document.getElementById('returnBanner')?.classList.remove('show');
  toast('已确认完成');
}
function dismissPendingAction(){
  try { localStorage.removeItem('iospc_pending'); } catch {}
  document.getElementById('returnBanner')?.classList.remove('show');
}

function setNavActive(nav){
  document.querySelectorAll('.tb-btn').forEach(b => b.classList.toggle('active', b.dataset.nav === nav));
}
let HASH_SYNCING = false;
function setHashRoute(h){
  if (HASH_SYNCING) return;
  const target = h || '#/discover';
  if (location.hash === target) return;
  try { history.pushState(null, '', target); } catch { location.hash = target; }
}
function goNav(nav){
  if (nav === 'discover') { closeAllSheets(false); setHashRoute('#/discover'); setNavActive('discover'); return; }
  if (nav === 'stack') { openStack(); return; }
  if (nav === 'audit') { openStudio('audit'); return; }
  if (nav === 'studio') { openStudio('jq'); return; }
}
function closeAllSheets(resetHash = true){
  ['backdrop','studioBackdrop','setupBackdrop','stackBackdrop'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.classList.remove('open'); el.setAttribute('aria-hidden', 'true'); }
  });
  document.body.style.overflow = '';
  setNavActive('discover');
  if (resetHash && location.hash && location.hash !== '#/discover') setHashRoute('#/discover');
}
function applyHashRoute(){
  const h = (location.hash || '').replace(/^#\/?/, '');
  HASH_SYNCING = true;
  try {
    closeAllSheets(false);
    if (!h || h === 'discover') { setNavActive('discover'); return; }
    if (h === 'stack') { openStack(); return; }
    if (h === 'setup') { openSetup(); return; }
    if (h === 'audit') { openStudio('audit'); return; }
    if (h.startsWith('studio')) {
      const sub = h.split('/')[1] || 'jq';
      openStudio(['jq','checkin','audit','radar'].includes(sub) ? sub : 'jq');
      return;
    }
    if (h.startsWith('p/')) {
      const pid = decodeURIComponent(h.slice(2));
      if (CATALOG.plugins.some(x => x.id === pid)) { openDetail(pid); return; }
    }
  } finally {
    HASH_SYNCING = false;
  }
}

function saveStack(){
  try { localStorage.setItem('iospc_stack', JSON.stringify([...STATE.stack])); } catch {}
  updateStackBadge();
}
function updateStackBadge(){
  const btn = document.getElementById('stackNavBtn');
  const n = STATE.stack.size;
  if (btn) {
    btn.textContent = n ? `设备栈 (${n})` : '设备栈';
    btn.classList.toggle('has-n', n > 0);
  }
  const dot = document.getElementById('tbStackDot');
  if (dot) {
    dot.textContent = n > 99 ? '99' : String(n);
    dot.classList.toggle('show', n > 0);
  }
}
function toggleStack(id, ev){
  if (ev) ev.stopPropagation();
  if (!ACTIVE_BY_ID.has(id)) { toast('已归档插件不可加入设备栈'); return; }
  if (STATE.stack.has(id)) { STATE.stack.delete(id); toast('已移出设备栈'); }
  else { STATE.stack.add(id); toast('已加入设备栈'); }
  saveStack();
  render();
}

const SVG = {
  dl: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0-4-4m4 4 4-4"/><path d="M5 17v2a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-2"/></svg>',
  key: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m21 2-9.6 9.6M15.5 7.5 19 11"/></svg>',
  grid: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/></svg>',
  wand: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 4-1 3-3 1 3 1 1 3 1-3 3-1-3-1-1-3Z"/><path d="M4 20 13 11"/></svg>',
  cp: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>',
  moon: '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>',
};

function esc(s){return String(s??'').replace(/[&<>"']/g,m=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]))}

let toastTimer;
function toast(msg){
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2100);
}

async function copyText(txt, label){
  try { await navigator.clipboard.writeText(txt); toast(`已复制 ${label}`); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = txt; document.body.appendChild(ta); ta.select();
    document.execCommand('copy'); ta.remove();
    toast(`已复制 ${label}`);
  }
}

function getSystemTheme(){
  return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}
function applyTheme(mode){
  document.documentElement.setAttribute('data-theme', mode);
  document.getElementById('themeIco').innerHTML = mode === 'dark' ? SVG.sun : SVG.moon;
}

function applyClient(c){
  STATE.client = c === 'qx' ? 'qx' : 'loon';
  localStorage.setItem('iospc_client', STATE.client);
  document.querySelectorAll('.cs-btn').forEach(b => b.classList.toggle('active', b.dataset.client === STATE.client));
  renderWhatsNew();
  render();
}

function iconHtml(p){
  const ch = esc((p.name || 'P').slice(0,1).toUpperCase());
  const idArg = esc(JSON.stringify(p.id));
  if (p.icon) {
    return `<img class="app-ico" src="${esc(p.icon)}" alt="" loading="lazy" onclick='openDetail(${idArg})' onerror="this.outerHTML='<div class=\\'app-ico fb\\'>${ch}</div>'">`;
  }
  return `<div class="app-ico fb" onclick='openDetail(${idArg})'>${ch}</div>`;
}

function metaLineHtml(p){
  const parts = [];
  if (p.supersededNote) {
    parts.push(`<span><i class="dot warn"></i>已被全能面板整合</span>`);
  } else {
    const tags = (p.runtimeTags && p.runtimeTags.length) ? p.runtimeTags : [p.zeroJs ? '零 JS' : '轻量 JS'];
    const dotCls = p.zeroJs ? 'ok' : (p.hasHotReq ? 'warn' : 'blue');
    parts.push(`<span><i class="dot ${dotCls}"></i>${esc(tags[0])}</span>`);
    for (let i = 1; i < tags.length; i++) parts.push(esc(tags[i]));
  }
  const posCnt = typeof p.posMitmCount === 'number' ? p.posMitmCount : (p.mitmHosts || []).filter(h => !String(h).startsWith('-')).length;
  parts.push(posCnt === 0 ? '免 MITM' : `MITM ${posCnt}`);
  return parts.join(' · ');
}

function renderMetrics(){
  const c = CATALOG.counts;
  document.getElementById('metrics').innerHTML = `
    <div class="metric"><b class="num">${c.active ?? c.total}</b><span>现役插件</span></div>
    <div class="metric"><b class="num">${c.zeroJs}</b><span>零 JS</span></div>
    <div class="metric"><b class="num">${c.noMitm}</b><span>免 MITM</span></div>
  `;
}

function renderWhatsNew(){
  const el = document.getElementById('whatsNewBar');
  const latest = (CATALOG.recentCommits || [])[0];
  const latestPlugin = [...CATALOG.plugins]
    .filter(p => !p.supersededNote && p.updatedAt)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id))[0];
  const text = latest
    ? `<span><b>更新雷达</b> · ${esc(latest.date)} ${esc(latest.subject.length > 52 ? latest.subject.slice(0, 52) + '…' : latest.subject)}</span>`
    : (latestPlugin ? `<span><b>最近更新</b> · ${esc(latestPlugin.name)} (${esc(latestPlugin.updatedAt)})</span>` : `<span><b>构建日期</b> · ${esc(CATALOG.builtAt || '')}</span>`);
  el.innerHTML = `${text}<button class="quiet-link" onclick="openSetup()">查看更新与配置 ›</button>`;
}

function renderTabs(c){
  const defs = [
    ['all', `全部`],
    ['checkin', `签到 (${c.checkin})`],
    ['adblock', `去广告 (${c.adblock})`],
    ['tools', `工具 (${c.tools})`],
    ['stack', STATE.stack.size ? `设备栈 (${STATE.stack.size})` : `设备栈`],
    ['zerojs', `零 JS`],
    ['nomitm', `免 MITM`],
  ];
  document.getElementById('tabs').innerHTML = defs.map(([k, lbl]) =>
    `<button class="tab ${STATE.tab===k?'active':''}" role="tab" aria-selected="${STATE.tab===k}" data-tab="${k}">${esc(lbl)}</button>`
  ).join('');
  document.querySelectorAll('.tab').forEach(b => b.onclick = () => { STATE.tab = b.dataset.tab; render(); });
}

function cardActionHtml(p){
  const inStack = STATE.stack.has(p.id);
  const idArg = esc(JSON.stringify(p.id));
  const nameArg = esc(JSON.stringify(p.name));
  const stackBtn = p.supersededNote
    ? ''
    : `<button class="stack-btn ${inStack ? 'on' : ''}" onclick='toggleStack(${idArg}, event)'>${inStack ? '✓ 已选' : '+ 栈'}</button>`;
  if (STATE.client === 'qx') {
    if (p.qxImportUrl) return `<a class="get-btn" href="${esc(qxImportHref(p))}" onclick='markPending(${nameArg}, "QX")'>导入</a>${stackBtn}`;
    if (p.qxTaskOnly && CATALOG.qxGalleryImportUrl) return `<a class="get-btn" href="${esc(qxGalleryHref())}" onclick='markPending("QX 任务库", "QX")'>任务库</a>${stackBtn}`;
    return `<a class="get-btn" href="${esc(loonImportHref(p))}" onclick='markPending(${nameArg}, "Loon")'>Loon</a>${stackBtn}`;
  }
  return `<a class="get-btn" href="${esc(loonImportHref(p))}" onclick='markPending(${nameArg}, "Loon")'>获取</a>${stackBtn}`;
}

function cardHtml(p){
  const idArg = esc(JSON.stringify(p.id));
  return `
    <article class="row-card ${p.supersededNote ? 'dim' : ''}">
      ${iconHtml(p)}
      <div class="row-body" onclick='openDetail(${idArg})'>
        <div class="row-top"><div class="app-name">${esc(p.name)}</div></div>
        <div class="app-desc">${esc(p.desc)}</div>
        <div class="app-meta">${metaLineHtml(p)}</div>
      </div>
      <div class="row-act">${cardActionHtml(p)}</div>
    </article>`;
}

function render(){
  renderTabs(CATALOG.counts);
  const q = STATE.q.trim().toLowerCase();
  const matched = CATALOG.plugins.filter(p => {
    if (STATE.tab === 'stack' && !STATE.stack.has(p.id)) return false;
    if (STATE.tab === 'zerojs' && !p.zeroJs) return false;
    if (STATE.tab === 'nomitm' && !p.noMitm) return false;
    if (['checkin','adblock','tools'].includes(STATE.tab) && p.category !== STATE.tab) return false;
    if (!q) return true;
    return [p.name, p.desc, p.id, p.tag, p.subGroupLabel || '', p.permSummary || '', ...(p.runtimeTags || []), ...(p.mitmHosts || [])].join(' ').toLowerCase().includes(q);
  });
  const activeList = matched.filter(p => !p.supersededNote).sort((a, b) =>
    (CAT_RANK[a.category] ?? 9) - (CAT_RANK[b.category] ?? 9)
    || (a.subGroupRank ?? 99) - (b.subGroupRank ?? 99)
    || (a.weight ?? 2) - (b.weight ?? 2)
    || cmpName(a.name, b.name)
    || a.id.localeCompare(b.id)
  );
  const archivedList = matched.filter(p => Boolean(p.supersededNote)).sort((a, b) =>
    String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''))
    || cmpName(a.name, b.name)
    || a.id.localeCompare(b.id)
  );

  STATE.lastActiveIds = activeList.map(p => p.id);
  document.getElementById('countLabel').textContent = `显示 ${activeList.length} 项现役插件 · ${STATE.client === 'qx' ? 'Quantumult X' : 'Loon'} 模式`;
  const sr = document.getElementById('sectionRight');
  if (sr) {
    const canBatch = STATE.tab !== 'all' && STATE.tab !== 'stack' && activeList.length > 0 && activeList.some(p => !STATE.stack.has(p.id));
    if (canBatch) {
      const addCnt = activeList.filter(p => !STATE.stack.has(p.id)).length;
      sr.innerHTML = `<button class="batch-btn" onclick="addFilteredToStack()">+ 将当前筛选 (${addCnt}) 加入方案</button>`;
    } else if (q && activeList.length > 0 && activeList.some(p => !STATE.stack.has(p.id))) {
      const addCnt = activeList.filter(p => !STATE.stack.has(p.id)).length;
      sr.innerHTML = `<button class="batch-btn" onclick="addFilteredToStack()">+ 将搜索结果 (${addCnt}) 加入方案</button>`;
    } else {
      sr.textContent = '点卡片看源码与权限 · 右下加方案';
    }
  }
  const grid = document.getElementById('grid');
  if (!activeList.length) {
    grid.innerHTML = `<div class="empty">${STATE.tab === 'stack' ? '设备栈为空，点击任意插件右下角「+ 栈」加入' : '没有找到匹配的现役插件'}</div>`;
  } else if (!q && STATE.tab !== 'stack') {
    const groups = new Map();
    for (const p of activeList) {
      const key = p.subGroupLabel || p.categoryLabel || '其他';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(p);
    }
    const showHdr = groups.size > 1;
    let html = '';
    for (const [gLbl, arr] of groups.entries()) {
      if (showHdr) html += `<div class="group-hdr"><span class="group-title">${esc(gLbl)}</span><span class="group-cnt">${arr.length} 项</span></div>`;
      html += arr.map(cardHtml).join('');
    }
    grid.innerHTML = html;
  } else {
    grid.innerHTML = activeList.map(cardHtml).join('');
  }

  const archWrap = document.getElementById('archivedWrap');
  if (archivedList.length) {
    archWrap.innerHTML = `<details class="archived-wrap"><summary><span>已归档 / 已被全能面板整合（${archivedList.length}）</span><span>展开 ›</span></summary><div class="grid">${archivedList.map(cardHtml).join('')}</div></details>`;
  } else {
    archWrap.innerHTML = '';
  }
}

async function copyRemoteSource(url, label){
  try {
    toast('正在拉取源码...');
    const r = await fetch(url);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    await copyText(await r.text(), label);
  } catch {
    await copyText(url, label + ' 链接（拉取失败，请浏览器打开复制）');
  }
}

function openSetup(){
  closeAllSheets(false);
  const isQx = STATE.client === 'qx';
  const btns = [
    `<a class="btn ${isQx ? '' : 'primary'}" href="${esc(loonConfHref())}" onclick='markPending("Loon 主配置", "Loon")'>Loon 主配置（仅新机）</a>`,
    `<button class="btn" onclick='copyText(${esc(JSON.stringify(CATALOG.qxConfUrl))}, "QX 基线")'>复制 QX 基线 Raw</button>`,
    CATALOG.qxGalleryImportUrl ? `<a class="btn ${isQx ? 'primary' : ''}" href="${esc(qxGalleryHref())}" onclick='markPending("QX 任务库", "QX")'>一键导入 QX 任务库</a>` : '',
    CATALOG.boxjsUrl ? `<button class="btn" onclick='copyText(${esc(JSON.stringify(CATALOG.boxjsUrl))}, "BoxJs 订阅")'>复制 BoxJs 订阅</button>` : '',
    CATALOG.widgetUrl ? `<button class="btn" onclick='copyRemoteSource(${esc(JSON.stringify(CATALOG.widgetUrl))}, "Scriptable 小组件源码")'>一键复制 Scriptable 小组件源码</button>` : '',
    CATALOG.widgetUrl ? `<a class="btn" href="${esc(CATALOG.widgetUrl)}" target="_blank" rel="noopener">查看小组件源码 (Raw)</a>` : '',
    `<button class="btn" onclick="resetPwaCache()">清除离线缓存并刷新</button>`,
  ].filter(Boolean).join('');
  document.getElementById('setupActions').innerHTML = btns;
  const commits = CATALOG.recentCommits || [];
  document.getElementById('commitRadar').innerHTML = commits.length
    ? commits.map(c => `<div class="radar-row"><div><div class="radar-host">${esc(c.subject)}</div><div class="radar-sub mono">${esc(c.date)} · ${esc(c.sha)}</div></div></div>`).join('')
    : '<div class="radar-sub">暂无构建期提交摘要</div>';
  const bd = document.getElementById('setupBackdrop');
  bd.classList.add('open'); bd.setAttribute('aria-hidden', 'false'); document.body.style.overflow = 'hidden';
  setHashRoute('#/setup');
}
function closeSetup(){
  closeAllSheets(true);
}

function addFilteredToStack(){
  const ids = (STATE.lastActiveIds || []).filter(id => ACTIVE_BY_ID.has(id) && !STATE.stack.has(id));
  if (!ids.length) { toast('当前结果已全部在方案中'); return; }
  for (const id of ids) STATE.stack.add(id);
  saveStack();
  render();
  toast(`已合并加入 ${ids.length} 项到方案草案`);
}

function pickedStack(){
  return [...STATE.stack].map(id => ACTIVE_BY_ID.get(id)).filter(Boolean);
}

function openStack(){
  closeAllSheets(false);
  const picked = pickedStack();
  const hotCnt = picked.filter(p => p.hasHotReq).length;
  const cronCnt = picked.filter(p => p.hasCron).length;
  const zeroCnt = picked.filter(p => p.zeroJs).length;
  const mitmSet = new Map();
  for (const p of picked) {
    for (const h of (p.mitmHosts || [])) {
      const raw = String(h || '').trim();
      if (!raw || raw.startsWith('-')) continue;
      const k = raw.toLowerCase();
      if (!mitmSet.has(k)) mitmSet.set(k, []);
      mitmSet.get(k).push(p.name);
    }
  }
  const overlaps = [...mitmSet.entries()].filter(([, arr]) => arr.length > 1).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const totalWeight = picked.reduce((s, p) => s + (p.weight || 2), 0);
  const pct = Math.min(100, Math.round((totalWeight / 36) * 100));
  const cls = hotCnt >= 5 || mitmSet.size >= 25 ? 'bad' : (hotCnt >= 3 || mitmSet.size >= 15 ? 'warn' : '');
  document.getElementById('stackBudget').innerHTML = `
    <div class="box-head"><span>相对结构复杂度（非实测 MB）</span><span class="mono">${picked.length} 项 · ${hotCnt} 常驻请求 · ${cronCnt} 定时</span></div>
    <div class="budget-bar"><div class="budget-fill ${cls}" style="width:${pct}%"></div></div>
    <div class="radar-sub">零 JS ${zeroCnt} 项 · 正向 MITM ${mitmSet.size} 域（仅统计方案草案，不含你真机外部插件；真实 NE 内存请看 QX MCP 或 Loon 实况）</div>`;
  document.getElementById('stackConflicts').innerHTML = `
    <div class="box-head"><span>同域名 MITM 重叠提示</span><span class="${overlaps.length ? 'badge-n' : 'badge-ok'}">${overlaps.length ? overlaps.length + ' 项同域' : '无同域'}</span></div>` +
    (overlaps.length ? overlaps.map(([h, arr]) => `<div class="radar-row"><div><div class="radar-host mono">${esc(h)}</div><div class="radar-sub">${esc(arr.join(' · '))}（可能命中不同路径，请核对）</div></div></div>`).join('') : '<div class="radar-sub">已排除负向域名；当前方案内未发现正向 MITM 同域重叠。</div>');
  document.getElementById('stackList').innerHTML = picked.length
    ? picked.map(p => `<div class="radar-row"><div><div class="radar-host">${esc(p.name)}</div><div class="radar-sub">${esc((p.runtimeTags || []).join(' · '))} · ${p.noMitm ? '免 MITM' : 'MITM ' + (p.posMitmCount ?? p.mitmHosts.length)}</div></div><button class="stack-btn on" onclick='toggleStack(${esc(JSON.stringify(p.id))}, event);openStack()'>移除</button></div>`).join('')
    : '<div class="radar-sub" style="text-align:center;padding:12px 0">方案草案为空，点击卡片右下角「+ 栈」或筛选后批量加入。</div>';
  const bd = document.getElementById('stackBackdrop');
  bd.classList.add('open'); bd.setAttribute('aria-hidden', 'false'); document.body.style.overflow = 'hidden';
  setNavActive('stack');
  setHashRoute('#/stack');
}
function closeStack(){
  closeAllSheets(true);
}
function copyStackUrls(){
  const picked = pickedStack();
  if (!picked.length) { toast('方案草案为空'); return; }
  const isQx = STATE.client === 'qx';
  if (isQx) {
    const compat = picked.filter(p => Boolean(p.qxUrl));
    const skipped = picked.length - compat.length;
    if (!compat.length) { toast('当前方案中没有兼容 QX 的片段'); return; }
    copyText(compat.map(p => p.qxUrl).join('\n'), skipped ? `${compat.length} 条 QX 链接（已跳过 ${skipped} 项 Loon 独占）` : `${compat.length} 条 QX 链接`);
    return;
  }
  copyText(picked.map(p => p.loonUrl).join('\n'), `${picked.length} 条 Loon 链接`);
}
function copyStackLoonSnippet(){
  const picked = pickedStack();
  if (!picked.length) { toast('方案草案为空'); return; }
  const lines = picked.map(p => {
    const tag = String(p.name || p.id).replace(/,/g, ' ');
    const pol = p.category === 'tools' && p.id.endsWith('loon-panel') ? 'DIRECT' : '🚀 节点选择';
    return `${p.loonUrl},policy=${pol},tag=${tag},pin=false,enabled=false`;
  });
  copyText(`[Plugin]\n${lines.join('\n')}`, `${lines.length} 条 Loon [Plugin]（默认停用，导入后逐项开启）`);
}
function clearStack(){
  STATE.stack.clear(); saveStack(); render(); openStack(); toast('已清空方案草案');
}

const SRC_CACHE = new Map();
async function openDetail(id){
  const p = CATALOG.plugins.find(x => x.id === id);
  if (!p) return;
  closeAllSheets(false);
  const isQx = STATE.client === 'qx';
  document.getElementById('sheetIcon').innerHTML = iconHtml(p);
  document.getElementById('sheetTitle').textContent = p.name;
  document.getElementById('sheetMeta').textContent = `${p.id}${isQx && p.qxUrl ? '.snippet' : '.lpx'}${p.date ? ' · ' + p.date : ''}`;
  document.getElementById('sheetDesc').textContent = (p.supersededNote ? `提示：${p.supersededNote}\n\n` : '') + (p.desc || '');

  const nameArg = esc(JSON.stringify(p.name));
  const loonUrlArg = esc(JSON.stringify(p.loonUrl));
  const qxUrlArg = esc(JSON.stringify(p.qxUrl || ''));
  const actions = [
    `<a class="btn ${isQx ? '' : 'primary'}" href="${esc(loonImportHref(p))}" onclick='markPending(${nameArg}, "Loon")'>一键导入 Loon</a>`,
    p.qxImportUrl
      ? `<a class="btn ${isQx ? 'primary' : ''}" href="${esc(qxImportHref(p))}" onclick='markPending(${nameArg}, "QX")'>一键导入 QX</a>`
      : (p.qxTaskOnly && CATALOG.qxGalleryImportUrl
          ? `<a class="btn ${isQx ? 'primary' : ''}" href="${esc(qxGalleryHref())}" onclick='markPending("QX 任务库", "QX")'>导入 QX 任务库</a>`
          : ''),
    `<button class="btn" onclick='copyText(${loonUrlArg}, "Loon 链接")'>复制 Loon 链接</button>`,
    p.qxUrl ? `<button class="btn" onclick='copyText(${qxUrlArg}, "QX 链接")'>复制 QX 链接</button>` : '',
    `<a class="btn" href="${esc(p.loonSchemeUrl)}" onclick='markPending(${nameArg}, "Loon")'>loon:// 直拉</a>`,
    p.qxSchemeUrl ? `<a class="btn" href="${esc(p.qxSchemeUrl)}" onclick='markPending(${nameArg}, "QX")'>quantumult-x:// 直拉</a>` : '',
  ].filter(Boolean).join('');
  document.getElementById('sheetActions').innerHTML = actions;

  const permsEl = document.getElementById('sheetPerms');
  if (permsEl && p.permissions && p.permissions.length) {
    permsEl.hidden = false;
    const stLbl = { on: '开启', optional: '按需', off: '关闭' };
    permsEl.innerHTML = `
      <div class="box-head"><span>Loon 3.5.4 推荐最小权限</span><span class="mono">${esc((p.runtimeTags || []).join(' · '))}</span></div>
      <div class="radar-sub" style="margin-top:0">${esc(p.permSummary || '')}（导入后请在插件详情页手动收紧权限）</div>
      <div class="perm-grid">${p.permissions.map(x => `<div class="perm-chip"><span>${esc(x.label)}</span><span class="perm-st ${esc(x.state)}">${esc(stLbl[x.state] || x.state)}</span></div>`).join('')}</div>`;
  } else if (permsEl) {
    permsEl.hidden = true;
  }

  const mitmEl = document.getElementById('sheetMitm');
  if (p.mitmHosts && p.mitmHosts.length) {
    mitmEl.hidden = false;
    mitmEl.innerHTML = `<div class="box-head"><span>MITM HOSTNAME (${p.mitmHosts.length})</span></div><div class="mono" style="word-break:break-all">${esc(p.mitmHosts.join(', '))}</div>`;
  } else {
    mitmEl.hidden = true;
  }

  const srcUrl = (isQx && p.qxUrl) ? p.qxUrl : p.loonUrl;
  const codeEl = document.getElementById('sheetCode');
  const bd = document.getElementById('backdrop');
  bd.classList.add('open');
  bd.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  setHashRoute('#/p/' + encodeURIComponent(id));

  if (SRC_CACHE.has(srcUrl)) {
    codeEl.textContent = SRC_CACHE.get(srcUrl);
  } else {
    codeEl.textContent = '拉取源码中...';
    try {
      const r = await fetch(srcUrl);
      const txt = await r.text();
      SRC_CACHE.set(srcUrl, txt);
      codeEl.textContent = txt;
    } catch (e) { codeEl.textContent = '拉取失败: ' + e; }
  }
}
function closeDetail(){
  closeAllSheets(true);
}

function openStudio(tab = 'jq'){
  closeAllSheets(false);
  const bd = document.getElementById('studioBackdrop');
  bd.classList.add('open');
  bd.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  switchStudioTab(tab);
}
function closeStudio(){
  closeAllSheets(true);
}
function switchStudioTab(tab){
  ['jq','checkin','audit','radar'].forEach(k => {
    const el = document.getElementById('stab-' + k);
    if (el) el.hidden = (k !== tab);
    document.querySelectorAll('[data-stab]').forEach(b => b.classList.toggle('active', b.dataset.stab === tab));
  });
  setNavActive(tab === 'audit' ? 'audit' : 'studio');
  setHashRoute(tab === 'audit' ? '#/audit' : '#/studio/' + tab);
  if (tab === 'radar') renderMitmRadar();
  if (tab === 'audit' && !LAST_AUDIT_STATE.items.length) restoreAuditMeta();
}
function copyStudioOut(elId, label){
  const txt = document.getElementById(elId).textContent || '';
  if (!txt || txt.startsWith('填写')) { toast('请先生成代码'); return; }
  copyText(txt, label);
}
function escRx(s){ return s.replace(/[.^$*+?()[\]{}\\|/]/g, '\\$&'); }
function delPathInObj(obj, p){
  const segs = p.split('.').filter(Boolean);
  let cur = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    if (!cur || typeof cur !== 'object') return;
    cur = cur[segs[i]];
  }
  if (cur && typeof cur === 'object') delete cur[segs[segs.length - 1]];
}
function runJqForge(){
  const name = (document.getElementById('jqName').value || '自定义净化').trim();
  const rawUrl = (document.getElementById('jqUrl').value || '').trim();
  const keys = (document.getElementById('jqKeys').value || '').split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
  let u;
  try { u = new URL(rawUrl); } catch { toast('请输入合法的 http(s):// URL'); return; }
  if (!keys.length) { toast('请至少填写一个要删除的 JSON 字段路径'); return; }
  const rx = '^https?:\\/\\/' + escRx(u.hostname) + escRx(u.pathname);
  const jqDel = keys.map(k => '.' + k.replace(/^\.+/, '')).join(', ');
  const jqExpr = `if type == "object" then del(${jqDel}) else . end`;
  const today = new Date().toISOString().slice(0, 10);
  const icon = 'https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/assets/brand-icon-512.png';
  const loonDelArg = keys.length === 1 ? JSON.stringify(keys[0]) : JSON.stringify(keys);
  const loonCode = [
    `#!name = ${name}`,
    `#!desc = 零 JS 纯重写（Rewrite v2）：移除 ${keys.join(', ')} 广告/推广字段。`,
    `#!author = LinVireo`,
    `#!homepage = https://github.com/LinVireo/ios-pc`,
    `#!icon = ${icon}`,
    `#!system = iOS,iPadOS,macOS`,
    `#!loon_version = 3.5.1(983)`,
    `#!tag = 去广告`,
    `#!date = ${today}`,
    ``,
    `[Rewrite]`,
    `response if \${url} ~= /${rx}/i && \${response.status} == 200 then response.json.delete(${loonDelArg})`,
    ``,
    `[Mitm]`,
    `hostname = ${u.hostname}`,
  ].join('\n');
  const qxCode = [
    `#!name = ${name}`,
    `#!desc = 零 JS 纯重写（QX 原生 jsonjq）：移除 ${keys.join(', ')}`,
    `#!author = LinVireo`,
    ``,
    `${rx} url jsonjq-response-body '${jqExpr}'`,
    ``,
    `hostname = ${u.hostname}`,
  ].join('\n');
  document.getElementById('jqOutLoon').textContent = loonCode;
  document.getElementById('jqOutQx').textContent = qxCode;

  const sample = (document.getElementById('jqSample').value || '').trim();
  const prevBox = document.getElementById('jqPreviewBox');
  if (sample) {
    try {
      const parsed = JSON.parse(sample);
      keys.forEach(k => delPathInObj(parsed, k));
      document.getElementById('jqPreview').textContent = JSON.stringify(parsed, null, 2);
      prevBox.hidden = false;
    } catch (e) {
      document.getElementById('jqPreview').textContent = '样例 JSON 解析失败: ' + e.message;
      prevBox.hidden = false;
    }
  } else {
    prevBox.hidden = true;
  }
  toast('已生成零 JS 双端插件代码');
}
function runCheckinAnalyze(){
  const raw = (document.getElementById('ckRaw').value || '').trim();
  const urlM = raw.match(/https?:\/\/[^\s'"\\]+/i);
  if (!urlM) { toast('未识别到 http(s):// 接口地址'); return; }
  let u;
  try { u = new URL(urlM[0]); } catch { toast('URL 格式异常'); return; }
  const lower = raw.toLowerCase();
  const method = (/\b-x\s+get\b|^get\s+/i.test(raw) && !/\s-d\s|--data/i.test(raw)) ? 'GET' : document.getElementById('ckMethod').value;
  document.getElementById('ckMethod').value = method;
  const signs = ['x-sign','x-t','x-mini-wua','anti-content','x-gorgon','x-argus','x-signature','signature','x-nonce']
    .filter(k => lower.includes(k));
  const grade = signs.length === 0
    ? '<span class="badge-ok">HIGH · 可直接抓包重放</span> 未检测到常见动态验签头'
    : (signs.some(s => ['x-gorgon','x-argus','anti-content','x-mini-wua'].includes(s))
        ? `<span class="badge-n">LOW · 含强端侧签名 (${esc(signs.join(', '))})</span> 过期需重抓刷新`
        : `<span class="badge-n">MEDIUM · 含轻量签名 (${esc(signs.join(', '))})</span> 建议实测 24h 观察`);
  document.getElementById('ckGrade').innerHTML = grade;
  document.getElementById('ckGradeBox').hidden = false;

  const autoSlug = (document.getElementById('ckSlug').value.trim() || u.hostname.split('.').slice(-2, -1)[0] || 'custom').toLowerCase().replace(/[^a-z0-9-]/g, '-');
  document.getElementById('ckSlug').value = autoSlug;
  const title = document.getElementById('ckTitle').value.trim() || autoSlug;
  const cron = document.getElementById('ckCron').value.trim() || '30 8 * * *';
  document.getElementById('ckOut').textContent = [
    `slug   : ${autoSlug}`,
    `title  : ${title}`,
    `url    : ${u.origin}${u.pathname}`,
    `method : ${method}`,
    `cron   : ${cron}`,
    `mitm   : ${u.hostname}`,
    `# 已自动忽略所有 Cookie / Authorization`,
  ].join('\n');
  toast('解析完成（未上传任何凭据）');
}
function renderMitmRadar(){
  const hostMap = new Map();
  for (const p of CATALOG.plugins) {
    for (const h of (p.mitmHosts || [])) {
      if (h.startsWith('-')) continue;
      const k = h.toLowerCase();
      if (!hostMap.has(k)) hostMap.set(k, []);
      hostMap.get(k).push(p.name);
    }
  }
  const overlaps = [...hostMap.entries()].filter(([, arr]) => arr.length > 1).sort((a, b) => b[1].length - a[1].length);
  const box = document.getElementById('radarList');
  let html = `<div class="radar-row"><div><div class="radar-host">全仓覆盖唯一 MitM 域名</div><div class="radar-sub">单插件独立域名默认隔离</div></div><span class="badge-ok mono">${hostMap.size} 域</span></div>`;
  if (!overlaps.length) {
    html += `<div class="radar-row"><div class="radar-host">无多插件 MitM 域名重叠</div><span class="badge-ok">CLEAN</span></div>`;
  } else {
    html += overlaps.map(([h, arr]) =>
      `<div class="radar-row"><div><div class="radar-host mono">${esc(h)}</div><div class="radar-sub">${esc(arr.join(' · '))}</div></div><span class="badge-n">${arr.length} 插件共用</span></div>`
    ).join('');
  }
  box.innerHTML = html;
}

let LAST_AUDIT_OWN_IDS = [];
let LAST_AUDIT_STATE = { raw: '', items: [], disableIdx: new Set() };
function loadConfFile(input){
  const file = input && input.files && input.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    document.getElementById('confRaw').value = String(reader.result || '');
    runConfAudit();
  };
  reader.readAsText(file, 'utf-8');
}

function saveAuditMeta(){
  try {
    const { items, disableIdx } = LAST_AUDIT_STATE;
    if (!items.length) return;
    localStorage.setItem('iospc_audit_meta', JSON.stringify({
      ts: Date.now(),
      items,
      disableIdx: [...disableIdx],
    }));
  } catch {}
}
function restoreAuditMeta(){
  try {
    const raw = localStorage.getItem('iospc_audit_meta');
    if (!raw) return;
    const saved = JSON.parse(raw);
    if (!saved || !Array.isArray(saved.items) || !saved.items.length) return;
    let rawConf = '';
    try { rawConf = sessionStorage.getItem('iospc_audit_raw') || ''; } catch {}
    LAST_AUDIT_STATE = { raw: rawConf, items: saved.items, disableIdx: new Set(saved.disableIdx || []) };
    renderAuditResult();
  } catch {}
}

function toggleAuditDisable(lineIdx){
  if (LAST_AUDIT_STATE.disableIdx.has(lineIdx)) LAST_AUDIT_STATE.disableIdx.delete(lineIdx);
  else LAST_AUDIT_STATE.disableIdx.add(lineIdx);
  saveAuditMeta();
  renderAuditResult();
}

function runConfAudit(){
  const raw = (document.getElementById('confRaw').value || '').trim();
  if (!raw) { toast('请先选择 .conf 文件或粘贴配置内容'); return; }
  const lines = raw.split(/\r?\n/);
  let sec = '';
  const items = [];
  for (let i = 0; i < lines.length; i++) {
    const s = lines[i].trim();
    if (!s || s.startsWith('#') || s.startsWith(';')) continue;
    if (s.startsWith('[') && s.endsWith(']')) { sec = s.slice(1, -1).trim().toLowerCase(); continue; }
    if (sec === 'plugin' || sec === 'rewrite_remote' || (!sec && /^https?:\/\//i.test(s))) {
      const url = s.split(',')[0].trim();
      if (!/^https?:\/\//i.test(url)) continue;
      const enabled = sec === 'rewrite_remote'
        ? !/\benabled\s*=\s*false\b/i.test(s)
        : /\benabled\s*=\s*true\b/i.test(s);
      const tagM = s.match(/\btag\s*=\s*([^,]+)/i);
      const tag = tagM ? tagM[1].trim() : (url.split('/').pop() || url);
      const ownM = url.match(/LinVireo\/ios-pc\/(?:refs\/heads\/)?main\/(?:loon\/plugins|qx\/rewrites)\/([^\s,]+?)\.(?:lpx|snippet)/i);
      const suggestOff = enabled && (
        /ippure-check|edge-preflight|Node_detection_tool|NodeLinkCheck/i.test(url + ' ' + tag)
        || /Script-Hub|BoxJs/i.test(url + ' ' + tag)
      );
      items.push({ lineIdx: i, sec: sec || 'plugin', url, tag, enabled, ownId: ownM ? ownM[1] : '', suggestOff });
    }
  }
  const disableIdx = new Set(items.filter(x => x.suggestOff).map(x => x.lineIdx));
  LAST_AUDIT_STATE = { raw, items, disableIdx };
  try { sessionStorage.setItem('iospc_audit_raw', raw); } catch {}
  saveAuditMeta();
  renderAuditResult();
  const enCnt = items.filter(x => x.enabled).length;
  toast(`离线体检完成：检出 ${enCnt} 项已启用（已预勾 ${disableIdx.size} 项建议关闭）`);
}

function renderAuditResult(){
  const { items, disableIdx } = LAST_AUDIT_STATE;
  const enabledItems = items.filter(x => x.enabled);
  const keptEnabled = enabledItems.filter(x => !disableIdx.has(x.lineIdx));
  const ownEnabled = keptEnabled.filter(x => x.ownId && ACTIVE_BY_ID.has(x.ownId));
  const extEnabled = keptEnabled.filter(x => !x.ownId);
  LAST_AUDIT_OWN_IDS = [...new Set(ownEnabled.map(x => x.ownId))];
  const syncBtn = document.getElementById('confSyncBtn');
  if (syncBtn) syncBtn.disabled = LAST_AUDIT_OWN_IDS.length === 0;

  const hints = [];
  const hasEnabled = rx => enabledItems.some(x => rx.test(x.url) || rx.test(x.tag));
  if (hasEnabled(/ippure-check|edge-preflight|Node_detection_tool|NodeLinkCheck/i)) {
    hints.push({ lv: 'warn', title: '可合并的旧检测工具（已自动预勾停用）', desc: 'ippure-check / edge-preflight / Node_detection_tool / NodeLinkCheck 已可由 1 个 loon-panel.lpx 替代。' });
  }
  const heavyTools = ['BoxJs', 'Script-Hub', 'Sub-Store'].filter(k => hasEnabled(new RegExp(k, 'i')));
  if (heavyTools.length >= 2) {
    hints.push({ lv: 'warn', title: `重型工具箱同开 (${heavyTools.join(' + ')})`, desc: '已预勾建议平时关闭的 BoxJs / Script-Hub，需要改参数时再临时打开。' });
  }
  if (hasEnabled(/YouTube_remove_ads/i) && hasEnabled(/DualSubs\.YouTube/i)) {
    hints.push({ lv: 'bad', title: 'YouTube 去广告与 DualSubs.YouTube 冲突', desc: '两者同抢 /youtubei/v1/player 响应体，请在下方勾选关闭其一。' });
  }
  if (hasEnabled(/Loon\.plugin/i) && hasEnabled(/Loon-parser\.plugin/i)) {
    hints.push({ lv: 'warn', title: 'Sub-Store 完整版与轻量解析器重复开启', desc: '请在下方勾选关闭其一。' });
  }
  if (keptEnabled.length >= 55) {
    hints.push({ lv: 'warn', title: `瘦身后仍启用 ${keptEnabled.length} 项（偏多）`, desc: '建议在下方顺手把低频外部 App 插件点成「拟停用」，压低 NE 内存防断连。' });
  }

  const ownObjs = LAST_AUDIT_OWN_IDS.map(id => ACTIVE_BY_ID.get(id)).filter(Boolean);
  const hotCnt = ownObjs.filter(p => p.hasHotReq).length;
  const mitmMap = new Map();
  for (const p of ownObjs) {
    for (const h of (p.mitmHosts || [])) {
      const r = String(h || '').trim();
      if (!r || r.startsWith('-')) continue;
      const k = r.toLowerCase();
      if (!mitmMap.has(k)) mitmMap.set(k, []);
      mitmMap.get(k).push(p.name);
    }
  }
  const overlaps = [...mitmMap.entries()].filter(([, a]) => a.length > 1);

  let html = `
    <div class="box">
      <div class="box-head"><span>离线体检摘要</span><span class="mono">${enabledItems.length} 启用 → 拟留 ${keptEnabled.length}</span></div>
      <div class="radar-sub" style="margin-top:0">本仓保留 ${ownObjs.length} 项（${hotCnt} 常驻请求）· 外部保留 ${extEnabled.length} 项 · 已选停用 <b>${disableIdx.size}</b> 项</div>
    </div>
    <div class="btn-grid">
      <button class="btn primary" onclick="copyAuditActionList()">复制待关清单 (${disableIdx.size})</button>
      <button class="btn" onclick="downloadSlimConf()">下载瘦身版 .conf</button>
    </div>`;

  if (hints.length) {
    html += `<div class="box"><div class="box-head"><span>诊断建议 (${hints.length})</span></div>` +
      hints.map(h => `<div class="radar-row"><div><div class="radar-host">${esc(h.title)}</div><div class="radar-sub">${esc(h.desc)}</div></div><span class="badge-n">${h.lv === 'bad' ? '冲突' : '建议'}</span></div>`).join('') +
      `</div>`;
  }
  if (overlaps.length) {
    html += `<div class="box"><div class="box-head"><span>本仓保留项 MITM 同域 (${overlaps.length})</span></div>` +
      overlaps.map(([h, arr]) => `<div class="radar-row"><div><div class="radar-host mono">${esc(h)}</div><div class="radar-sub">${esc(arr.join(' · '))}</div></div></div>`).join('') +
      `</div>`;
  }

  // 可交互逐项勾选列表（推荐停用的排最前，其次外部，最后本仓）
  const sortedEn = [...enabledItems].sort((a, b) =>
    (b.suggestOff ? 1 : 0) - (a.suggestOff ? 1 : 0)
    || (a.ownId ? 1 : 0) - (b.ownId ? 1 : 0)
    || a.tag.localeCompare(b.tag)
  );
  html += `<div class="box" style="margin-bottom:0"><div class="box-head"><span>已启用插件逐项瘦身 (${sortedEn.length})</span><span>点右侧标记停用</span></div>` +
    sortedEn.map(x => {
      const off = disableIdx.has(x.lineIdx);
      const src = x.ownId ? '本仓' : (x.url.split('/')[2] || '外部');
      return `<div class="audit-item ${off ? 'off' : ''}"><div style="min-width:0;flex:1"><div class="radar-host">${esc(x.tag)}</div><div class="radar-sub mono">${esc(src)}${x.suggestOff ? ' · 建议停用' : ''}</div></div><button class="audit-chk ${off ? 'on' : ''}" onclick="toggleAuditDisable(${x.lineIdx})">${off ? '拟停用' : '保留'}</button></div>`;
    }).join('') +
    `</div>`;

  document.getElementById('confAuditOut').innerHTML = html;
}

function copyAuditActionList(){
  const { items, disableIdx } = LAST_AUDIT_STATE;
  const targets = items.filter(x => disableIdx.has(x.lineIdx));
  if (!targets.length) { toast('请先在下方列表点选要停用的插件'); return; }
  const txt = `建议在手机 Loon 插件页关闭以下 ${targets.length} 项（不重导 .conf、零影响 Tailscale/CA）：\n` +
    targets.map((x, i) => `${i + 1}. ${x.tag}`).join('\n');
  copyText(txt, `${targets.length} 项待关闭插件清单`);
}

async function downloadSlimConf(){
  const { raw, items, disableIdx } = LAST_AUDIT_STATE;
  if (!raw) { toast('本次已从缓存恢复体检清单；导出瘦身文件请重新选择一次本地 .conf'); return; }
  if (!disableIdx.size) { toast('尚未勾选任何要停用的插件'); return; }
  const lines = raw.split(/\r?\n/);
  const byIdx = new Map(items.map(x => [x.lineIdx, x]));
  for (const idx of disableIdx) {
    const it = byIdx.get(idx);
    if (!it || lines[idx] === undefined) continue;
    if (/\benabled\s*=\s*true\b/i.test(lines[idx])) {
      lines[idx] = lines[idx].replace(/\benabled\s*=\s*true\b/i, 'enabled=false');
    } else if (it.sec === 'rewrite_remote' && !/\benabled\s*=/i.test(lines[idx])) {
      lines[idx] = lines[idx] + ', enabled=false';
    }
  }
  const outText = lines.join('\n') + '\n';
  try {
    if (typeof File === 'function' && navigator.share && navigator.canShare) {
      const file = new File([outText], 'loon-slim.conf', { type: 'text/plain' });
      if (navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'loon-slim.conf', text: `已停用 ${disableIdx.size} 项插件` });
        toast(`已通过系统分享导出 loon-slim.conf（停用 ${disableIdx.size} 项）`);
        return;
      }
    }
  } catch (err) {
    if (err && err.name === 'AbortError') return;
  }
  try {
    const blob = new Blob([outText], { type: 'text/plain;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'loon-slim.conf';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 400);
    toast(`已本地生成 loon-slim.conf（已停用 ${disableIdx.size} 项；注意重导会重置 Tailscale）`);
  } catch {
    await copyText(outText, '瘦身版 .conf 全文');
  }
}

function syncAuditedToStack(){
  if (!LAST_AUDIT_OWN_IDS.length) { toast('没有可同步的本仓已启用插件'); return; }
  STATE.stack = new Set(LAST_AUDIT_OWN_IDS);
  saveStack();
  render();
  toast(`已将 ${LAST_AUDIT_OWN_IDS.length} 项本仓已启用插件同步到方案草案`);
}

// Init: follow system appearance unless user explicitly toggles
const savedTheme = localStorage.getItem('iospc_theme');
applyTheme(savedTheme || getSystemTheme());
if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', e => {
    if (!localStorage.getItem('iospc_theme')) applyTheme(e.matches ? 'dark' : 'light');
  });
}
document.getElementById('themeBtn').onclick = () => {
  const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
  localStorage.setItem('iospc_theme', next);
  applyTheme(next);
};
document.querySelectorAll('.cs-btn').forEach(b => b.onclick = () => applyClient(b.dataset.client));

const qEl = document.getElementById('q');
const qClr = document.getElementById('qClr');
qEl.addEventListener('input', e => {
  STATE.q = e.target.value;
  qClr.classList.toggle('show', Boolean(STATE.q));
  render();
});
qClr.onclick = () => { qEl.value = ''; STATE.q = ''; qClr.classList.remove('show'); render(); qEl.focus(); };

document.getElementById('sheetClose').onclick = closeDetail;
document.getElementById('backdrop').addEventListener('click', e => { if (e.target.id === 'backdrop') closeDetail(); });
document.getElementById('studioClose').onclick = closeStudio;
document.getElementById('studioBackdrop').addEventListener('click', e => { if (e.target.id === 'studioBackdrop') closeStudio(); });
document.getElementById('setupClose').onclick = closeSetup;
document.getElementById('setupBackdrop').addEventListener('click', e => { if (e.target.id === 'setupBackdrop') closeSetup(); });
document.getElementById('stackClose').onclick = closeStack;
document.getElementById('stackBackdrop').addEventListener('click', e => { if (e.target.id === 'stackBackdrop') closeStack(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeDetail(); closeStudio(); closeSetup(); closeStack(); }
  if (e.key === '/' && document.activeElement !== qEl && !document.querySelector('.backdrop.open')) { e.preventDefault(); qEl.focus(); }
});

let SW_WAITING = null;
function showSwUpdateBanner(worker){
  SW_WAITING = worker || SW_WAITING;
  document.getElementById('swUpdateBanner')?.classList.add('show');
}
function applySwUpdate(){
  if (SW_WAITING) {
    SW_WAITING.postMessage({ type: 'SKIP_WAITING' });
  } else {
    location.reload();
  }
}
function dismissSwBanner(){
  document.getElementById('swUpdateBanner')?.classList.remove('show');
}
async function resetPwaCache(){
  try {
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r => r.unregister()));
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map(k => caches.delete(k)));
    }
  } catch {}
  toast('离线缓存已清空，正在刷新...');
  setTimeout(() => location.reload(), 300);
}

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').then(reg => {
      if (reg.waiting) showSwUpdateBanner(reg.waiting);
      reg.addEventListener('updatefound', () => {
        const nw = reg.installing;
        if (!nw) return;
        nw.addEventListener('statechange', () => {
          if (nw.state === 'installed' && navigator.serviceWorker.controller) showSwUpdateBanner(nw);
        });
      });
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          reg.update().catch(() => {});
          checkPendingReturn();
        }
      });
    }).catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => location.reload());
  });
} else {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkPendingReturn();
  });
}
window.addEventListener('pageshow', checkPendingReturn);
window.addEventListener('hashchange', applyHashRoute);
window.addEventListener('popstate', applyHashRoute);

renderMetrics();
updateStackBadge();
applyClient(STATE.client);
applyHashRoute();
checkPendingReturn();
</script>
</body>
</html>
"""

SW_TEMPLATE = r"""/* iOS-PC Static PWA Service Worker (network-first shell, explicit update activation) */
const CACHE = 'iospc-__BUILD_VER__';
const CORE = __CORE_JSON__;

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE).then(c => Promise.allSettled(CORE.map(u => c.add(u)))).catch(() => {})
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('iospc-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (url.pathname.endsWith('.json') || url.pathname.endsWith('.webmanifest')) {
    event.respondWith(
      Promise.race([
        fetch(req).then(res => {
          if (res && res.ok) {
            const cp = res.clone();
            caches.open(CACHE).then(c => c.put(req, cp)).catch(() => {});
          }
          return res;
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000)),
      ]).catch(() => caches.match(req).then(r => r || new Response('{"error":"offline"}', {
        status: 504,
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
      })))
    );
    return;
  }

  const isNav = req.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  if (isNav) {
    event.respondWith(
      Promise.race([
        fetch(req).then(res => {
          if (res && res.ok) {
            const cp = res.clone();
            caches.open(CACHE).then(c => c.put(req, cp)).catch(() => {});
          }
          return res;
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000)),
      ]).catch(() => caches.match(req)
        .then(r => r || (req.mode === 'navigate' ? caches.match('./index.html') : null))
        .then(r => r || new Response('Offline', {
          status: 504,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        })))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(cached => cached || fetch(req).then(res => {
      if (res && res.ok) {
        const cp = res.clone();
        caches.open(CACHE).then(c => c.put(req, cp)).catch(() => {});
      }
      return res;
    }))
  );
});
"""


def render_site(out_dir: Path, root: Path = ROOT) -> dict[str, object]:
    catalog = build_public_catalog(root)
    out_dir.mkdir(parents=True, exist_ok=True)
    safe_json = json.dumps(catalog, ensure_ascii=False).replace("</", "<\\/")
    html = PAGES_HTML.replace("__CATALOG_JSON__", safe_json)
    (out_dir / "index.html").write_text(html, encoding="utf-8", newline="\n")
    (out_dir / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")

    assets = root / "loon" / "assets"
    icon_copies = [
        ("brand-icon.svg", "favicon.svg"),
        ("favicon-64.png", "favicon.png"),
        ("apple-touch-icon.png", "apple-touch-icon.png"),
        ("brand-icon-512.png", "icon-512.png"),
    ]
    copied_icons: list[str] = []
    for src_name, dst_name in icon_copies:
        src = assets / src_name
        if not src.is_file():
            raise FileNotFoundError(f"Pages 构建缺少必需图标资源: {src}")
        shutil.copyfile(src, out_dir / dst_name)
        copied_icons.append(f"./{dst_name}")

    manifest = {
        "name": "iOS",
        "short_name": "iOS",
        "start_url": "./",
        "display": "standalone",
        "background_color": "#F5F5F7",
        "theme_color": "#F5F5F7",
        "icons": [
            {"src": "./apple-touch-icon.png", "sizes": "180x180", "type": "image/png"},
            {"src": "./icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
        ],
    }
    (out_dir / "manifest.webmanifest").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    core_assets = ["./", "./index.html", "./catalog.json", "./manifest.webmanifest", *copied_icons]
    sw_code = (
        SW_TEMPLATE
        .replace("__BUILD_VER__", str(catalog.get("buildVersion", "dev")))
        .replace("__CORE_JSON__", json.dumps(core_assets, ensure_ascii=False))
    )
    if "__CORE_JSON__" in sw_code or "__BUILD_VER__" in sw_code:
        raise RuntimeError("Pages 构建失败: sw.js 模板占位符未完成替换")
    sw_path = out_dir / "sw.js"
    sw_path.write_text(sw_code, encoding="utf-8", newline="\n")
    if not sw_path.is_file():
        raise RuntimeError(f"Pages 构建失败: 未生成 {sw_path}")
    return catalog


def main() -> int:
    ap = argparse.ArgumentParser(description="Build static GitHub Pages plugin store for LinVireo/ios-pc")
    ap.add_argument("--out", type=Path, default=ROOT / "dist" / "site")
    args = ap.parse_args()
    cat = render_site(args.out, ROOT)
    print(f"PAGES BUILD PASS: {cat['counts']['total']} plugins -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
