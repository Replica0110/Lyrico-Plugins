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
  return String(song.no || song.trackNumber || song.trackerNumber || "");
}

function getDiscNumber(song) {
  return String(song.cd || "");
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
  const knownDate = String(song.date || (song.fields || {}).date || "");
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
        detail && Array.isArray(detail.songs) ? detail.songs[0] : null;
      const directDate = formatDate(getPublishTime(detailedSong || {}));
      if (directDate) return directDate;
      albumId = getAlbumId(detailedSong || {});
    }

    if (!albumId || (ctx && getRemainingMs(ctx, false) < 500)) return "";
    const root = getJson(
      "https://music.163.com/api/v1/album/" + encodeURIComponent(String(albumId)),
      { request: request, ctx: ctx, connectTimeoutMs: 2000, readTimeoutMs: 3000 }
    );
    return formatDate(getPublishTime((root && root.album) || {}));
  } catch (e) {
    Platform.log.warn(
      "NE",
      Platform.i18n.t("warn.resolveSongDate", sanitizeErrorMessage(e))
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
      musicName: String(song.name || ""),
      musicId: Number(song.id || 0),
      artist: artists.map(function (artist) {
        return [String(artist.name || ""), Number(artist.id || 0)];
      }),
      album: String(album.name || ""),
      albumId: Number(album.id || 0),
      albumPic: String(album.picUrl || ""),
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
      Platform.i18n.t("warn.buildCommentKey", sanitizeErrorMessage(e))
    );
    return "";
  }
}

function getCommentContentMode(request) {
  const config = request && request.config ? request.config : {};
  return String(config.comment_content || "alias");
}

function buildCommentField(song, request) {
  const mode = getCommentContentMode(request);
  const aliases = getAliases(song);

  if (mode === "none") return "";
  if (mode === "alias") return aliases.length ? aliases.join(" / ") : "";
  if (mode === "netease_163_key") return build163Key(song);
  return "";
}

function mapSong(song, request) {
  const artists = getArtists(song);
  const album = getAlbum(song);

  const picUrl = String(album.picUrl || "").replace(/^http:/, "https:");
  const artistText = artists
    .map(function (artist) {
      return artist.name || "";
    })
    .filter(Boolean)
    .join(request.separator || "/");

  const fields = {
    title: String(song.name || ""),
    artist: artistText,
    album: String(album.name || ""),
    date: formatDate(getPublishTime(song)),
    track_number: getTrackNumber(song),
    disc_number: getDiscNumber(song),
    cover_url: picUrl
  };

  const comment = buildCommentField(song, request);
  if (comment) {
    fields.comment = comment;
  }

  return {
    id: String(song.id || ""),
    title: fields.title,
    artist: fields.artist,
    album: fields.album,
    duration: getSongDuration(song),
    date: fields.date,
    trackNumber: fields.track_number,
    discNumber: fields.disc_number,
    picUrl: picUrl,
    fields: fields,
    internal: {
      albumId: String(album.id || "")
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
  if (!detail) return base;
  const fields = mergeObjects({}, base.fields || {});
  const detailFields = detail.fields || {};

  const title = base.title || detail.title || "";
  const artist = base.artist || detail.artist || "";
  const album = base.album || detail.album || "";
  const date = base.date || detail.date || "";
  const picUrl = base.picUrl || detail.picUrl || "";
  const trackNumber = base.trackNumber || detail.trackNumber || "";
  const discNumber = base.discNumber || detail.discNumber || "";
  const duration = base.duration || detail.duration || 0;

  fields.title = fields.title || detailFields.title || title;
  fields.artist = fields.artist || detailFields.artist || artist;
  fields.album = fields.album || detailFields.album || album;
  fields.date = fields.date || detailFields.date || date;
  fields.cover_url = fields.cover_url || detailFields.cover_url || picUrl;
  fields.track_number = fields.track_number || detailFields.track_number || trackNumber;
  fields.disc_number = fields.disc_number || detailFields.disc_number || discNumber;
  if (!fields.comment && detailFields.comment) {
    fields.comment = detailFields.comment;
  }

  const baseInternal = base.internal || {};
  const detailInternal = detail.internal || {};
  const albumId = baseInternal.albumId || detailInternal.albumId || "";

  return {
    id: base.id,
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
    if (!song || !song.id) return;
    const missing = !song.picUrl || !song.date || !song.artist || !song.album;
    const idNum = Number(song.id);
    if (missing && idNum > 0 && !seen[song.id]) {
      seen[song.id] = true;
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
        return mergeSongMissingFields(song, detailById[song.id]);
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
      song.title &&
      song.artist &&
      song.album &&
      song.date &&
      (!requirePic || song.picUrl)
  );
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

  const resources =
    root && root.data && Array.isArray(root.data.resources)
      ? root.data.resources
      : [];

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

  const songs =
    root && root.result && Array.isArray(root.result.songs)
      ? root.result.songs
      : [];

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

  if (!root || (root.code != null && Number(root.code) !== 200)) {
    throw new Error(
      "Plain cloudsearch rejected: url=" +
        url +
        ", code=" +
        String(root ? root.code : "null")
    );
  }

  const songs =
    root.result && Array.isArray(root.result.songs) ? root.result.songs : [];

  const mapped = songs
    .map(function (song) {
      return mapSong(song, request);
    })
    .filter(function (song) {
      return song && song.id && song.title;
    });

  return hydrateMappedSongsByDetail(mapped, request, ctx);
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

  if (!root || (root.code != null && Number(root.code) !== 200)) {
    throw new Error(
      "Web search rejected: code=" + String(root ? root.code : "null")
    );
  }

  const songs =
    root.result && Array.isArray(root.result.songs) ? root.result.songs : [];

  const mapped = songs
    .map(function (song) {
      return mapSong(song, request);
    })
    .filter(function (song) {
      return song && song.id && song.title;
    });

  return hydrateMappedSongsByDetail(mapped, request, ctx);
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
        Platform.i18n.t("warn.eapiSearchFallback", strategy.name + " returned 0 usable results")
      );
    } catch (e) {
      lastError = e;
      Platform.log.warn(
        "NE",
        Platform.i18n.t(
          "warn.eapiSearchFallback",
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
    if (!song || !song.picUrl || !song.title || !song.artist || !song.album) {
      return song;
    }
    if (!song.date && getRemainingMs(ctx, false) >= 500) {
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
  if (!song || !song.id) return null;
  ctx = ctx || createRequestContext(Date.now());

  const idNum = Number(song.id || 0);
  const userCookies = parseUserCookies(request);
  const hasUserAuth = Object.keys(userCookies).length > 0;

  const strategies = [
    {
      name: "eapi-lyric-v1",
      usesEapi: true,
      run: function () {
        return eapiRequest(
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
        if (!root || (root.code != null && Number(root.code) !== 200)) {
          throw new Error("plain lyric v1 code=" + String(root ? root.code : "null"));
        }
        return root;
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
        if (!root || (root.code != null && Number(root.code) !== 200)) {
          throw new Error("plain lyric legacy code=" + String(root ? root.code : "null"));
        }
        return root;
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
          ti: String(song.title || ""),
          ar: String(song.artist || ""),
          al: String(song.album || "")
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
  if (!song || !song.id) return song;
  if (hasHostRequiredFields(song, false)) return song;

  const hydratedList = hydrateMappedSongsByDetail([song], request, ctx);
  let current = hydratedList && hydratedList[0] ? hydratedList[0] : song;
  if (!current.date && getRemainingMs(ctx, false) >= 500) {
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
  const isDirectSong = Boolean(requestedSong.id && requestedSong.id !== "local-song");
  const songs = isDirectSong
    ? [requestedSong]
    : executeSearchChain(
        {
          keyword: [requestedSong.title, requestedSong.artist].filter(Boolean).join(" "),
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

      const date = resolveSongDate(song, request, ctx);
      if (!song.title || !song.artist || !song.album || !date) {
        continue;
      }

      lyrics.tags = lyrics.tags || {};
      lyrics.tags.ti = String(song.title);
      lyrics.tags.ar = String(song.artist);
      lyrics.tags.al = String(song.album);
      lyrics.tags.date = date;
      results.push(lyrics);
    } catch (e) {
      lastError = e;
      Platform.log.warn(
        "NE",
        Platform.i18n.t(
          "error.lyricsCandidate",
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
