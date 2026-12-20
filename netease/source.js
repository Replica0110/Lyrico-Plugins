function cleanText(value) {
  return value == null ? "" : String(value).trim();
}


function safeTranslate(key, fallback) {
  var args = [];
  for (var i = 2; i < arguments.length; i++) {
    args.push(arguments[i]);
  }
  try {
    if (typeof Platform !== "undefined" && Platform.i18n && typeof Platform.i18n.t === "function") {
      return Platform.i18n.t.apply(Platform.i18n, [key].concat(args));
    }
  } catch (_) {}
  var out = String(fallback || key);
  for (var j = 0; j < args.length; j++) {
    out = out.replace("%" + (j + 1) + "$s", String(args[j] == null ? "" : args[j]));
  }
  return out;
}

function firstPositiveNumber(values) {
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    const number = value == null ? 0 : Number(value);
    if (number > 0) return number;
  }
  return 0;
}

function getArtists(song) {
  if (Array.isArray(song.artists)) return song.artists;
  if (Array.isArray(song.ar)) return song.ar;
  return [];
}

function getAlbum(song) {
  return song.album || song.al || {};
}

function getAliases(song) {
  if (Array.isArray(song.alias)) return song.alias;
  if (Array.isArray(song.alia)) return song.alia;
  return [];
}

function getSongDuration(song) {
  return Number(song.duration || song.dt || 0);
}

function getTrackNumber(song) {
  return cleanText(song.no || song.trackNumber || song.trackerNumber || "");
}

function getDiscNumber(song) {
  return cleanText(song.cd || "");
}

function getPublishTime(song) {
  const album = getAlbum(song);
  return firstPositiveNumber([
    song.publishTime,
    song.publishTimeMs,
    album.publishTime,
    album.publishTimeMs
  ]);
}

function getAlbumId(song) {
  const album = getAlbum(song);
  const internal = song && song.internal ? song.internal : {};
  return firstPositiveNumber([album.id, internal.albumId, internal.album_id]);
}

function resolveSongDate(song, request, ctx) {
  const knownDate = cleanText(song.date) || cleanText((song.fields || {}).date);
  if (knownDate) return knownDate;
  if (ctx && getRemainingMs(ctx, false) < 500) return "";

  let albumId = getAlbumId(song);
  try {
    if (!albumId && song.id) {
      const detail = postForm(
        "https://music.163.com/api/v3/song/detail",
        {
          c: JSON.stringify([{ id: Number(song.id) }]),
          ids: JSON.stringify([Number(song.id)])
        },
        { request: request, ctx: ctx, connectTimeoutMs: 2000, readTimeoutMs: 3000 }
      );
      const detailedSong =
        detail && Number(detail.code) === 200 && Array.isArray(detail.songs)
          ? detail.songs[0]
          : null;
      const directDate = cleanText(formatDate(getPublishTime(detailedSong || {})));
      if (directDate) return directDate;
      albumId = getAlbumId(detailedSong || {});
    }

    if (!albumId || (ctx && getRemainingMs(ctx, false) < 500)) return "";
    const root = getJson(
      "https://music.163.com/api/v1/album/" + encodeURIComponent(String(albumId)),
      { request: request, ctx: ctx, connectTimeoutMs: 2000, readTimeoutMs: 3000 }
    );
    if (!root || Number(root.code) !== 200) return "";
    return cleanText(formatDate(getPublishTime((root && root.album) || {})));
  } catch (e) {
    Platform.log.warn(
      "NE",
      safeTranslate("warn.resolveSongDate", "Failed to resolve song date: %1$s", sanitizeErrorMessage(e))
    );
    return "";
  }
}

function getMvId(song) {
  return Number(song.mvid || song.mv || song.mvId || 0);
}

function getQualityBitrate(song) {
  const qualities = [
    song.sq,
    song.hMusic || song.h,
    song.mMusic || song.m,
    song.lMusic || song.l,
    song.losslessQuality,
    song.highQuality,
    song.mediumQuality,
    song.lowQuality
  ];

  for (let i = 0; i < qualities.length; i++) {
    const q = qualities[i];
    if (!q) continue;
    const bitrate = Number(q.bitrate || q.br || 0);
    if (bitrate > 0) return bitrate;
  }
  return 0;
}

function build163Key(song) {
  try {
    const album = getAlbum(song);
    const artists = getArtists(song);
    const bitrate = getQualityBitrate(song);

    const picDocId = Number(
      album.pic_str || album.picStr || album.picId || album.pic || 0
    );

    const metadata = {
      musicName: cleanText(song.name),
      musicId: Number(song.id || 0),
      artist: artists.map(function (artist) {
        return [cleanText(artist.name), Number(artist.id || 0)];
      }),
      album: cleanText(album.name),
      albumId: Number(album.id || 0),
      albumPic: cleanText(album.picUrl),
      albumPicDocId: picDocId,
      bitrate: bitrate,
      duration: getSongDuration(song),
      mvId: getMvId(song),
      alias: getAliases(song),
      transNames: [],
      format: bitrate > 320000 ? "flac" : "mp3",
      flag: 0,
      gain: 0.0
    };

    const json = JSON.stringify(metadata).replace(/\//g, "\\/");
    return (
      "163 key(Don't modify):" +
      Platform.crypto.aesEcbPkcs5EncryptBase64("music:" + json, AES_163_KEY)
    );
  } catch (e) {
    Platform.log.warn(
      "NE",
      safeTranslate("warn.buildCommentKey", "Failed to build 163 key: %1$s", sanitizeErrorMessage(e))
    );
    return "";
  }
}

function getCommentContentMode(request) {
  const config = request && request.config ? request.config : {};
  return cleanText(config.comment_content) || "alias";
}

function buildCommentField(song, request) {
  const mode = getCommentContentMode(request);
  const aliases = getAliases(song).map(cleanText).filter(Boolean);

  if (mode === "none") return "";
  if (mode === "alias") return aliases.length ? aliases.join(" / ") : "";
  if (mode === "netease_163_key") return build163Key(song);
  return "";
}

function mapSong(song, request) {
  const artists = getArtists(song);
  const album = getAlbum(song);

  const picUrl = cleanText(album.picUrl).replace(/^http:/, "https:");
  const artistText = artists
    .map(function (artist) {
      return cleanText(artist && artist.name);
    })
    .filter(Boolean)
    .join(request.separator || "/");

  const title = cleanText(song.name);
  const albumName = cleanText(album.name);
  const date = cleanText(formatDate(getPublishTime(song)));
  const trackNumber = getTrackNumber(song);
  const discNumber = getDiscNumber(song);

  const fields = {
    title: title,
    artist: artistText,
    album: albumName,
    date: date,
    track_number: trackNumber,
    disc_number: discNumber,
    cover_url: picUrl
  };

  const comment = buildCommentField(song, request);
  if (comment) {
    fields.comment = comment;
  }

  return {
    id: cleanText(song.id),
    title: title,
    artist: artistText,
    album: albumName,
    duration: getSongDuration(song),
    date: date,
    trackNumber: trackNumber,
    discNumber: discNumber,
    picUrl: picUrl,
    fields: fields,
    internal: {
      albumId: cleanText(album.id)
    }
  };
}

function mapEapiSongResource(resource, request) {
  const song =
    resource && resource.baseInfo && resource.baseInfo.simpleSongData
      ? resource.baseInfo.simpleSongData
      : null;

  if (!song) return null;
  return mapSong(song, request);
}

function mergeSongMissingFields(base, detail) {
  const baseFields = base && base.fields ? base.fields : {};
  const detailFields = detail && detail.fields ? detail.fields : {};

  const title = cleanText(base && base.title) || cleanText(detail && detail.title);
  const artist = cleanText(base && base.artist) || cleanText(detail && detail.artist);
  const album = cleanText(base && base.album) || cleanText(detail && detail.album);
  const date = cleanText(base && base.date) || cleanText(detail && detail.date);
  const picUrl = cleanText(base && base.picUrl) || cleanText(detail && detail.picUrl);
  const trackNumber = cleanText(base && base.trackNumber) || cleanText(detail && detail.trackNumber);
  const discNumber = cleanText(base && base.discNumber) || cleanText(detail && detail.discNumber);
  const duration = (base && base.duration) || (detail && detail.duration) || 0;

  const fields = mergeObjects({}, baseFields);
  fields.title = cleanText(fields.title) || cleanText(detailFields.title) || title;
  fields.artist = cleanText(fields.artist) || cleanText(detailFields.artist) || artist;
  fields.album = cleanText(fields.album) || cleanText(detailFields.album) || album;
  fields.date = cleanText(fields.date) || cleanText(detailFields.date) || date;
  fields.cover_url = cleanText(fields.cover_url) || cleanText(detailFields.cover_url) || picUrl;
  fields.track_number = cleanText(fields.track_number) || cleanText(detailFields.track_number) || trackNumber;
  fields.disc_number = cleanText(fields.disc_number) || cleanText(detailFields.disc_number) || discNumber;
  if (!cleanText(fields.comment) && cleanText(detailFields.comment)) {
    fields.comment = cleanText(detailFields.comment);
  }

  const baseInternal = (base && base.internal) || {};
  const detailInternal = (detail && detail.internal) || {};
  const albumId = cleanText(baseInternal.albumId) || cleanText(detailInternal.albumId);

  return {
    id: cleanText(base && base.id),
    title: title,
    artist: artist,
    album: album,
    duration: duration,
    date: date,
    trackNumber: trackNumber,
    discNumber: discNumber,
    picUrl: picUrl,
    fields: fields,
    internal: mergeObjects(baseInternal, albumId ? { albumId: albumId } : {})
  };
}

function hydrateMappedSongsByDetail(mappedSongs, request, ctx) {
  if (!Array.isArray(mappedSongs) || !mappedSongs.length) return [];
  if (ctx && getRemainingMs(ctx, false) < 500) return mappedSongs;

  const missingIds = [];
  const seen = {};
  mappedSongs.forEach(function (song) {
    if (!song) return;
    const idStr = cleanText(song.id);
    if (!idStr) return;
    const missing =
      !cleanText(song.picUrl) ||
      !cleanText(song.date) ||
      !cleanText(song.artist) ||
      !cleanText(song.album);
    const idNum = Number(idStr);
    if (missing && idNum > 0 && !seen[idStr]) {
      seen[idStr] = true;
      missingIds.push(idNum);
    }
  });

  if (!missingIds.length) return mappedSongs;

  try {
    const detail = postForm(
      "https://music.163.com/api/v3/song/detail",
      {
        c: JSON.stringify(
          missingIds.map(function (id) {
            return { id: id };
          })
        ),
        ids: JSON.stringify(missingIds)
      },
      { request: request, ctx: ctx, connectTimeoutMs: 2000, readTimeoutMs: 3000 }
    );

    if (detail && Number(detail.code) === 200 && Array.isArray(detail.songs) && detail.songs.length) {
      const detailById = {};
      detail.songs.forEach(function (rawDetail) {
        const mapped = mapSong(rawDetail, request);
        if (mapped && mapped.id) {
          detailById[mapped.id] = mapped;
        }
      });

      return mappedSongs.map(function (song) {
        return mergeSongMissingFields(song, detailById[cleanText(song.id)]);
      });
    }
  } catch (e) {
    Platform.log.warn("NE", "hydrateMappedSongsByDetail failed: " + sanitizeErrorMessage(e));
  }

  return mappedSongs;
}

function hasHostRequiredFields(song, requirePic) {
  return Boolean(
    song &&
      cleanText(song.title) &&
      cleanText(song.artist) &&
      cleanText(song.album) &&
      cleanText(song.date) &&
      (!requirePic || cleanText(song.picUrl))
  );
}

function validatePlainSearchResponse(root, label) {
  if (!root || typeof root !== "object" || root.error) {
    throw new Error(
      label + " error response: " + sanitizeErrorMessage(root && root.error ? root.error : "invalid JSON object")
    );
  }
  if (root.code == null || Number(root.code) !== 200) {
    throw new Error(
      label + " rejected: code=" + String(root.code) + (root.message || root.msg ? ", msg=" + String(root.message || root.msg) : "")
    );
  }
  if (!root.result || typeof root.result !== "object") {
    throw new Error(label + " malformed response: missing result");
  }
  if (Array.isArray(root.result.songs)) {
    return root.result.songs;
  }
  if (root.result.songCount != null && Number(root.result.songCount) === 0) {
    return [];
  }
  throw new Error(label + " malformed response: missing songs list");
}

function validatePlainLyricResponse(root, label) {
  if (!root || typeof root !== "object" || root.error) {
    throw new Error(
      label + " error response: " + sanitizeErrorMessage(root && root.error ? root.error : "invalid JSON object")
    );
  }
  if (root.code == null || Number(root.code) !== 200) {
    throw new Error(
      label + " rejected: code=" + String(root.code) + (root.message || root.msg ? ", msg=" + String(root.message || root.msg) : "")
    );
  }
  const hasLyricSchema =
    root.lrc != null ||
    root.yrc != null ||
    root.tlyric != null ||
    root.romalrc != null ||
    root.klyric != null ||
    root.nolyric === true ||
    root.uncollected === true ||
    root.sgc != null ||
    root.sfy != null ||
    root.qfy != null;

  if (!hasLyricSchema) {
    throw new Error(label + " malformed response: missing lyric fields");
  }
  return root;
}

function searchSongsByEapiList(request, ctx) {
  const pageSize = Number(request.pageSize || 20);
  const page = Math.max(1, Number(request.page || 1));
  const offset = Math.max(0, (page - 1) * pageSize);

  const root = eapiRequest(
    "/eapi/search/song/list/page",
    {
      limit: String(pageSize),
      offset: String(offset),
      keyword: request.keyword || "",
      scene: "NORMAL",
      needCorrect: "true"
    },
    { request: request, ctx: ctx }
  );

  if (!root || !root.data || typeof root.data !== "object") {
    throw new Error("EAPI list search malformed response: missing data");
  }

  const resources = Array.isArray(root.data.resources) ? root.data.resources : [];

  return resources
    .map(function (resource) {
      return mapEapiSongResource(resource, request);
    })
    .filter(function (song) {
      return song && song.id && song.title;
    });
}

function searchSongsByEapiCloudSearch(request, ctx) {
  const pageSize = Number(request.pageSize || 20);
  const page = Math.max(1, Number(request.page || 1));
  const offset = Math.max(0, (page - 1) * pageSize);

  const root = eapiRequest(
    "/eapi/cloudsearch/pc",
    {
      s: request.keyword || "",
      type: "1",
      offset: String(offset),
      limit: String(pageSize),
      total: "true"
    },
    { request: request, ctx: ctx }
  );

  const songs = validatePlainSearchResponse(root, "EAPI cloudsearch");

  return songs
    .map(function (song) {
      return mapSong(song, request);
    })
    .filter(function (song) {
      return song && song.id && song.title;
    });
}

function searchSongsByPlainCloudSearch(request, url, ctx) {
  const pageSize = Number(request.pageSize || 20);
  const page = Math.max(1, Number(request.page || 1));
  const offset = Math.max(0, (page - 1) * pageSize);

  const root = postForm(
    url,
    {
      s: request.keyword || "",
      type: 1,
      offset: offset,
      limit: pageSize
    },
    { request: request, ctx: ctx, connectTimeoutMs: 2500, readTimeoutMs: 4000 }
  );

  const songs = validatePlainSearchResponse(root, "Plain cloudsearch");

  return songs
    .map(function (song) {
      return mapSong(song, request);
    })
    .filter(function (song) {
      return song && song.id && song.title;
    });
}

function searchSongsByWebSearch(request, ctx) {
  const pageSize = Number(request.pageSize || 20);
  const page = Math.max(1, Number(request.page || 1));
  const offset = Math.max(0, (page - 1) * pageSize);

  const root = postForm(
    "https://music.163.com/api/search/get/web",
    {
      s: request.keyword || "",
      type: 1,
      offset: offset,
      limit: pageSize,
      csrf_token: ""
    },
    { request: request, ctx: ctx, connectTimeoutMs: 2500, readTimeoutMs: 4000 }
  );

  const songs = validatePlainSearchResponse(root, "Web search");

  return songs
    .map(function (song) {
      return mapSong(song, request);
    })
    .filter(function (song) {
      return song && song.id && song.title;
    });
}

function buildSearchStrategies(request, ctx) {
  return [
    {
      name: "eapi-list",
      usesEapi: true,
      run: function () {
        return searchSongsByEapiList(request, ctx);
      }
    },
    {
      name: "eapi-cloudsearch",
      usesEapi: true,
      run: function () {
        return searchSongsByEapiCloudSearch(request, ctx);
      }
    },
    {
      name: "plain-cloudsearch-music",
      usesEapi: false,
      run: function () {
        return searchSongsByPlainCloudSearch(
          request,
          "https://music.163.com/api/cloudsearch/pc",
          ctx
        );
      }
    },
    {
      name: "plain-cloudsearch-interface",
      usesEapi: false,
      run: function () {
        return searchSongsByPlainCloudSearch(
          request,
          "https://interface.music.163.com/api/cloudsearch/pc",
          ctx
        );
      }
    },
    {
      name: "plain-web-search",
      usesEapi: false,
      run: function () {
        return searchSongsByWebSearch(request, ctx);
      }
    }
  ];
}

function executeSearchChain(request, ctx, options) {
  options = options || {};
  const strategies = buildSearchStrategies(request, ctx);
  const userCookies = parseUserCookies(request);
  const hasUserAuth = Object.keys(userCookies).length > 0;

  let anySucceeded = false;
  let lastError = null;
  let bestSongs = [];

  for (let i = 0; i < strategies.length; i++) {
    const strategy = strategies[i];
    if (strategy.usesEapi) {
      if (!hasUserAuth && ctx.anonLoginFailed) {
        continue;
      }
      if (getRemainingMs(ctx, true) < 500) {
        continue;
      }
    } else if (getRemainingMs(ctx, false) < 400) {
      Platform.log.warn("NE", "Search time budget reached; stopping fallback chain");
      break;
    }

    try {
      let candidate = strategy.run();
      anySucceeded = true;

      if (Array.isArray(candidate) && candidate.length > 0) {
        if (options.prepareCandidates) {
          candidate = options.prepareCandidates(candidate);
        }
        if (Array.isArray(candidate) && candidate.length > 0) {
          Platform.log.debug(
            "NE",
            "Search succeeded via " + strategy.name + ", count=" + String(candidate.length)
          );
          bestSongs = candidate;
          break;
        }
      }

      Platform.log.warn(
        "NE",
        safeTranslate("warn.eapiSearchFallback", "EAPI search fallback triggered: %1$s", strategy.name + " returned 0 usable results")
      );
    } catch (e) {
      lastError = e;
      Platform.log.warn(
        "NE",
        safeTranslate(
          "warn.eapiSearchFallback",
          "EAPI search fallback triggered: %1$s",
          strategy.name + ": " + sanitizeErrorMessage(e)
        )
      );
    }
  }

  if (bestSongs.length === 0 && !anySucceeded && lastError) {
    throw new Error("NetEase search failed: " + sanitizeErrorMessage(lastError));
  }

  return bestSongs;
}

function searchSongs(request) {
  const ctx = createRequestContext(Date.now());
  const songs = executeSearchChain(request, ctx, {
    prepareCandidates: function (candidate) {
      return hydrateMappedSongsByDetail(candidate, request, ctx);
    }
  });
  return enrichMetadata(songs, request, ctx.startedAt);
}

function prepareCoverCandidates(songs, request, ctx) {
  const hydrated = hydrateMappedSongsByDetail(songs, request, ctx);
  const resolved = hydrated.map(function (song) {
    if (
      !song ||
      !cleanText(song.picUrl) ||
      !cleanText(song.title) ||
      !cleanText(song.artist) ||
      !cleanText(song.album)
    ) {
      return song;
    }
    if (!cleanText(song.date) && getRemainingMs(ctx, false) >= 500) {
      const date = resolveSongDate(song, request, ctx);
      if (date) {
        const updatedFields = mergeObjects(song.fields || {}, { date: date });
        return mergeObjects(song, { date: date, fields: updatedFields });
      }
    }
    return song;
  });

  return resolved.filter(function (song) {
    return hasHostRequiredFields(song, true);
  });
}

function searchCovers(request) {
  const ctx = createRequestContext(Date.now());
  const coverRequest = {
    keyword: request.keyword,
    page: request.page || 1,
    pageSize: request.pageSize || 5,
    separator: "/",
    config: request.config || {},
    metadata: false
  };

  return executeSearchChain(coverRequest, ctx, {
    prepareCandidates: function (candidate) {
      return prepareCoverCandidates(candidate, coverRequest, ctx);
    }
  });
}

function getLyricsForSong(request, song, ctx) {
  if (!song || !cleanText(song.id)) return null;
  ctx = ctx || createRequestContext(Date.now());

  const idNum = Number(song.id || 0);
  const userCookies = parseUserCookies(request);
  const hasUserAuth = Object.keys(userCookies).length > 0;

  const strategies = [
    {
      name: "eapi-lyric-v1",
      usesEapi: true,
      run: function () {
        const root = eapiRequest(
          "/eapi/song/lyric/v1",
          {
            id: idNum,
            lv: "-1",
            tv: "-1",
            rv: "-1",
            yv: "-1"
          },
          { request: request, ctx: ctx }
        );
        return validatePlainLyricResponse(root, "EAPI lyric v1");
      }
    },
    {
      name: "plain-lyric-v1",
      usesEapi: false,
      run: function () {
        const root = postForm(
          "https://music.163.com/api/song/lyric/v1",
          {
            id: idNum,
            lv: -1,
            tv: -1,
            rv: -1,
            yv: -1
          },
          { request: request, ctx: ctx, connectTimeoutMs: 2500, readTimeoutMs: 4000 }
        );
        return validatePlainLyricResponse(root, "Plain lyric v1");
      }
    },
    {
      name: "plain-lyric-legacy",
      usesEapi: false,
      run: function () {
        const root = getJson(
          "https://music.163.com/api/song/lyric?os=pc&id=" +
            encodeURIComponent(String(idNum)) +
            "&lv=-1&kv=-1&tv=-1&rv=-1&yv=-1",
          { request: request, ctx: ctx, connectTimeoutMs: 2500, readTimeoutMs: 4000 }
        );
        return validatePlainLyricResponse(root, "Plain lyric legacy");
      }
    }
  ];

  let anySucceeded = false;
  let lastError = null;

  for (let i = 0; i < strategies.length; i++) {
    const strategy = strategies[i];
    if (strategy.usesEapi) {
      if (!hasUserAuth && ctx.anonLoginFailed) continue;
      if (getRemainingMs(ctx, true) < 500) continue;
    } else if (getRemainingMs(ctx, false) < 400) {
      break;
    }

    try {
      const root = strategy.run();
      anySucceeded = true;

      const yrc = root && root.yrc && root.yrc.lyric ? String(root.yrc.lyric) : "";
      const lrc = root && root.lrc && root.lrc.lyric ? String(root.lrc.lyric) : "";
      const tlyric = root && root.tlyric && root.tlyric.lyric ? String(root.tlyric.lyric) : "";
      const romalrc = root && root.romalrc && root.romalrc.lyric ? String(root.romalrc.lyric) : "";

      if (!yrc && !lrc) {
        continue;
      }

      const original = parseNeteaseOriginalLyrics(yrc, lrc);
      if (!Array.isArray(original) || original.length === 0) {
        Platform.log.debug(
          "NE",
          "Lyric strategy " + strategy.name + " had no timed lines; continuing fallback"
        );
        continue;
      }

      const translated = lyricsMerge(original, parseLrc(tlyric));
      const romanization = lyricsMerge(original, parseLrc(romalrc));

      Platform.log.debug("NE", "Lyrics parsed via " + strategy.name + ", lines=" + String(original.length));
      return {
        type: "structured",
        tags: {
          ti: cleanText(song.title),
          ar: cleanText(song.artist),
          al: cleanText(song.album)
        },
        original: original,
        translated: translated,
        romanization: romanization
      };
    } catch (e) {
      lastError = e;
      Platform.log.warn(
        "NE",
        "Lyric strategy " + strategy.name + " failed: " + sanitizeErrorMessage(e)
      );
    }
  }

  if (!anySucceeded && lastError) {
    throw new Error("NetEase lyrics failed: " + sanitizeErrorMessage(lastError));
  }

  return null;
}

function hydrateLyricCandidateSong(song, request, ctx) {
  if (!song || !cleanText(song.id)) return song;
  if (hasHostRequiredFields(song, false)) return song;

  const hydratedList = hydrateMappedSongsByDetail([song], request, ctx);
  let current = hydratedList && hydratedList[0] ? hydratedList[0] : song;
  if (!cleanText(current.date) && getRemainingMs(ctx, false) >= 500) {
    const date = resolveSongDate(current, request, ctx);
    if (date) {
      current = mergeObjects(current, {
        date: date,
        fields: mergeObjects(current.fields || {}, { date: date })
      });
    }
  }
  return current;
}

function getLyrics(request) {
  const ctx = createRequestContext(Date.now());
  const requestedSong = request.song || {};
  const isDirectSong = Boolean(cleanText(requestedSong.id) && cleanText(requestedSong.id) !== "local-song");
  const songs = isDirectSong
    ? [requestedSong]
    : executeSearchChain(
        {
          keyword: [cleanText(requestedSong.title), cleanText(requestedSong.artist)].filter(Boolean).join(" "),
          page: request.page || 1,
          pageSize: request.pageSize || 5,
          separator: "/",
          metadata: false,
          config: request.config || {}
        },
        ctx,
        {
          prepareCandidates: function (candidate) {
            return hydrateMappedSongsByDetail(candidate, request, ctx);
          }
        }
      );

  let anyCandidateSucceeded = false;
  let lastError = null;
  const results = [];

  for (let i = 0; i < songs.length; i++) {
    if (i > 0 && getRemainingMs(ctx, false) < 500) break;
    let song = songs[i];
    try {
      song = hydrateLyricCandidateSong(song, request, ctx);
      const lyrics = getLyricsForSong(request, song, ctx);
      anyCandidateSucceeded = true;
      if (!lyrics) continue;

      const title = cleanText(song.title);
      const artist = cleanText(song.artist);
      const album = cleanText(song.album);
      const date = cleanText(resolveSongDate(song, request, ctx));
      if (!title || !artist || !album || !date) {
        continue;
      }

      lyrics.tags = lyrics.tags || {};
      lyrics.tags.ti = title;
      lyrics.tags.ar = artist;
      lyrics.tags.al = album;
      lyrics.tags.date = date;
      results.push(lyrics);
    } catch (e) {
      lastError = e;
      Platform.log.warn(
        "NE",
        safeTranslate(
          "error.lyricsCandidate",
          "Failed to fetch lyrics for %1$s: %2$s",
          String(song && (song.title || song.id) ? song.title || song.id : ""),
          sanitizeErrorMessage(e)
        )
      );
    }
  }

  if (results.length === 0 && songs.length > 0 && !anyCandidateSucceeded && lastError) {
    throw new Error("NetEase lyrics failed: " + sanitizeErrorMessage(lastError));
  }

  return results;
}
