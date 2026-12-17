/**
 * 携程去广告（仅清空 tripAds 广告位，预订与交易接口不动）
 * Upstream: https://github.com/yisaings/surge/blob/main/ctrip/ctrip-ad.js (Surge -> Loon/QX port)
 */
(() => {
  const req = globalThis.$request;
  const res = globalThis.$response;
  const done = globalThis.$done;
  const url = (req && req.url) || "";
  const rawBody = (res && res.body) || "";
  if (!url || !rawBody) return done({});

  if (url.includes("m.ctrip.com/restapi/soa2/") && url.includes("/json/tripAds")) {
    try {
      const obj = JSON.parse(rawBody);
      if (obj && Array.isArray(obj.seats)) {
        obj.seats = [];
        return done({ body: JSON.stringify(obj) });
      }
    } catch (_e) {}
  }

  done({});
})();
