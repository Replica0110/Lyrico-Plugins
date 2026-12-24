import { ag1EncryptBase64, ag1DecryptBase64ToText } from "./03_ag1.js";

export const QQ_MUSICU_API_URL = "https://u.y.qq.com/cgi-bin/musicu.fcg";
export const QQ_MUSICS_API_URL = "https://u.y.qq.com/cgi-bin/musics.fcg";
// u.y.qq.com 无签名时可能返回 code 2001，shu6 作为备用桌面入口
export const QQ_MUSICU_DESKTOP_URL = "https://shu6.y.qq.com/cgi-bin/musicu.fcg";
const QQ_CLIENT_SEARCH_URL = "https://shc.y.qq.com/soso/fcgi-bin/client_search_cp";
const QQ_WEB_SEARCH_URL = "https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp";
const DEFAULT_HTTP_TIMEOUTS = {
  connectTimeoutMs: 2000,
  readTimeoutMs: 3500
};
const QQ_MUSICU_COMM = {
  ct: "11",
  cv: "1003006",
  v: "1003006",
  os_ver: "15",
  phonetype: "24122RKC7C",
  tmeAppID: "qqmusiclight",
  nettype: "NETWORK_WIFI"
};
export const QQ_DESKTOP_COMM = {
  ct: "19",
  cv: "1873",
  uin: "0",
  tmeAppID: "qqmusic"
};

const ZZC_PART_1_INDEXES = [23, 14, 6, 36, 16, 40, 7, 19];
const ZZC_PART_2_INDEXES = [16, 1, 32, 12, 19, 27, 8, 5];
const ZZC_SCRAMBLE_VALUES = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];
const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function utf8Bytes(str) {
  const bytes = [];
  for (let i = 0; i < str.length; i++) {
    let code = str.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < str.length) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
      }
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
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

function sha1Bytes(str) {
  const bytes = utf8Bytes(str);
  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) bytes.push(0);
  const hiLen = Math.floor(bitLen / 0x100000000);
  const loLen = bitLen >>> 0;
  bytes.push(
    (hiLen >>> 24) & 0xff, (hiLen >>> 16) & 0xff, (hiLen >>> 8) & 0xff, hiLen & 0xff,
    (loLen >>> 24) & 0xff, (loLen >>> 16) & 0xff, (loLen >>> 8) & 0xff, loLen & 0xff
  );

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Array(80);

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = ((bytes[offset + i * 4] << 24) |
        (bytes[offset + i * 4 + 1] << 16) |
        (bytes[offset + i * 4 + 2] << 8) |
        bytes[offset + i * 4 + 3]) >>> 0;
    }
    for (let i = 16; i < 80; i++) {
      const t = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = ((t << 1) | (t >>> 31)) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4;
    for (let i = 0; i < 80; i++) {
      let f, k;
      if (i < 20) {
        f = (b & c) | ((~b) & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = temp;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = [];
  const hs = [h0, h1, h2, h3, h4];
  for (let i = 0; i < 5; i++) {
    out.push((hs[i] >>> 24) & 0xff, (hs[i] >>> 16) & 0xff, (hs[i] >>> 8) & 0xff, hs[i] & 0xff);
  }
  return out;
}

function base64Clean(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const has1 = i + 1 < bytes.length;
    const has2 = i + 2 < bytes.length;
    const b1 = has1 ? bytes[i + 1] : 0;
    const b2 = has2 ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triple >>> 18) & 63];
    out += BASE64_CHARS[(triple >>> 12) & 63];
    if (has1) out += BASE64_CHARS[(triple >>> 6) & 63];
    if (has2) out += BASE64_CHARS[triple & 63];
  }
  return out.replace(/[\/+=]/g, "");
}

export function zzcSign(text) {
  const digest = sha1Bytes(String(text || ""));
  let hex = "";
  for (let i = 0; i < digest.length; i++) {
    const h = digest[i].toString(16).toUpperCase();
    hex += h.length < 2 ? "0" + h : h;
  }
  let part1 = "";
  for (let i = 0; i < ZZC_PART_1_INDEXES.length; i++) {
    const idx = ZZC_PART_1_INDEXES[i];
    if (idx < hex.length) part1 += hex.charAt(idx);
  }
  let part2 = "";
  for (let i = 0; i < ZZC_PART_2_INDEXES.length; i++) {
    const idx = ZZC_PART_2_INDEXES[i];
    if (idx < hex.length) part2 += hex.charAt(idx);
  }
  const part3 = new Array(20);
  for (let i = 0; i < 20; i++) {
    part3[i] = digest[i] ^ ZZC_SCRAMBLE_VALUES[i];
  }
  return ("zzc" + part1 + base64Clean(part3) + part2).toLowerCase();
}

function buildMusicuBody(comm, module, method, param) {
  return JSON.stringify({
    comm: comm,
    req_0: {
      method: method,
      module: module,
      param: param
    }
  });
}

function postMusicuAt(url, comm, module, method, param, httpOptions) {
  const body = buildMusicuBody(comm, module, method, param);
  const text = Platform.http.postText(url, body, Object.assign({
    contentType: "application/json; charset=utf-8",
    headers: { "User-Agent": "Mozilla/5.0" }
  }, DEFAULT_HTTP_TIMEOUTS, httpOptions || {}));
  return JSON.parse(text);
}

// 携带 zzc 签名与 ag-1（AES-128-GCM）请求体加密的 musics.fcg 入口
export function postMusicuDesktopAg1(module, method, param, httpOptions) {
  const body = buildMusicuBody(QQ_DESKTOP_COMM, module, method, param);
  const url = QQ_MUSICS_API_URL + "?encoding=ag-1&sign=" + zzcSign(body);
  const encryptedBody = ag1EncryptBase64(body);
  const respBase64 = Platform.http.postBytes(url, encryptedBody, Object.assign({
    contentType: "text/plain",
    headers: {
      "User-Agent": "Mozilla/5.0",
      "Referer": "https://y.qq.com/",
      "Origin": "https://y.qq.com",
      "Accept": "application/octet-stream"
    }
  }, DEFAULT_HTTP_TIMEOUTS, httpOptions || {}));
  const decrypted = ag1DecryptBase64ToText(respBase64);
  try {
    return JSON.parse(decrypted);
  } catch (_) {
    // 若服务端直接返回明文错误 JSON，则兜底按原文解析
    return JSON.parse(Platform.base64.decodeText(respBase64));
  }
}

// 携带 zzc 签名的 musics.fcg 桌面搜索入口，避免无签名 musicu.fcg 触发 req_0.code=2001 风控
export function postMusicuDesktopSigned(module, method, param, httpOptions) {
  const body = buildMusicuBody(QQ_DESKTOP_COMM, module, method, param);
  const url = QQ_MUSICS_API_URL + "?sign=" + zzcSign(body);
  const text = Platform.http.postText(url, body, Object.assign({
    contentType: "application/json; charset=utf-8",
    headers: {
      "User-Agent": "Mozilla/5.0",
      "Referer": "https://y.qq.com/"
    }
  }, DEFAULT_HTTP_TIMEOUTS, httpOptions || {}));
  return JSON.parse(text);
}

export function postMusicu(module, method, param, httpOptions) {
  return postMusicuAt(QQ_MUSICU_API_URL, QQ_MUSICU_COMM, module, method, param, httpOptions);
}

export function postMusicuDesktopPrimary(module, method, param, httpOptions) {
  return postMusicuAt(QQ_MUSICU_API_URL, QQ_DESKTOP_COMM, module, method, param, httpOptions);
}

export function postMusicuDesktop(module, method, param, httpOptions) {
  return postMusicuAt(QQ_MUSICU_DESKTOP_URL, QQ_DESKTOP_COMM, module, method, param, Object.assign({
    connectTimeoutMs: 2000,
    readTimeoutMs: 3500
  }, httpOptions || {}));
}

// 客户端新版 JSON 搜索接口（new_json=1 返回结构与 musicu 一致，不受 musicu 2001 风控影响）
export function getClientSearch(query, page, pageSize, httpOptions) {
  const url = QQ_CLIENT_SEARCH_URL + "?format=json&aggr=1&cr=1&new_json=1&w=" + encodeURIComponent(String(query || "")) +
    "&n=" + Number(pageSize || 20) + "&p=" + Number(page || 1);
  const text = Platform.http.getText(url, Object.assign({
    headers: {
      "User-Agent": "Mozilla/5.0",
      "Referer": "https://y.qq.com/"
    },
    connectTimeoutMs: 2500,
    readTimeoutMs: 6000
  }, httpOptions || {}));
  return JSON.parse(text);
}

// 网页版搜索接口；不带 Referer 时会静默返回空结果
export function getWebSearch(query, page, pageSize, httpOptions) {
  const url = QQ_WEB_SEARCH_URL + "?format=json&aggr=1&w=" + encodeURIComponent(String(query || "")) +
    "&n=" + Number(pageSize || 20) + "&p=" + Number(page || 1);
  const text = Platform.http.getText(url, Object.assign({
    headers: {
      "User-Agent": "Mozilla/5.0",
      "Referer": "https://y.qq.com/"
    },
    connectTimeoutMs: 1500,
    readTimeoutMs: 2500
  }, httpOptions || {}));
  return JSON.parse(text);
}

export function randomSearchId() {
  return String(Math.floor(10000000000000000 + Math.random() * 80000000000000000));
}
