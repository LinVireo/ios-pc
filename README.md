# ios-pc

个人维护的 **Loon 3.5.1 (983)+** 与 **Quantumult X** 配置及明文插件仓库，包含分流内核、应用去广告、网络诊断与日常定时任务。仓库不含节点订阅、账号凭据与证书私钥，所有配置参数均保存在本地。

## 配置与使用

| 资源 | 说明 | 入口 |
| --- | --- | --- |
| [Loon 主配置](loon/loon.conf) | 按官方 14 段规范整理，预置多订阅聚合筛选、业务隔离策略组与 **13 项**默认关闭插件（7 项上游精选基石 + 6 项本仓工具底座；所有具体 App 去广告与签到统一通过下方随身装机商店按需单装） | [Loon 一键导入](https://www.nsloon.com/openloon/import?sub=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Floon.conf) · [Raw](https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/loon.conf) |
| [QX 基线配置](qx/baseline.conf) | Quantumult X 1.9.1+ 低内存高稳基线（与 Loon 同源同步六大核心规则、IPv6 兜底、双 IP-DoH、**17 项**默认关闭本仓重写与 4 项交互诊断注释位） | [Raw](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/baseline.conf) |
| [QX 任务库 (Gallery)](qx/gallery.json) | 收录全部 33 项任务（27 项签到 + 6 项工具与节点交互诊断），支持 Quantumult X 1.0.29+ 官方一键导入 Task Gallery（自动关联抓包 addons） | [QX 一键导入](https://quantumult.app/x/open-app/ui?module=gallery&type=task&action=add&content=%5B%22https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Fqx%2Fgallery.json%22%5D) · [Raw](https://raw.githubusercontent.com/LinVireo/ios-pc/main/qx/gallery.json) |
| 随身装机商店 (GitHub Pages) | 24 小时免电脑手机一键搜索/看源码，支持 Loon 与 QX 双端一键导入 | [打开装机站](https://linvireo.github.io/ios-pc/) |
| [BoxJs 凭据订阅](boxjs/ios-pc.boxjs.json) | 手机端直接查看、备份或一键清空 6 套抓包重放签到的已存请求，免电脑重置凭据 | [Raw](https://raw.githubusercontent.com/LinVireo/ios-pc/main/boxjs/ios-pc.boxjs.json) |

- **Loon 用法**：主配置仅预置 **13 项基石底座**（全部默认关闭，导入后按需开启）；具体 App 去广告、扩展工具与定时签到全部按需通过 [随身装机商店](https://linvireo.github.io/ios-pc/) 或下方清单一键单装，零冗余零内存浪费。
- **版本与 MitM**：Loon 插件统一使用 3.5.1 (983)+ 新版 Rewrite / Script 语法。除标注「免 MITM」的项目外，其余均需开启 MitM 并信任本地 CA 证书（Loon 建议同时开启 `MitM over HTTP/2`）。
- **Quantumult X 用法**：点击 `QX` 打开对应 `.snippet` 按需引入。若片段内同时包含 `host, ..., reject` 分流规则或定时任务，请分别归入 `[filter_local]`、`[rewrite_remote]` 与 `[task_local]`；参数类脚本通过本机 `$prefs`（或配合 BoxJs）填写键值。

---

## 去广告与页面净化（12）

> 以下插件均已预置在 `loon/loon.conf`（默认关闭），也可按需单装。点击名称查看 `.lpx` 源码。

| 插件 | 处理范围 | 导入 |
| --- | --- | --- |
| [Keep](loon/plugins/adblock/keep-ad-clean.lpx) | 广告、未读红点、搜索热词，精简个人页与底栏（纯重写，零 JS） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fkeep-ad-clean.lpx) · [QX](qx/rewrites/adblock/keep-ad-clean.snippet) |
| [网易云音乐](loon/plugins/adblock/netease-music-ad-clean.lpx) | 开屏广告、首页 Banner、二楼入口、免流弹窗与会员投放卡（QX 仅拦截开屏/免流，不含首页 JSON 清洗） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fnetease-music-ad-clean.lpx) · [QX](qx/rewrites/adblock/netease-music-ad-clean.snippet) |
| [拼多多](loon/plugins/adblock/pinduoduo-ad-clean.lpx) | 精简底栏为首页/聊天/我的，过滤弹窗与顶部推荐 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fpinduoduo-ad-clean.lpx) · [QX](qx/rewrites/adblock/pinduoduo-ad-clean.snippet) |
| [顺丰速运](loon/plugins/adblock/sf-ad-clean.lpx) | 视频标签、积分商城推荐与信息流广告（纯重写，零 JS） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fsf-ad-clean.lpx) · [QX](qx/rewrites/adblock/sf-ad-clean.snippet) |
| [滴滴出行](loon/plugins/adblock/didi-ad-clean.lpx) | 首页仅留叫车服务，移除开屏弹窗、我的页营销卡与广告埋点（纯重写，零 JS） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fdidi-ad-clean.lpx) · [QX](qx/rewrites/adblock/didi-ad-clean.snippet) |
| [携程旅行](loon/plugins/adblock/ctrip-ad-clean.lpx) | 清空 `tripAds` 广告位并拦截广告上报域名，不影响预订接口（纯重写，零 JS） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fctrip-ad-clean.lpx) · [QX](qx/rewrites/adblock/ctrip-ad-clean.snippet) |
| [百度网盘](loon/plugins/adblock/baidupan-ad-clean.lpx) | 开屏、活动弹窗、金刚区精简与我的页营销/任务/游戏卡 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fbaidupan-ad-clean.lpx) · [QX](qx/rewrites/adblock/baidupan-ad-clean.snippet) |
| [微信读书](loon/plugins/adblock/weread-clean.lpx) | 底部小红点、阅读页小圈子提示、评论分享数字与发现流干扰项 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fweread-clean.lpx) · [QX](qx/rewrites/adblock/weread-clean.snippet) |
| [大麦](loon/plugins/adblock/damai-ad-clean.lpx) | 移除开屏广告（纯重写，零 JS） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fdamai-ad-clean.lpx) · [QX](qx/rewrites/adblock/damai-ad-clean.snippet) |
| [什么值得买](loon/plugins/adblock/smzdm-ad-clean.lpx) | 红包卡、异形横幅、开屏广告、搜索页红包与首页悬浮挂件（纯重写，零 JS） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fsmzdm-ad-clean.lpx) · [QX](qx/rewrites/adblock/smzdm-ad-clean.snippet) |
| [WPS](loon/plugins/adblock/wps-ad-clean.lpx) | 营销活动、开屏/弹窗与稻壳推广拦截 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Fwps-ad-clean.lpx) · [QX](qx/rewrites/adblock/wps-ad-clean.snippet) |
| [百度贴吧](loon/plugins/adblock/tieba-ad-clean.lpx) | 信息流广告与视频贴、直播、商城及个人页推广（QX 信息流依赖 `bodyBytes`） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fadblock%2Ftieba-ad-clean.lpx) · [QX](qx/rewrites/adblock/tieba-ad-clean.snippet) |

---

## 网络诊断与工具（14）

> 以下 14 项工具中，6 项核心底座已预置在 `loon/loon.conf`（默认关闭），其余均可通过随身装机商店按需一键单装。

| 插件 | 说明 | 导入 |
| --- | --- | --- |
| [Apple 智能与中文 Siri 分流](loon/plugins/tools/apple-intelligence-route.lpx) | 零 MITM 零 JS 纯分流：中文 Siri 与来电筛选真实 IP 直连，Apple Intelligence PCC 隐私云计算走美区/AI 组，不抢主配置 AI 规则（免 MITM；QX 规则仅含 PCC 域，中文 Siri 直连与真实 IP 须按需配入 `[filter_local]`/`dns_exclusion_list`） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fapple-intelligence-route.lpx) · [QX 规则](qx/rules/apple-intelligence.list) |
| [节点全科 X 光诊断 (Node X-Ray)](loon/plugins/tools/node-xray.lpx) | 免 MITM、零常驻：长按节点/策略组（含双跳代理链）一站式测出口 IPPure 纯净度（失败降级 CF+离线 ASN）、ChatGPT/OpenAI API/Claude/Gemini 矩阵、Loon `$dns.query` 落点对照与分组准入建议（合并替代原 IPPure 与 ChatGPT 单测） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fnode-xray.lpx) · [QX](qx/rewrites/tools/node-xray.snippet) |
| [流媒体解锁与纯净度雷达](loon/plugins/tools/media-unlock-check.lpx) | 免 MITM 一键并发测 Netflix（完整/自制）、Disney+、YouTube 送中、TikTok 地区与 IPPure 出口纯净度 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fmedia-unlock-check.lpx) · [QX](qx/rewrites/tools/media-unlock-check.snippet) |
| [随身网络与网关三合一预检](loon/plugins/tools/edge-preflight.lpx) | 独立轻版（已整合进「随身本地控制面」，仅需极简节点长按预检时单装；免 MITM、零密钥） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fedge-preflight.lpx) · [QX](qx/rewrites/tools/edge-preflight.snippet) |
| [节点速度测试](loon/plugins/tools/loon-speedtest.lpx) | 指定节点上传/下载速度测试，支持单路、并发与对比（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Floon-speedtest.lpx) |
| [Siri 大模型 (SiriLLM)](loon/plugins/tools/siri-llm.lpx) | 接管国行 Apple Intelligence（千问扩展）并路由至自定义 OpenAI/Anthropic 兼容端点 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fsiri-llm.lpx) · [QX](qx/rewrites/tools/siri-llm.snippet) |
| [Safari 谷歌搜索重定向](loon/plugins/tools/google-rewrite.lpx) | 将 `google.cn` / `g.cn` 重定向至 `www.google.com` 并保留路径参数（纯重写，零 JS） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fgoogle-rewrite.lpx) · [QX](qx/rewrites/tools/google-rewrite.snippet) |
| [Telegram 第三方客户端跳转](loon/plugins/tools/tg-redirect.lpx) | 将 `t.me`/`telegram.me`/`telegram.dog` 外链本地 302 跳转至指定 Telegram 客户端（Loon 支持下拉选 `tg`/`sg`/`turrit`/`ime`/`ng`/`lingo`；纯重写，零 JS） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Ftg-redirect.lpx) · [QX](qx/rewrites/tools/tg-redirect.snippet) |
| [分享链接隐私去追踪](loon/plugins/tools/url-tracking-clean.lpx) | 本地 302 剥离 B站/YouTube/X/知乎/小红书/淘宝天猫/网易云分享链接中的 `spm`/`vd_source`/`si`/`utm_*`/`userid` 等追踪指纹，保留业务参数与小红书 `xsec_token`（纯重写，零 JS） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Furl-tracking-clean.lpx) · [QX](qx/rewrites/tools/url-tracking-clean.snippet) |
| [网页防强制跳 App](loon/plugins/tools/web-anti-app-jump.lpx) | 零 JS 拦截知乎/B站/小红书/贴吧/CSDN/微博手机网页版 App 唤起与下载引导接口，不触碰正文与登录，让 Safari 直接阅读全文 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fweb-anti-app-jump.lpx) · [QX](qx/rewrites/tools/web-anti-app-jump.snippet) |
| [随身本地控制面](loon/plugins/tools/loon-panel.lpx) | 全能随身网管台：本地拦截 `http://loon.panel/` 提供大按钮控制台（后台静默切模式、网页内一键三合一预检、网络时光机最近 10 次切网基线）、`/menu.json` 动态快捷指令菜单及长按节点三合一预检（免 MITM、零密钥） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Floon-panel.lpx) · [QX](qx/rewrites/tools/loon-panel.snippet) |
| [智能网络环境联动](loon/plugins/tools/network-auto-switch.lpx) | 按 Wi-Fi SSID / 蜂窝自动切换运行模式与策略组，支持切网节点探活与 Failover（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fnetwork-auto-switch.lpx) |
| [DNS 全景体检 (DNS Doctor)](loon/plugins/tools/dns-doctor.lpx) | 调用 Loon 原生 `$dns.query` 与本地 GeoIP/ASN 库并发对比 Default/System/DoH/DoH3/DoQ 延迟与污染（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fdns-doctor.lpx) |
| [运行脉冲定时回传](loon/plugins/tools/pulse-uploader.lpx) | 零快捷指令、免 MITM：每天定时将本机 `reportPulse()` 最小白名单 `{id, st, ts}`（不含正文/昵称/凭据）回传至用户私有 GitHub 仓专用 Issue | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Ftools%2Fpulse-uploader.lpx) · [QX](qx/rewrites/tools/pulse-uploader.snippet) |

---

## 定时签到（27）

<details>
<summary>展开全部 27 项（未内置于主配置，按需单装）</summary>

<br>

| 插件 | 说明 | 导入 |
| --- | --- | --- |
| [apikey.casa](loon/plugins/checkin/apikey-casa-checkin.lpx) | 定时签到与 Token 自动续期（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fapikey-casa-checkin.lpx) · [QX](qx/rewrites/checkin/apikey-casa-checkin.snippet) |
| [B站每日签到](loon/plugins/checkin/bili-checkin.lpx) | 每日任务检查、分享与可选投币，支持扫码或本机填写 Cookie（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fbili-checkin.lpx) · [QX](qx/rewrites/checkin/bili-checkin.snippet) |
| [B站星榜热播推送](loon/plugins/checkin/bili-hot-rank.lpx) | 定时拉取全网热播并推送封面通知（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fbili-hot-rank.lpx) · [QX](qx/rewrites/checkin/bili-hot-rank.snippet) |
| [CalShot](loon/plugins/checkin/calshot-checkin.lpx) | 定时自动打卡 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fcalshot-checkin.lpx) · [QX](qx/rewrites/checkin/calshot-checkin.snippet) |
| [AgentRouter 每日签到](loon/plugins/checkin/agentrouter-checkin.lpx) | AI Coding 公益站：登录即签到领每日 $25 额度，读回余额与到账记录（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fagentrouter-checkin.lpx) · [QX](qx/rewrites/checkin/agentrouter-checkin.snippet) |
| [ChatFlowsAI 多账号签到](loon/plugins/checkin/chatflowsai-checkin.lpx) | 每日先查签到状态，再为可签账号领取额度并续期网页令牌（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fchatflowsai-checkin.lpx) · [QX](qx/rewrites/checkin/chatflowsai-checkin.snippet) |
| [锅圈食汇](loon/plugins/checkin/gqsh-checkin.lpx) | 定时签到与积分任务 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fgqsh-checkin.lpx) · [QX](qx/rewrites/checkin/gqsh-checkin.snippet) |
| [洪泽论坛](loon/plugins/checkin/hongze-checkin.lpx) | 定时签到 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fhongze-checkin.lpx) · [QX](qx/rewrites/checkin/hongze-checkin.snippet) |
| [莱充](loon/plugins/checkin/laichong-checkin.lpx) | 定时签到、视频与分享任务 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Flaichong-checkin.lpx) · [QX](qx/rewrites/checkin/laichong-checkin.snippet) |
| [林夕公益站 (k40)](loon/plugins/checkin/linxi-checkin.lpx) | 双号错峰定时签到、灵台免费砍树分解、近3天智能接桥补签与免费抽奖券消耗（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Flinxi-checkin.lpx) · [QX](qx/rewrites/checkin/linxi-checkin.snippet) |
| [老百姓大药房](loon/plugins/checkin/lkxdyf-checkin.lpx) | 小程序定时签到 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Flkxdyf-checkin.lpx) · [QX](qx/rewrites/checkin/lkxdyf-checkin.snippet) |
| [美团外卖每日领券](loon/plugins/checkin/meituan-coupon-checkin.lpx) | 抓包保存会员领券请求后每日定时直连自动领券 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fmeituan-coupon-checkin.lpx) · [QX](qx/rewrites/checkin/meituan-coupon-checkin.snippet) |
| [一点万象](loon/plugins/checkin/mixc-checkin.lpx) | 定时自动签到 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fmixc-checkin.lpx) · [QX](qx/rewrites/checkin/mixc-checkin.snippet) |
| [蔚来](loon/plugins/checkin/nio-checkin.lpx) | 定时签到与惊喜商城浏览任务 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fnio-checkin.lpx) · [QX](qx/rewrites/checkin/nio-checkin.snippet) |
| [NodeSeek](loon/plugins/checkin/nodeseek-checkin.lpx) | 论坛定时签到，支持随机/保底模式 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fnodeseek-checkin.lpx) · [QX](qx/rewrites/checkin/nodeseek-checkin.snippet) |
| [拼多多打卡签到](loon/plugins/checkin/pdd-checkin.lpx) | 抓包保存百亿补贴打卡请求后每日定时直连自动打卡 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fpdd-checkin.lpx) · [QX](qx/rewrites/checkin/pdd-checkin.snippet) |
| [PingMe](loon/plugins/checkin/pingme-checkin.lpx) | 定时签到与视频奖励 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fpingme-checkin.lpx) · [QX](qx/rewrites/checkin/pingme-checkin.snippet) |
| [轻享AI (gogogo)](loon/plugins/checkin/qingxiang-checkin.lpx) | 多号覆盖全天 8 个锦鲤窗口（auto 自动均摊）、21/23 点双兜底无视失败熔断、智能余额防断签补签（免 MITM） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fqingxiang-checkin.lpx) · [QX](qx/rewrites/checkin/qingxiang-checkin.snippet) |
| [QQ 音乐](loon/plugins/checkin/qqmusic-checkin.lpx) | 绿钻成长值定时签到与凭据刷新 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fqqmusic-checkin.lpx) · [QX](qx/rewrites/checkin/qqmusic-checkin.snippet) |
| [夸克网盘签到](loon/plugins/checkin/quark-drive-checkin.lpx) | 抓包保存签到请求后每日定时直连签到领空间 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fquark-drive-checkin.lpx) · [QX](qx/rewrites/checkin/quark-drive-checkin.snippet) |
| [夸克扫描王签到](loon/plugins/checkin/quark-scan-checkin.lpx) | 精确捕获 `welfare_create` 签到请求后每日定时直连签到 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fquark-scan-checkin.lpx) · [QX](qx/rewrites/checkin/quark-scan-checkin.snippet) |
| [随乐游](loon/plugins/checkin/sly-checkin.lpx) | 公众号定时签到领取时长 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fsly-checkin.lpx) · [QX](qx/rewrites/checkin/sly-checkin.snippet) |
| [淘宝淘金币签到](loon/plugins/checkin/taobao-coin-checkin.lpx) | 抓包保存淘金币签到请求后每日定时直连签到（支持签名过期提示） | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Ftaobao-coin-checkin.lpx) · [QX](qx/rewrites/checkin/taobao-coin-checkin.snippet) |
| [企迈系奶茶合集](loon/plugins/checkin/tea-milk-checkin.lpx) | 霸王茶姬、沪上阿姨、益禾堂、丘大叔、老娘舅等小程序定时签到 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Ftea-milk-checkin.lpx) · [QX](qx/rewrites/checkin/tea-milk-checkin.snippet) |
| [同程旅行签到](loon/plugins/checkin/tongcheng-checkin.lpx) | 抓包保存领福利页请求头，每日直连先查 `todaySign` 再按北京时间自动签到 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Ftongcheng-checkin.lpx) · [QX](qx/rewrites/checkin/tongcheng-checkin.snippet) |
| [WeTalk](loon/plugins/checkin/wetalk-checkin.lpx) | 定时签到与视频奖励 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fwetalk-checkin.lpx) · [QX](qx/rewrites/checkin/wetalk-checkin.snippet) |
| [皖小能与芜湖充换电](loon/plugins/checkin/wxnwhchd-checkin.lpx) | 双小程序定时签到 | [Loon](https://www.nsloon.com/openloon/import?plugin=https%3A%2F%2Fraw.githubusercontent.com%2FLinVireo%2Fios-pc%2Fmain%2Floon%2Fplugins%2Fcheckin%2Fwxnwhchd-checkin.lpx) · [QX](qx/rewrites/checkin/wxnwhchd-checkin.snippet) |

</details>

---

## 使用边界与来源

- 规则与脚本受应用版本及服务端接口变更影响，本机静态与模拟检查不能替代真机实测。
- 受 iOS NetworkExtension 内存上限（~50 MB）约束，含 MitM 的插件请按需单开，避免同时启用大量解密插件。
- 前端会员或状态字段的修改仅影响界面展示，不代表获得服务端实际权益。
- 改写或移植自社区项目的插件均在对应文件头 `#!author` 与脚本注释中保留原作者署名及上游出处。
