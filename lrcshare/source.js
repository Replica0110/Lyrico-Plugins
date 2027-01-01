// LrcShare × Lyrico 插件入口
// 数据源：https://api.lrcshare.com（匿名调用，无需鉴权）
// 流程：searchSongs 拿列表（可逐首补全元数据）→ getLyrics 解析 LRC
// 省请求：先拉全库目录快照（24h 缓存）做本地负向预过滤，库里没有的歌 0 请求直接返回空

import { LrcShare } from "./lib/01_api.js";
import { parseLrc } from "./lib/02_lyrics.js";

/** 调 /v1/search?type=song，返回原始 items */
function searchApiSongs(keyword, page, pageSize, config) {
  var offset = (Math.max(1, page) - 1) * pageSize;
  var response = LrcShare.get("/search", {
    keyword: keyword,
    type: "song",
    limit: pageSize,
    offset: offset
  }, config);
  return (response.data && response.data.items) || [];
}

/** 调 /v1/search?type=song 结构化查询（title × artist AND，均含别名匹配），返回原始 items */
function searchApiSongsStructured(title, artist, page, pageSize, config) {
  var offset = (Math.max(1, page) - 1) * pageSize;
  var response = LrcShare.get("/search", {
    type: "song",
    title: title,
    artist: artist,
    limit: pageSize,
    offset: offset
  }, config);
  return (response.data && response.data.items) || [];
}

/**
 * 「歌名 艺术家」组合关键词搜索。
 * Lyrico 只给一坨拼接字符串（title 在前 artist 在后），keyword 整串模糊匹配接不住复合词：
 * 1) 整串先按 keyword 模糊搜（艺术家名/别名已在匹配范围，单字段命中场景直接解决）
 * 2) 0 条且含空格时，按「前段=歌名 后段=艺术家」穷举切分点，调结构化查询
 *    ?title=前段&artist=后段（服务端 AND 精确匹配），首个有结果的切分即目标
 * 3) 全部落空返回空
 */
function searchCombined(keyword, page, pageSize, config) {
  var items = searchApiSongs(keyword, page, pageSize, config);
  if (items.length > 0) return items;
  if (!/\s/.test(keyword)) return items;

  var tokens = keyword.split(/\s+/);
  var maxSplit = Math.min(tokens.length - 1, 6); // 词过多时限制切分数，控制请求次数
  for (var i = 1; i <= maxSplit; i++) {
    items = searchApiSongsStructured(tokens.slice(0, i).join(" "), tokens.slice(i).join(" "), page, pageSize, config);
    if (items.length > 0) return items;
  }
  return [];
}

/** API 摘要项 → Lyrico song 对象 */
function mapSong(item, request) {
  var album = item.album || {};
  var coverUrl = album.cover || "";
  var separator = request.separator || "/";
  var artist = (Array.isArray(item.artists) ? item.artists : [])
    .map(function (a) { return a.name || ""; })
    .filter(function (n) { return n; })
    .join(separator);
  var albumArtist = (Array.isArray(album.artists) ? album.artists : [])
    .map(function (a) { return a.name || ""; })
    .filter(function (n) { return n; })
    .join(separator);

  var fields = {
    title: item.title || "",
    artist: artist,
    album: album.name || "",
    date: album.year ? String(album.year) : "",
    cover_url: coverUrl
  };
  if (albumArtist) {
    fields.album_artist = albumArtist;
  }
  if (Array.isArray(item.genres) && item.genres.length > 0) {
    fields.genre = item.genres.join(separator);
  }

  return {
    id: String(item.id || ""),
    title: item.title || "",
    artist: artist,
    album: album.name || "",
    date: album.year ? String(album.year) : "",
    duration: 0,
    picUrl: coverUrl,
    fields: fields,
    internal: { lrcshare_id: String(item.id || "") }
  };
}

/** 拉取 /v1/song/:id 补全打标字段：词曲作者、音轨、备注、歌词 */function enrichSong(song, config, separator) {
  var trackId = song.internal && song.internal.lrcshare_id;
  if (!trackId) return;

  try {
    var response = LrcShare.get("/song/" + encodeURIComponent(trackId), { lyric_lines: "1" }, config);
    var detail = response && response.data;
    if (!detail) return;

    var fields = song.fields;
    if (!fields.album_artist && detail.album && Array.isArray(detail.album.artists)) {
      var albumArtist = detail.album.artists
        .map(function (a) { return a.name || ""; })
        .filter(function (n) { return n; })
        .join(separator);
      if (albumArtist) fields.album_artist = albumArtist;
    }
    if (!fields.lyricist && Array.isArray(detail.lyricist) && detail.lyricist.length > 0) {
      fields.lyricist = detail.lyricist.join(separator);
    }
    if (!fields.composer && Array.isArray(detail.composer) && detail.composer.length > 0) {
      fields.composer = detail.composer.join(separator);
    }
    if (!fields.comment && detail.comment) {
      fields.comment = detail.comment;
    }
    if (detail.track) {
      fields.track_number = String(detail.track);
      song.trackNumber = String(detail.track);
    }
    if (detail.disc) {
      fields.disc_number = String(detail.disc);
    }
    if (detail.lrc) {
      fields.lyrics = detail.lrc;
    }
    // 歌词版本清单：每个数据库投稿版本一条（TTML 派生出的 enhanced/verbatim 没有 id，不算独立版本）。
    // 宿主 internal 是 Map<String,String>，只能放字符串，故存 JSON 串；searchSongs 据此把多版本拆成多条结果
    if (Array.isArray(detail.lyric_versions) && detail.lyric_versions.length) {
      var versions = [];
      for (var vi = 0; vi < detail.lyric_versions.length; vi++) {
        var lv = detail.lyric_versions[vi];
        if (!lv || !lv.id) continue;
        versions.push({
          id: String(lv.id),
          format: String(lv.format || ""),
          source: String(lv.source || ""),
          isPrimary: lv.is_primary === true,
          comment: String(lv.comment || "")
        });
      }
      if (versions.length) song.internal.versions = JSON.stringify(versions);
    }
    // 多语言版本结构化数据缓存到 internal（getLyrics 阶段直接复用，避免二次请求）
    if (detail.lyric_lines && detail.lyric_lines.versions && detail.lyric_lines.versions.length) {
      song.internal.lyric_lines = detail.lyric_lines;
    }
  } catch (e) {
    Platform.log.warn("LrcShare", Platform.i18n.t("warn.enrichFailed", String(trackId), String(e && e.message ? e.message : e)));
  }
}

/**
 * 目录负向预过滤（token 级，与搜索端宽松语义配套）：
 * 只要查询串的任意 token（或整串/结构化字段）在全库目录快照文本中出现即放行；
 * 仅当「全部 token 均不在快照」才判 0 结果返回 false。
 * token 级判定容忍快照滞后——单个字段缺失不再整体拦截。
 * 目录拉取失败（null）时恒返回 true：宁可多一次请求，绝不漏判。
 */
function catalogAllows(config, keyword, title, artist) {
  var catalog = LrcShare.getCatalog(config);
  if (!catalog || !catalog.text) return true;
  var text = String(catalog.text);

  function anyHit(str) {
    if (!str) return false;
    var lower = String(str).toLowerCase();
    if (text.indexOf(lower) !== -1) return true;
    // 整串不在 → 任一 token 在即放行（宽松语义下命中任一 token 的歌会返回）
    var toks = lower.split(/\s+/).filter(Boolean);
    for (var i = 0; i < toks.length; i++) {
      if (text.indexOf(toks[i]) !== -1) return true;
    }
    return false;
  }

  if (keyword) {
    if (anyHit(keyword)) return true;
  } else {
    // 结构化：title / artist 任一字段（或其 token）在快照中即放行
    if (anyHit(title)) return true;
    if (anyHit(artist)) return true;
  }
  return false;
}

/**
 * 按歌词版本拆条（一个版本一条结果）。
 * 宿主 Lyrico 没有「点进去选歌词版本」的界面（歌曲搜索取 `getLyricsCandidates(song).firstOrNull()`，
 * 歌词搜索走 searchSongs），所以要让两个投稿版本都能被选中，只能在搜索结果里各占一条：
 *   id = `<songId>~<versionId>`，标题/艺术家/专辑一律不动（打标用的 fields.title 保持原名）。
 * 单版本歌原样返回；多版本歌的署名（fields.comment）跟随各自版本，选中哪版就署谁。
 */
function expandVersions(songs) {
  var out = [];
  for (var i = 0; i < songs.length; i++) {
    var song = songs[i];
    var list = [];
    if (song.internal && song.internal.versions) {
      try { list = JSON.parse(song.internal.versions) || []; } catch (e) { list = []; }
    }
    if (list.length <= 1) {
      if (song.internal && song.internal.versions) delete song.internal.versions;
      out.push(song);
      continue;
    }
    for (var j = 0; j < list.length; j++) {
      var v = list[j];
      var item = {
        id: String(song.id) + "~" + String(v.id),
        title: song.title,
        artist: song.artist,
        album: song.album,
        date: song.date,
        duration: song.duration,
        picUrl: song.picUrl,
        fields: {},
        internal: {
          lrcshare_id: (song.internal && song.internal.lrcshare_id) ? String(song.internal.lrcshare_id) : String(song.id),
          version_id: String(v.id)
        }
      };
      if (song.trackNumber) item.trackNumber = song.trackNumber;
      for (var k in song.fields) {
        if (Object.prototype.hasOwnProperty.call(song.fields, k)) item.fields[k] = song.fields[k];
      }
      // 署名跟随版本，而不是沿用默认版本的署名
      if (v.comment) item.fields.comment = v.comment;
      out.push(item);
    }
  }
  return out;
}

export function searchSongs(request) {
  try {
    var config = LrcShare.getConfig(request);
    var keyword = String(request.keyword || "").trim();
    var reqTitle = String(request.title || "").trim();
    var reqArtist = String(request.artist || "").trim();
    if (!keyword && !reqTitle && !reqArtist) return [];

    var page = Math.max(1, Number(request.page || 1));
    var pageSize = Number(request.pageSize || 20);

    // 负向预过滤：全库目录里连可能的命中文本都没有 → 直接返回空（0 次搜索请求）
    if (!catalogAllows(config, keyword, reqTitle, reqArtist)) return [];

    // Lyrico 后续版本将直接下发结构化 title/artist 字段，有则优先精确查询，无需切分猜测
    var items;
    if (reqTitle || reqArtist) {
      items = searchApiSongsStructured(reqTitle, reqArtist, page, pageSize, config);
      // tag 写法与库内有出入导致结构化落空时，回退整串 keyword 模糊
      if (items.length === 0 && keyword) {
        items = searchApiSongs(keyword, page, pageSize, config);
      }
    } else {
      items = searchCombined(keyword, page, pageSize, config);
    }

    var separator = request.separator || "/";
    var enrich = !request.config || request.config.enrich !== "false";

    var songs = items
      .map(function (item) { return mapSong(item, request); })
      .filter(function (song) { return song.id && song.title; });

    if (enrich) {
      for (var i = 0; i < songs.length; i++) {
        enrichSong(songs[i], config, separator);
      }
    }

    // 多版本歌按歌词版本拆成多条（单版本原样返回；顺序沿用 API 的 is_primary 优先序）
    return expandVersions(songs);
  } catch (e) {
    Platform.log.error("LrcShare", Platform.i18n.t("error.searchSongsFailed", String(e && e.message ? e.message : e)));
    return [];
  }
}

/** 剥词标签 <偏移毫秒> → 只留文本 */
function stripWordTags(text) {
  return String(text || "").replace(/<\d{1,6}(?::\d{1,6})?>/g, "");
}

/** 把 <偏移[:时长]> 词标签转换为 Lyrico 逐词行。 */
function wordsOf(text, lineStart, lineEnd) {
  var tokens = String(text).split(/<(\d{1,6})(?::(\d{1,6}))?>/);
  var starts = [];
  var offset = 0;
  var duration = 0;
  // split 结果按“文本、偏移、时长”循环；标签描述它后面的文本。
  for (var i = 0; i < tokens.length; i++) {
    if (i % 3 === 0) {
      if (tokens[i]) starts.push({ text: tokens[i], start: lineStart + offset, dur: duration });
    } else if (i % 3 === 1) {
      offset = parseInt(tokens[i], 10);
      duration = 0;
    } else {
      duration = tokens[i] != null ? parseInt(tokens[i], 10) : 0;
    }
  }
  var words = [];
  for (var j = 0; j < starts.length; j++) {
    var wEnd = starts[j].dur > 0
      ? starts[j].start + starts[j].dur
      : ((j + 1 < starts.length) ? starts[j + 1].start : lineEnd);
    words.push([starts[j].start, wEnd, starts[j].text]);
  }
  return words;
}

/** 行表 rows → Lyrico 整行 Line[]（translated/romanization 用，剥词标签） */
function plainToLines(rows) {
  var timed = (rows || []).filter(function (r) { return r.time_ms != null; })
    .sort(function (a, b) { return a.time_ms - b.time_ms; });
  var lines = [];
  for (var i = 0; i < timed.length; i++) {
    var start = timed[i].time_ms;
    var texts = [];
    var explicitEnd = null;
    while (i < timed.length && timed[i].time_ms === start) {
      var text = stripWordTags(timed[i].text);
      if (text && texts.indexOf(text) === -1) texts.push(text);
      if (timed[i].end_ms != null && timed[i].end_ms > start) explicitEnd = timed[i].end_ms;
      i++;
    }
    var end = explicitEnd != null
      ? explicitEnd
      : (i < timed.length ? timed[i].time_ms : start + 3000);
    i--;
    if (texts.length) lines.push([start, end, texts.join("\n")]);
  }
  return lines;
}

/** 把原文行转换为 Lyrico 行，并在第 4 项保留 TTML 行属性。 */
function originalToLines(rows) {
  var timed = (rows || []).filter(function (r) { return r.time_ms != null; })
    .sort(function (a, b) { return a.time_ms - b.time_ms; });
  var lines = [];
  for (var i = 0; i < timed.length; i++) {
    var start = timed[i].time_ms;
    var end = timed[i].end_ms != null && timed[i].end_ms > start
      ? timed[i].end_ms
      : ((i + 1 < timed.length) ? timed[i + 1].time_ms : start + 3000);
    var text = timed[i].text;
    var body = /<\d{1,6}(?::\d{1,6})?>/.test(text) ? wordsOf(text, start, end) : text;
    // TTML 源拆出的行属性由 structured 协议第 4 项传回宿主。
    var ext = null;
    if (timed[i].attrs) {
      for (var k in timed[i].attrs) {
        if (!Object.prototype.hasOwnProperty.call(timed[i].attrs, k)) continue;
        if (k === "itunes:key") continue;
        if (typeof timed[i].attrs[k] !== "string" && typeof timed[i].attrs[k] !== "number" && typeof timed[i].attrs[k] !== "boolean") continue;
        ext = ext || {};
        var attrName = k === "itunes:songPart" ? "itunes:song-part" : String(k);
        ext[attrName] = String(timed[i].attrs[k]);
      }
    }
    if (timed[i].agent && !(ext && ext["ttm:agent"])) { ext = ext || {}; ext["ttm:agent"] = String(timed[i].agent); }
    if (timed[i].song_part && !(ext && ext["itunes:song-part"])) { ext = ext || {}; ext["itunes:song-part"] = String(timed[i].song_part); }
    if (timed[i].div_begin != null) { ext = ext || {}; ext.divBegin = String(timed[i].div_begin); }
    if (timed[i].div_end != null) { ext = ext || {}; ext.divEnd = String(timed[i].div_end); }
    if (ext) {
      lines.push([start, end, body, ext]);
    } else {
      lines.push([start, end, body]);
    }
  }
  return lines;
}

/** tags（ti/ar/al/date） */
function buildTags(fields, song) {
  return {
    ti: fields.title || song.title || "",
    ar: fields.artist || song.artist || "",
    al: fields.album || song.album || "",
    date: fields.date || song.date || ""
  };
}

/**
 * lyric_lines（versions 数组）→ Lyrico structured 的 original/translated/romanization。
 * structured 只有一条翻译轨；同一时间的多语言译文合并为一行。
 */
function buildStructuredFromVersions(lyricLines, fields, song) {
  var versions = lyricLines.versions || [];
  var originalVer = null;
  var translatedRows = [];
  var romanRows = [];
  var credits = [];
  for (var i = 0; i < versions.length; i++) {
    var v = versions[i];
    Platform.log.debug("LrcShare", "version: lang=" + v.lang + " kind=" + v.kind + " rows=" + (v.rows ? v.rows.length : 0));
    if (v.kind === "original" && !originalVer) originalVer = v;
    else if (v.kind === "translation") translatedRows = translatedRows.concat(v.rows || []);
    else if (v.kind === "romanization") romanRows = romanRows.concat(v.rows || []);
    // 收集各版本署名去重：原文/译文可能来自不同歌词版本（如原文 LunaBeat TTML、译文用户投稿）
    if (v.comment && credits.indexOf(v.comment) === -1) credits.push(v.comment);
  }

  var original = originalVer ? originalToLines(originalVer.rows || []) : [];
  if (original.length === 0) return null;

  // 署名跟随实际写入的歌词版本：覆盖 enrich 阶段取的顶层 comment（顶层 comment 只代表默认版本，
  // 词级歌词可能来自其他版本，如 LunaBeat TTML）；多来源时署名多行并列
  if (credits.length > 0) {
    fields.comment = credits.join("\n");
  }

  var translatedLines = translatedRows.length ? plainToLines(translatedRows) : null;
  // 音译支持词级（逐字注音）：行内含 <偏移ms> 词标签时输出词数组（与 original 同构），否则整行
  var romanLines = romanRows.length ? originalToLines(romanRows) : null;
  Platform.log.warn("LrcShare", "translated rows=" + translatedRows.length + " lines=" + (translatedLines ? translatedLines.length : 0) + " romanLines=" + (romanLines ? romanLines.length : 0));

  var out = {
    type: "structured",
    tags: buildTags(fields, song),
    original: original,
    translated: translatedLines,
    romanization: romanLines
  };
  // 保留 structured 协议能够表达的 TTML head 和语言信息。
  if (lyricLines.agents && lyricLines.agents.length) {
    out.agents = lyricLines.agents;
  }
  if (lyricLines.metadata && lyricLines.metadata.length) {
    out.metadata = lyricLines.metadata;
  }
  if (lyricLines.timing) {
    out.timing = lyricLines.timing;
  }
  var originalLang = lyricLines.language
    || (originalVer && (originalVer.ttml_lang || originalVer.lang))
    || "";
  if (originalLang) {
    out.language = originalLang;
  }
  var translatedLangs = [];
  var romanizationLangs = [];
  for (var wi = 0; wi < versions.length; wi++) {
    var wv = versions[wi];
    var wvLang = wv.ttml_lang || wv.lang || "";
    if (wv.kind === "translation" && wvLang && translatedLangs.indexOf(wvLang) === -1) translatedLangs.push(wvLang);
    if (wv.kind === "romanization" && wvLang && romanizationLangs.indexOf(wvLang) === -1) romanizationLangs.push(wvLang);
  }
  if (translatedLangs.length === 1) out.translatedLang = translatedLangs[0];
  if (romanizationLangs.length === 1) out.romanizationLang = romanizationLangs[0];
  return out;
}

/** 给请求参数补 lyric_version_id（圈定单个歌词版本，格式转换仍由 API 完成） */
function withVersion(params, versionId) {
  if (!versionId) return params;
  var out = {};
  for (var k in params) {
    if (Object.prototype.hasOwnProperty.call(params, k)) out[k] = params[k];
  }
  out.lyric_version_id = versionId;
  return out;
}

/** 单首歌 → 结构化歌词（优先多语言 versions；回退 raw LRC 解析） */
function getLyricsForSong(request, song) {
  var internal = song.internal || {};
  var fields = song.fields || {};
  // 拆条后 id 形如 `<songId>~<versionId>`：宿主不回传 internal 时也能从 id 还原版本
  var songIdRaw = String(song.id || "");
  var versionId = String(internal.version_id || "");
  var sep = songIdRaw.indexOf("~");
  if (sep > 0) {
    if (!versionId) versionId = songIdRaw.slice(sep + 1);
    songIdRaw = songIdRaw.slice(0, sep);
  }
  var trackId = String(internal.lrcshare_id || songIdRaw || "");
  var config = LrcShare.getConfig(request);

  // 优先：多语言结构化（搜索阶段 enrich 已缓存 internal.lyric_lines；未缓存则此处再拉一次）。
  // 指定版本时不复用缓存——缓存是整首歌合并后的结构，必须按版本重新取
  var lyricLines = versionId ? null : (internal.lyric_lines || null);
  if (!lyricLines && trackId) {
    try {
      var resp = LrcShare.get("/song/" + encodeURIComponent(trackId), withVersion({ lyric_lines: "1" }, versionId), config);
      lyricLines = resp && resp.data && resp.data.lyric_lines;
    } catch (e) {
      lyricLines = null;
    }
  }
  if (lyricLines && lyricLines.versions && lyricLines.versions.length) {
    var structured = buildStructuredFromVersions(lyricLines, fields, song);
    // rawTtml 双保险：字符级原文直通宿主管线（新版宿主 TtmlParser 保真解析词时间/段落/元数据；
    // 旧版宿主忽略未知字段不受影响）。拉取失败不阻断 structured 返回
    if (structured && trackId) {
      try {
        var detailResp = LrcShare.get("/song/" + encodeURIComponent(trackId), withVersion({}, versionId), config);
        var versionList = (detailResp && detailResp.data && detailResp.data.lyric_versions) || [];
        for (var vi = 0; vi < versionList.length; vi++) {
          if (versionList[vi].format === "ttml" && versionList[vi].ttml_text) {
            structured.rawTtml = versionList[vi].ttml_text;
            break;
          }
        }
      } catch (e) {
        Platform.log.warn("LrcShare", "rawTtml fetch failed: " + (e && e.message ? e.message : e));
      }
    }
    return structured;
  }

  // 回退：raw LRC（老数据 / 无多语言版本）
  var lrcText = fields.lyrics || null;
  if (!lrcText) {
    if (!trackId) return null;
    try {
      var response = LrcShare.get("/song/" + encodeURIComponent(trackId), withVersion({}, versionId), config);
      var detail = response && response.data;
      if (!detail || !detail.lrc) return null;
      lrcText = detail.lrc;
    } catch (e) {
      Platform.log.warn("LrcShare", Platform.i18n.t("error.getLyricsFailed", String(e && e.message ? e.message : e)));
      return null;
    }
  }

  var original = parseLrc(lrcText);
  if (original.length === 0) return null;

  return {
    type: "structured",
    tags: buildTags(fields, song),
    original: original,
    translated: null,
    romanization: null
  };
}

export function getLyrics(request) {
  var requestedSong = request.song || {};
  var songs = requestedSong.id && requestedSong.id !== "local-song"
    ? [requestedSong]
    : searchSongs({
        keyword: (requestedSong.title || "").trim(),
        page: request.page || 1,
        pageSize: request.pageSize || 5,
        separator: "/",
        config: request.config || {}
      });

  return songs
    .map(function (song) { return getLyricsForSong(request, song); })
    .filter(function (lyrics) {
      return lyrics && lyrics.tags && lyrics.tags.ti && lyrics.tags.ar && lyrics.tags.al;
    });
}

export function searchCovers(request) {
  // 封面搜索只需摘要，跳过详情补全。
  // Lyrico searchCovers 有两种入口：song 模式带 request.song（结构化 title/artist/album，
  // 批量打标场景）优先精确查询；keyword 模式（用户手输）走 keyword 模糊逻辑
  var reqSong = request.song || {};
  var songs = searchSongs({
    keyword: request.keyword,
    title: String(request.title || reqSong.title || "").trim(),
    artist: String(request.artist || reqSong.artist || "").trim(),
    page: request.page || 1,
    pageSize: request.pageSize || 5,
    separator: "/",
    config: { enrich: "false" }
  });
  return songs.filter(function (song) {
    return song.picUrl && song.title && song.artist && song.album && song.date;
  });
}
