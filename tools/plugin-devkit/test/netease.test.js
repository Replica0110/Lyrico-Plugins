import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { loadPlugin } from '../src/plugin-loader.js';
import { createRuntime } from '../src/runtime.js';
import { validateFunctionResult } from '../src/result-parser.js';

const root = fileURLToPath(new URL('../../../netease/', import.meta.url));
const EAPI_KEY = 'e82ckenh8dichen8';

function encryptEapiPayload(obj) {
  const cipher = crypto.createCipheriv('aes-128-ecb', Buffer.from(EAPI_KEY, 'utf8'), null);
  cipher.setAutoPadding(true);
  const text = JSON.stringify(obj);
  return Buffer.concat([cipher.update(Buffer.from(text, 'utf8')), cipher.final()]).toString('base64');
}

function makeSampleSong(overrides = {}) {
  return {
    id: 32068130,
    name: '期待爱',
    ar: [{ id: 3684, name: '林俊杰' }, { id: 7999, name: '金莎' }],
    al: { id: 963179, name: 'JJ陆', picUrl: 'http://p4.music.126.net/cover.jpg' },
    dt: 234000,
    publishTime: 1224259200000,
    no: 12,
    cd: '01',
    ...overrides
  };
}

test('clearing user cookie isolates MUSIC_U from anonymous requests and cache', async () => {
  const plugin = await loadPlugin(root);
  const runtime = createRuntime(plugin);
  const sentCookies = [];

  runtime.context.Platform.http.postBytesResponse = (url, _body, options) => {
    sentCookies.push({ url, cookie: options?.headers?.Cookie || '' });
    if (url.includes('/eapi/register/anonimous')) {
      return {
        code: 200,
        message: 'OK',
        headers: { 'Set-Cookie': ['MUSIC_A=anon_token_1; Path=/', 'NMTID=nmt_1; Path=/'] },
        bodyBase64: encryptEapiPayload({ code: 200, userId: 1001 })
      };
    }
    const hasUser = (options?.headers?.Cookie || '').includes('MUSIC_U=secret_user_token');
    return {
      code: 200,
      message: 'OK',
      headers: hasUser
        ? { 'Set-Cookie': ['MUSIC_U=rotated_secret_token; Path=/', 'EXTRA_AUTH=1; Path=/'] }
        : {},
      bodyBase64: encryptEapiPayload({
        code: 200,
        data: { resources: [{ baseInfo: { simpleSongData: makeSampleSong() } }] }
      })
    };
  };

  // 1. Anonymous search
  await runtime.call('searchSongs', { keyword: '期待爱', page: 1, pageSize: 5, metadata: false, config: {} });
  // 2. Authenticated search with user MUSIC_U
  await runtime.call('searchSongs', {
    keyword: '期待爱',
    page: 1,
    pageSize: 5,
    metadata: false,
    config: { cookie: 'MUSIC_U=secret_user_token' }
  });
  // 3. Clear config and search anonymously again
  sentCookies.length = 0;
  await runtime.call('searchSongs', { keyword: '期待爱', page: 1, pageSize: 5, metadata: false, config: {} });

  assert.ok(sentCookies.length > 0);
  for (const req of sentCookies) {
    assert.ok(!req.cookie.includes('MUSIC_U='), `Expected no MUSIC_U after clearing config, got: ${req.cookie}`);
  }

  const cachedRaw = runtime.context.Platform.cache.get('netease.anonymous.session.v2');
  assert.ok(cachedRaw, 'Expected anonymous session cache to exist');
  assert.ok(!cachedRaw.includes('MUSIC_U'), 'Anonymous session cache must never contain MUSIC_U');

  // 4. Polluted cache containing MUSIC_U must be rejected and cleared in a fresh runtime
  const runtime2 = createRuntime(plugin);
  runtime2.context.Platform.cache.set(
    'netease.anonymous.session.v2',
    JSON.stringify({ deviceId: 'abc', cookies: { MUSIC_U: 'leaked_token', MUSIC_A: 'anon' } }),
    60000
  );
  const runtime2Cookies = [];
  runtime2.context.Platform.http.postBytesResponse = (url, _body, options) => {
    runtime2Cookies.push({ url, cookie: options?.headers?.Cookie || '' });
    if (url.includes('/eapi/register/anonimous')) {
      return {
        code: 200,
        message: 'OK',
        headers: { 'Set-Cookie': ['MUSIC_A=fresh_anon; Path=/'] },
        bodyBase64: encryptEapiPayload({ code: 200, userId: 1002 })
      };
    }
    return {
      code: 200,
      message: 'OK',
      headers: {},
      bodyBase64: encryptEapiPayload({
        code: 200,
        data: { resources: [{ baseInfo: { simpleSongData: makeSampleSong() } }] }
      })
    };
  };

  await runtime2.call('searchSongs', { keyword: '期待爱', page: 1, pageSize: 5, metadata: false, config: {} });
  assert.ok(runtime2Cookies.some(r => r.url.includes('/eapi/register/anonimous')));
  for (const req of runtime2Cookies) {
    assert.ok(!req.cookie.includes('leaked_token'), 'Leaked cached MUSIC_U must never be sent');
  }
});

test('slow anonymous login failures respect shared budget and fall back to plain cloudsearch', async () => {
  const plugin = await loadPlugin(root);
  const runtime = createRuntime(plugin);

  let fakeNow = 1700000000000;
  runtime.context.Date.now = () => fakeNow;

  let anonAttempts = 0;
  let plainSearchCalls = 0;

  runtime.context.Platform.http.postBytesResponse = (url) => {
    if (url.includes('/eapi/register/anonimous')) {
      anonAttempts += 1;
      fakeNow += 2000;
      return {
        code: 200,
        message: 'OK',
        headers: {},
        bodyBase64: encryptEapiPayload({ code: 400, message: 'bad device' })
      };
    }
    throw new Error('EAPI search should not be called after anonymous login fails');
  };

  runtime.context.Platform.http.postText = (url) => {
    if (url.includes('/api/cloudsearch/pc')) {
      plainSearchCalls += 1;
      return JSON.stringify({
        code: 200,
        result: { songs: [makeSampleSong()] }
      });
    }
    return JSON.stringify({ code: 200 });
  };

  const result = await runtime.call('searchSongs', {
    keyword: '期待爱',
    page: 1,
    pageSize: 5,
    metadata: false,
    config: {}
  });

  assert.equal(anonAttempts, 2, 'Should stop after shared max anonymous login attempts');
  assert.equal(plainSearchCalls, 1, 'Should reach plain cloudsearch fallback within budget');
  assert.equal(result.raw.length, 1);
  const checked = validateFunctionResult('searchSongs', result.raw, plugin);
  assert.deepEqual(checked.errors, []);
});

test('batch detail hydration preserves original order and keeps songs missing from detail response', async () => {
  const plugin = await loadPlugin(root);
  const runtime = createRuntime(plugin);

  runtime.context.Platform.http.postBytesResponse = () => ({
    code: 200,
    message: 'OK',
    headers: {},
    bodyBase64: encryptEapiPayload({ code: -460, message: 'Cheating' })
  });

  runtime.context.Platform.http.postText = (url) => {
    if (url.includes('/api/cloudsearch/pc')) {
      return JSON.stringify({
        code: 200,
        result: {
          songs: [
            makeSampleSong({ id: 101, name: '第一首', al: { id: 1, name: 'A1', picUrl: 'https://p1.music.126.net/1.jpg' } }),
            makeSampleSong({ id: 202, name: '第二首', al: { id: 2, name: 'A2', picUrl: '' } })
          ]
        }
      });
    }
    if (url.includes('/api/v3/song/detail')) {
      return JSON.stringify({
        code: 200,
        songs: [
          makeSampleSong({ id: 202, name: '第二首', al: { id: 2, name: 'A2', picUrl: 'https://p2.music.126.net/2.jpg' } })
        ]
      });
    }
    return JSON.stringify({ code: 200 });
  };

  const result = await runtime.call('searchSongs', {
    keyword: '测试',
    page: 1,
    pageSize: 5,
    metadata: false,
    config: {}
  });

  assert.equal(result.raw.length, 2);
  assert.equal(result.raw[0].id, '101');
  assert.equal(result.raw[0].picUrl, 'https://p1.music.126.net/1.jpg');
  assert.equal(result.raw[1].id, '202');
  assert.equal(result.raw[1].picUrl, 'https://p2.music.126.net/2.jpg');
});

test('searchCovers continues fallback when first strategy lacks required cover/date fields', async () => {
  const plugin = await loadPlugin(root);
  const runtime = createRuntime(plugin);

  runtime.context.Platform.http.postBytesResponse = (url) => {
    if (url.includes('/eapi/register/anonimous')) {
      return {
        code: 200,
        message: 'OK',
        headers: { 'Set-Cookie': ['MUSIC_A=anon_ok; Path=/'] },
        bodyBase64: encryptEapiPayload({ code: 200, userId: 1 })
      };
    }
    if (url.includes('/eapi/search/song/list/page')) {
      return {
        code: 200,
        message: 'OK',
        headers: {},
        bodyBase64: encryptEapiPayload({
          code: 200,
          data: {
            resources: [{
              baseInfo: {
                simpleSongData: makeSampleSong({
                  id: 501,
                  al: { id: 50, name: '无图专辑', picUrl: '' },
                  publishTime: 0
                })
              }
            }]
          }
        })
      };
    }
    return {
      code: 200,
      message: 'OK',
      headers: {},
      bodyBase64: encryptEapiPayload({
        code: 200,
        result: { songs: [makeSampleSong({ id: 502 })] }
      })
    };
  };

  runtime.context.Platform.http.postText = (url) => {
    if (url.includes('/api/v3/song/detail')) {
      return JSON.stringify({ code: 200, songs: [] });
    }
    return JSON.stringify({ code: 200 });
  };

  const result = await runtime.call('searchCovers', {
    keyword: '期待爱',
    page: 1,
    pageSize: 5,
    config: {}
  });

  assert.equal(result.raw.length, 1);
  assert.equal(result.raw[0].id, '502');
  const checked = validateFunctionResult('searchCovers', result.raw, plugin);
  assert.deepEqual(checked.errors, []);
});

test('getLyrics skips metadata-only lrc and falls back to timed lyrics', async () => {
  const plugin = await loadPlugin(root);
  const runtime = createRuntime(plugin);

  runtime.context.Platform.http.postBytesResponse = (url) => {
    if (url.includes('/eapi/register/anonimous')) {
      return {
        code: 200,
        message: 'OK',
        headers: { 'Set-Cookie': ['MUSIC_A=anon_ok; Path=/'] },
        bodyBase64: encryptEapiPayload({ code: 200, userId: 1 })
      };
    }
    return {
      code: 200,
      message: 'OK',
      headers: {},
      bodyBase64: encryptEapiPayload({
        code: 200,
        lrc: { lyric: '[ti:Example]\n[ar:Singer]' }
      })
    };
  };

  runtime.context.Platform.http.postText = (url) => {
    if (url.includes('/api/song/lyric/v1')) {
      return JSON.stringify({
        code: 200,
        lrc: { lyric: '[00:01.00]第一句\n[00:05.00]第二句' },
        tlyric: { lyric: '' },
        romalrc: { lyric: '' }
      });
    }
    return JSON.stringify({ code: 200 });
  };

  const result = await runtime.call('getLyrics', {
    song: {
      id: '32068130',
      title: '期待爱',
      artist: '林俊杰/金莎',
      album: 'JJ陆',
      date: '2008-10-18'
    },
    config: {}
  });

  assert.equal(result.raw.length, 1);
  assert.equal(result.raw[0].original.length, 2);
  const checked = validateFunctionResult('getLyrics', result.raw, plugin);
  assert.deepEqual(checked.errors, []);
});

test('searchSongs throws sanitized error when every endpoint fails vs returning [] on valid empty result', async () => {
  const plugin = await loadPlugin(root);
  const runtime = createRuntime(plugin);

  runtime.context.Platform.http.postBytesResponse = () => {
    throw new Error('network down MUSIC_U=super_secret_cookie');
  };
  runtime.context.Platform.http.postText = () => {
    throw new Error('socket timeout');
  };

  await assert.rejects(
    () =>
      runtime.call('searchSongs', {
        keyword: '期待爱',
        page: 1,
        pageSize: 5,
        metadata: false,
        config: { cookie: 'MUSIC_U=super_secret_cookie' }
      }),
    (err) => {
      assert.ok(!String(err.message).includes('super_secret_cookie'));
      return true;
    }
  );

  // When an endpoint succeeds with an empty song list, return [] instead of throwing
  runtime.context.Platform.http.postText = (url) => {
    if (url.includes('/api/cloudsearch/pc')) {
      return JSON.stringify({ code: 200, result: { songs: [] } });
    }
    return JSON.stringify({ code: 200, result: { songs: [] } });
  };

  const emptyRes = await runtime.call('searchSongs', {
    keyword: '不存在的歌名xyz',
    page: 1,
    pageSize: 5,
    metadata: false,
    config: {}
  });
  assert.equal(Array.isArray(emptyRes.raw), true); assert.equal(emptyRes.raw.length, 0);
});
