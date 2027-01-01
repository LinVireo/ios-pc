/**
 * 百度贴吧 JSON 响应净化（合并原 tieba-shop / tieba-album / tieba-profile / tieba-sync）
 * Upstream: https://github.com/yisaings/surge/tree/main/tieba (Surge -> Loon/QX port)
 */
(() => {
  const req = globalThis.$request;
  const res = globalThis.$response;
  const done = globalThis.$done;
  const url = (req && req.url) || "";
  const body = (res && res.body) || "";
  const passthrough = () => done({});

  if (typeof body !== "string" || !body || body.charAt(0) !== "{") return passthrough();

  let obj;
  try {
    obj = JSON.parse(body);
  } catch (_e) {
    return passthrough();
  }

  let changed = false;

  if (url.includes("/c/f/frs/frsBottom")) {
    if (Array.isArray(obj.area_data)) {
      const akeep = [];
      for (const a of obj.area_data) {
        let hasShop = false;
        if (a && Array.isArray(a.card_data)) {
          for (const cd of a.card_data) {
            if (cd && cd.data && cd.data.shop_info) {
              hasShop = true;
              break;
            }
          }
        }
        const isChat = Boolean(a && a.area_type === "chat-channel-card");
        if (hasShop || isChat) {
          changed = true;
          continue;
        }
        akeep.push(a);
      }
      obj.area_data = akeep;
    }
    if (obj.card_activity && typeof obj.card_activity === "object") {
      if (Array.isArray(obj.card_activity.small_card) && obj.card_activity.small_card.length > 0) {
        obj.card_activity.small_card = [];
        changed = true;
      }
      if (Array.isArray(obj.card_activity.area_data) && obj.card_activity.area_data.length > 0) {
        obj.card_activity.area_data = [];
        changed = true;
      }
    }
    if (obj.frs_bottom && obj.frs_bottom.frs_chatroom) {
      obj.frs_bottom.frs_chatroom = {};
      changed = true;
    }
    const walk = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item);
        return;
      }
      const shop = node.shop_info;
      if (shop && typeof shop === "object" && Array.isArray(shop.goods_list) && shop.goods_list.length > 0) {
        shop.goods_list = [];
        changed = true;
      }
      for (const k of Object.keys(node)) walk(node[k]);
    };
    walk(obj);
  } else if (url.includes("/c/f/forum/getForumAlbum")) {
    if (Array.isArray(obj.forum_album) && obj.forum_album.length > 0) {
      obj.forum_album = [];
      changed = true;
    }
  } else if (url.includes("/c/u/user/profile")) {
    const DROP_NAMES = new Set(["去赚贴贝", "做任务赚贴贝", "兑换商城", "印记中心", "游戏大厅"]);
    const dropNames = (arr) =>
      arr.filter((it) => {
        const nm = (it && (it.short_name || it.name || it.title)) || "";
        if (DROP_NAMES.has(nm)) {
          changed = true;
          return false;
        }
        return true;
      });

    if (Array.isArray(obj.custom_grid)) {
      obj.custom_grid = dropNames(obj.custom_grid);
    }
    if (Array.isArray(obj.zone_info)) {
      const zkeep = [];
      for (const z of obj.zone_info) {
        if (!z) continue;
        if (z.type === "commerce" || z.type === "game" || z.type === "banner") {
          changed = true;
          continue;
        }
        if (z.type === "common_func" && z.common_func) {
          if (Array.isArray(z.common_func.common_func_other_new)) {
            z.common_func.common_func_other_new = dropNames(z.common_func.common_func_other_new);
          }
          if (Array.isArray(z.common_func.common_func_other)) {
            z.common_func.common_func_other = dropNames(z.common_func.common_func_other);
          }
        }
        zkeep.push(z);
      }
      if (changed) obj.zone_info = zkeep;
    }
    for (const k of ["finance_tab", "duxiaoman", "duxiaoman_entry", "namoaixud_entry"]) {
      if (obj[k]) {
        obj[k] = {};
        changed = true;
      }
    }
    if (Array.isArray(obj.recom_naws_list) && obj.recom_naws_list.length > 0) {
      obj.recom_naws_list = [];
      changed = true;
    }
  } else if (url.includes("/c/s/sync")) {
    const keepRecommend = (arr) => arr.filter((it) => it && (it.tab_name === "推荐" || it.tab_code === "recommend"));
    if (Array.isArray(obj.index_tab_info)) {
      const ni = keepRecommend(obj.index_tab_info);
      if (ni.length !== obj.index_tab_info.length) {
        obj.index_tab_info = ni;
        changed = true;
      }
    }
    if (Array.isArray(obj.new_index_tab_info)) {
      const nn = keepRecommend(obj.new_index_tab_info);
      if (nn.length !== obj.new_index_tab_info.length) {
        obj.new_index_tab_info = nn;
        changed = true;
      }
    }
    const keepNavi = (dict) => {
      const keep = {};
      for (const k of Object.keys(dict)) {
        if (k === "推荐" || k === "侧边栏" || k === "关注") keep[k] = dict[k];
        else changed = true;
      }
      return keep;
    };
    if (obj.top_level_navi && typeof obj.top_level_navi === "object") {
      obj.top_level_navi = keepNavi(obj.top_level_navi);
    }
    if (obj.new_top_level_navi && typeof obj.new_top_level_navi === "object") {
      obj.new_top_level_navi = keepNavi(obj.new_top_level_navi);
    }
  }

  if (changed) done({ body: JSON.stringify(obj) });
  else passthrough();
})();
