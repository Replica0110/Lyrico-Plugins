// Discogs source plugin — album artwork + full release metadata

var BASE = "https://api.discogs.com";
var UA = "LyricoDiscogsPlugin/1.0 (github.com/BingoKingo/Lyrico-Plugins)";
var RATE_ANON = 25;    // req/min without token
var RATE_TOKEN = 60;   // req/min with personal token
var TAG = "Discogs";
var AUTH_ERROR = { authError: true };
var DETAIL_CACHE_PREFIX = "discogs.release.v1.";
var DETAIL_CACHE_TTL_MS = 10 * 60 * 1000;
var CURSOR_PREFIX = "discogs.cursor.v1.";
var CURSOR_TTL_MS = 10 * 60 * 1000;
var DETAIL_TIMEOUT_MS = 6000;
var SEARCH_TIMEOUT_MS = 12000;
var MAX_DETAILS = 4;
var TIME_BUDGET_MS = 9000;
var _lastDetailCached = false;

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------
var _rate = { lastAt: 0, minMs: Math.floor(60000 / RATE_ANON) };

function _throttle() {
  var now = Date.now();
  var wait = _rate.minMs - (now - _rate.lastAt);
  if (wait > 0) {
    try { Platform.runtime && Platform.runtime.sleep(wait); } catch (e) {}
    var end = Date.now() + wait;
    while (Date.now() < end) {}
  }
  _rate.lastAt = Date.now();
}

function _getToken(request) {
  try { return String((request && request.config && request.config.user_token) || "").trim(); }
  catch (e) { return ""; }
}

function _requireToken(request) {
  if (_getToken(request)) return true;
  Platform.log.error(TAG, Platform.i18n.t("error.tokenRequired"));
  return false;
}

function _isAuthError(resp, json) {
  if (resp && (resp.code === 401 || resp.code === 403)) return true;
  if (json && (json.status === 401 || json.status === 403)) return true;
  var msg = json && json.message ? String(json.message) : "";
  return msg.indexOf("You must authenticate") >= 0 ||
    msg.indexOf("Invalid token") >= 0 ||
    msg.indexOf("Unauthorized") >= 0;
}

function _cursorKey(req, pageSize) {
  try {
    if (!Platform.crypto || typeof Platform.crypto.md5 !== "function") return "";
    var sig = JSON.stringify([
      String(req.keyword || ""), String(req.title || ""), String(req.artist || ""),
      String(req.album || ""), Number(pageSize) || 0,
      Platform.crypto.md5("discogs.token.v1\0" + _getToken(req))
    ]);
    return CURSOR_PREFIX + Platform.crypto.md5(sig);
  } catch (e) { return ""; }
}

function _getCursor(key) {
  if (!key) return null;
  try {
    var raw = Platform.cache && Platform.cache.get(key);
    if (!raw) return null;
    var obj = JSON.parse(raw);
    if (obj && typeof obj.offset === "number" && obj.offset >= 0) return obj.offset;
  } catch (e) {}
  return null;
}

function _setCursor(key, offset) {
  if (!key) return;
  try {
    if (Platform.cache) Platform.cache.set(key, JSON.stringify({ offset: offset }), CURSOR_TTL_MS);
  } catch (e) {}
}

function _get(path, params, request, timeoutMs) {
  var token = _getToken(request);
  _rate.minMs = Math.floor(60000 / (token ? RATE_TOKEN : RATE_ANON));
  _throttle();

  var qs = [];
  if (params) {
    var keys = Object.keys(params);
    for (var i = 0; i < keys.length; i++) {
      var v = params[keys[i]];
      if (v !== undefined && v !== null && v !== "") {
        qs.push(encodeURIComponent(keys[i]) + "=" + encodeURIComponent(String(v)));
      }
    }
  }
  var url = BASE + path + (qs.length ? "?" + qs.join("&") : "");

  var headers = { "User-Agent": UA, "Accept": "application/json" };
  if (token) headers["Authorization"] = "Discogs token=" + token;

  var timeout = Number(timeoutMs) || SEARCH_TIMEOUT_MS;
  try {
    var resp = Platform.http.get(url, { headers: headers, readTimeoutMs: timeout });
    var json = JSON.parse(resp && resp.body ? resp.body : "");
    if (_isAuthError(resp, json)) {
      Platform.log.error(TAG, Platform.i18n.t("error.tokenInvalid"));
      return AUTH_ERROR;
    }
    if (json && json.message && json.message.indexOf("Too many requests") >= 0) {
      Platform.log.warn(TAG, Platform.i18n.t("error.apiRateLimited"));
      return null;
    }
    if (resp && resp.code >= 400) return null;
    return json;
  } catch (e) {
    try {
      var fallback = Lyrico.parseJson(Lyrico.getText(url, { headers: headers, readTimeoutMs: timeout }));
      if (_isAuthError(null, fallback)) {
        Platform.log.error(TAG, Platform.i18n.t("error.tokenInvalid"));
        return AUTH_ERROR;
      }
      return fallback;
    } catch (e2) {
      Platform.log.warn(TAG, "GET " + path + " failed: " + String(e && e.message ? e.message : e));
      return null;
    }
  }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

function _buildQuery(request) {
  var keyword = String(request.keyword || "").trim();
  var title = String(request.title || "").trim();
  var artist = String(request.artist || "").trim();
  if (title && artist) return { release_title: title, artist: artist };
  if (title) {
    var p = title.split(/\s+/);
    if (p.length >= 2) return { release_title: p[0], artist: p.slice(1).join(" ") };
    return { release_title: title };
  }
  if (artist) return { artist: artist };
  if (keyword) {
    var t = keyword.split(/\s+/);
    if (t.length >= 2) return { release_title: t[0], artist: t.slice(1).join(" ") };
    return { release_title: keyword };
  }
  return null;
}

function _searchReleases(request) {
  var q = _buildQuery(request);
  if (!q) return [];
  var pageSize = Math.min(100, Math.max(1, Number(request.pageSize || 20) || 20));
  var page = Math.max(1, Number(request.page || 1));
  var data = _get("/database/search", {
    type: "release", release_title: q.release_title, artist: q.artist,
    per_page: pageSize, page: page, sort: "have", sort_order: "desc"
  }, request);
  if (data === AUTH_ERROR) return AUTH_ERROR;
  var results = data ? (data.results || []) : [];
  // release_title/artist AND 查询对中文等多词 keyword 容易拆错 → 0 结果时用 q 全字段 fallback
  if (results.length === 0 && page === 1) {
    var keyword = String((request && (request.keyword || request.title)) || "").trim();
    if (keyword) {
      var fb = _get("/database/search", {
        type: "release", q: keyword,
        per_page: pageSize, page: 1, sort: "have", sort_order: "desc"
      }, request);
      if (fb === AUTH_ERROR) return AUTH_ERROR;
      results = fb ? (fb.results || []) : [];
    }
  }
  return results;
}

function _fetchDetail(id, request, budgetEnd) {
  if (!id) return null;
  _lastDetailCached = false;
  var key = DETAIL_CACHE_PREFIX + String(id);
  try {
    var cached = Platform.cache && Platform.cache.get(key);
    if (cached) {
      _lastDetailCached = true;
      return JSON.parse(cached);
    }
  } catch (e) {}
  if (budgetEnd && Date.now() + _rate.minMs >= budgetEnd) return null;
  var d = _get("/releases/" + encodeURIComponent(String(id)), null, request, DETAIL_TIMEOUT_MS);
  if (d === AUTH_ERROR) return AUTH_ERROR;
  if (!d || d.message) return null;
  try {
    if (Platform.cache) Platform.cache.set(key, JSON.stringify(d), DETAIL_CACHE_TTL_MS);
  } catch (e) {}
  return d;
}

// ---------------------------------------------------------------------------
// Field extraction (handles both search-preview and full release detail)
// ---------------------------------------------------------------------------

function _getArtists(d) {
  if (Array.isArray(d.artists) && d.artists.length) return d.artists;
  var sort = String(d.artists_sort || "").trim();
  if (sort) return [{ name: sort, join: "" }];
  var t = String(d.title || "");
  var i = t.indexOf(" - ");
  return i > 0 ? [{ name: t.substring(0, i).trim(), join: "" }] : [];
}

function _getAlbumTitle(d) {
  var t = String(d.title || "");
  var i = t.indexOf(" - ");
  return i > 0 ? t.substring(i + 3).trim() : t.trim();
}

function _getLabels(d) {
  // detail: labels=[{name,catno}]  preview: label=[name], catno="x"
  if (Array.isArray(d.labels) && d.labels.length && typeof d.labels[0] === "object") {
    var names = [], catnos = [];
    for (var i = 0; i < d.labels.length; i++) {
      if (d.labels[i].name) names.push(String(d.labels[i].name));
      if (d.labels[i].catno && d.labels[i].catno !== "(none)") catnos.push(String(d.labels[i].catno));
    }
    return { names: names, catnos: catnos };
  }
  var n = Array.isArray(d.label) ? d.label.slice() : [];
  return { names: n, catnos: (d.catno && d.catno !== "(none)") ? [String(d.catno)] : [] };
}

function _getImage(d) {
  if (Array.isArray(d.images) && d.images.length) {
    for (var i = 0; i < d.images.length; i++) {
      if (d.images[i].type === "primary" && d.images[i].uri) return String(d.images[i].uri);
    }
    if (d.images[0].uri) return String(d.images[0].uri);
  }
  return d.cover_image ? String(d.cover_image) : (d.thumb ? String(d.thumb) : "");
}

function _getBarcode(d) {
  if (Array.isArray(d.identifiers)) {
    for (var i = 0; i < d.identifiers.length; i++) {
      if (d.identifiers[i].type === "Barcode" && d.identifiers[i].value) return String(d.identifiers[i].value).trim();
    }
  }
  if (Array.isArray(d.barcode) && d.barcode.length) return String(d.barcode[0]).trim();
  return "";
}

function _joinArtists(artists, sep) {
  if (!Array.isArray(artists) || !artists.length) return "";
  var out = [];
  for (var i = 0; i < artists.length; i++) {
    var n = String((artists[i] || {}).name || "").trim();
    if (n) out.push(n);
  }
  return out.join(sep || "/");
}

function _parseDuration(s) {
  s = String(s || "").trim();
  if (!s) return 0;
  var p = s.split(":");
  var h = 0, m = 0, sec = 0;
  if (p.length === 3) { h = +p[0]; m = +p[1]; sec = +p[2]; }
  else if (p.length === 2) { m = +p[0]; sec = +p[1]; }
  else { sec = +p[0]; }
  return ((h || 0) * 3600 + (m || 0) * 60 + (sec || 0)) * 1000;
}

function _parsePosition(pos) {
  var s = String(pos || "").trim();
  if (!s) return { disc: "", track: "" };
  var i = s.indexOf("-");
  return i >= 0 ? { disc: s.substring(0, i), track: s.substring(i + 1) } : { disc: "", track: s };
}

// ---------------------------------------------------------------------------
// Mapping
// ---------------------------------------------------------------------------

function _baseFields(release, artist, albumTitle, separator, isDetail) {
  var lbl = _getLabels(release);
  var rating = (release.community && release.community.rating) || {};
  var genres = Array.isArray(release.genres) ? release.genres : (Array.isArray(release.genre) ? release.genre : []);
  var styles = Array.isArray(release.styles) ? release.styles : (Array.isArray(release.style) ? release.style : []);
  var formats = isDetail
    ? (Array.isArray(release.formats) ? release.formats.map(function (f) { return f.name; }) : [])
    : (Array.isArray(release.format) ? release.format : []);

  var fields = {
    title: albumTitle,
    artist: artist,
    album: albumTitle,
    album_artist: artist,
    date: release.released ? String(release.released) : String(release.year || ""),
    cover_url: _getImage(release),
    genre: genres.concat(styles).join(separator),
    label: lbl.names.join(separator),
    catalog_number: lbl.catnos.join(separator),
    barcode: _getBarcode(release),
    country: String(release.country || ""),
    format: formats.join(separator)
  };
  var avg = Number(rating.average);
  var stars = Number(rating.count) > 0 && isFinite(avg) ? Math.round(Math.max(0, Math.min(5, avg))) : 0;
  if (stars > 0) fields.rating = String(stars);
  return fields;
}

function _mapPreview(release, request) {
  if (!release) return null;
  var sep = request.separator || "/";
  var artists = _getArtists(release);
  var albumArtist = _joinArtists(artists, sep);
  var albumTitle = _getAlbumTitle(release);
  var fields = _baseFields(release, albumArtist, albumTitle, sep, false);

  return {
    id: String(release.id || ""),
    title: albumTitle,
    artist: albumArtist,
    album: albumTitle,
    date: fields.date,
    duration: 0,
    picUrl: fields.cover_url,
    fields: fields,
    internal: { discogs_release_id: String(release.id || ""), discogs_master_id: release.master_id ? String(release.master_id) : "" }
  };
}

function _mapRelease(release, request) {
  if (!release) return null;
  var sep = request.separator || "/";
  var artists = _getArtists(release);
  var albumArtist = _joinArtists(artists, sep);
  var albumTitle = _getAlbumTitle(release);
  var fields = _baseFields(release, albumArtist, albumTitle, sep, true);
  fields.credits = (Array.isArray(release.extraartists) ? release.extraartists : []).map(function (e) {
    return e.name && e.role ? String(e.role) + ": " + String(e.name) : String(e.name || "");
  }).filter(Boolean).join("; ");

  return {
    id: String(release.id || ""),
    title: albumTitle,
    artist: albumArtist,
    album: albumTitle,
    date: fields.date,
    duration: 0,
    picUrl: fields.cover_url,
    fields: fields,
    internal: { discogs_release_id: String(release.id || ""), discogs_master_id: release.master_id ? String(release.master_id) : "" }
  };
}

function _mapTrack(track, release, request) {
  if (!track || !release) return null;
  var sep = request.separator || "/";
  var releaseArtists = _getArtists(release);
  var albumArtist = _joinArtists(releaseArtists, sep);
  var albumTitle = _getAlbumTitle(release);
  var trackArtists = (Array.isArray(track.artists) && track.artists.length) ? track.artists : releaseArtists;
  var trackArtist = _joinArtists(trackArtists, sep);
  var pos = _parsePosition(track.position);

  var fields = _baseFields(release, trackArtist, albumTitle, sep, true);
  fields.album_artist = albumArtist;
  fields.title = String(track.title || "");
  fields.duration = String(_parseDuration(track.duration));
  fields.track_number = pos.track;
  fields.disc_number = pos.disc;
  fields.credits = (Array.isArray(release.extraartists) ? release.extraartists : []).map(function (e) {
    return e.name && e.role ? String(e.role) + ": " + String(e.name) : String(e.name || "");
  }).filter(Boolean).join("; ");

  return {
    id: String(release.id || "") + "-" + String(track.position || ""),
    title: fields.title,
    artist: trackArtist,
    album: albumTitle,
    date: fields.date,
    duration: _parseDuration(track.duration),
    picUrl: fields.cover_url,
    trackNumber: pos.track,
    fields: fields,
    internal: { discogs_release_id: String(release.id || ""), discogs_master_id: release.master_id ? String(release.master_id) : "" }
  };
}

function _searchRequest(req, pageSize, page) {
  return {
    keyword: req.keyword, title: req.title, artist: req.artist, album: req.album,
    config: req.config, separator: req.separator, page: page || 1, pageSize: pageSize
  };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

function searchCovers(request) {
  try {
    var req = request || {};
    if (!_requireToken(req)) return [];
    var limit = Math.max(1, Number(req.pageSize || 5));
    var page = Math.max(1, Number(req.page || 1));
    var raw = _searchReleases(_searchRequest(req, Math.max(20, limit * page)));
    if (raw === AUTH_ERROR || !raw.length) return [];

    var start = (page - 1) * limit;
    var out = [];
    for (var i = start; i < raw.length && out.length < limit; i++) {
      var s = _mapPreview(raw[i], req);
      if (!s) continue;
      if (!s.date) { s.date = "0000"; s.fields.date = "0000"; }
      if (s.picUrl && s.title && s.artist && s.album && s.date) out.push(s);
    }
    return out;
  } catch (e) {
    Platform.log.error(TAG, Platform.i18n.t("error.searchCoversFailed", String(e && e.message ? e.message : e)));
    return [];
  }
}

function searchSongs(request) {
  try {
    var req = request || {};
    if (!_requireToken(req)) return [];
    var pageSize = Math.max(1, Number(req.pageSize || 20));
    var page = Math.max(1, Number(req.page || 1));

    var enrich = true;
    try { enrich = String((req.config && req.config.enrich_tracks) || "true") !== "false"; } catch (e) {}

    if (!enrich) {
      var rawPrev = _searchReleases(_searchRequest(req, pageSize, page));
      if (rawPrev === AUTH_ERROR || !rawPrev.length) return [];
      var previews = [];
      for (var pi = 0; pi < rawPrev.length && previews.length < pageSize; pi++) {
        var p = _mapPreview(rawPrev[pi], req);
        if (p && p.title) previews.push(p);
      }
      return previews;
    }

    var raw = _searchReleases(_searchRequest(req, pageSize));
    if (raw === AUTH_ERROR || !raw.length) return [];

    var cursorKey = _cursorKey(req, pageSize);
    var cursor = page > 1 ? _getCursor(cursorKey) : null;
    var start = cursor !== null ? cursor : (page - 1) * pageSize;
    var end = start + pageSize;
    var budgetEnd = Date.now() + TIME_BUDGET_MS;
    var details = 0;
    var seenTracks = 0;
    var out = [];

    for (var i = 0; i < raw.length && seenTracks < end && out.length < pageSize; i++) {
      if (details >= MAX_DETAILS) break;
      var d = _fetchDetail(raw[i].id, req, budgetEnd);
      if (d === AUTH_ERROR) return [];
      if (!d) {
        Platform.log.warn(TAG, Platform.i18n.t("warn.detailFetchFailed", String(raw[i].id || ""), "empty response"));
        continue;
      }
      if (!_lastDetailCached) details++;

      var tracklist = (Array.isArray(d.tracklist) ? d.tracklist : []).filter(function (tk) {
        return tk && tk.type !== "index" && tk.type !== "heading";
      });
      if (!tracklist.length) {
        if (seenTracks >= start && out.length < pageSize) {
          var s2 = _mapRelease(d, req);
          if (s2 && s2.title) out.push(s2);
        }
        seenTracks++;
        continue;
      }
      for (var t = 0; t < tracklist.length && seenTracks < end; t++) {
        if (seenTracks >= start && out.length < pageSize) {
          var s = _mapTrack(tracklist[t], d, req);
          if (s && s.title) out.push(s);
        }
        seenTracks++;
      }
    }
    if (out.length) _setCursor(cursorKey, start + out.length);
    return out;
  } catch (e) {
    Platform.log.error(TAG, Platform.i18n.t("error.searchSongsFailed", String(e && e.message ? e.message : e)));
    return [];
  }
}
