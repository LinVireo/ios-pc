/**
 * 什么值得买去红包、横幅、开屏广告与悬浮挂件
 * Upstream: https://github.com/yisaings/surge/blob/main/smzdm/smzdm-ad.js (Surge -> Loon/QX port)
 */
(() => {
  const req = globalThis.$request;
  const res = globalThis.$response;
  const done = globalThis.$done;
  const url = (req && req.url) || "";
  const rawBody = (res && res.body) || "";
  if (!url || !rawBody) return done({});

  try {
    const obj = JSON.parse(rawBody);
    if (url.includes("/v3/home") && obj.data && Array.isArray(obj.data.component)) {
      obj.data.component = obj.data.component.filter(
        (c) => c && c.zz_type !== "hongbao" && c.zz_type !== "banner" && c.zz_type !== "yixing_banner"
      );
    } else if (url.includes("/home/list") && obj.data) {
      if (Array.isArray(obj.data.banner_v2)) {
        obj.data.banner_v2 = obj.data.banner_v2.filter(
          (b) => b && !("hongbao" in b) && String(b.cell_type) !== "23003"
        );
        for (const b of obj.data.banner_v2) {
          if (b && Array.isArray(b.rows)) {
            b.rows = b.rows.filter((r) => r && r.title !== "天天领券" && r.title !== "外卖红包");
          }
        }
      }
      if (Array.isArray(obj.data.rows)) {
        obj.data.rows = obj.data.rows.filter(
          (r) => r && r.promotion_name !== "今日好券" && r.promotion_name !== "占位样式"
        );
      }
    } else if (url.includes("/preload/") && obj.data && Array.isArray(obj.data.article_link_list)) {
      obj.data.article_link_list = obj.data.article_link_list.filter(
        (l) => !String((l && l.direct_link_type) || "").startsWith("hongbao")
      );
    } else if (url.includes("detail_modul/user_related_modul") && obj.data) {
      delete obj.data.super_coupon;
    } else if (url.includes("/detail/") && obj.data && Array.isArray(obj.data.article_link_list)) {
      obj.data.article_link_list = obj.data.article_link_list.filter(
        (l) => !String((l && l.direct_link_type) || "").startsWith("hongbao")
      );
    } else if (url.includes("user-api.smzdm.com/vip") && obj.data) {
      obj.data.featured_activitys = [];
      obj.data.big_banner = [];
    } else if (url.includes("app-api.smzdm.com/util/loading") && Array.isArray(obj.data)) {
      obj.data = obj.data.filter((it) => it && it.is_show_ad !== "1");
    } else if (url.includes("/sou/filter/tags/hot_tags") && obj.data) {
      obj.data.hongbao = null;
    } else if (url.includes("/util/update") && obj.data) {
      obj.data.widget = [];
    } else {
      return done({});
    }
    done({ body: JSON.stringify(obj) });
  } catch (_e) {
    done({});
  }
})();
