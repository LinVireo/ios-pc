/**
 * WPS 纯去推广（仅清理 tiance/docer-api 营销与稻壳推广，严守最小解密面，不触碰账号/VIP/购买接口）
 * Upstream: https://github.com/yisaings/surge/tree/main/wps (Surge -> Loon/QX port, narrowed to promo-only)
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

    done({});
  } catch (_e) {
    done({});
  }
})();
