# ios-pc · Loon & Quantumult X 配置与双端插件库

公开脱敏配置与跨平台（Loon / Quantumult X / Node）明文插件仓库，按功能分抽屉管理，一应用一独立插件、按需启用。

## 目录结构

```text
ios-pc/
├── loon/
│   ├── loon.conf                  # Loon 3.5+ 主配置（14 段官方顺序，零私密）
│   ├── plugins/
│   │   ├── checkin/               # 自动化签到插件 (18)
│   │   ├── adblock/               # 去广告与页面净化插件 (4)
│   │   └── tools/                 # AI 接入、节点检测与测速工具插件 (4)
│   └── rules/                     # 本地自定义规则
├── qx/
│   ├── baseline.conf              # Quantumult X 基线配置
│   ├── rewrites/{checkin,adblock,tools}/  # 与 Loon 镜像对应的 QX 重写
│   ├── rules/                     # 本地自定义规则
│   └── scripts/                   # QX 专用交互脚本
└── scripts/{checkin,adblock,tools}/       # 共用明文 JS 核心
```

## 主配置订阅

- **Loon 主配置**：`https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/loon.conf`

## 自动化签到（18）

| 名称 | 说明 | Loon 一键导入 | QX 重写 |
| --- | --- | --- | --- |
| **大肥鱼 (apikey.casa) 双号错峰签到** | 免 MITM、无需 BoxJs！支持双账号邮箱登录 + Token 自动续期、独立出口节点隔离（防同 IP 关联）、非整点错峰 Cron 与随机抖动延迟 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/apikey-casa-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/apikey-casa-checkin.snippet) |
| **B站每日签到** | 免 MITM 证书！一键扫码登录或参数填 Cookie，每日自动完成任务检查、分享(+5经验)与可选投币 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/bili-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/bili-checkin.snippet) |
| **B站星榜全网热播推送** | 每日定时拉取 B 站星榜全网热播并推送封面通知（无需抓包/MITM） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/bili-hot-rank.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/bili-hot-rank.snippet) |
| **CalShot 每日打卡** | 打开 App 自动捕获 Authorization，每日定时自动打卡（已去除明文日志与空变量修复） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/calshot-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/calshot-checkin.snippet) |
| **锅圈食汇签到与积分任务** | 自动捕获锅圈食汇凭据，内置纯 JS 加解密每日定时完成签到与积分任务 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/gqsh-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/gqsh-checkin.snippet) |
| **洪泽论坛多账号签到** | 进入我的页面自动保存/更新多账号 Cookie，每日定时批量签到 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/hongze-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/hongze-checkin.snippet) |
| **莱充签到与视频分享任务** | 自动捕获并刷新莱充小程序登录态，每日定时完成签到、视频与分享任务 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/laichong-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/laichong-checkin.snippet) |
| **老百姓大药房小程序签到** | 手动签到一次捕获请求体，后续每日定时自动签到 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/lkxdyf-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/lkxdyf-checkin.snippet) |
| **一点万象自动签到** | 捕获一点万象请求参数，每日定时自动签到（已清理原版不可见空格） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/mixc-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/mixc-checkin.snippet) |
| **蔚来签到与惊喜商城** | 自动捕获蔚来登录态，每日定时签到并完成惊喜商城浏览任务 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/nio-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/nio-checkin.snippet) |
| **NodeSeek 论坛自动签到** | 登录后点击头像进入个人页自动捕获请求头，每日定时自动签到（已清理明文 Cookie 日志并修复空头 Bug） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/nodeseek-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/nodeseek-checkin.snippet) |
| **PingMe 自动签到与视频奖励** | 多账号自动捕获凭据，每日定时签到并领取视频奖励 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/pingme-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/pingme-checkin.snippet) |
| **QQ 音乐绿钻成长值签到** | 反混淆审计还原明文版：手动签到一次捕获参数，打开 App 自动静默刷新 Cookie，每日定时签到 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/qqmusic-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/qqmusic-checkin.snippet) |
| **随乐游公众号签到** | 捕获随乐游登录态，每日定时自动签到领时长（已修复空头崩溃并移除明文 Cookie 日志） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/sly-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/sly-checkin.snippet) |
| **奶茶多合一自动签到 (企迈系)** | 支持霸王茶姬、沪上阿姨、益禾堂、丘大叔、老娘舅等企迈小程序签到（已移除 eval 与第三方 MongoDB 助力外连） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/tea-milk-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/tea-milk-checkin.snippet) |
| **WeTalk 自动签到与视频奖励** | 多账号自动捕获凭据，每日定时签到并领取视频奖励（30.6.3） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/wetalk-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/wetalk-checkin.snippet) |
| **歪麦霸王餐自动签到与视频任务** | 明文纯 JS AES 版：进入「我的」页面自动保存多账号，每日定时自动签到并完成视频任务 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/wmbwc-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/wmbwc-checkin.snippet) |
| **皖小能与芜湖充换电签到** | 双小程序自动捕获并刷新登录态，每日定时自动签到 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/checkin/wxnwhchd-checkin.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/checkin/wxnwhchd-checkin.snippet) |

## 应用净化与去广告（4）

| 名称 | 说明 | Loon 一键导入 | QX 重写 |
| --- | --- | --- | --- |
| **Keep 净化** | 移除 Keep 广告、未读红点、搜索热词，并精简个人页与底栏（含 QX jsonjq 无损转译） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/adblock/keep-ad-clean.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/adblock/keep-ad-clean.snippet) |
| **网易云去广告 v2** | 拦截网易云 9.5.x 开屏广告，并清洗首页推荐 Banner、二楼入口、运营商免流弹窗、会员投放卡。适用网易云音乐 9.5.67（2026-08-14 验证）。此文件名保持不变，旧导入链接刷新即可升级。 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/adblock/netease-music-ad-clean.plugin) | Loon 专属 |
| **拼多多底栏与弹窗净化** | 精简拼多多底栏为首页/聊天/我的，净化弹窗与顶部推荐（v8.29.0） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/adblock/pinduoduo-ad-clean.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/adblock/pinduoduo-ad-clean.snippet) |
| **顺丰 App 净化** | 移除顺丰视频标签、积分商城推荐、信息流广告与推荐（零 JS 纯重写） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/adblock/sf-ad-clean.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/adblock/sf-ad-clean.snippet) |

## 网络诊断与工具（4）

| 名称 | 说明 | Loon 一键导入 | QX 重写 |
| --- | --- | --- | --- |
| **ChatGPT 可用性检测** | 在 Loon/QX 节点列表长按一键并发探测 ChatGPT 网页、会话与 OpenAI API 可用性、出口地区与延迟（免 MITM） | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/tools/chatgpt-check.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/tools/chatgpt-check.snippet) |
| **IPPure 节点纯净度检测** | 在 Loon 节点/策略组长按或触发检测当前出口 IP 归属、住宅/机房属性、原生/广播与风险评分 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/tools/ippure-check.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/tools/ippure-check.snippet) |
| **节点速度测试** | v0.5.1 指定节点的上传与下载速度测试，支持单路、并发和对比；默认合计 64 MB。 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/tools/loon-speedtest.plugin) | Loon 专属 |
| **Siri 大模型 (SiriLLM)** | 接管国行 iOS Apple Intelligence（千问扩展）的 Siri 问答、画图、写作工具与视觉智能，改走自定义 OpenAI 兼容中转或官方大模型 | [导入 Loon](https://www.nsloon.com/openloon/import?plugin=https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/plugins/tools/siri-llm.plugin) | [snippet](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/rewrites/tools/siri-llm.snippet) |
