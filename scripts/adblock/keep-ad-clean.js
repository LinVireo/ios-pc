/**
 * Keep 个人页与底栏净化（将 QX jsonjq-response-body 无损翻译为极轻跨端 JS）
 * Upstream: https://github.com/ZenmoFeiShi/Qx/blob/main/Keep.snippet (2026-04-14)
 */
const url = (typeof $request !== "undefined" && $request && $request.url) || "";
let body = (typeof $response !== "undefined" && $response && $response.body) || "";

const DROP_GROUP_TAGS = new Set(["订单与钱包", "我的团队", "帮助中心"]);
const DROP_COURSE_TABS = new Set(["直播", "会员"]);
const DROP_BOTTOM_TABS = new Set(["商城", "课程", "今日"]);

try {
  const obj = JSON.parse(body);
  if (obj && obj.data) {
    if (/\/athena\/v\d+\/people\/my/.test(url)) {
      delete obj.data.memberInfo;
      if (Array.isArray(obj.data.groupTags)) {
        obj.data.groupTags = obj.data.groupTags.filter(
          (g) => !Array.isArray(g?.tags) || g.tags.every((t) => !DROP_GROUP_TAGS.has(t?.name))
        );
      }
      body = JSON.stringify(obj);
    } else if (/\/config\/v\d+\/basic/.test(url)) {
      const cc = obj.data.coursePageConfigs;
      if (cc && Array.isArray(cc.courseTabs)) {
        cc.courseTabs = cc.courseTabs.filter((t) => !DROP_COURSE_TABS.has(t?.name));
      }
      const bb = obj.data.bottomBarControl;
      if (bb && Array.isArray(bb.tabs)) {
        bb.tabs = bb.tabs.filter((t) => !DROP_BOTTOM_TABS.has(t?.name));
      }
      body = JSON.stringify(obj);
    }
  }
} catch (_e) {}

$done({ body });
