const Metadata = {
  prefix: "netease.metadata.v1.",
  ttl: 7 * 24 * 3600 * 1000,
  memory: new Map(),
  enabled(request) {
    const value = (request.config || {}).metadata_details;
    return request.metadata !== false && value !== false && value !== "false";
  },
  get(key) {
    key = this.prefix + key;
    const entry = this.memory.get(key);
    if (entry && entry.until > Date.now()) return entry.value;
    this.memory.delete(key);
    try {
      const raw = Platform.cache && Platform.cache.get(key);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  },
  set(key, value, ttl) {
    ttl = ttl == null ? this.ttl : ttl;
    key = this.prefix + key;
    this.memory.set(key, { value: value, until: Date.now() + ttl });
    try {
      if (Platform.cache) Platform.cache.set(key, JSON.stringify(value), ttl);
    } catch (_) {}
  },
  text(value) {
    return typeof value === "string" ? value.replace(/[\u200B-\u200D\uFEFF]/g, "").trim() : "";
  },
  names(values) {
    const list = Array.isArray(values) ? values : [];
    return [...new Set(list.map(value => this.text(value)).filter(Boolean))];
  },
  apply(song, fields, separator) {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) return;
    Object.keys(fields).forEach(key => {
      const value = Array.isArray(fields[key])
        ? this.names(fields[key]).join(separator || "/")
        : this.text(fields[key]);
      if (value && !song.fields[key]) song.fields[key] = value;
    });
    song.trackNumber = song.fields.track_number || song.trackNumber;
    song.discNumber = song.fields.disc_number || song.discNumber;
  },
  select(songs, key, limit) {
    return [...new Set(songs.slice(0, limit).map(key).filter(Boolean))];
  },
  run(startedAt, fetch) {
    if (this.get("cooldown")) return null;
    const remaining = startedAt + 11000 - Date.now();
    if (remaining < 600) return null;
    const connectTimeoutMs = Math.min(1200, Math.floor(remaining / 3));
    const options = {
      connectTimeoutMs: connectTimeoutMs,
      readTimeoutMs: Math.min(2500, remaining - connectTimeoutMs)
    };
    try {
      return fetch(options);
    } catch (error) {
      this.set("cooldown", true, 2 * 60 * 1000);
      Platform.log.warn("Metadata", String(error && error.message ? error.message : error));
      return null;
    }
  }
};

function enrichMetadata(songs, request, startedAt) {
  if (!songs || !songs.length || !Metadata.enabled(request)) return songs;
  const albumKey = song => {
    const id = String((song.internal || {}).albumId || "");
    return /^[1-9]\d*$/.test(id) ? id : "";
  };
  const albums = Metadata.select(songs, albumKey, 3).filter(id => !Metadata.get("album." + id));
  if (albums.length) {
    Metadata.run(startedAt, options => {
      const params = albums.map(
        id => encodeURIComponent("/api/v1/album/" + id) + "=" + encodeURIComponent("{}")
      );
      const root = JSON.parse(
        Platform.http.postText(
          "https://music.163.com/api/batch",
          params.join("&"),
          Object.assign(
            {
              contentType: "application/x-www-form-urlencoded; charset=utf-8",
              headers: buildPlainHeaders(request)
            },
            options
          )
        )
      );
      let failed = Number(root.code) !== 200;
      albums.forEach(id => {
        const result = root["/api/v1/album/" + id];
        if (!result || Number(result.code) !== 200 || !result.album || String(result.album.id) !== id) {
          failed = true;
          return;
        }
        const album = result.album;
        const artists =
          Array.isArray(album.artists) && album.artists.length
            ? album.artists
            : album.artist
              ? [album.artist]
              : [];
        Metadata.set("album." + id, {
          album_artist: Metadata.names(artists.map(artist => artist && artist.name))
        });
      });
      if (failed) throw new Error("NetEase metadata response rejected or incomplete");
      return true;
    });
  }
  songs.forEach(song => Metadata.apply(song, Metadata.get("album." + albumKey(song)), request.separator));
  return songs;
}
