/**
 * WPS 去推广与前端无广状态显示（合并原 wps-promo2.js + wps-vip3.js）
 * Upstream: https://github.com/yisaings/surge/tree/main/wps (Surge -> Loon/QX port)
 */
(() => {
  const req = globalThis.$request;
  const res = globalThis.$response;
  const done = globalThis.$done;
  const url = (req && req.url) || "";
  const rawBody = (res && res.body) || "";
  if (!url || !rawBody) return done({});

  try {
    const o = JSON.parse(rawBody);

    if (url.includes("tiance.wps.cn/") || url.includes("docer-api.wps.cn/")) {
      if (Array.isArray(o.data)) o.data = [];
      if (o.data && typeof o.data === "object" && Array.isArray(o.data.items)) {
        o.data.items = [];
        o.data.total = 0;
      }
      return done({ body: JSON.stringify(o) });
    }

    if (
      url.includes("account.wps.cn/") ||
      url.includes("drive.wps.cn/") ||
      url.includes("vip.wps.cn/") ||
      url.includes("vas.wps.cn/")
    ) {
      if (Array.isArray(o.vips)) {
        const hasWps = o.vips.some((v) => v && v.memberid === 20);
        if (!hasWps) {
          o.vips.push({ enabled: null, expire_time: 4102444800, has_ad: 0, memberid: 20, name: "WPS会员" });
        }
      }
      if (o.vipinfo && typeof o.vipinfo === "object") {
        o.vipinfo.memberid = 20;
        o.vipinfo.name = "WPS会员";
        o.vipinfo.has_ad = 0;
      }
      if (Array.isArray(o.data) && o.data.length > 0 && typeof o.data[0] === "string") {
        const vipPrivileges = [
          "pdf_convert", "pdf_edit", "pdf_sign", "pdf_compress", "pdf_merge", "pdf_split",
          "pdf_watermark", "pdf_ocr", "no_ad", "ocr", "translate", "doc_merge", "doc_split",
          "ai_write", "ai_translate", "cloud_space_vip", "file_recovery", "doc_roaming_vip",
        ];
        for (const p of vipPrivileges) {
          if (!o.data.includes(p)) o.data.push(p);
        }
      }
      if (o.data && Array.isArray(o.data.merchandises)) {
        const hasWps = o.data.merchandises.some((m) => m && (m.sku_key === "20" || m.name === "WPS会员"));
        if (!hasWps) {
          const now = o.data.server_time || Math.floor(Date.now() / 1000);
          o.data.merchandises.push({
            sku_key: "20",
            effect_time: now,
            expire_time: 4102444800,
            name: "WPS会员",
            type: "vip",
          });
        }
      }
      return done({ body: JSON.stringify(o) });
    }

    done({});
  } catch (_e) {
    done({});
  }
})();
