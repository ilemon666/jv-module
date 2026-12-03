// user.jv.js v1.0.1
// JVID 影片目录 + 点播：目录来自你自己的服务（JVID 公开 API），点播走云端转存。
// 服务地址不在文件里写死，装好后在模块设置里的“服务地址”自己填一次
// （你的 Worker 地址）；填好打开一次列表，地址就记住了，详情页直接用。
// v1.0.0（2026-12-03）：
//  - 4 个分区拆成 4 个独立的列表模块（最新上架 / COS·动漫游戏 / COS·制服 /
//    单人视频），各有自己的 functionName，底层共用一个 loadSection。
//    不要把分区做成 enumeration 参数，客户端不会把下拉显示成单独的栏。
//  - 只做影片：目录只上带影片的（Vids 完整影片 + 带真视频的 Pics），
//    纯写真不进目录；誘影官方短片（4–5 分钟）也不进。
//  - 详情只看，点播放才下载：loadDetail 只调 /scene + /stream?peek=1
//    （只读，只查库）。ready 才挂 videoUrl；没 ready 就不挂，简介末尾
//    加一行 peek 到的实时状态。播放只走 loadResource（调写路径 /stream）。
//  - loadResource 只认自家编号（jv:）：Rex 开详情页会问遍所有已装流模块，
//    别家链接进来直接拒，不问 Worker、不触发任何下载。抄 Watch v1.3.1。
//  - 磁力走 Sukebei：Worker 搜 "JVID + 模特名"，再按标题词重叠打分挑最优。
//  - 播放地址每次都挂新鲜时间戳：直链是签名的、约 2 天过期，播放器会把
//    解析后的直链缓存下来第二天接着用，过期就显示失效。地址每次都不一样，
//    播放器每次都重新走 /playback 拿新鲜直链，不会用旧的。
//  - 存储 API 是 Widget.storage.get/set，不是 getItem/setItem（后者不存在）。

var WidgetMetadata = {
  id: "user.jv",
  title: "JV",
  version: "1.0.1",
  requiredVersion: "0.0.7",
  description: "JVID 影片目录 + 点播",
  globalParams: [
    { name: "serviceBase", title: "服务地址（Worker 地址）", type: "input", value: "" },
  ],
  modules: [
    {
      id: "latest", title: "最新上架", functionName: "loadLatest", cacheDuration: 21600,
      params: [
        { name: "page", title: "页码", type: "page" },
      ],
    },
    {
      id: "cos_anime", title: "COS·动漫游戏", functionName: "loadCosAnime", cacheDuration: 43200,
      params: [
        { name: "page", title: "页码", type: "page" },
      ],
    },
    {
      id: "cos_uniform", title: "COS·制服", functionName: "loadCosUniform", cacheDuration: 43200,
      params: [
        { name: "page", title: "页码", type: "page" },
      ],
    },
    {
      id: "solo", title: "单人视频", functionName: "loadSolo", cacheDuration: 43200,
      params: [
        { name: "page", title: "页码", type: "page" },
      ],
    },
    { id: "loadResource", title: "播放资源", functionName: "loadResource", type: "stream", cacheDuration: 10 },
  ],
  search: {
    id: "search", title: "搜索", functionName: "search",
    params: [
      { name: "keyword", title: "关键词", type: "input", value: "" },
      { name: "page", title: "页码", type: "page" },
    ],
  },
};

function base(params) {
  var b = String((params && params.serviceBase) || "").trim().replace(/\/+$/, "");
  if (!b) throw new Error("先在模块设置里填服务地址（你的 Worker 地址）");
  if (!/^https?:\/\//.test(b)) throw new Error("服务地址要以 http:// 或 https:// 开头");
  return b;
}
// 播放地址每次都挂个新鲜时间戳：直链是签名的、约 2 天过期，播放器
// 会把解析后的直链缓存下来第二天接着用，过期就显示失效。地址每次都不一样，
// 播放器就认成新地址、重新走 /playback 拿新鲜直链，不会用旧的。
function freshPlayUrl(u) {
  u = String(u || "");
  if (!u) return u;
  var sep = u.indexOf("?") >= 0 ? "&" : "?";
  return u + sep + "t=" + Date.now();
}
// 日期缩短防截断：2026-11-28 → 11-28（年份在详情页 releaseDate 里还有）。
function shortDate(d) {
  var s = String(d || "");
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  return m ? m[2] + "-" + m[3] : s;
}
function toItem(c) {
  var sub = (c.modelName || c.model || "") + (c.date ? " · " + shortDate(c.date) : "");
  return {
    id: c.id, type: "url", link: c.url || c.id,
    title: c.title || "",
    subtitle: sub, description: (c.duration ? "影片 · " + c.duration : "影片"),
    posterPath: c.poster || "",
    releaseDate: c.date || "",
  };
}
async function getJson(url) {
  var r = await Widget.http.get(url);
  var d = r && r.data;
  if (typeof d === "string") {
    try { d = JSON.parse(d); } catch (e) { throw new Error("服务返回的不是 JSON"); }
  }
  if (!d || typeof d !== "object") throw new Error("服务返回为空");
  if (d.ok === false) throw new Error(d.error || "服务报错");
  return d;
}

// 4 个分区共用一个加载器，只换 section；各模块的 functionName 不同，
// 客户端才会把它们当成 4 个单独的行显示。
async function loadSection(params, section) {
  var b = base(params);
  try { Widget.storage.set("serviceBase", b); } catch (e) {}
  var page = parseInt(params.page || "1", 10);
  if (isNaN(page) || page < 1) page = 1;
  var url = b + "/catalog?section=" + encodeURIComponent(section) + "&page=" + page;
  var d = await getJson(url);
  if (!Array.isArray(d.items)) throw new Error("服务没给目录");
  if (!d.items.length) throw new Error("这一分区下暂无内容");
  return d.items.map(toItem);
}

async function loadLatest(params) {
  return loadSection(params, "latest");
}

async function loadCosAnime(params) {
  return loadSection(params, "cos_anime");
}

async function loadCosUniform(params) {
  return loadSection(params, "cos_uniform");
}

async function loadSolo(params) {
  return loadSection(params, "solo");
}

// 失败占位卡：/stream 没给流的时候，不留空白“未加载到相关资源”，
// 而是在简介最前面写清状态 + 下一步。旧服务没给 code/message/nextStep 时用本地文案兜底。
function statusCard(s) {
  var message = s.message;
  var nextStep = s.nextStep;
  if (!message) {
    if (s.status === "downloading") message = "正在转存云端。";
    else if (s.status === "not_found") message = "没找到这部的磁力。";
    else if (s.status === "error") message = "服务出错了。";
  }
  if (!nextStep) {
    if (s.status === "downloading") nextStep = "约 2–5 分钟后重新打开本页就播。";
    else if (s.status === "not_found") nextStep = "可以换个标题再搜，或等种子出现。";
    else if (s.status === "error") nextStep = "稍后再点一次。";
  }
  return "状态：" + (message || "未知状态。") + "\n下一步：" + (nextStep || "稍后再点一次。");
}

// 详情页简介里的转存提示：按 peek 到的实时状态写实话，不写静态假话。
function detailHint(s) {
  var st = String((s && s.status) || "");
  if (st === "downloading") {
    return "状态：正在转存云端，打开本页时已开始。\n下一步：约 2–5 分钟后重新打开本页就播。";
  }
  if (st === "not_started") {
    // 注意：详情页只看不下，打开本页并不会开始转存；只有点播放才会去找磁力。
    // 而且 Sukebei 不是每部都有种子——没种子的点播放会提示找不到磁力。
    return "状态：还没开始转存。\n下一步：点播放开始转存；Sukebei 没有这部种子的话，会提示找不到磁力。";
  }
  return statusCard(s);
}

// 诊断卡：把 /health 的 JSON 翻译成一眼能看懂的卡片。
function diagCard(h) {
  var pik = h.pikpak === "ok" ? "正常"
    : h.pikpak === "auth_failed" ? "已失效（打开 /oauth/start 重新授权）" : "异常";
  var libCount = (h.lib && typeof h.lib.count === "number") ? h.lib.count + " 部" : "未知";
  var upd = "";
  if (h.lib && h.lib.updatedAt) {
    var d = new Date(h.lib.updatedAt);
    upd = "（更新于 " + d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0")
      + " " + String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0") + "）";
  }
  var lines = "版本：" + (h.version || "?")
    + "\nPikPak 登录：" + pik
    + "\n库索引：" + libCount + upd;
  return {
    id: "diag:health", type: "url", link: "diag:health",
    title: "服务状态" + (h.pikpak === "ok" ? " · 正常" : " · 有问题"),
    subtitle: "PikPak 登录" + (h.pikpak === "ok" ? "正常" : "已失效") + " · 库 " + libCount,
    description: lines, posterPath: "", releaseDate: "",
  };
}

async function search(params) {
  var b = base(params);
  try { Widget.storage.set("serviceBase", b); } catch (e) {}
  var kw = String(params.keyword || "").trim();
  if (!kw) return [];
  // 魔法词：搜“检测”不搜片，直接出健康卡。
  if (kw === "检测" || kw === "诊断" || kw === "访问检测") {
    var h = await getJson(b + "/health");
    return [diagCard(h)];
  }
  var page = parseInt(params.page || "1", 10);
  if (isNaN(page) || page < 1) page = 1;
  var url = b + "/search?q=" + encodeURIComponent(kw) + "&page=" + page;
  var d = await getJson(url);
  if (!Array.isArray(d.items)) throw new Error("服务没给搜索结果");
  if (!d.items.length) throw new Error("没搜到“" + kw + "”（试试只搜模特名或片名的一部分）");
  return d.items.map(toItem);
}

async function loadDetail(link) {
  // loadDetail 只收到 link 字符串；服务地址从模块设置里读不到，这里先从缓存里取
  // （打开一次列表时存的）；取不到就提示先打开列表。
  var b = Widget.storage.get("serviceBase") || "";
  if (!b) throw new Error("先打开一次最新上架列表（服务地址存在模块设置里），再点详情");
  b = b.replace(/\/+$/, "");
  // 诊断卡点进来：直接显示健康卡，不走 /scene。
  if (link === "diag:health") {
    var h = await getJson(b + "/health");
    return diagCard(h);
  }
  // 模特作品页：link 形如 model:<名字> 或 model:<名字>:<页码>，点详情页的模特卡进来。
  // v1 用搜索实现（/search?q=<模特名>，只返回她的影片）。
  if (link.indexOf("model:") === 0) {
    return await loadModelPage(b, link);
  }
  var d = await getJson(b + "/scene?u=" + encodeURIComponent(link));
  var dur = String(d.duration || "");
  var item = {
    id: d.id || link, type: "url", link: d.url || link,
    title: d.title || "",
    subtitle: (d.modelName || d.model || "")
      + (d.date ? " · " + shortDate(d.date) : "")
      + (dur ? " · " + dur : "")
      + " · 影片",
    description: d.description || "",
    posterPath: d.poster || "",
    backdropPath: d.poster || "",
    releaseDate: d.date || "",
  };
  // tags 做成 genreItems（官网 tags，已翻成中文）；没有 tags 就不填。
  if (Array.isArray(d.tags) && d.tags.length) {
    item.genreItems = d.tags.map(function (t) {
      return { id: String(t), title: String(t) };
    });
  }
  // 模特放 peoples。avatar 用封面。点下去走 loadModelPage（model: 链接）。
  var mName = String(d.modelName || d.model || "").trim();
  if (mName) {
    item.peoples = [{
      id: "model:" + mName, link: "model:" + mName,
      title: mName,
      avatar: d.poster || "", role: "模特",
    }];
  }
  // 详情只看不下：只调只读 peek 看这部在云端好了没，绝不调无 peek 的
  // /stream（那会触发新片转存）。ready 才挂 videoUrl；没 ready 就不挂，
  // 在简介末尾加一行 peek 到的实时状态。peek 查不到也不影响详情页本身。
  try {
    var s = await getJson(b + "/stream?u=" + encodeURIComponent(link) + "&peek=1");
    if (s.status === "ready" && Array.isArray(s.streams) && s.streams.length) {
      var u = String(s.streams[0].url || "");
      if (u.charAt(0) === "/") u = b + u;
      item.videoUrl = freshPlayUrl(u);
      if (s.streams[0].name) item.subtitle = item.subtitle + " · " + s.streams[0].name;
    } else if (s.status) {
      item.description = (item.description ? item.description + "\n" : "")
        + detailHint(s);
    }
  } catch (e) { /* peek 查不到不影响详情页，播放时再由 loadResource 查 */ }
  // 相似作品：只放她别的作品，不再把模特卡放进 relatedItems。
  // 查不到也不影响详情页本身（try 包住）。
  try {
    if (mName) {
      var mCat = await getJson(b + "/search?q=" + encodeURIComponent(mName) + "&page=1");
      if (mCat && Array.isArray(mCat.items) && mCat.items.length) {
        var rel = [];
        for (var ri = 0; ri < mCat.items.length && rel.length < 9; ri++) {
          var rc = mCat.items[ri];
          if (String(rc.url || rc.id || "") === String(d.url || link)) continue;
          rel.push(toItem(rc));
        }
        if (rel.length) item.relatedItems = rel;
      }
    }
  } catch (e) { /* 相似作品失败不影响详情页 */ }
  return item;
}

// 模特作品页：返回一个作品列表页，20 部一页，多了在末尾挂一个“下一页”接着翻。
// link 形如 model:<名字> 或 model:<名字>:<页码>。v1 用搜索实现。
async function loadModelPage(b, link) {
  var parts = String(link).split(":");
  var name = (parts[1] || "").trim();
  var page = parseInt(parts[2] || "1", 10);
  if (!name) throw new Error("模特不存在");
  if (isNaN(page) || page < 1) page = 1;
  var d = await getJson(b + "/search?q=" + encodeURIComponent(name) + "&page=" + page);
  if (!Array.isArray(d.items) || !d.items.length) throw new Error("这个模特还没有作品");
  var total = d.total || d.items.length;
  var pages = Math.max(1, Math.ceil(total / 20));
  var kids = d.items.map(toItem);
  if (page < pages) {
    kids.push({
      id: "model:" + name + ":" + (page + 1), type: "url",
      link: "model:" + name + ":" + (page + 1),
      title: "下一页 ›", subtitle: "第 " + (page + 1) + " 页 / 共 " + pages + " 页",
      posterPath: "", releaseDate: "",
    });
  }
  return {
    id: "model:" + name, type: "url", mediaType: "albumList", link: link,
    title: name,
    subtitle: "共 " + total + " 部" + (pages > 1 ? " · 第 " + page + " / " + pages + " 页" : ""),
    posterPath: (d.items[0] && d.items[0].poster) || "",
    releaseDate: "",
    childItems: kids,
  };
}

async function loadResource(params) {
  var b = base(params);
  var link = String(params.link || params.id || "");
  if (!link) throw new Error("没有影片地址");
  // 只认自家编号：Rex 开详情页会问遍所有已装流模块，别家链接进来直接拒，
  // 不问 Worker、不触发任何下载。抄 Watch v1.3.1 / comet-lite v1.1.2。
  if (link.indexOf("jv:") !== 0) throw new Error("这部不是 JV 的影片，JV 找不到流");
  // 把服务地址记下来给 loadDetail 用（它收不到 params）
  try { Widget.storage.set("serviceBase", b); } catch (e) {}
  var url = b + "/stream?u=" + encodeURIComponent(link);
  var d = await getJson(url);
  if (d.status === "ready" && Array.isArray(d.streams) && d.streams.length) {
    return d.streams.map(function (s) {
      var u = String(s.url || "");
      if (u.charAt(0) === "/") u = b + u;
      return {
        name: s.name || "云端",
        url: freshPlayUrl(u),
        description: s.description || "",
        behaviorHints: s.behaviorHints || {},
      };
    });
  }
  // 非 ready 就 throw（占位流卡 Rex 不渲染，没用，抄 Watch v1.3.3 的回滚结论）。
  if (d.status) throw new Error(statusCard(d));
  throw new Error("服务没给出流。");
}
