const APP_VER = "3.1.17.204416";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; WOW64) AppleWebKit/537.36 (KHTML, like Gecko) Safari/537.36 Chrome/91.0.4472.164 NeteaseMusicDesktop/" +
  APP_VER;

const AES_163_KEY = "#14ljk_!\\]&0U<'(";
const EAPI_KEY = "e82ckenh8dichen8";
const DEVICEID_XOR_KEY = "3go8&$8*3*3h0k(2)2";
const NE_CACHE_KEY = "netease.anonymous.session.v2";
const NE_CACHE_TTL_MS = 12 * 60 * 60 * 1000;
const EAPI_HOSTS = [
  "https://interface.music.163.com",
  "https://interface3.music.163.com"
];

let DEVICE_ID = randomHex(32);
let CLIENT_SIGN = generateClientSign();
let neInitialized = false;
let anonCookieJar = {};
let neCacheDirty = false;
let neOsVer = "Microsoft-Windows-10-Professional-build-19045-64bit";
let neMode = randomItem([
  "MS-iCraft B760M WIFI",
  "ASUS ROG STRIX Z790",
  "MSI MAG B550 TOMAHAWK",
  "ASRock X670E Taichi",
  "GIGABYTE Z790 AORUS ELITE"
]);

function randomInt(max) {
  return Math.floor(Math.random() * max);
}

function randomItem(items) {
  return items[randomInt(items.length)];
}

function randomHex(length) {
  const chars = "0123456789abcdef";
  let out = "";
  for (let i = 0; i < length; i++) {
    out += chars.charAt(randomInt(chars.length));
  }
  return out;
}

function randomUpper(length) {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let out = "";
  for (let i = 0; i < length; i++) {
    out += chars.charAt(randomInt(chars.length));
  }
  return out;
}

function randomLower(length) {
  const chars = "abcdefghijklmnopqrstuvwxyz";
  let out = "";
  for (let i = 0; i < length; i++) {
    out += chars.charAt(randomInt(chars.length));
  }
  return out;
}

function randomMac() {
  const parts = [];
  for (let i = 0; i < 6; i++) {
    parts.push(randomInt(256).toString(16).padStart(2, "0").toUpperCase());
  }
  return parts.join(":");
}

function generateClientSign() {
  return randomMac() + "@@@" + randomUpper(8) + "@@@@@@" + randomHex(64);
}

function rotateDeviceIdentity() {
  DEVICE_ID = randomHex(32);
  CLIENT_SIGN = generateClientSign();
  neMode = randomItem([
    "MS-iCraft B760M WIFI",
    "ASUS ROG STRIX Z790",
    "MSI MAG B550 TOMAHAWK",
    "ASRock X670E Taichi",
    "GIGABYTE Z790 AORUS ELITE"
  ]);
}

function mergeObjects(a, b) {
  const out = {};
  Object.keys(a || {}).forEach(function (key) {
    out[key] = a[key];
  });
  Object.keys(b || {}).forEach(function (key) {
    out[key] = b[key];
  });
  return out;
}

function isAuthCookieKey(key) {
  const upper = String(key || "").trim().toUpperCase();
  return upper === "MUSIC_U" || upper === "__CSRF" || upper === "MUSIC_SNS";
}

function hasAuthCookies(cookies) {
  if (!cookies || typeof cookies !== "object") return false;
  return Object.keys(cookies).some(function (key) {
    return isAuthCookieKey(key) && cookies[key] != null && String(cookies[key]).trim().length > 0;
  });
}

function stripAuthCookies(cookies) {
  const out = {};
  Object.keys(cookies || {}).forEach(function (key) {
    if (!isAuthCookieKey(key) && cookies[key] != null && String(cookies[key]).length > 0) {
      out[key] = String(cookies[key]);
    }
  });
  return out;
}

function parseUserCookies(request) {
  const raw =
    request && request.config && request.config.cookie
      ? String(request.config.cookie).trim()
      : "";
  if (!raw) return {};

  if (raw.indexOf("=") === -1) {
    return { MUSIC_U: raw };
  }

  const parsed = {};
  raw.split(";").forEach(function (part) {
    const idx = part.indexOf("=");
    if (idx <= 0) return;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key && val) {
      parsed[key] = val;
    }
  });
  return parsed;
}

function formatCookieHeader(cookies) {
  return Object.keys(cookies || {})
    .filter(function (key) {
      return cookies[key] != null && String(cookies[key]).length > 0;
    })
    .map(function (key) {
      return key + "=" + cookies[key];
    })
    .join("; ");
}

function sanitizeErrorMessage(err) {
  const msg = String(err && err.message ? err.message : err || "Unknown error");
  return msg
    .replace(/MUSIC_U=[^;\s,]+/gi, "MUSIC_U=[REDACTED]")
    .replace(/Cookie\s*[:=]\s*[^\r\n]+/gi, "Cookie=[REDACTED]")
    .slice(0, 240);
}

function createRequestContext(startedAt) {
  const start = startedAt || Date.now();
  return {
    startedAt: start,
    deadlineAt: start + 11500,
    eapiDeadlineAt: start + 5000,
    anonLoginAttempts: 0,
    maxAnonLoginAttempts: 2,
    anonLoginFailed: false
  };
}

function getRemainingMs(ctx, useEapiDeadline) {
  if (!ctx) return 8000;
  const target = useEapiDeadline ? ctx.eapiDeadlineAt : ctx.deadlineAt;
  return Math.max(0, target - Date.now());
}

function computeTimeouts(ctx, useEapiDeadline, maxConnect, maxRead) {
  const remaining = getRemainingMs(ctx, useEapiDeadline);
  if (remaining < 400) {
    throw new Error("Time budget exhausted");
  }
  const connectTimeoutMs = Math.min(
    maxConnect || 3000,
    Math.max(250, Math.floor(remaining * 0.4))
  );
  const readTimeoutMs = Math.min(
    maxRead || 4500,
    Math.max(300, remaining - connectTimeoutMs)
  );
  return {
    connectTimeoutMs: connectTimeoutMs,
    readTimeoutMs: readTimeoutMs
  };
}

function applyAnonSetCookie(headers) {
  if (!headers) return false;

  const setCookies =
    headers["Set-Cookie"] ||
    headers["set-cookie"] ||
    headers["SET-COOKIE"] ||
    [];

  const list = Array.isArray(setCookies) ? setCookies : [String(setCookies)];
  const changedKeys = [];

  list.forEach(function (line) {
    if (!line) return;

    const first = String(line).split(";")[0];
    const index = first.indexOf("=");
    if (index <= 0) return;

    const key = first.slice(0, index).trim();
    const value = first.slice(index + 1).trim();

    if (key && value && !isAuthCookieKey(key)) {
      if (anonCookieJar[key] !== value) {
        changedKeys.push(key);
      }
      anonCookieJar[key] = value;
    }
  });

  if (changedKeys.length > 0) {
    neCacheDirty = true;
    Platform.log.debug("NE", "Anon Set-Cookie changed keys=" + changedKeys.join(","));
    return true;
  }

  return false;
}

function hasHostCache() {
  return (
    Platform.cache &&
    typeof Platform.cache.get === "function" &&
    typeof Platform.cache.set === "function"
  );
}

function hasUsableAnonCookies(cookies) {
  if (!cookies || hasAuthCookies(cookies)) return false;
  return Boolean(cookies.MUSIC_A || cookies.NMTID);
}

function loadNeCache() {
  if (!hasHostCache()) {
    return false;
  }

  const text = Platform.cache.get(NE_CACHE_KEY);
  if (!text) {
    return false;
  }

  try {
    const state = JSON.parse(text);
    const cookies = state && state.cookies ? state.cookies : {};
    if (hasAuthCookies(cookies) || !hasUsableAnonCookies(cookies)) {
      Platform.log.warn("NE", "Anonymous session cache polluted or empty; clearing");
      if (typeof Platform.cache.remove === "function") {
        Platform.cache.remove(NE_CACHE_KEY);
      }
      return false;
    }

    DEVICE_ID = String(state.deviceId || cookies.deviceId || DEVICE_ID);
    CLIENT_SIGN = String(state.clientSign || cookies.clientSign || CLIENT_SIGN);
    neOsVer = String(state.osver || cookies.osver || neOsVer);
    neMode = String(state.mode || cookies.mode || neMode);
    anonCookieJar = stripAuthCookies(cookies);

    return hasUsableAnonCookies(anonCookieJar);
  } catch (e) {
    Platform.log.warn(
      "NE",
      "Anonymous session cache invalid; clearing: " + sanitizeErrorMessage(e)
    );
    if (typeof Platform.cache.remove === "function") {
      Platform.cache.remove(NE_CACHE_KEY);
    }
    return false;
  }
}

function saveNeCache() {
  if (!hasHostCache()) return;
  const cleanCookies = stripAuthCookies(anonCookieJar);
  if (!hasUsableAnonCookies(cleanCookies)) return;

  Platform.cache.set(
    NE_CACHE_KEY,
    JSON.stringify({
      deviceId: DEVICE_ID,
      clientSign: CLIENT_SIGN,
      osver: neOsVer,
      mode: neMode,
      cookies: cleanCookies
    }),
    NE_CACHE_TTL_MS
  );
  neCacheDirty = false;
}

function clearNeCache() {
  neInitialized = false;
  anonCookieJar = {};
  neCacheDirty = false;
  if (Platform.cache && typeof Platform.cache.remove === "function") {
    Platform.cache.remove(NE_CACHE_KEY);
  }
}

function utf8Bytes(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      }
    }
    if (code <= 0x7f) {
      bytes.push(code);
    } else if (code <= 0x7ff) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      bytes.push(
        0xe0 | (code >> 12),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return bytes;
}

function base64EncodeBytes(bytes) {
  const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i] & 0xff;
    const b1 = i + 1 < bytes.length ? bytes[i + 1] & 0xff : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] & 0xff : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += table[(triple >> 18) & 0x3f];
    out += table[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? table[(triple >> 6) & 0x3f] : "=";
    out += i + 2 < bytes.length ? table[triple & 0x3f] : "=";
  }
  return out;
}

function leftRotate(value, shift) {
  return ((value << shift) | (value >>> (32 - shift))) >>> 0;
}

function md5Bytes(inputBytes) {
  const s = [
    7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21
  ];
  const k = [
    0xd76aa478, 0xe8c7b756, 0x242070db, 0xc1bdceee,
    0xf57c0faf, 0x4787c62a, 0xa8304613, 0xfd469501,
    0x698098d8, 0x8b44f7af, 0xffff5bb1, 0x895cd7be,
    0x6b901122, 0xfd987193, 0xa679438e, 0x49b40821,
    0xf61e2562, 0xc040b340, 0x265e5a51, 0xe9b6c7aa,
    0xd62f105d, 0x02441453, 0xd8a1e681, 0xe7d3fbc8,
    0x21e1cde6, 0xc33707d6, 0xf4d50d87, 0x455a14ed,
    0xa9e3e905, 0xfcefa3f8, 0x676f02d9, 0x8d2a4c8a,
    0xfffa3942, 0x8771f681, 0x6d9d6122, 0xfde5380c,
    0xa4beea44, 0x4bdecfa9, 0xf6bb4b60, 0xbebfbc70,
    0x289b7ec6, 0xeaa127fa, 0xd4ef3085, 0x04881d05,
    0xd9d4d039, 0xe6db99e5, 0x1fa27cf8, 0xc4ac5665,
    0xf4292244, 0x432aff97, 0xab9423a7, 0xfc93a039,
    0x655b59c3, 0x8f0ccc92, 0xffeff47d, 0x85845dd1,
    0x6fa87e4f, 0xfe2ce6e0, 0xa3014314, 0x4e0811a1,
    0xf7537e82, 0xbd3af235, 0x2ad7d2bb, 0xeb86d391
  ];

  const bytes = inputBytes.slice();
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) {
    bytes.push(0);
  }

  const lengthLow = bitLength >>> 0;
  const lengthHigh = Math.floor(bitLength / 4294967296) >>> 0;
  for (let i = 0; i < 4; i++) bytes.push((lengthLow >>> (8 * i)) & 0xff);
  for (let i = 0; i < 4; i++) bytes.push((lengthHigh >>> (8 * i)) & 0xff);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  for (let offset = 0; offset < bytes.length; offset += 64) {
    const m = [];
    for (let i = 0; i < 16; i++) {
      const j = offset + i * 4;
      m[i] =
        ((bytes[j] & 0xff) |
          ((bytes[j + 1] & 0xff) << 8) |
          ((bytes[j + 2] & 0xff) << 16) |
          ((bytes[j + 3] & 0xff) << 24)) >>>
        0;
    }

    let a = a0;
    let b = b0;
    let c = c0;
    let d = d0;

    for (let i = 0; i < 64; i++) {
      let f;
      let g;
      if (i < 16) {
        f = ((b & c) | (~b & d)) >>> 0;
        g = i;
      } else if (i < 32) {
        f = ((d & b) | (~d & c)) >>> 0;
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        f = (b ^ c ^ d) >>> 0;
        g = (3 * i + 5) % 16;
      } else {
        f = (c ^ (b | ~d)) >>> 0;
        g = (7 * i) % 16;
      }

      const temp = d;
      d = c;
      c = b;
      const sum = (a + f + k[i] + m[g]) >>> 0;
      b = (b + leftRotate(sum, s[i])) >>> 0;
      a = temp;
    }

    a0 = (a0 + a) >>> 0;
    b0 = (b0 + b) >>> 0;
    c0 = (c0 + c) >>> 0;
    d0 = (d0 + d) >>> 0;
  }

  const digest = [];
  [a0, b0, c0, d0].forEach(function (word) {
    digest.push(word & 0xff);
    digest.push((word >>> 8) & 0xff);
    digest.push((word >>> 16) & 0xff);
    digest.push((word >>> 24) & 0xff);
  });
  return digest;
}

function getAnonimousUsername(deviceId) {
  let xored = "";
  for (let i = 0; i < deviceId.length; i++) {
    const left = deviceId.charCodeAt(i);
    const right = DEVICEID_XOR_KEY.charCodeAt(i % DEVICEID_XOR_KEY.length);
    xored += String.fromCharCode(left ^ right);
  }
  const md5Digest = md5Bytes(utf8Bytes(xored));
  const base64Md5 = base64EncodeBytes(md5Digest);
  const combined = deviceId + " " + base64Md5;
  return base64EncodeBytes(utf8Bytes(combined));
}

function buildEapiParams(path, params, encryptPath, headerCookies) {
  headerCookies = headerCookies || {};

  const header = {
    clientSign: headerCookies.clientSign || CLIENT_SIGN,
    osver: headerCookies.osver || neOsVer,
    deviceId: headerCookies.deviceId || DEVICE_ID,
    os: headerCookies.os || "pc",
    appver: headerCookies.appver || APP_VER,
    requestId: String(Date.now())
  };

  const finalParams = {};
  Object.keys(params || {}).forEach(function (key) {
    finalParams[key] = params[key];
  });

  finalParams.header = JSON.stringify(header);
  if (finalParams.e_r == null) {
    finalParams.e_r = true;
  }

  const actualEncryptPath = encryptPath || path.replace("/eapi/", "/api/");
  const paramsText = JSON.stringify(finalParams);

  const digest = Platform.crypto.md5(
    "nobody" + actualEncryptPath + "use" + paramsText + "md5forencrypt"
  );

  const data =
    actualEncryptPath +
    "-36cd479b6b5-" +
    paramsText +
    "-36cd479b6b5-" +
    digest;

  return Platform.crypto.aesEcbPkcs5EncryptHex(data, EAPI_KEY);
}

function decryptEapiResponseBase64(base64) {
  if (!base64) return "";
  return Platform.crypto.aesEcbPkcs5DecryptBase64ToText(base64, EAPI_KEY);
}

function eapiRequestRaw(path, params, options) {
  options = options || {};

  if (!Platform.http || typeof Platform.http.postBytesResponse !== "function") {
    throw new Error("Host API missing: Platform.http.postBytesResponse");
  }

  const baseHost = options.host || EAPI_HOSTS[0];
  const hostHeader = baseHost.replace(/^https?:\/\//, "");
  const requestCookies = options.cookies || {};
  const headerCookies = options.headerCookies || requestCookies;

  const encryptedHex = buildEapiParams(
    path,
    params || {},
    options.encryptPath,
    headerCookies
  );

  const formBody = "params=" + encryptedHex;

  const response = Platform.http.postBytesResponse(baseHost + path, formBody, {
    contentType: "application/x-www-form-urlencoded",
    headers: {
      "User-Agent": USER_AGENT,
      "Referer": "https://music.163.com/",
      "Accept": "*/*",
      "Host": hostHeader,
      "Cookie": formatCookieHeader(requestCookies)
    },
    connectTimeoutMs: options.connectTimeoutMs || 2500,
    readTimeoutMs: options.readTimeoutMs || 3500
  });

  if (options.persistCookies) {
    applyAnonSetCookie(response.headers);
  }

  const bodyBase64 = response.bodyBase64 || "";
  const decrypted = decryptEapiResponseBase64(bodyBase64);

  if (!decrypted) {
    throw new Error(
      "Empty EAPI response: host=" +
        hostHeader +
        ", path=" +
        path +
        ", http=" +
        response.code
    );
  }

  return decrypted;
}

function buildPreCookies() {
  return {
    os: "pc",
    deviceId: DEVICE_ID,
    osver: neOsVer,
    clientSign: CLIENT_SIGN,
    channel: "netease",
    mode: neMode,
    appver: APP_VER
  };
}

function ensureNeInit(forceRefresh, ctx) {
  ctx = ctx || createRequestContext();

  if (hasAuthCookies(anonCookieJar)) {
    clearNeCache();
  }

  if (neInitialized && !forceRefresh && hasUsableAnonCookies(anonCookieJar)) {
    return;
  }

  if (!forceRefresh && loadNeCache()) {
    neCacheDirty = false;
    neInitialized = true;
    return;
  }

  if (ctx.anonLoginFailed || ctx.anonLoginAttempts >= ctx.maxAnonLoginAttempts) {
    ctx.anonLoginFailed = true;
    throw new Error("Anonymous login retry budget exhausted");
  }

  let lastError = null;
  while (ctx.anonLoginAttempts < ctx.maxAnonLoginAttempts) {
    if (getRemainingMs(ctx, true) < 500) {
      lastError = new Error("Anonymous login time budget exhausted");
      break;
    }

    const attemptIndex = ctx.anonLoginAttempts;
    ctx.anonLoginAttempts += 1;

    if (attemptIndex > 0 || forceRefresh) {
      rotateDeviceIdentity();
    }

    const preCookies = buildPreCookies();
    anonCookieJar = mergeObjects({}, preCookies);

    const username = getAnonimousUsername(DEVICE_ID);
    const host = EAPI_HOSTS[attemptIndex % EAPI_HOSTS.length];

    try {
      const timeouts = computeTimeouts(ctx, true, 1800, 2500);
      const raw = eapiRequestRaw(
        "/eapi/register/anonimous",
        {
          username: username,
          e_r: true
        },
        {
          host: host,
          cookies: preCookies,
          headerCookies: preCookies,
          persistCookies: true,
          connectTimeoutMs: timeouts.connectTimeoutMs,
          readTimeoutMs: timeouts.readTimeoutMs
        }
      );

      const root = JSON.parse(raw);
      if (Number(root.code) !== 200) {
        throw new Error(
          "anonimous code=" +
            String(root.code) +
            " msg=" +
            String(root.message || root.msg || "")
        );
      }

      if (!anonCookieJar.WNMCID) {
        anonCookieJar.WNMCID = randomLower(6) + "." + Date.now() + ".01.0";
      }

      neInitialized = true;
      neCacheDirty = true;
      saveNeCache();
      Platform.log.debug(
        "NE",
        "Anonymous login ok on attempt " + String(attemptIndex + 1) + " via " + host
      );
      return;
    } catch (e) {
      lastError = e;
      anonCookieJar = {};
      neInitialized = false;
      Platform.log.warn(
        "NE",
        "Anonymous login attempt " +
          String(attemptIndex + 1) +
          " failed: " +
          sanitizeErrorMessage(e)
      );
    }
  }

  ctx.anonLoginFailed = true;
  throw lastError || new Error("NE anonymous login failed");
}

function isSessionOrRiskCode(code) {
  const num = Number(code);
  return (
    num === 301 ||
    num === 401 ||
    num === -460 ||
    num === 400 ||
    num === 405 ||
    num === 406
  );
}

function eapiRequest(path, params, options) {
  options = options || {};
  const ctx = options.ctx || createRequestContext();
  const userCookies = parseUserCookies(options.request);
  const hasUserAuth = Object.keys(userCookies).length > 0;

  if (!hasUserAuth && ctx.anonLoginFailed) {
    throw new Error("Skip EAPI: anonymous login unavailable");
  }

  const maxAttempts = hasUserAuth ? 1 : 2;
  let lastError = null;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (getRemainingMs(ctx, true) < 500) {
      lastError = new Error("EAPI time budget exhausted: " + path);
      break;
    }
    if (!hasUserAuth && attempt > 0 && (ctx.anonLoginFailed || ctx.anonLoginAttempts >= ctx.maxAnonLoginAttempts)) {
      break;
    }

    try {
      let requestCookies;
      if (hasUserAuth) {
        requestCookies = mergeObjects(buildPreCookies(), userCookies);
      } else {
        ensureNeInit(attempt > 0, ctx);
        requestCookies = stripAuthCookies(anonCookieJar);
      }

      const timeouts = computeTimeouts(ctx, true, 2200, 3200);
      const raw = eapiRequestRaw(path, params || {}, {
        host: EAPI_HOSTS[attempt % EAPI_HOSTS.length],
        encryptPath: options.encryptPath,
        cookies: requestCookies,
        headerCookies: requestCookies,
        persistCookies: !hasUserAuth,
        connectTimeoutMs: timeouts.connectTimeoutMs,
        readTimeoutMs: timeouts.readTimeoutMs
      });

      let root;
      try {
        root = JSON.parse(raw);
      } catch (parseErr) {
        throw new Error(
          "EAPI invalid JSON: path=" + path + ", raw=" + raw.slice(0, 120)
        );
      }

      if (Number(root.code) !== 200) {
        const msg = String(root.message || root.msg || "");
        if (!hasUserAuth && isSessionOrRiskCode(root.code)) {
          clearNeCache();
        }
        throw new Error(
          "EAPI business error: path=" +
            path +
            ", code=" +
            String(root.code) +
            (msg ? ", msg=" + msg : "")
        );
      }

      if (!hasUserAuth && neCacheDirty) {
        saveNeCache();
      }

      return root;
    } catch (e) {
      lastError = e;
      Platform.log.warn(
        "NE",
        "EAPI request failed (attempt " +
          String(attempt + 1) +
          ", path=" +
          path +
          "): " +
          sanitizeErrorMessage(e)
      );
      if (!hasUserAuth && attempt === 0) {
        clearNeCache();
      }
    }
  }

  throw lastError || new Error("EAPI request failed: " + path);
}

function buildPlainHeaders(request) {
  const userCookies = parseUserCookies(request);
  const hasUserAuth = Object.keys(userCookies).length > 0;
  const base = {
    os: "pc",
    appver: APP_VER
  };
  const cookies = hasUserAuth
    ? mergeObjects(base, userCookies)
    : mergeObjects(base, stripAuthCookies(anonCookieJar));

  return {
    "User-Agent": USER_AGENT,
    "Referer": "https://music.163.com/",
    "Origin": "https://music.163.com",
    "Accept": "application/json, text/plain, */*",
    "Cookie": formatCookieHeader(cookies)
  };
}

function postForm(url, params, options) {
  options = options || {};
  const ctx = options.ctx;
  const timeouts = ctx
    ? computeTimeouts(ctx, false, options.connectTimeoutMs || 2500, options.readTimeoutMs || 4000)
    : {
        connectTimeoutMs: options.connectTimeoutMs || 2500,
        readTimeoutMs: options.readTimeoutMs || 4000
      };

  const body = Object.keys(params || {})
    .map(function (key) {
      return encodeURIComponent(key) + "=" + encodeURIComponent(String(params[key]));
    })
    .join("&");

  const text = Platform.http.postText(url, body, {
    contentType: "application/x-www-form-urlencoded; charset=utf-8",
    headers: buildPlainHeaders(options.request),
    connectTimeoutMs: timeouts.connectTimeoutMs,
    readTimeoutMs: timeouts.readTimeoutMs
  });

  return JSON.parse(text);
}

function getJson(url, options) {
  options = options || {};
  const ctx = options.ctx;
  const timeouts = ctx
    ? computeTimeouts(ctx, false, options.connectTimeoutMs || 2500, options.readTimeoutMs || 4000)
    : {
        connectTimeoutMs: options.connectTimeoutMs || 2500,
        readTimeoutMs: options.readTimeoutMs || 4000
      };

  const text = Platform.http.getText(url, {
    headers: buildPlainHeaders(options.request),
    connectTimeoutMs: timeouts.connectTimeoutMs,
    readTimeoutMs: timeouts.readTimeoutMs
  });

  return JSON.parse(text);
}

function formatDate(millis) {
  const value = Number(millis || 0);
  if (!value) return "";

  const d = new Date(value);
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");

  return d.getFullYear() + "-" + month + "-" + day;
}
