/**
 * 百度网盘精简（去开屏、弹窗、金刚区多余入口与我的页营销/任务/游戏卡）
 * Upstream: https://github.com/yisaings/surge/blob/main/baidupan/baidupan-ad.js (Surge -> Loon/QX port)
 */
(() => {
  const KINGKONG_KEEP = new Set(["相册", "视频", "文档", "音频", "备份", "同步"]);
  const req = globalThis.$request;
  const res = globalThis.$response;
  const done = globalThis.$done;
  const url = (req && req.url) || "";
  const rawBody = (res && res.body) || "";
  if (!url || !rawBody) return done({});

  let body = rawBody;
  try {
    const obj = JSON.parse(rawBody);
    let changed = false;

    if (url.includes("/api/getsyscfg")) {
      if (obj.iphone_splash_cold_bidding_config_area) {
        obj.iphone_splash_cold_bidding_config_area = {};
        changed = true;
      }
      if (obj.iphone_splash_hot_bidding_config_area) {
        obj.iphone_splash_hot_bidding_config_area = {};
        changed = true;
      }
      const area = obj.business_ad_config_area;
      if (area && Array.isArray(area.cfg_list)) {
        const kept = area.cfg_list.filter(
          (n) => n && (n.node_key === "reward_video_alert_config_node" || n.node_key === "reward_video_display_node")
        );
        if (kept.length !== area.cfg_list.length) {
          area.cfg_list = kept;
          changed = true;
        }
      }
      const nta = obj.new_tool_area;
      if (nta && Array.isArray(nta.cfg_list)) {
        for (const node of nta.cfg_list) {
          const raw = node && node.new_tool_all_section;
          if (typeof raw !== "string") continue;
          try {
            const secs = JSON.parse(raw);
            if (Array.isArray(secs)) {
              const filtered = secs.filter((s) => s && s.section_name === "文件工具");
              if (filtered.length !== secs.length) {
                node.new_tool_all_section = JSON.stringify(filtered);
                changed = true;
              }
            }
          } catch (_e) {}
        }
      }
    } else if (url.includes("/act/api/activityentry")) {
      obj.popup_list = [];
      changed = true;
    } else if (url.includes("/api/notice/list")) {
      if (obj.data) {
        obj.data.list = [];
        changed = true;
      }
    } else if (url.includes("/feed/kingkongdistrict")) {
      if (obj.data && Array.isArray(obj.data.data)) {
        const kept = obj.data.data.filter((x) => x && KINGKONG_KEEP.has(x.name));
        if (kept.length !== obj.data.data.length) {
          obj.data.data = kept;
          changed = true;
        }
      }
    } else if (url.includes("/rest/2.0/membership/user") && url.includes("method=usercard")) {
      if (obj.data) {
        obj.data = {};
        changed = true;
      }
    } else if (url.includes("/coins/center/notice")) {
      if (obj.data) {
        obj.data = {};
        changed = true;
      }
    } else if (
      url.includes("/act/v2/gamecenter/gametaskinfo") ||
      url.includes("/act/v2/gamecenter/recommend") ||
      url.includes("/act/v2/gamecenter/gamematerial")
    ) {
      if (obj.data) {
        obj.data = {};
        changed = true;
      }
    } else if (url.includes("/act/v2/gamecenter/historyplay")) {
      if (obj.data) {
        obj.data = [];
        changed = true;
      }
    } else if (url.includes("/api/taskscore/tasklist")) {
      if (obj.result && Array.isArray(obj.result.list)) {
        obj.result.list = [];
        changed = true;
      }
    }

    if (changed) body = JSON.stringify(obj);
  } catch (_e) {}

  done({ body });
})();
