# `rules/` — 规则声明真源目录

本目录采用 **“声明真源 + 云端每日一阶编译”** 双层架构：

| 路径 | 职责 | 维护方式 |
| --- | --- | --- |
| `rules/compiler-spec.json` | **Tier-0 云端编译器唯一真源**（由 `.github/scripts/compile_rules_v2.py` 每日 05:15 自动拉取 `v2fly` / `gaoyifan BGP` / `Telegram CIDR` / `AWAvenue`，一源双靶产出 `rules/v2/{cn,roam,qx}/*.list`，内置分源 LKG 冻结降级、Delta Guard 暴跌熔断、规模硬上限与 129 条 Fail-Closed 金丝雀） | 直接编辑，改后跑 `node --test tools/tests/compile-rules-v2.test.mjs` |
| `rules/src/*.txt` | **个人轻量手工规则真源**（7 份精简文本：`ai` / `apple-intelligence` / `direct` / `forum-direct` / `forum-proxy` / `geoip-cn` / `reject`） | 只改此处，严禁手改生成物；改后跑 `python tools/sync_rules.py` 同步到 `loon/rules/` 与 `qx/rules/` |

- **线上消费地址（永久主站）**：`https://linvireo.github.io/ios-pc/rules/v2/{cn,roam,qx}/*.list`（构建清单：`manifest.json`）
- **每周域名活性体检**：`python tools/audit_rule_vitality.py`（自动扫描手写域名的 NXDOMAIN 失活与 `v2fly` 冗余）
