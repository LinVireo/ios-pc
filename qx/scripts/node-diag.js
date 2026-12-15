/**
 * QX event-interaction 节点出口快速诊断脚本
 * 用法：在 [task_local] 配置 event-interaction 后，于策略组长按触发
 */

const policyName = $environment.params || "Proxy";

$task.fetch({
  url: "http://ip-api.com/json/?lang=zh-CN",
  opts: { policy: policyName },
  timeout: 6000,
}).then(
  (resp) => {
    try {
      const data = JSON.parse(resp.body || "{}");
      const title = "出口诊断 · " + policyName;
      const subtitle = [data.country, data.city, data.isp].filter(Boolean).join(" / ") || "未知位置";
      const detail = "IP: " + (data.query || "N/A") + "\nAS: " + (data.as || "N/A");
      $done({ title, content: subtitle + "\n" + detail });
    } catch (e) {
      $done({ title: "出口诊断 · " + policyName, content: "响应解析失败: " + e.message });
    }
  },
  (reason) => {
    $done({ title: "出口诊断 · " + policyName, content: "请求失败: " + (reason && reason.error ? reason.error : String(reason)) });
  }
);
