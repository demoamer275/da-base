import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from './api.js';

function mockFetch(responses) {
  const calls = [];
  const fetchFn = async (url, init = {}) => {
    calls.push([url, init]);
    const { body = '', status = 200, headers } = responses.shift();
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  };
  return { calls, fetchFn };
}

const h5 = (fetchFn) => createClient({
  version: 'helix5', endpoint: 'https://admin.da.live/', token: 't', fetchFn,
});
const h6 = (fetchFn) => createClient({
  version: 'helix6', endpoint: 'https://api.aem.live', token: 't', fetchFn,
});

test('unknown version throws', () => {
  assert.throws(() => createClient({ version: 'x', endpoint: 'https://a.b' }), /Unknown API version/);
});

test('helix5 list follows continuation tokens and returns site paths', async () => {
  const { calls, fetchFn } = mockFetch([
    { body: [{ path: '/o/s/docs/blocks', name: 'blocks' }], headers: { 'da-continuation-token': 'next' } },
    { body: [{ path: '/o/s/docs/blocks.json', name: 'blocks', ext: 'json' }] },
  ]);
  assert.deepEqual(await h5(fetchFn).list('o', 's', '/docs'), [
    { path: '/docs/blocks', folder: true },
    { path: '/docs/blocks.json', folder: false },
  ]);
  assert.equal(calls[0][0], 'https://admin.da.live/list/o/s/docs');
  assert.equal(calls[0][1].headers.Authorization, 'Bearer t');
  assert.equal(calls[1][1].headers['da-continuation-token'], 'next');
});

test('helix6 list marks trailing-slash names as folders and skips hidden ones', async () => {
  const { calls, fetchFn } = mockFetch([{ body: [{ name: 'blocks/' }, { name: 'a.json' }, { name: '.hero/' }] }]);
  assert.deepEqual(await h6(fetchFn).list('o', 's', '/docs'), [
    { path: '/docs/blocks', folder: true },
    { path: '/docs/a.json', folder: false },
  ]);
  assert.equal(calls[0][0], 'https://api.aem.live/o/sites/s/source/docs/');
});

test('list returns nothing for a missing folder', async () => {
  assert.deepEqual(await h5(mockFetch([{ status: 404 }]).fetchFn).list('o', 's', '/x'), []);
  assert.deepEqual(await h6(mockFetch([{ status: 404 }]).fetchFn).list('o', 's', '/x'), []);
});

test('read encodes path segments', async () => {
  const { calls, fetchFn } = mockFetch([{ body: 'hi' }, { body: 'hi' }]);
  assert.equal(await (await h5(fetchFn).read('o', 's', '/a b/c.html')).text(), 'hi');
  await h6(fetchFn).read('o', 's', '/a b/c.html');
  assert.equal(calls[0][0], 'https://admin.da.live/source/o/s/a%20b/c.html');
  assert.equal(calls[1][0], 'https://api.aem.live/o/sites/s/source/a%20b/c.html');
});

test('helix5 write puts multipart data', async () => {
  const { calls, fetchFn } = mockFetch([{ status: 201 }]);
  await h5(fetchFn).write('o', 's', '/a.json', new Blob(['{}'], { type: 'application/json' }));
  const [url, init] = calls[0];
  assert.equal(url, 'https://admin.da.live/source/o/s/a.json');
  assert.equal(init.method, 'PUT');
  assert.equal(await init.body.get('data').text(), '{}');
  assert.equal(init.headers['Content-Type'], undefined);
});

test('helix6 write posts the raw body with its type', async () => {
  const { calls, fetchFn } = mockFetch([{ status: 201 }]);
  await h6(fetchFn).write('o', 's', '/a.json', new Blob(['{}'], { type: 'application/json' }));
  const [url, init] = calls[0];
  assert.equal(url, 'https://api.aem.live/o/sites/s/source/a.json');
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Type'], 'application/json');
  assert.equal(await init.body.text(), '{}');
});

test('helix5 config reads and posts DA sheet JSON', async () => {
  const json = { ':type': 'sheet', ':sheetname': 'data', data: [] };
  const { calls, fetchFn } = mockFetch([{ body: json }, { status: 201 }]);
  const client = h5(fetchFn);
  assert.deepEqual(await client.readConfig('o', 's'), json);
  await client.writeConfig('o', 's', json);
  assert.equal(calls[0][0], 'https://admin.da.live/config/o/s/');
  assert.equal(calls[1][1].method, 'POST');
  assert.deepEqual(JSON.parse(calls[1][1].body.get('config')), json);
});

test('helix6 config converts between row arrays and DA sheets', async () => {
  const { calls, fetchFn } = mockFetch([{ body: { data: [{ key: 'a' }] } }, { status: 200 }]);
  const client = h6(fetchFn);
  const config = await client.readConfig('o', 's');
  assert.deepEqual(config[':names'], ['data']);
  assert.deepEqual(config.data.data, [{ key: 'a' }]);
  await client.writeConfig('o', 's', { ':type': 'sheet', ':sheetname': 'library', data: [{ title: 'b' }] });
  assert.equal(calls[0][0], 'https://api.aem.live/o/sites/s/config/editor/da.json');
  assert.deepEqual(JSON.parse(calls[1][1].body), { library: [{ title: 'b' }] });
});

test('missing config reads as null', async () => {
  assert.equal(await h5(mockFetch([{ status: 404 }]).fetchFn).readConfig('o', 's'), null);
  assert.equal(await h6(mockFetch([{ status: 404 }]).fetchFn).readConfig('o', 's'), null);
});

test('errors carry the status, path and server reason', async () => {
  const { fetchFn } = mockFetch([{ status: 403, headers: { 'x-error': 'nope' } }, { status: 401 }]);
  const client = h5(fetchFn);
  await assert.rejects(client.read('o', 's', '/a.html'), { message: 'GET /source/o/s/a.html failed: 403 (nope)', status: 403 });
  await assert.rejects(client.readConfig('o', 's'), { status: 401 });
});
