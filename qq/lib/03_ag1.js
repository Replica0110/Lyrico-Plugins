// QQ 音乐 ag-1 请求加密（AES-128-GCM）与响应解密（21 字节循环 XOR）
const AG1_KEY = [
  0xbd, 0x30, 0x5f, 0x10, 0xd0, 0xff, 0x74, 0xb6,
  0xef, 0x54, 0xda, 0xb8, 0x35, 0xb5, 0xe1, 0xcf
];
export const AG1_RESP_KEY = [
  122, 63, 140, 29, 94, 155, 47, 10, 108, 77, 126,
  139, 31, 58, 92, 157, 14, 43, 111, 74, 129
];

const SBOX = [
  0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
  0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
  0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
  0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
  0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
  0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
  0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
  0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
  0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
  0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
  0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
  0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
  0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
  0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
  0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
  0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16
];
const RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

function xtime(a) {
  return ((a << 1) ^ ((a & 0x80) ? 0x1b : 0)) & 0xff;
}

function expandKey128(key) {
  const rk = key.slice(0, 16);
  for (let round = 0; round < 10; round++) {
    const base = rk.length;
    const t0 = SBOX[rk[base - 3]] ^ RCON[round];
    const t1 = SBOX[rk[base - 2]];
    const t2 = SBOX[rk[base - 1]];
    const t3 = SBOX[rk[base - 4]];
    rk.push(rk[base - 16] ^ t0, rk[base - 15] ^ t1, rk[base - 14] ^ t2, rk[base - 13] ^ t3);
    for (let i = 4; i < 16; i++) {
      rk.push(rk[base + i - 16] ^ rk[base + i - 4]);
    }
  }
  return rk;
}

const AG1_ROUND_KEYS = expandKey128(AG1_KEY);

function aes128EncryptBlock(rk, input) {
  const s = new Array(16);
  for (let i = 0; i < 16; i++) s[i] = input[i] ^ rk[i];

  for (let round = 1; round <= 10; round++) {
    // SubBytes + ShiftRows
    const b0 = SBOX[s[0]],  b1 = SBOX[s[5]],  b2 = SBOX[s[10]], b3 = SBOX[s[15]];
    const b4 = SBOX[s[4]],  b5 = SBOX[s[9]],  b6 = SBOX[s[14]], b7 = SBOX[s[3]];
    const b8 = SBOX[s[8]],  b9 = SBOX[s[13]], b10 = SBOX[s[2]], b11 = SBOX[s[7]];
    const b12 = SBOX[s[12]], b13 = SBOX[s[1]], b14 = SBOX[s[6]], b15 = SBOX[s[11]];

    const off = round * 16;
    if (round < 10) {
      // MixColumns + AddRoundKey
      const cols = [
        [b0, b1, b2, b3],
        [b4, b5, b6, b7],
        [b8, b9, b10, b11],
        [b12, b13, b14, b15]
      ];
      for (let c = 0; c < 4; c++) {
        const a0 = cols[c][0], a1 = cols[c][1], a2 = cols[c][2], a3 = cols[c][3];
        const t = a0 ^ a1 ^ a2 ^ a3;
        s[c * 4]     = a0 ^ t ^ xtime(a0 ^ a1) ^ rk[off + c * 4];
        s[c * 4 + 1] = a1 ^ t ^ xtime(a1 ^ a2) ^ rk[off + c * 4 + 1];
        s[c * 4 + 2] = a2 ^ t ^ xtime(a2 ^ a3) ^ rk[off + c * 4 + 2];
        s[c * 4 + 3] = a3 ^ t ^ xtime(a3 ^ a0) ^ rk[off + c * 4 + 3];
      }
    } else {
      s[0] = b0 ^ rk[off];      s[1] = b1 ^ rk[off + 1];   s[2] = b2 ^ rk[off + 2];   s[3] = b3 ^ rk[off + 3];
      s[4] = b4 ^ rk[off + 4];  s[5] = b5 ^ rk[off + 5];   s[6] = b6 ^ rk[off + 6];   s[7] = b7 ^ rk[off + 7];
      s[8] = b8 ^ rk[off + 8];  s[9] = b9 ^ rk[off + 9];   s[10] = b10 ^ rk[off + 10]; s[11] = b11 ^ rk[off + 11];
      s[12] = b12 ^ rk[off + 12]; s[13] = b13 ^ rk[off + 13]; s[14] = b14 ^ rk[off + 14]; s[15] = b15 ^ rk[off + 15];
    }
  }
  return s;
}

const AG1_H = aes128EncryptBlock(AG1_ROUND_KEYS, [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0]);

function gfMul(x, y) {
  const z = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
  const v = y.slice(0, 16);
  for (let i = 0; i < 128; i++) {
    if ((x[i >> 3] & (0x80 >>> (i & 7))) !== 0) {
      for (let j = 0; j < 16; j++) z[j] ^= v[j];
    }
    const lsb = v[15] & 1;
    for (let j = 15; j > 0; j--) {
      v[j] = ((v[j] >>> 1) | ((v[j - 1] & 1) << 7)) & 0xff;
    }
    v[0] = (v[0] >>> 1) & 0xff;
    if (lsb) v[0] ^= 0xe1;
  }
  return z;
}

function ghash(h, ciphertext) {
  let y = [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0];
  for (let off = 0; off < ciphertext.length; off += 16) {
    for (let i = 0; i < 16; i++) {
      y[i] ^= (off + i < ciphertext.length) ? ciphertext[off + i] : 0;
    }
    y = gfMul(y, h);
  }
  // AAD length = 0 (first 8 bytes), ciphertext bit length (last 8 bytes, big-endian)
  const bitLen = ciphertext.length * 8;
  const hi = Math.floor(bitLen / 0x100000000);
  const lo = bitLen >>> 0;
  const lenBlock = [
    0, 0, 0, 0, 0, 0, 0, 0,
    (hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff,
    (lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff
  ];
  for (let i = 0; i < 16; i++) y[i] ^= lenBlock[i];
  return gfMul(y, h);
}

function inc32(counter) {
  const n = (((counter[12] << 24) | (counter[13] << 16) | (counter[14] << 8) | counter[15]) + 1) >>> 0;
  counter[12] = (n >>> 24) & 0xff;
  counter[13] = (n >>> 16) & 0xff;
  counter[14] = (n >>> 8) & 0xff;
  counter[15] = n & 0xff;
}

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

function randomIv12() {
  const iv = new Array(12);
  for (let i = 0; i < 12; i++) iv[i] = Math.floor(Math.random() * 256) & 0xff;
  return iv;
}

export function ag1EncryptBytes(plainText, ivOverride) {
  const iv = Array.isArray(ivOverride) && ivOverride.length === 12 ? ivOverride.slice(0, 12) : randomIv12();
  const plain = utf8Bytes(String(plainText || ""));
  const j0 = iv.concat([0, 0, 0, 1]);
  const counter = j0.slice(0, 16);
  const cipher = new Array(plain.length);

  for (let off = 0; off < plain.length; off += 16) {
    inc32(counter);
    const ks = aes128EncryptBlock(AG1_ROUND_KEYS, counter);
    const end = Math.min(16, plain.length - off);
    for (let i = 0; i < end; i++) {
      cipher[off + i] = plain[off + i] ^ ks[i];
    }
  }

  const s = ghash(AG1_H, cipher);
  const eJ0 = aes128EncryptBlock(AG1_ROUND_KEYS, j0);
  const tag = new Array(16);
  for (let i = 0; i < 16; i++) tag[i] = s[i] ^ eJ0[i];

  return iv.concat(cipher, tag);
}

export function ag1EncryptBase64(plainText, ivOverride) {
  return Platform.base64.encodeBytes(ag1EncryptBytes(plainText, ivOverride));
}

export function ag1DecryptBase64ToText(respBase64) {
  const xored = Platform.bytes.xorBase64(String(respBase64 || ""), AG1_RESP_KEY);
  return Platform.base64.decodeText(xored);
}
