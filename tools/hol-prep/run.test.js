import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runSetup } from './setup.js';

const SRC = 'https://content.da.live/src/base';
const config = {
  copy: [{ from: '/src/base/docs/library', to: '/docs/library' }],
  sheets: [{ name: 'data', columns: ['key', 'value'], values: [{ key: 'p', value: '/{{org}}/{{site}}' }] }],
};
const target = { org: 'o', site: 's' };

function memoryClient(files = {}, { siteConfig = null, fail = [] } = {}) {
  const store = { files: { ...files }, config: siteConfig };
  return {
    store,
    async list(org, site, path) {
      const seen = new Map();
      Object.keys(store.files).filter((f) => f.startsWith(`${path}/`)).forEach((f) => {
        const [name, ...rest] = f.slice(path.length + 1).split('/');
        // da.live leaves hidden folders out of listings.
        if (!name.startsWith('.')) seen.set(name, { path: `${path}/${name}`, folder: rest.length > 0 });
      });
      return [...seen.values()];
    },
    async read(org, site, path) {
      if (!store.files[path]) throw new Error('404');
      return store.files[path];
    },
    async write(org, site, path, blob) {
      if (fail.includes(path)) throw new Error(`write ${path} failed`);
      store.files[path] = blob;
    },
    async readConfig() { return store.config; },
    async writeConfig(org, site, json) {
      if (fail.includes('config')) throw new Error('config failed');
      store.config = json;
    },
  };
}

const library = () => ({
  '/docs/library/blocks.json': new Blob([`{"a":"${SRC}/docs/library/blocks/hero"}`], { type: 'application/json' }),
  '/docs/library/blocks/hero.html': new Blob([`<img src="${SRC}/docs/library/blocks/.hero/a.png">`], { type: 'text/html' }),
  '/docs/library/blocks/.hero/a.png': new Blob([new Uint8Array([1, 254])], { type: 'image/png' }),
  '/docs/library/img/a.png': new Blob([new Uint8Array([0, 255, 128])], { type: 'image/png' }),
});

const run = (sourceClient, targetClient, extra = {}) => runSetup({
  config, target, sourceClient, targetClient, sheets: true, copy: true, log: () => {}, ...extra,
});

test('writes config and copies nested files with links repointed', async () => {
  const to = memoryClient({ '/docs/library/extra.html': new Blob(['mine']) });
  const res = await run(memoryClient(library()), to);
  assert.deepEqual(res.failures, []);
  assert.deepEqual(to.store.config.data, [{ key: 'p', value: '/o/s' }]);
  assert.equal(await to.store.files['/docs/library/blocks.json'].text(), '{"a":"https://content.da.live/o/s/docs/library/blocks/hero"}');
  assert.equal(to.store.files['/docs/library/blocks.json'].type, 'application/json');
  assert.deepEqual(new Uint8Array(await to.store.files['/docs/library/img/a.png'].arrayBuffer()), new Uint8Array([0, 255, 128]));
  assert.equal(await to.store.files['/docs/library/extra.html'].text(), 'mine');
  assert.deepEqual(res.unresolved, []);
});

test('continues after a failed config and a failed file', async () => {
  const to = memoryClient({}, { fail: ['config', '/docs/library/blocks.json'] });
  const res = await run(memoryClient(library()), to);
  assert.deepEqual(res.failures, ['Config sheet: config failed', '/docs/library/blocks.json: write /docs/library/blocks.json failed']);
  assert.ok(to.store.files['/docs/library/blocks/hero.html']);
});

test('does not write the config when it cannot be read', async () => {
  const to = memoryClient();
  let wrote = false;
  to.readConfig = async () => { throw new Error('403'); };
  to.writeConfig = async () => { wrote = true; };
  const res = await run(memoryClient(library()), to);
  assert.equal(wrote, false);
  assert.deepEqual(res.failures, ['Config sheet: 403']);
});

test('runs only the selected steps', async () => {
  const to = memoryClient();
  await run(memoryClient(library()), to, { sheets: false });
  assert.equal(to.store.config, null);
  const other = memoryClient();
  await run(memoryClient(library()), other, { copy: false });
  assert.deepEqual(other.store.files, {});
});

test('reports an empty source folder', async () => {
  const res = await run(memoryClient(), memoryClient());
  assert.deepEqual(res.failures, ['/src/base/docs/library: no files found']);
});

test('refuses to run against the source site', async () => {
  const to = memoryClient();
  await assert.rejects(run(memoryClient(library()), to, { target: { org: 'SRC', site: 'base' } }), /source site/);
  assert.equal(to.store.config, null);
});

const HIDDEN = '/docs/library/blocks/.hero/a.png';
const page = (html) => ({ '/docs/library/blocks/hero.html': new Blob([html], { type: 'text/html' }) });

test('copies a hidden image and repoints its src', async () => {
  const to = memoryClient();
  await run(memoryClient(library()), to);
  assert.equal(await to.store.files['/docs/library/blocks/hero.html'].text(), `<img src="https://content.da.live/o/s${HIDDEN}">`);
  assert.equal(to.store.files[HIDDEN].type, 'image/png');
  const bytes = new Uint8Array(await to.store.files[HIDDEN].arrayBuffer());
  assert.deepEqual(bytes, new Uint8Array([1, 254]));
});

test('copies hidden images used by relative URLs and srcset', async () => {
  const image = () => new Blob(['x'], { type: 'image/png' });
  const html = `<img src="${HIDDEN}"><img src="./.hero/b c.png"><source srcset="${SRC}/docs/library/blocks/.hero/c%20d.png?w=1 1x, .hero/e.png 2x">`;
  const from = memoryClient({
    ...page(html),
    [HIDDEN]: image(),
    '/docs/library/blocks/.hero/b c.png': image(),
    '/docs/library/blocks/.hero/c d.png': image(),
    '/docs/library/blocks/.hero/e.png': image(),
  });
  const to = memoryClient();
  const res = await run(from, to, { config: { ...config, copy: [{ from: '/src/base/docs/library', to: '/lib' }] } });
  assert.deepEqual(res, { failures: [], unresolved: [] });
  assert.deepEqual(Object.keys(to.store.files).sort(), [
    '/lib/blocks/.hero/a.png', '/lib/blocks/.hero/b c.png', '/lib/blocks/.hero/c d.png',
    '/lib/blocks/.hero/e.png', '/lib/blocks/hero.html',
  ]);
  assert.equal(
    await to.store.files['/lib/blocks/hero.html'].text(),
    '<img src="/lib/blocks/.hero/a.png"><img src="./.hero/b c.png"><source srcset="https://content.da.live/o/s/lib/blocks/.hero/c%20d.png?w=1 1x, .hero/e.png 2x">',
  );
});

test('copies a hidden image shared by several pages once', async () => {
  const files = library();
  const from = memoryClient({ ...files, '/docs/library/blocks/two.html': files['/docs/library/blocks/hero.html'] });
  let reads = 0;
  const { read } = from;
  from.read = (org, site, path) => {
    if (path === HIDDEN) reads += 1;
    return read(org, site, path);
  };
  await run(from, memoryClient());
  assert.equal(reads, 1);
});

test('reports a hidden image that cannot be copied and still copies the page', async () => {
  const html = `<img src="${SRC}${HIDDEN}">`;
  const to = memoryClient();
  const res = await run(memoryClient(page(html)), to);
  assert.deepEqual(res.failures, [`${HIDDEN}: 404`]);
  assert.deepEqual(res.unresolved, [`${SRC}${HIDDEN}`]);
  assert.equal(await to.store.files['/docs/library/blocks/hero.html'].text(), html);
});

test('does not copy hidden images outside the copied folder', async () => {
  const from = memoryClient({
    ...page(`<img src="${SRC}/.index/a.png"><img src="../../../.index/a.png">`),
    '/.index/a.png': new Blob(['x']),
  });
  const to = memoryClient();
  const res = await run(from, to);
  assert.deepEqual(Object.keys(to.store.files), ['/docs/library/blocks/hero.html']);
  assert.deepEqual(res, { failures: [], unresolved: [`${SRC}/.index/a.png`] });
});

const copyOnly = (from, to) => ({
  sheets: false, config: { ...config, copy: [{ from: `/src/base${from}`, to }] },
});

test('copies a single file and nothing else in its folder', async () => {
  const to = memoryClient();
  const res = await run(memoryClient(library()), to, copyOnly('/docs/library/blocks.json', '/docs/library/blocks.json'));
  assert.deepEqual(Object.keys(to.store.files), ['/docs/library/blocks.json']);
  assert.deepEqual(res, { failures: [], unresolved: [`${SRC}/docs/library/blocks/hero`] });
});

test('copies a single page under a new name with its hidden image and own links', async () => {
  const html = `<img src="${SRC}/docs/.page/a.png"><img src="/docs/.page/a.png"><a href="${SRC}/docs/page#x"><a href="/docs/page.html"><a href="${SRC}/docs/"><a href="/docs/other">`;
  const from = memoryClient({
    '/docs/page.html': new Blob([html], { type: 'text/html' }),
    '/docs/.page/a.png': new Blob(['x'], { type: 'image/png' }),
    '/docs/other.html': new Blob(['other']),
  });
  const to = memoryClient();
  const res = await run(from, to, copyOnly('/docs/page.html', '/new/home.html'));
  assert.deepEqual(Object.keys(to.store.files).sort(), ['/new/.page/a.png', '/new/home.html']);
  assert.equal(
    await to.store.files['/new/home.html'].text(),
    `<img src="https://content.da.live/o/s/new/.page/a.png"><img src="/new/.page/a.png"><a href="https://content.da.live/o/s/new/home#x"><a href="/new/home.html"><a href="${SRC}/docs/"><a href="/docs/other">`,
  );
  assert.deepEqual(res, { failures: [], unresolved: [`${SRC}/docs/`] });
});

test('copies a single page at the site root', async () => {
  const from = memoryClient({
    '/index.html': new Blob([`<img src="${SRC}/.index/a.png">`]),
    '/.index/a.png': new Blob(['x']),
  });
  const to = memoryClient();
  const res = await run(from, to, copyOnly('/index.html', '/index.html'));
  assert.deepEqual(res, { failures: [], unresolved: [] });
  assert.deepEqual(Object.keys(to.store.files).sort(), ['/.index/a.png', '/index.html']);
  assert.equal(await to.store.files['/index.html'].text(), '<img src="https://content.da.live/o/s/.index/a.png">');
});

test('reports a single file that does not exist', async () => {
  const res = await run(memoryClient(), memoryClient(), copyOnly('/docs/no.html', '/docs/no.html'));
  assert.deepEqual(res.failures, ['/docs/no.html: 404']);
});
