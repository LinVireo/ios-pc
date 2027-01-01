#!/usr/bin/env python3
"""单一真源的隐私与密钥扫描规则库（零第三方依赖，供 public_ci / sanitize_har / build_script 共享）。

设计原则（INC-006 补漏）：
  1. 唯一真源：公开 CI (`.github/scripts/public_ci.py`)、私仓扫描器 (`tools/sanitize_har.py`)、
     脚本构建器 (`tools/build_script.py`) 三处全部从本模块导入同一份规则集，彻底消除三套正则漂移。
  2. 非 UTF-8 / 二进制兼容：按原始字节解码 (`utf-8` errors='replace' + UTF-16LE/BE 探测)，
     绝不因单个非法 UTF-8 字节而 `except UnicodeDecodeError: continue` 跳过整文件。
  3. 覆盖剥壳裸 hex RSA、SM4/AES/HMAC/SIGN/SALT/APP_SECRET 硬编码常量、PEM/PKCS12、JWT、各家 API Key。
  4. 明确标出暂存豁免清单（5 个待 Step 8 清理的社区历史签到常量），移除旧脚本后即可清零。
"""

from __future__ import annotations

import re
from pathlib import Path

# 统一高置信度出站隐私与密钥规则（零明文回显）
SHARED_SECRET_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("CA private key (ca-p12)", re.compile(r"(?im)^\s*ca-p12\s*=\s*\S+")),
    ("CA passphrase", re.compile(r"(?im)^\s*ca-passphrase\s*=\s*\S+")),
    ("PEM private key", re.compile(r"-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----")),
    ("Base64 PKCS12 blob", re.compile(r"MII[A-Za-z0-9+/=]{40,}")),
    ("Tailscale key", re.compile(r"\btskey-(?:auth|api|client)-[A-Za-z0-9_-]{10,}\b")),
    ("Private tailnet hostname", re.compile(r"(?i)\btail[a-f0-9]{6,}\.ts\.net\b")),
    ("Private sync domain", re.compile(r"(?i)\bsync\.0xlin\.uk\b")),
    ("URnetwork hosted proxy host", re.compile(r"(?i)\.bringyour\.com\b")),
    ("OpenAI/Anthropic key", re.compile(r"\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}\b")),
    ("GitHub PAT", re.compile(r"\b(?:ghp|gho|ghu|ghs|github_pat)_[A-Za-z0-9_]{20,}\b")),
    ("NVIDIA key", re.compile(r"\bnvapi-[A-Za-z0-9_-]{20,}\b")),
    ("Google API key", re.compile(r"\bAIza[0-9A-Za-z_-]{30,}\b")),
    ("JWT token", re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")),
    (
        "Subscription token URL",
        re.compile(
            r"(?i)https?://(?!example\.com\b)[^/\s]+/[^\s,]*[?&](?:token|auth|secret|password)=[A-Za-z0-9._-]{8,}"
        ),
    ),
    (
        "Hardcoded Cookie/Authorization header",
        re.compile(
            r"(?i)(?:cookie|authorization)\s*[:=]\s*['\"](?!mock_|dummy_|example_|test_|[^'\"]*mock_)[^'\"]{40,}['\"]"
        ),
    ),
    (
        "Raw RSA/asymmetric key hex literal",
        re.compile(
            r"""(?i)\b[A-Z0-9_]*(?:PRIV(?:ATE)?|DEC_D|DEC_N|ENC_N|RSA_?[A-Z0-9_]*|PRIVATE_EXPONENT|V2_DEC|V2_ENC|MODULUS)[A-Z0-9_]*\s*[:=]\s*['"`][0-9a-fA-F]{64,}['"`]"""
        ),
    ),
    (
        "Hardcoded crypto/signing key literal",
        re.compile(
            r"""(?i)\b(?:[A-Z0-9_]*_)?(?:AES|DES|SM4|RSA|HMAC|SIGN|ENCRYPT|DECRYPT|CIPHER|PRIV|PRIVATE|APP)_?(?:KEY|SECRET|IV|SALT|PRIV|D|N)\s*[:=]\s*['"`](?!<REDACTED|\{\{|example|dummy|test|placeholder)[A-Za-z0-9+/=_-]{16,}['"`]"""
        ),
    ),
    (
        "Hardcoded generic SECRET constant",
        re.compile(
            r"""(?i)\b(?:const|let|var)\s+SECRET\s*=\s*['"`](?!<REDACTED|\{\{|example|dummy|test|placeholder)[A-Za-z0-9+/=_-]{16,}['"`]"""
        ),
    ),
]

# 规则定义自身（含正则字面量）或 Step 8 待清旧社区常量的精确路径豁免
SELF_PATTERN_FILES: frozenset[str] = frozenset({
    ".github/scripts/privacy_rules.py",
    ".github/scripts/public_ci.py",
    "tools/sanitize_har.py",
    ".gitleaks.toml",
})

# 待 Step 8 清理/迁移的 5 个历史社区签到协议常量（不含 RSA 私钥与个人 token）；仅豁免对应规则，绝不豁免其他泄露
LEGACY_PROTOCOL_CONST_ALLOW: dict[str, frozenset[str]] = {
    "scripts/checkin/gqsh-checkin.js": frozenset({"Raw RSA/asymmetric key hex literal"}),
    "shared/scripts/checkin/gqsh-checkin.js": frozenset({"Raw RSA/asymmetric key hex literal"}),
    "scripts/checkin/mixc-checkin.js": frozenset({"Hardcoded generic SECRET constant"}),
    "shared/scripts/checkin/mixc-checkin.js": frozenset({"Hardcoded generic SECRET constant"}),
    "scripts/checkin/pingme-checkin.js": frozenset({"Hardcoded generic SECRET constant"}),
    "shared/scripts/checkin/pingme-checkin.js": frozenset({"Hardcoded generic SECRET constant"}),
    "scripts/checkin/wetalk-checkin.js": frozenset({"Hardcoded generic SECRET constant"}),
    "shared/scripts/checkin/wetalk-checkin.js": frozenset({"Hardcoded generic SECRET constant"}),
    "scripts/checkin/wxnwhchd-checkin.js": frozenset({"Hardcoded crypto/signing key literal"}),
    "shared/scripts/checkin/wxnwhchd-checkin.js": frozenset({"Hardcoded crypto/signing key literal"}),
}

# 真正跳过扫描的纯二进制扩展名（图像/字体/压缩包），非二进制文件全部走宽容字节解码不因非法 UTF-8 跳过
BINARY_EXTENSIONS: frozenset[str] = frozenset({
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".bmp",
    ".woff", ".woff2", ".ttf", ".otf", ".eot",
    ".zip", ".gz", ".tar", ".7z", ".pdf", ".mp4", ".mp3",
    ".pyc", ".pyo",
})


def is_rule_allowed_for_file(rel_posix: str, rule_name: str) -> bool:
    rel = rel_posix.replace("\\", "/").lstrip("./")
    if rel in SELF_PATTERN_FILES:
        return True
    allowed = LEGACY_PROTOCOL_CONST_ALLOW.get(rel)
    return bool(allowed and rule_name in allowed)


def read_text_lossy(path: Path) -> str | None:
    """宽容读取任意非纯二进制文件：支持非 UTF-8 字节与 UTF-16 BOM，永不因单个坏字节跳过整文件。"""
    if path.suffix.lower() in BINARY_EXTENSIONS:
        return None
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    if not raw:
        return ""
    if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
        return raw.decode("utf-16", errors="replace")
    # 检测纯二进制文件（超过 15% 空字节且非 UTF-16），同时仍保留含少量脏字节的文本文件可扫性
    head = raw[:4096]
    nul_count = head.count(b"\x00")
    if nul_count > 0:
        # 可能是无 BOM 的 UTF-16 或夹杂坏字节的文本
        if nul_count / max(1, len(head)) > 0.25:
            try:
                return raw.decode("utf-16-le", errors="replace")
            except Exception:
                return raw.decode("latin-1", errors="replace")
        return raw.decode("utf-8", errors="replace")
    return raw.decode("utf-8", errors="replace")


def scan_text_lines(
    rel_posix: str,
    text: str,
    extra_rules: list[tuple[str, re.Pattern[str]]] | None = None,
) -> list[dict[str, object]]:
    """逐行扫描文本并返回命中列表（绝不回显敏感原文）。"""
    rel = rel_posix.replace("\\", "/").lstrip("./")
    if rel in SELF_PATTERN_FILES:
        return []
    rules = list(SHARED_SECRET_PATTERNS)
    if extra_rules:
        rules.extend(extra_rules)
    findings: list[dict[str, object]] = []
    for lineno, line in enumerate(text.splitlines(), 1):
        for rule_name, pat in rules:
            if is_rule_allowed_for_file(rel, rule_name):
                continue
            if pat.search(line):
                findings.append({"file": rel, "line": lineno, "rule": rule_name})
    return findings
