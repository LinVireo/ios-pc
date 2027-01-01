/**
 * 微信读书精简（去除底部小红点、小圈子入口、阅读页评论/分享数字与发现流干扰项）
 * Upstream: https://github.com/Maasea/sgmodule/blob/master/Script/WeRead/weread.js (Surge -> Loon/QX port)
 */
(() => {
  const req = globalThis.$request;
  const res = globalThis.$response;
  const done = globalThis.$done;
  const url = (req && req.url) || "";
  const rawBody = (res && res.body) || "";
  if (!url) return done({});

  const parseJson = () => {
    try {
      return rawBody ? JSON.parse(rawBody) : null;
    } catch (_e) {
      return null;
    }
  };

  let resp = null;

  if (url.includes("book/readingstat")) {
    resp = {
      friendFinishReadingCount: 0,
      markedStatus: 1,
      friendReadingCount: 0,
      friendNotFollowingCount: 0,
      readingUsers: [],
      recommendUsers: [],
      isReading: 0,
      readingCount: 0,
      finishReadingCount: 0,
      todayReadingCount: 0,
    };
  } else if (url.includes("book/readingStat")) {
    resp = {
      friendFinishReadingCount: 0,
      mixReadingUsers: [],
      friendReadingCount: 0,
      friendNotFollowingCount: 0,
      recommendUsers: [],
      isReading: 0,
      readingCount: 0,
      finishReadingCount: 0,
      todayReadingCount: 0,
    };
  } else if (url.includes("book/chapterReview")) {
    resp = { synckey: 0, shareCount: 0 };
  } else if (url.includes("groups/readerEntrance")) {
    resp = { synckey: Math.floor(Date.now() / 1000), hasGroup: 0 };
  } else if (url.includes("review/list")) {
    resp = {
      refUsers: [],
      hasMore: 0,
      totalCount: 0,
      removed: [],
      columns: [],
      atUsers: [],
      reviews: [],
    };
  } else if (url.includes("discoverfeed/new")) {
    resp = parseJson();
    if (resp && Array.isArray(resp.data)) {
      resp.data = resp.data.filter((item) => item && item.type !== 2);
    }
  } else if (url.includes("discoverfeed/get")) {
    resp = parseJson();
    if (resp) {
      if (Array.isArray(resp.removed)) {
        resp.removed.push("63", "dailybooklist");
        resp.updated = 1;
      }
      if (Array.isArray(resp.updatedNewRawItemIds)) {
        resp.updatedNewRawItemIds = resp.updatedNewRawItemIds.filter((item) => item === "26");
      }
      if (Array.isArray(resp.items)) {
        resp.items = resp.items.filter((item) => item && item.rawItemId === 26);
      }
    }
  } else if (url.includes("user/profile")) {
    resp = parseJson();
    if (resp) {
      resp.showMedal = 0;
      resp.showReview = 0;
      resp.canExchangeDay = 0;
      resp.exchangeMsg = "";
    }
  } else if (url.includes("mobileSync")) {
    resp = parseJson();
    if (resp) {
      resp.discover = false;
      resp.discoverFeed = 0;
      resp.browseUpdate = 0;
      resp.notifCount = 0;
      resp.storyfeed = 0;
      resp.storyfeedUpdated = 0;
      resp.readingExchange = 0;
      resp.friendReviewUpdate = 0;
    }
  }

  if (resp) done({ body: JSON.stringify(resp) });
  else done({});
})();
