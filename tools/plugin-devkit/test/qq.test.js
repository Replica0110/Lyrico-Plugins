import test from 'node:test';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPlugin } from '../src/plugin-loader.js';
import { createRuntime } from '../src/runtime.js';
import { validateFunctionResult } from '../src/result-parser.js';

const root = fileURLToPath(new URL('../../../qq/', import.meta.url));
const song = { id: '123', title: 'Song', artist: 'Artist', album: 'Album', date: '2026' };

test('QQ ESM exports search and cover callbacks with shared API and metadata modules', async () => {
  const plugin = await loadPlugin(root);
  assert.equal(plugin.manifest.scriptType, 'module');
  assert.equal(plugin.manifest.minHostApiVersion, 5);
  const runtime = await createRuntime(plugin);
  const requests = [];
  runtime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  runtime.context.Platform.http.postText = (url, body) => {
    const request = JSON.parse(body);
    requests.push(request);
    if (request.req_0) return JSON.stringify({ req_0: { data: { body: { item_song: [{
      id: 123, mid: 'song-mid', title: 'Song', singer: [{ name: 'Artist' }],
      album: { name: 'Album', mid: 'album-mid' }, time_public: '2026-01-01', interval: 120
    }] } } } });
    return JSON.stringify({ code: 0,
      s0: { code: 0, data: { info: { genre: { content: [{ value: 'Pop' }] }, lan: { content: [{ value: 'Chinese' }] } } } },
      a0: { code: 0, data: { singer: { singerList: [{ name: 'Album Artist' }] } } }
    });
  };
  for (const callback of ['searchSongs', 'searchCovers']) {
    const result = await runtime.call(callback, { keyword: 'Song', page: 1, pageSize: 5, config: {} });
    const checked = validateFunctionResult(callback, result.raw, plugin);
    assert.deepEqual(checked.errors, []);
    const songs = JSON.parse(result.raw);
    assert.equal(songs[0].id, '123');
    assert.match(songs[0].picUrl, /album-mid\.jpg$/);
    if (callback === 'searchSongs') assert.equal(songs[0].fields.album_artist, 'Album Artist');
  }
  assert.equal(requests.length, 3);
  assert.equal(runtime.context.searchSongs, undefined);
});

test('QQ preserves vs[1] single cover across direct and web search while preferring album MID', async () => {
  const plugin = await loadPlugin(root);

  // 1. Direct musicu search mapping
  const directRuntime = await createRuntime(plugin);
  directRuntime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  directRuntime.context.Platform.http.postText = (url, body) => {
    const request = JSON.parse(body);
    if (request.req_0) {
      return JSON.stringify({
        req_0: {
          data: {
            body: {
              item_song: [
                {
                  id: 201, mid: 'single-mid', title: 'Single Only',
                  singer: [{ name: 'Artist' }],
                  album: { name: 'Single Album', mid: '' },
                  time_public: '2026-02-03', interval: 180,
                  vs: ['', 'SINGLE_VS_MID']
                },
                {
                  id: 202, mid: 'album-song-mid', title: 'With Album MID',
                  singer: [{ name: 'Artist' }],
                  album: { name: 'Full Album', mid: 'ALBUM_MID_202' },
                  time_public: '2026-02-03', interval: 200,
                  vs: ['', 'IGNORED_VS_MID']
                }
              ]
            }
          }
        }
      });
    }
    return JSON.stringify({ code: 0 });
  };
  const directResult = await directRuntime.call('searchSongs', {
    keyword: 'Single', page: 1, pageSize: 5, metadata: false, config: {}
  });
  const directSongs = JSON.parse(directResult.raw);

  // 2. Web search fallback mapping (normalizeWebSong)
  const webRuntime = await createRuntime(plugin);
  webRuntime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  webRuntime.context.Platform.http.postText = () => {
    throw new Error('offline musicu disabled');
  };
  webRuntime.context.Platform.http.getText = (url) => {
    if (url.includes('client_search_cp')) throw new Error('offline client search disabled');
    return JSON.stringify({
      data: {
        song: {
          list: [
            {
              songid: 201, songmid: 'single-mid', songname: 'Single Only',
              singer: [{ name: 'Artist' }],
              albumname: 'Single Album', albummid: '',
              pubtime: 1770048000, interval: 180,
              vs: ['', 'SINGLE_VS_MID']
            },
            {
              songid: 202, songmid: 'album-song-mid', songname: 'With Album MID',
              singer: [{ name: 'Artist' }],
              albumname: 'Full Album', albummid: 'ALBUM_MID_202',
              pubtime: 1770048000, interval: 200,
              vs: ['', 'IGNORED_VS_MID']
            }
          ]
        }
      }
    });
  };
  const webResult = await webRuntime.call('searchSongs', {
    keyword: 'Single', page: 1, pageSize: 5, metadata: false, config: {}
  });
  const webSongs = JSON.parse(webResult.raw);

  const expectedSingleCover = 'https://y.gtimg.cn/music/photo_new/T062R1200x1200M000SINGLE_VS_MID.jpg';
  const expectedAlbumCover = 'https://y.gtimg.cn/music/photo_new/T002R1200x1200M000ALBUM_MID_202.jpg';

  assert.equal(directSongs[0].picUrl, expectedSingleCover);
  assert.equal(webSongs[0].picUrl, expectedSingleCover);
  assert.equal(directSongs[1].picUrl, expectedAlbumCover);
  assert.equal(webSongs[1].picUrl, expectedAlbumCover);
});

test('QQ metadata enrichment retries only missing items on backup host after partial success', async () => {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);
  const metadataCalls = [];

  runtime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  runtime.context.Platform.http.postText = (url, body) => {
    const request = JSON.parse(body);
    if (request.req_0) {
      return JSON.stringify({
        req_0: {
          data: {
            body: {
              item_song: [{
                id: 301, mid: 'song-mid-301', title: 'Partial',
                singer: [{ name: 'Artist' }],
                album: { name: 'Album', mid: 'album-mid-301' },
                time_public: '2026-01-01', interval: 180
              }]
            }
          }
        }
      });
    }
    metadataCalls.push({ url, request });
    if (metadataCalls.length === 1) {
      // First host returns song detail (s0) successfully, but album detail (a0) fails
      return JSON.stringify({
        code: 0,
        s0: { code: 0, data: { info: { genre: { content: [{ value: 'Rock' }] }, lan: { content: [{ value: 'English' }] } } } },
        a0: { code: -1 }
      });
    }
    // Second host should only receive a0 (album detail), not s0
    return JSON.stringify({
      code: 0,
      a0: { code: 0, data: { singer: { singerList: [{ name: 'Backup Album Artist' }] } } }
    });
  };

  const result = await runtime.call('searchSongs', { keyword: 'Partial', page: 1, pageSize: 5, config: {} });
  const songs = JSON.parse(result.raw);

  assert.equal(metadataCalls.length, 2);
  assert.ok(metadataCalls[0].request.s0);
  assert.ok(metadataCalls[0].request.a0);
  assert.equal(metadataCalls[1].request.s0, undefined);
  assert.ok(metadataCalls[1].request.a0);
  assert.notEqual(metadataCalls[0].url, metadataCalls[1].url);
  assert.equal(songs[0].fields.genre, 'Rock');
  assert.equal(songs[0].fields.language, 'English');
  assert.equal(songs[0].fields.album_artist, 'Backup Album Artist');
});

test('QQ metadata enrichment recalculates timeout against deadline and skips backup when time is exhausted', async () => {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);

  let now = 1_000_000;
  vm.runInContext('Date', runtime.context).now = () => now;

  const metadataCalls = [];
  runtime.context.Platform.http.postBytes = () => {
    throw new Error('offline ag1 disabled');
  };
  runtime.context.Platform.http.postText = (url, body, options) => {
    const request = JSON.parse(body);
    if (request.req_0) {
      // Search consumes 9,400 ms, leaving 600 ms before the 10,000 ms deadline
      now += 9400;
      return JSON.stringify({
        req_0: {
          data: {
            body: {
              item_song: [{
                id: 401, mid: 'song-mid-401', title: 'Timeout Test',
                singer: [{ name: 'Artist' }],
                album: { name: 'Album', mid: 'album-mid-401' },
                time_public: '2026-01-01', interval: 180
              }]
            }
          }
        }
      });
    }
    metadataCalls.push({ url, options });
    // First metadata host consumes the remaining 600 ms and only succeeds partially
    now += 600;
    return JSON.stringify({
      code: 0,
      s0: { code: 0, data: { info: { genre: { content: [{ value: 'Jazz' }] }, lan: { content: [{ value: 'Chinese' }] } } } },
      a0: { code: -1 }
    });
  };

  const result = await runtime.call('searchSongs', { keyword: 'Timeout', page: 1, pageSize: 5, config: {} });
  const songs = JSON.parse(result.raw);

  assert.equal(metadataCalls.length, 1);
  assert.equal(metadataCalls[0].options.connectTimeoutMs, 200);
  assert.equal(metadataCalls[0].options.readTimeoutMs, 400);
  assert.equal(songs[0].fields.genre, 'Jazz');
  assert.equal(songs[0].fields.album_artist, undefined);
});

async function getLyrics(data) {
  const plugin = await loadPlugin(root);
  const runtime = await createRuntime(plugin);
  runtime.context.Platform.http.postText = (url, body) => {
    const request = JSON.parse(body).req_0;
    assert.equal(request.method, 'GetPlayLyricInfo');
    assert.equal(request.param.roma, 1);
    return JSON.stringify({ req_0: { data: Object.fromEntries(
      Object.entries(data).map(([key, value]) => [key, Buffer.from(value).toString('base64')])
    ) } });
  };
  const result = await runtime.call('getLyrics', { song });
  const checked = validateFunctionResult('getLyrics', result.raw, plugin);
  assert.deepEqual(checked.errors, []);
  return { raw: JSON.parse(result.raw)[0], parsed: checked.parsed[0]?.lyrics };
}

test('QQ retains QRC romanization timing through line alignment and host parsing', async () => {
  const { raw, parsed } = await getLyrics({
    lyric: '[1000,1000]君(1100,200)へ(1450,250)\n[3000,500]次(3000,500)',
    trans: '[00:01.00]致你\n[00:03.00]下一句',
    roma: '[950,1000]ki(1100,100)mi(1201,200)(1401,100)e(1600,0)\n[3000,500]tsugi(3000,500)'
  });
  assert.deepEqual(raw.romanization[0], [1000, 2000, [
    [1100, 1200, 'ki'], [1201, 1401, 'mi'], [1401, 1501, ''], [1600, 1950, 'e']
  ]]);
  assert.deepEqual(raw.translated[0], [1000, 2000, '致你']);
  assert.deepEqual(parsed.romanization[0].words, [
    { start: 1100, end: 1200, text: 'ki' },
    { start: 1201, end: 1401, text: 'mi' },
    { start: 1600, end: 1950, text: 'e' }
  ]);
  assert.equal(parsed.romanization[1].isWordByWord, true);
});

test('QQ keeps actual line-timed tracks as strings and accepts word-timed translation', async () => {
  const { raw, parsed } = await getLyrics({
    lyric: '[1000,1000]原文',
    trans: '[1000,1000]trans(1100,200)lation(1500,300)',
    roma: '[00:01.00]genbun'
  });
  assert.equal(raw.original[0][2], '原文');
  assert.equal(raw.romanization[0][2], 'genbun');
  assert.deepEqual(raw.translated[0][2], [[1100, 1300, 'trans'], [1500, 1800, 'lation']]);
  assert.equal(parsed.original[0].isWordByWord, false);
  assert.equal(parsed.romanization[0].isWordByWord, false);
  assert.equal(parsed.translated[0].isWordByWord, true);
  assert.equal(parsed.isWordByWord, true);
});

test('QQ supports line LRC originals and leaves missing romanization absent', async () => {
  const { raw } = await getLyrics({ lyric: '[00:01.00]原文', trans: '', roma: '' });
  assert.equal(raw.original[0][2], '原文');
  assert.equal(raw.romanization, null);
  assert.equal(raw.translated, null);
});
