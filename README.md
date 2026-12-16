# ios-pc · Loon 3.5+ & Quantumult X 配置与双端插件库

面向 **Loon 3.5.1 (983)+**（全面采用新版 Script v2 / Rewrite v2 语法）与 **Quantumult X** 的公开脱敏配置与明文插件仓库。

- **零密文 / 零私货**：全部脚本明文可审计，账号、密码、Cookie、订阅链接均仅存于用户本机参数或本地 KV，不进仓库。
- **一应用一插件**：按功能分抽屉独立托管（共 **26** 套：`checkin` 18 / `adblock` 4 / `tools` 4），按需启用，保持主配置轻量稳定。
- **统一跨端内核**：签到与诊断脚本优先共用 `scripts/` 明文内核，Loon 插件页直接配置 `[Argument]`（无需 BoxJs）；QX 兼容通过 BoxJs / `$prefs` 持久化读写。

## 快速开始

| 资源 | 说明 | 导入 / 订阅 |
| --- | --- | --- |
| **Loon 主配置** | 14 段官方顺序，含多订阅聚合筛选、AI/加密/支付隔离策略组与精选默认关闭插件 | [Loon 一键导入](https://www.nsloon.com/openloon/import?sub=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Floon.conf) · [原始文件](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/loon.conf) |
| **QX 基线配置** | Quantumult X 精简基线配置（本地规则与基础分流模板） | [查看基线](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/baseline.conf) |

> **使用提示**
> 1. **版本要求**：全部 Loon 插件均按官方 **Loon 3.5.1 (983)+** v2 语法编写（建议更新至 App Store 最新版）。
> 2. **MITM 证书**：下表标注「需要」的插件须在 Loon / QX 内生成并信任本地 CA 证书（Loon 建议同时开启 `MitM over HTTP/2`）；标注「免 MITM」的插件即开即用。
> 3. **Quantumult X 用法**：点击对应 `QX` 链接，将 `[task_local]` 任务行或 `[rewrite_remote]` 片段加入本机配置即可；多账号参数类脚本支持通过 BoxJs / `$prefs` 填入键值。

## 目录结构

```text
ios-pc/
├── loon/
│   ├── loon.conf                      # Loon 3.5+ 脱敏主配置（14 段官方顺序）
│   ├── plugins/
│   │   ├── checkin/                   # 自动化签到插件 (18)
│   │   ├── adblock/                   # 去广告与页面净化插件 (4)
│   │   └── tools/                     # AI 接入、节点检测与测速工具插件 (4)
│   └── rules/                         # 本地自定义分流规则
├── qx/
│   ├── baseline.conf                  # Quantumult X 基线配置
│   ├── rewrites/{checkin,adblock,tools}/  # 与 Loon 对应的 QX 重写/任务片段
│   ├── rules/                         # 本地自定义分流规则
│   └── scripts/                       # QX 专用交互脚本
└── scripts/{checkin,adblock,tools}/ # 双端共用明文 JS 核心
```

---

## 自动化签到（18）

| 插件 | 功能说明 | MITM | 模式 | 导入 |
| --- | --- | :---: | --- | --- |
| **大肥鱼 (apikey.casa) 双号错峰签到** | 免 MITM、无需 BoxJs：支持双账号邮箱登录与 Token 自动续期、独立出口节点隔离（防同 IP 关联）、非整点错峰定时与随机抖动延迟。 | 免 MITM | 定时 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fapikey-casa-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/apikey-casa-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/apikey-casa-checkin.snippet) |
| **B站每日签到** | 免 MITM 证书：支持扫码登录或手动填写 Cookie（仅存本机），每日自动完成任务检查、分享(+5经验)与可选投币。 | 免 MITM | 定时 · 手动 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fbili-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/bili-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/bili-checkin.snippet) |
| **B站星榜全网热播推送** | 每日定时拉取 B 站星榜全网热播并推送封面通知（无需抓包/MITM） | 免 MITM | 定时 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fbili-hot-rank.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/bili-hot-rank.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/bili-hot-rank.snippet) |
| **CalShot 每日打卡** | 打开 App 自动捕获登录态，每日定时自动打卡。 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fcalshot-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/calshot-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/calshot-checkin.snippet) |
| **锅圈食汇签到与积分任务** | 自动捕获锅圈食汇凭据，内置纯 JS 加解密每日定时完成签到与积分任务 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fgqsh-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/gqsh-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/gqsh-checkin.snippet) |
| **洪泽论坛多账号签到** | 进入我的页面自动保存/更新多账号 Cookie，每日定时批量签到 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fhongze-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/hongze-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/hongze-checkin.snippet) |
| **莱充签到与视频分享任务** | 自动捕获并刷新莱充小程序登录态，每日定时完成签到、视频与分享任务 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Flaichong-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/laichong-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/laichong-checkin.snippet) |
| **老百姓大药房小程序签到** | 手动签到一次捕获请求体，后续每日定时自动签到 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Flkxdyf-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/lkxdyf-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/lkxdyf-checkin.snippet) |
| **一点万象自动签到** | 自动捕获一点万象请求参数，每日定时自动签到。 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fmixc-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/mixc-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/mixc-checkin.snippet) |
| **蔚来签到与惊喜商城** | 自动捕获蔚来登录态，每日定时签到并完成惊喜商城浏览任务 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fnio-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/nio-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/nio-checkin.snippet) |
| **NodeSeek 论坛自动签到** | 登录后进入个人页自动捕获请求头，支持随机/保底鸡腿模式每日定时签到。 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fnodeseek-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/nodeseek-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/nodeseek-checkin.snippet) |
| **PingMe 自动签到与视频奖励** | 多账号自动捕获凭据，每日定时签到并领取视频奖励 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fpingme-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/pingme-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/pingme-checkin.snippet) |
| **QQ 音乐绿钻成长值签到** | 手动签到一次捕获参数，打开 App 自动静默刷新 Cookie，每日定时完成绿钻成长值签到。 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fqqmusic-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/qqmusic-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/qqmusic-checkin.snippet) |
| **随乐游公众号签到** | 捕获随乐游登录态，每日定时自动签到领取时长。 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fsly-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/sly-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/sly-checkin.snippet) |
| **奶茶多合一自动签到 (企迈系)** | 支持霸王茶姬、沪上阿姨、益禾堂、丘大叔、老娘舅等企迈系小程序每日自动签到。 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Ftea-milk-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/tea-milk-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/tea-milk-checkin.snippet) |
| **WeTalk 自动签到与视频奖励** | 多账号自动捕获凭据，每日定时签到并领取视频奖励（30.6.3） | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fwetalk-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/wetalk-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/wetalk-checkin.snippet) |
| **歪麦霸王餐自动签到与视频任务** | 进入「我的」页面自动保存多账号，每日定时自动签到并完成视频任务。 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fwmbwc-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/wmbwc-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/wmbwc-checkin.snippet) |
| **皖小能与芜湖充换电签到** | 双小程序自动捕获并刷新登录态，每日定时自动签到 | 需要 | 定时 · 抓包 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fwxnwhchd-checkin.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/wxnwhchd-checkin.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/wxnwhchd-checkin.snippet) |

---

## 去广告与页面净化（4）

| 插件 | 功能说明 | MITM | 模式 | 导入 |
| --- | --- | :---: | --- | --- |
| **Keep 净化** | 移除 Keep 广告、未读红点与搜索热词，并精简个人页与底栏。 | 需要 | 重写/拦截 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fkeep-ad-clean.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/adblock/keep-ad-clean.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/adblock/keep-ad-clean.snippet) |
| **网易云音乐去广告 v2** | 拦截网易云 9.5.x 开屏广告，并清洗首页推荐 Banner、二楼入口、运营商免流弹窗与会员投放卡。 | 需要 | 重写/拦截 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fnetease-music-ad-clean.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/adblock/netease-music-ad-clean.plugin) · Loon 专属 |
| **拼多多底栏与弹窗净化** | 精简拼多多底栏为首页/聊天/我的，净化弹窗与顶部推荐（适用 v8.29.0）。 | 需要 | 重写/拦截 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fpinduoduo-ad-clean.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/adblock/pinduoduo-ad-clean.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/adblock/pinduoduo-ad-clean.snippet) |
| **顺丰 App 净化** | 零 JS 纯重写：移除顺丰视频标签、积分商城推荐、信息流广告与推荐。 | 需要 | 重写/拦截 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fsf-ad-clean.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/adblock/sf-ad-clean.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/adblock/sf-ad-clean.snippet) |

---

## 网络诊断与工具（4）

> 注：**Siri 大模型 (SiriLLM)** 接管国行 iOS 26+ Apple Intelligence 千问扩展链路，iOS 18 及更低系统不会触发。

| 插件 | 功能说明 | MITM | 模式 | 导入 |
| --- | --- | :---: | --- | --- |
| **ChatGPT 可用性检测** | 免 MITM：在 Loon 节点/策略组一键并发探测 ChatGPT 网页端、会话接口与 OpenAI API 可用性、出口地区、Cloudflare 节点与延迟。 | 免 MITM | 手动 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fchatgpt-check.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/tools/chatgpt-check.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/tools/chatgpt-check.snippet) |
| **IPPure 节点纯净度检测** | 免 MITM：在 Loon 节点/策略组一键检测当前出口 IP 归属、住宅/机房属性、原生/广播与风险评分。 | 免 MITM | 手动 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fippure-check.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/tools/ippure-check.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/tools/ippure-check.snippet) |
| **节点速度测试** | v0.5.1 指定节点的上传与下载速度测试，支持单路、并发和对比；默认合计 64 MB。 | 免 MITM | 手动 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Floon-speedtest.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/tools/loon-speedtest.plugin) · Loon 专属 |
| **Siri 大模型 (SiriLLM)** | 接管国行 iOS 26+ Apple Intelligence（千问扩展）的 Siri 问答、画图、写作工具与视觉智能，改走自定义 OpenAI 兼容中转或官方大模型（Claude/GPT/Gemini/DeepSeek/Grok）。支持「iOS 设置 → 千问 → 反馈与申诉」打开可视化设置页。 | 需要 | 重写/拦截 · 参数面板 | [Loon 导入](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fsiri-llm.plugin) · [源码](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/tools/siri-llm.plugin) · [QX](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/tools/siri-llm.snippet) |

---

## 免责与致谢

- 本仓库所有配置与脚本仅供个人网络配置学习与日常自动化使用；改写或移植自社区开源项目的插件均在对应文件头 `#!author` / `#!homepage` 保留原作者署名与上游出处。
- 欢迎按需 Fork 自用；任何第三方账号凭据与节点订阅请务必只保存在个人设备本地，切勿提交到公开仓库。
