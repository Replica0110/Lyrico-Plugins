import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { loadPlugin } from '../src/plugin-loader.js';
import { createRuntime } from '../src/runtime.js';
import { validateFunctionResult } from '../src/result-parser.js';

const root = fileURLToPath(new URL('../../../discogs/', import.meta.url));
const TOKEN = 'fake-discogs-token';

const ok = body => ({ code: 200, body: typeof body === 'string' ? body : JSON.stringify(body) });

function searchPreview(id, extra = {}) {
  return {
    id, type: 'release', title: 'Artist Name - Album ' + id,
    year: '1997', country: 'US', format: ['Vinyl'], label: ['Label'], catno: 'CAT' + id,
    cover_image: 'https://img.discogs.com/' + id + '.jpg',
    community: { rating: { average: 4.52, count: 100 } },
    ...extra
  };
}

function releaseDetail(id, trackCount = 12) {
  const tracklist = [];
  for (let i = 1; i <= trackCount; i++) {
    tracklist.push({ position: String(i), title: 'Track ' + i, duration: '3:20' });
  }
  return {
    id, title: 'Artist Name - Album ' + id, released: '1997-07-01', country: 'US',
    genres: ['Rock'], styles: ['Alternative'], formats: [{ name: 'Vinyl' }],
    labels: [{ name: 'Label', catno: 'CAT' + id }],
    images: [{ type: 'primary', uri: 'https://img.discogs.com/' + id + '.jpg' }],
    community: { rating: { average: 4.52, count: 100 } },
    tracklist
  };
}

async function runtime() {
  const plugin = await loadPlugin(root);
  return { plugin, runtime: await createRuntime(plugin) };
}

function mockHttp(r, { previews = [searchPreview(101), searchPreview(102)], authOk = true, detailTrackCount = 12, qOnly = false } = {}) {
  const calls = { search: 0, details: 0, urls: [], pages: [], modes: [] };
  r.context.Platform.http.get = (url, opts) => {
    const u = new URL(url);
    calls.urls.push(url);
    if (u.pathname === '/database/search') {
      calls.search++;
      calls.pages.push(Number(u.searchParams.get('page')) || 1);
      calls.modes.push(u.searchParams.get('q') ? 'q' : 'structured');
    }
    const authorized = opts.headers['Authorization'] === 'Discogs token=' + TOKEN;
    if (!authOk || !authorized) {
      return { code: 401, body: JSON.stringify({ message: 'You must authenticate to access this resource.', status: 401 }) };
    }
    if (u.pathname === '/database/search') {
      if (qOnly && !u.searchParams.get('q')) return ok({ results: [] });
      const perPage = Number(u.searchParams.get('per_page')) || 20;
      const p = Math.max(1, Number(u.searchParams.get('page')) || 1);
      return ok({ results: previews.slice((p - 1) * perPage, p * perPage) });
    }
    const m = u.pathname.match(/^\/releases\/(\d+)$/);
    if (m) {
      calls.details++;
      return ok(releaseDetail(Number(m[1]), detailTrackCount));
    }
    throw new Error('Unexpected GET: ' + url);
  };
  return calls;
}

test('Discogs plugin loads and declares user_token as required', async () => {
  const { plugin } = await runtime();
  const field = plugin.manifest.configFields.find(f => f.key === 'user_token');
  assert.equal(field.required, true);
  assert.equal(field.type, 'password');
});

test('Discogs requires user_token before making any HTTP request', async () => {
  const { plugin, runtime: r } = await runtime();
  const calls = mockHttp(r);
  const raw = (await r.call('searchSongs', { keyword: 'Thriller', config: {} })).raw;
  assert.equal(raw, '[]');
  assert.equal(calls.search, 0);
  assert.equal(r.host.logs.some(l => String(l.message).includes('personal access token')), true);
  const covers = (await r.call('searchCovers', { keyword: 'Thriller', config: {} })).raw;
  assert.equal(covers, '[]');
  assert.equal(calls.search, 0);
  assert.deepEqual(validateFunctionResult('searchCovers', covers, plugin).errors, []);
});

test('Discogs stops on 401 auth failure without q fallback', async () => {
  const { plugin, runtime: r } = await runtime();
  const calls = mockHttp(r, { authOk: false });
  const raw = (await r.call('searchSongs', { keyword: 'Thriller', config: { user_token: TOKEN } })).raw;
  assert.equal(raw, '[]');
  assert.equal(calls.search, 1, 'must not retry with q fallback on 401');
  assert.equal(r.host.logs.some(l => String(l.message).includes('rejected the personal access token')), true);
  assert.deepEqual(validateFunctionResult('searchSongs', raw, plugin).errors, []);
});

test('Discogs converts decimal rating to an integer star and omits unrated', async () => {
  const { plugin, runtime: r } = await runtime();
  mockHttp(r, {
    previews: [
      searchPreview(101, { community: { rating: { average: 4.52, count: 100 } } }),
      searchPreview(102, { community: { rating: { average: 0, count: 0 } } }),
      searchPreview(103, { community: { rating: {} } })
    ]
  });
  const raw = (await r.call('searchCovers', { keyword: 'test', config: { user_token: TOKEN }, pageSize: 5 })).raw;
  assert.deepEqual(validateFunctionResult('searchCovers', raw, plugin).errors, []);
  const covers = JSON.parse(raw);
  assert.equal(covers[0].fields.rating, '5');
  assert.equal('rating' in covers[1].fields, false);
  assert.equal('rating' in covers[2].fields, false);
  assert.equal('rating_votes' in covers[0].fields, false);
});

test('Discogs searchCovers uses search previews only and passes host validation', async () => {
  const { plugin, runtime: r } = await runtime();
  const calls = mockHttp(r, { previews: [searchPreview(101), searchPreview(102), searchPreview(103)] });
  const raw = (await r.call('searchCovers', { keyword: 'test', config: { user_token: TOKEN }, pageSize: 5 })).raw;
  const checked = validateFunctionResult('searchCovers', raw, plugin);
  assert.deepEqual(checked.errors, [], JSON.stringify(checked.errors));
  assert.equal(checked.parsed.length, 3);
  assert.equal(calls.search, 1);
  assert.equal(calls.details, 0, 'covers must not fetch release details');
  assert.equal(JSON.parse(raw)[0].picUrl, 'https://img.discogs.com/101.jpg');
  assert.equal(JSON.parse(raw)[0].date, '1997');
});

test('Discogs consecutive song pages continue remaining tracks of the same release', async () => {
  const { plugin, runtime: r } = await runtime();
  const calls = mockHttp(r, { previews: [searchPreview(101)] });
  const req = { keyword: 'test', config: { user_token: TOKEN }, page: 1, pageSize: 10 };
  const p1Raw = (await r.call('searchSongs', req)).raw;
  const detailsAfterP1 = calls.details;
  const p2Raw = (await r.call('searchSongs', { ...req, page: 2 })).raw;

  assert.deepEqual(validateFunctionResult('searchSongs', p1Raw, plugin).errors, []);
  assert.deepEqual(validateFunctionResult('searchSongs', p2Raw, plugin).errors, []);
  const p1 = JSON.parse(p1Raw), p2 = JSON.parse(p2Raw);
  assert.equal(p1.length, 10);
  assert.equal(p2.length, 2);
  assert.deepEqual(p1.map(s => s.title), Array.from({ length: 10 }, (_, i) => 'Track ' + (i + 1)));
  assert.deepEqual(p2.map(s => s.title), ['Track 11', 'Track 12']);
  assert.equal(calls.details, detailsAfterP1, 'page 2 must reuse cached release detail');
  assert.ok(calls.details <= 2, 'detail lookups must stay within the host time budget');
});

test('Discogs bounds detail lookups for large result pages', async () => {
  const { plugin, runtime: r } = await runtime();
  const previews = Array.from({ length: 20 }, (_, i) => searchPreview(200 + i));
  const calls = mockHttp(r, { previews });
  const started = Date.now();
  const raw = (await r.call('searchSongs', { keyword: 'test', config: { user_token: TOKEN }, page: 1, pageSize: 20 })).raw;
  const elapsed = Date.now() - started;
  assert.deepEqual(validateFunctionResult('searchSongs', raw, plugin).errors, []);
  assert.ok(calls.details <= 4, 'detail requests should be capped');
  assert.ok(JSON.parse(raw).length >= 20);
  assert.ok(elapsed < 12000, 'call must finish within the host 15s limit');
});

test('Discogs enrich mode continues from actual progress across many single-track releases', async () => {
  const { plugin, runtime: r } = await runtime();
  const previews = Array.from({ length: 10 }, (_, i) => searchPreview(300 + i));
  const calls = mockHttp(r, { previews, detailTrackCount: 1 });
  const ids = [];
  for (let page = 1; page <= 4; page++) {
    const raw = (await r.call('searchSongs', {
      keyword: 'many-releases', config: { user_token: TOKEN }, page, pageSize: 10
    })).raw;
    assert.deepEqual(validateFunctionResult('searchSongs', raw, plugin).errors, []);
    const batch = JSON.parse(raw);
    if (!batch.length) break;
    ids.push(...batch.map(s => s.id));
  }
  assert.equal(ids.length, 10);
  assert.equal(new Set(ids).size, 10, 'no duplicated tracks across pages');
  assert.deepEqual(ids, previews.map(p => p.id + '-1'));
  assert.ok(calls.details >= 10, 'details must still be rate-limited and fetched');
});

test('Discogs preview mode follows upstream page numbers', async () => {
  const { plugin, runtime: r } = await runtime();
  const previews = Array.from({ length: 25 }, (_, i) => searchPreview(400 + i));
  const calls = mockHttp(r, { previews });
  const ids = [];
  for (let page = 1; page <= 4; page++) {
    const raw = (await r.call('searchSongs', {
      keyword: 'preview-pages', config: { user_token: TOKEN, enrich_tracks: 'false' }, page, pageSize: 10
    })).raw;
    assert.deepEqual(validateFunctionResult('searchSongs', raw, plugin).errors, []);
    const batch = JSON.parse(raw);
    if (!batch.length) break;
    ids.push(...batch.map(s => s.id));
  }
  assert.deepEqual(calls.pages, [1, 2, 3, 4], 'preview mode must request successive upstream pages');
  assert.equal(ids.length, 25);
  assert.equal(new Set(ids).size, 25, 'no duplicated previews across pages');
  assert.deepEqual(ids, previews.map(p => String(p.id)));
  assert.equal(calls.details, 0);
});

test('Discogs enrich mode continues across upstream pages for 25 single-track releases', async () => {
  const { plugin, runtime: r } = await runtime();
  const previews = Array.from({ length: 25 }, (_, i) => searchPreview(500 + i));
  const calls = mockHttp(r, { previews, detailTrackCount: 1 });
  const ids = [];
  for (let page = 1; page <= 10; page++) {
    const before = calls.details;
    const raw = (await r.call('searchSongs', {
      keyword: 'many-releases-25', config: { user_token: TOKEN }, page, pageSize: 10
    })).raw;
    assert.deepEqual(validateFunctionResult('searchSongs', raw, plugin).errors, []);
    assert.ok(calls.details - before <= 4, 'each call must stay within MAX_DETAILS=4');
    const batch = JSON.parse(raw);
    if (!batch.length) break;
    ids.push(...batch.map(s => s.id));
  }
  assert.equal(ids.length, 25);
  assert.equal(new Set(ids).size, 25, 'no duplicated tracks across upstream pages');
  assert.deepEqual(ids, previews.map(p => p.id + '-1'));
  assert.ok(calls.pages.includes(2) && calls.pages.includes(3), 'must request successive upstream pages');
  assert.equal(calls.details, 25, 'rate-limited detail fetches must still occur');

  const searchBefore = calls.search;
  const detailsBefore = calls.details;
  const restarted = Date.now();
  const repeatRaw = (await r.call('searchSongs', {
    keyword: 'many-releases-25', config: { user_token: TOKEN }, page: 1, pageSize: 10
  })).raw;
  assert.deepEqual(validateFunctionResult('searchSongs', repeatRaw, plugin).errors, []);
  assert.deepEqual(JSON.parse(repeatRaw).map(s => s.id), previews.slice(0, 10).map(p => p.id + '-1'));
  assert.equal(calls.search - searchBefore, 1, 'repeat search must reuse the current upstream page once');
  assert.equal(calls.details, detailsBefore, 'repeat search must hit cached details');
  assert.ok(Date.now() - restarted < 10000, 'repeat search must not repeat throttled searches for every release');
});

test('Discogs q fallback is reused across pages in both enrich and preview modes', async () => {
  for (const enrich of [true, false]) {
    const { plugin, runtime: r } = await runtime();
    const previews = Array.from({ length: 25 }, (_, i) => searchPreview(600 + i));
    const calls = mockHttp(r, { previews, detailTrackCount: 1, qOnly: true });
    const ids = [];
    for (let page = 1; page <= 10; page++) {
      const raw = (await r.call('searchSongs', {
        keyword: 'q-only-releases',
        config: { user_token: TOKEN, enrich_tracks: enrich ? 'true' : 'false' },
        page, pageSize: 10
      })).raw;
      assert.deepEqual(validateFunctionResult('searchSongs', raw, plugin).errors, []);
      const batch = JSON.parse(raw);
      if (!batch.length) break;
      ids.push(...batch.map(s => s.id));
    }
    assert.equal(ids.length, 25, `q-only ${enrich ? 'enrich' : 'preview'} mode must return all 25 results`);
    assert.equal(new Set(ids).size, 25, `q-only ${enrich ? 'enrich' : 'preview'} mode must not repeat results`);
    assert.deepEqual(ids, previews.map(p => enrich ? p.id + '-1' : String(p.id)));
    assert.ok(calls.modes.length > 1 && calls.modes.slice(1).every(m => m === 'q'),
      `q-only ${enrich ? 'enrich' : 'preview'} mode must keep using q on later pages: ${JSON.stringify(calls.modes)}`);
    if (enrich) assert.ok(calls.pages.includes(2), 'enrich mode must advance upstream pages');
    else assert.deepEqual(calls.pages, [1, 1, 2, 3, 4], 'preview mode must advance upstream pages after q fallback');
  }
});
