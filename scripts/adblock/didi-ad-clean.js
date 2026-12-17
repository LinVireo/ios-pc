/**
 * 滴滴出行精简（首页仅保留叫车服务，我的页去营销卡，去开屏弹窗）
 * Upstream: https://github.com/yisaings/surge/blob/main/didi/didi-ad.js (Surge -> Loon/QX port)
 */
(() => {
  const req = globalThis.$request;
  const res = globalThis.$response;
  const done = globalThis.$done;
  const url = (req && req.url) || "";
  const rawBody = (res && res.body) || "";
  if (!url || !rawBody) return done({});

  let obj;
  try {
    obj = JSON.parse(rawBody);
  } catch (_e) {
    return done({});
  }
  if (!obj || !obj.data) return done({});

  const data = obj.data;

  if (url.includes("/homepage/v1/core")) {
    const nav = data.disorder_cards && data.disorder_cards.top_nav_list;
    if (nav && nav.data && Array.isArray(nav.data.top_nav_info)) {
      nav.data.top_nav_info = nav.data.top_nav_info.filter((n) => n && n.nav_id === "chu_xing");
    }
    const navList = data.order_cards && data.order_cards.nav_list_card;
    if (navList && Array.isArray(navList.data)) {
      const keepNav = new Set(["dache_anycar", "carmate", "driverservice", "yuancheng", "pincheche"]);
      navList.data = navList.data.filter((n) => n && keepNav.has(n.nav_id));
    }
  } else if (url.includes("/homepage/v1/other/fast")) {
    const dc = data.disorder_cards || {};
    const oc = data.order_cards || {};
    for (const k of ["communicate_card", "riding_code_card", "scan_card"]) delete dc[k];
    for (const k of ["marketing_card", "super_banner_card", "car_owner_widget_card", "guess_card"]) {
      delete oc[k];
      delete dc[k];
    }
  } else if (url.includes("/homepage/v1/other/slow")) {
    const oc2 = data.order_cards || {};
    delete oc2.new_loss_banner_card;
  } else if (url.includes("/common/v5/usercenter/layout")) {
    const inst = data.instances || {};
    delete inst.center_marketing_card;
    delete inst.center_member_card;
    if (data.layout && Array.isArray(data.layout.order)) {
      const dropOrder = new Set(["center_member_card", "center_marketing_card", "enterprise-service-card_center"]);
      data.layout.order = data.layout.order.filter((x) => !dropOrder.has(x));
    }
    const tool = inst.center_tool_card;
    if (tool && Array.isArray(tool.data)) {
      const keepTool = new Set(["shoucangjia", "didizhifu", "ditufankui"]);
      for (const group of tool.data) {
        if (group && Array.isArray(group.data)) {
          group.data = group.data.filter((it) => keepTool.has((it && it.content_data && it.content_data.nav_id) || ""));
        }
      }
    }
    const wallet = inst.center_wallet_finance_card;
    if (wallet && wallet.data && Array.isArray(wallet.data.view_info)) {
      wallet.data.view_info = wallet.data.view_info.filter(
        (v) => v && (v.title === "优惠卡券" || v.title === "账单月结")
      );
    }
    const widgets = inst.center_widget_list;
    if (widgets && Array.isArray(widgets.data)) {
      for (const group of widgets.data) {
        if (group && Array.isArray(group.data)) {
          group.data = group.data.filter((it) =>
            String((it && it.content_data && it.content_data.link) || "").includes("safety_shield")
          );
        }
      }
    }
  } else if (url.includes("/resapi/activity/mget")) {
    if (data.pas_start_page) data.pas_start_page = [];
    if (data.pas_notice_webview) data.pas_notice_webview = [];
  } else {
    return done({});
  }

  done({ body: JSON.stringify(obj) });
})();
