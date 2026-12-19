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

function resolveSongDate(song, request) {
  const knownDate = String(song.date || (song.fields || {}).date || "");
  if (knownDate) return knownDate;

  let albumId = getAlbumId(song);
  try {
    if (!albumId && song.id) {
      const detail = postForm(
        "https://music.163.com/api/v3/song/detail",
        {
          c: JSON.stringify([{ id: Number(song.id) }]),
          ids: JSON.stringify([Number(song.id)])
        },
        { request: request, connectTimeoutMs: 2500, readTimeoutMs: 3500 }
      );
      const detailedSong =
        detail && Array.isArray(detail.songs) ? detail.songs[0] : null;
      const directDate = formatDate(getPublishTime(detailedSong || {}));
      if (directDate) return directDate;
      albumId = getAlbumId(detailedSong || {});
    }

    if (!albumId) return "";
    const root = getJson(
      "https://music.163.com/api/v1/album/" + encodeURIComponent(String(albumId)),
      { request: request, connectTimeoutMs: 2500, readTimeoutMs: 3500 }
    );
    return formatDate(getPublishTime((root && root.album) || {}));
  } catch (e) {
    Platform.log.warn(
      "NE",
      Platform.i18n.t("warn.resolveSongDate", String(e && e.message ? e.message : e))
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
      Platform.i18n.t("warn.buildCommentKey", String(e && e.message ? e.message : e))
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

function hydrateSongsByDetail(rawSongs, request) {
  if (!Array.isArray(rawSongs) || !rawSongs.length) return [];
  const needDetail = rawSongs.some(function (s) {
    const album = getAlbum(s);
    return !album.picUrl;
  });
  if (!needDetail) {
    return rawSongs
      .map(function (song) {
        return mapSong(song, request);
      })
      .filter(function (song) {
        return song && song.id && song.title;
      });
  }

  try {
    const ids = rawSongs
      .map(function (s) {
        return Number(s.id || 0);
      })
      .filter(function (id) {
        return id > 0;
      });
    const detail = postForm(
      "https://music.163.com/api/v3/song/detail",
      {
        c: JSON.stringify(
          ids.map(function (id) {
            return { id: id };
          })
        ),
        ids: JSON.stringify(ids)
      },
      { request: request, connectTimeoutMs: 2500, readTimeoutMs: 3500 }
    );
    if (detail && Number(detail.code) === 200 && Array.isArray(detail.songs) && detail.songs.length) {
      return detail.songs
        .map(function (song) {
          return mapSong(song, request);
        })
        .filter(function (song) {
          return song && song.id && song.title;
        });
    }
  } catch (e) {
    Platform.log.warn("NE", "hydrateSongsByDetail failed: " + String(e && e.message ? e.message : e));
  }

  return rawSongs
    .map(function (song) {
      return mapSong(song, request);
    })
    .filter(function (song) {
      return song && song.id && song.title;
    });
}

function searchSongsByEapiList(request) {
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
    { request: request }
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

function searchSongsByEapiCloudSearch(request) {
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
    { request: request }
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

function searchSongsByPlainCloudSearch(request, url) {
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
    { request: request, connectTimeoutMs: 3000, readTimeoutMs: 4500 }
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

  return hydrateSongsByDetail(songs, request);
}

function searchSongsByWebSearch(request) {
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
    { request: request, connectTimeoutMs: 3000, readTimeoutMs: 4500 }
  );

  if (!root || (root.code != null && Number(root.code) !== 200)) {
    throw new Error(
      "Web search rejected: code=" + String(root ? root.code : "null")
    );
  }

  const songs =
    root.result && Array.isArray(root.result.songs) ? root.result.songs : [];

  return hydrateSongsByDetail(songs, request);
}

function searchSongs(request) {
  const startedAt = Date.now();
  const strategies = [
    {
      name: "eapi-list",
      run: function () {
        return searchSongsByEapiList(request);
      }
    },
    {
      name: "eapi-cloudsearch",
      run: function () {
        return searchSongsByEapiCloudSearch(request);
      }
    },
    {
      name: "plain-cloudsearch-music",
      run: function () {
        return searchSongsByPlainCloudSearch(
          request,
          "https://music.163.com/api/cloudsearch/pc"
        );
      }
    },
    {
      name: "plain-cloudsearch-interface",
      run: function () {
        return searchSongsByPlainCloudSearch(
          request,
          "https://interface.music.163.com/api/cloudsearch/pc"
        );
      }
    },
    {
      name: "plain-web-search",
      run: function () {
        return searchSongsByWebSearch(request);
      }
    }
  ];

  let songs = [];
  for (let i = 0; i < strategies.length; i++) {
    if (i > 0 && Date.now() - startedAt > 11000) {
      Platform.log.warn("NE", "Search time budget reached; stopping fallback chain");
      break;
    }
    const strategy = strategies[i];
    try {
      const candidate = strategy.run();
      if (Array.isArray(candidate) && candidate.length > 0) {
        Platform.log.debug(
          "NE",
          "Search succeeded via " + strategy.name + ", count=" + String(candidate.length)
        );
        songs = candidate;
        break;
      }
      Platform.log.warn(
        "NE",
        Platform.i18n.t("warn.eapiSearchFallback", strategy.name + " returned 0 results")
      );
    } catch (e) {
      Platform.log.warn(
        "NE",
        Platform.i18n.t(
          "warn.eapiSearchFallback",
          strategy.name + ": " + String(e && e.message ? e.message : e)
        )
      );
    }
  }

  return enrichMetadata(songs, request, startedAt);
}

function searchCovers(request) {
  return searchSongs({
    keyword: request.keyword,
    page: request.page || 1,
    pageSize: request.pageSize || 5,
    separator: "/",
    config: request.config || {},
    metadata: false
  }).filter(function (song) {
    return Boolean(song && song.picUrl && song.title);
  });
}

function fetchLyricPayload(request, songId) {
  const idNum = Number(songId || 0);
  const strategies = [
    {
      name: "eapi-lyric-v1",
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
          { request: request }
        );
      }
    },
    {
      name: "plain-lyric-v1",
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
          { request: request, connectTimeoutMs: 3000, readTimeoutMs: 4500 }
        );
        if (!root || (root.code != null && Number(root.code) !== 200)) {
          throw new Error("plain lyric v1 code=" + String(root ? root.code : "null"));
        }
        return root;
      }
    },
    {
      name: "plain-lyric-legacy",
      run: function () {
        const root = getJson(
          "https://music.163.com/api/song/lyric?os=pc&id=" +
            encodeURIComponent(String(idNum)) +
            "&lv=-1&kv=-1&tv=-1&rv=-1&yv=-1",
          { request: request, connectTimeoutMs: 3000, readTimeoutMs: 4500 }
        );
        if (!root || (root.code != null && Number(root.code) !== 200)) {
          throw new Error("plain lyric legacy code=" + String(root ? root.code : "null"));
        }
        return root;
      }
    }
  ];

  for (let i = 0; i < strategies.length; i++) {
    const strategy = strategies[i];
    try {
      const root = strategy.run();
      const hasYrc = Boolean(root && root.yrc && root.yrc.lyric);
      const hasLrc = Boolean(root && root.lrc && root.lrc.lyric);
      if (hasYrc || hasLrc) {
        Platform.log.debug("NE", "Lyrics fetched via " + strategy.name);
        return root;
      }
    } catch (e) {
      Platform.log.warn(
        "NE",
        "Lyric strategy " +
          strategy.name +
          " failed: " +
          String(e && e.message ? e.message : e)
      );
    }
  }
  return null;
}

function getLyricsForSong(request, song) {
  if (!song || !song.id) return null;

  const root = fetchLyricPayload(request, song.id);
  if (!root) return null;

  const yrc = root.yrc && root.yrc.lyric ? String(root.yrc.lyric) : "";
  const lrc = root.lrc && root.lrc.lyric ? String(root.lrc.lyric) : "";
  const tlyric = root.tlyric && root.tlyric.lyric ? String(root.tlyric.lyric) : "";
  const romalrc = root.romalrc && root.romalrc.lyric ? String(root.romalrc.lyric) : "";

  if (!yrc && !lrc) {
    return null;
  }

  const original = parseNeteaseOriginalLyrics(yrc, lrc);
  const translated = lyricsMerge(original, parseLrc(tlyric));
  const romanization = lyricsMerge(original, parseLrc(romalrc));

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
}

function getLyrics(request) {
  const requestedSong = request.song || {};
  const songs =
    requestedSong.id && requestedSong.id !== "local-song"
      ? [requestedSong]
      : searchSongs({
          keyword: [requestedSong.title, requestedSong.artist].filter(Boolean).join(" "),
          page: request.page || 1,
          pageSize: request.pageSize || 5,
          separator: "/",
          metadata: false,
          config: request.config || {}
        });

  return songs
    .map(function (song) {
      try {
        const lyrics = getLyricsForSong(request, song);
        if (!lyrics || !song.title) return null;
        const date = resolveSongDate(song, request);
        lyrics.tags = lyrics.tags || {};
        lyrics.tags.ti = String(song.title || "");
        lyrics.tags.ar = String(song.artist || "");
        lyrics.tags.al = String(song.album || "");
        if (date) {
          lyrics.tags.date = date;
        }
        return lyrics;
      } catch (e) {
        Platform.log.warn(
          "NE",
          Platform.i18n.t(
            "error.lyricsCandidate",
            String(song.title || song.id || ""),
            String(e && e.message ? e.message : e)
          )
        );
        return null;
      }
    })
    .filter(Boolean);
}
