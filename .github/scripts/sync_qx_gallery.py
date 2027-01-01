#!/usr/bin/env python3
"""从 qx/rewrites/**/*.snippet 自动同步生成 Quantumult X 官方 Task Gallery (qx/gallery.json)。

严格遵循官方格式 (https://raw.githubusercontent.com/crossutility/Quantumult-X/master/gallery.json)：
  {"name": "...", "description": "...", "task": [{"config": "...", "addons": "..."}]}
支持：
  - #!task_local = <cron> <script_url>, ...   （含抓包重写时自动挂 addons=<snippet_raw_url>）
  - 独立活跃 cron / event-interaction 行
  - #!  event-interaction <script_url>, ...   （工具类交互诊断片段）

用法：
  python3 .github/scripts/sync_qx_gallery.py
  python3 .github/scripts/sync_qx_gallery.py --check
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
QX_REWRITES = ROOT / "qx" / "rewrites"
LOON_PLUGINS = ROOT / "loon" / "plugins"
OUT_GALLERY = ROOT / "qx" / "gallery.json"
REPO_RAW_PREFIX = "https://raw.githubusercontent.com/LinVireo/ios-pc/main/"

CRON_LINE_RE = re.compile(r"^(?:[\d*/,\-]+\s+){4,5}[\d*/,\-]+\s+https?://\S+", re.I)
EVENT_LINE_RE = re.compile(r"^event-(?:interaction|network)\s+https?://\S+", re.I)
META_TASK_RE = re.compile(r"^#!\s*task_local\s*=\s*(.+)$", re.I)
META_EVENT_RE = re.compile(r"^#!\s*(event-(?:interaction|network)\s+https?://\S+.*)$", re.I)
URL_REWRITE_RE = re.compile(r"^\S+\s+url\s+\S+", re.I)


def read_lpx_icon(rel_sub: str, root: Path = ROOT) -> str:
    lpx = root / "loon" / "plugins" / f"{rel_sub}.lpx"
    if not lpx.is_file():
        return ""
    for line in lpx.read_text(encoding="utf-8", errors="ignore").splitlines():
        m = re.match(r"^#!icon\s*=\s*(https?://\S+)$", line.strip(), re.I)
        if m:
            return m.group(1)
    return ""


def normalize_task_config(raw_cfg: str, icon_url: str) -> str:
    cfg = raw_cfg.strip()
    if icon_url and "img-url=" not in cfg.lower():
        if re.search(r",\s*enabled\s*=", cfg, re.I):
            cfg = re.sub(r"(,\s*enabled\s*=)", f", img-url={icon_url}\\1", cfg, count=1, flags=re.I)
        else:
            cfg = f"{cfg}, img-url={icon_url}"
    return cfg


def load_public_excludes(root: Path = ROOT) -> list[str]:
    layout_path = root / "tools" / "repo" / "layout.json"
    if not layout_path.is_file():
        return []
    try:
        data = json.loads(layout_path.read_text(encoding="utf-8"))
        return [str(x) for x in ((data.get("public_export") or {}).get("exclude") or [])]
    except Exception:
        return []


def is_excluded(rel: str, excludes: list[str]) -> bool:
    return any((r.endswith("/") and rel.startswith(r)) or rel == r for r in excludes)


def build_gallery(root: Path = ROOT) -> dict[str, object]:
    tasks: list[dict[str, str]] = []
    seen_configs: set[str] = set()
    rewrites_dir = root / "qx" / "rewrites"
    excludes = load_public_excludes(root)

    for snp in sorted(rewrites_dir.rglob("*.snippet")):
        rel = snp.relative_to(root).as_posix()
        if is_excluded(rel, excludes):
            continue
        rel_sub = snp.relative_to(rewrites_dir).with_suffix("").as_posix()
        txt = snp.read_text(encoding="utf-8", errors="ignore")
        icon_url = read_lpx_icon(rel_sub, root)

        has_url_rewrite = False
        extracted: list[str] = []
        for raw in txt.splitlines():
            s = raw.strip()
            if not s:
                continue
            if URL_REWRITE_RE.match(s):
                has_url_rewrite = True
                continue
            mt = META_TASK_RE.match(s)
            if mt:
                extracted.append(mt.group(1).strip())
                continue
            me = META_EVENT_RE.match(s)
            if me:
                extracted.append(me.group(1).strip())
                continue
            if s.startswith("#") or s.startswith(";"):
                continue
            if CRON_LINE_RE.match(s) or EVENT_LINE_RE.match(s):
                extracted.append(s)

        for cfg in extracted:
            norm = normalize_task_config(cfg, icon_url)
            if norm in seen_configs:
                continue
            seen_configs.add(norm)
            item: dict[str, str] = {"config": norm}
            if has_url_rewrite:
                item["addons"] = f"{REPO_RAW_PREFIX}{rel}"
            tasks.append(item)

    # 追加全能网管台 loon-panel 的 QX 交互预检与网络时光机入口
    panel_icon = read_lpx_icon("tools/loon-panel", root)
    panel_addons = f"{REPO_RAW_PREFIX}qx/rewrites/tools/loon-panel.snippet"
    for extra in (
        f"event-interaction {REPO_RAW_PREFIX}scripts/tools/loon-panel.js, tag=全能网管台-三合一预检, img-url={panel_icon or 'checklist.checked.system'}, enabled=true",
        f"event-network {REPO_RAW_PREFIX}scripts/tools/loon-panel.js, tag=全能网管台-网络时光机, img-url={panel_icon or 'clock.arrow.circlepath.system'}, enabled=true",
    ):
        if extra not in seen_configs:
            seen_configs.add(extra)
            tasks.append({"config": extra, "addons": panel_addons})

    return {
        "name": "iOS-PC 随身任务库",
        "description": "LinVireo/ios-pc Quantumult X 定时签到与节点交互诊断 Gallery（自动同步自 qx/rewrites/*.snippet）",
        "task": tasks,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="Sync qx/gallery.json from qx/rewrites/**/*.snippet")
    ap.add_argument("--check", action="store_true", help="仅检查是否与当前 qx/gallery.json 一致")
    args = ap.parse_args()

    gallery = build_gallery(ROOT)
    # 强检：全部 Gallery 任务（含 loon-panel 合成任务）必须携带非空 img-url
    missing_icons = [t["config"] for t in gallery["task"] if not re.search(r"img-url\s*=\s*\S+", str(t.get("config", "")), re.I)]
    if missing_icons:
        print(f"FAIL: qx/gallery.json 存在 {len(missing_icons)} 条缺少 img-url 的任务: {missing_icons[0][:80]}", file=sys.stderr)
        return 1

    rendered = json.dumps(gallery, ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if not OUT_GALLERY.is_file():
            print(f"FAIL: {OUT_GALLERY} 缺失", file=sys.stderr)
            return 1
        actual = OUT_GALLERY.read_text(encoding="utf-8").replace("\r\n", "\n")
        if actual != rendered:
            print("FAIL: qx/gallery.json 与 qx/rewrites/*.snippet 不同步，请运行 sync_qx_gallery.py", file=sys.stderr)
            return 1
        print("QX GALLERY CHECK PASS")
        return 0

    OUT_GALLERY.write_text(rendered, encoding="utf-8", newline="\n")
    count = len(json.loads(rendered)["task"])
    print(f"QX GALLERY SYNC PASS: {count} tasks -> {OUT_GALLERY}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
