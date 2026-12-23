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
        seen.set(name, { path: `${path}/${name}`, folder: rest.length > 0 });
      });
      return [...seen.values()];
    },
    async read(org, site, path) { return store.files[path]; },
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
  assert.deepEqual(res.unresolved, [`${SRC}/docs/library/blocks/.hero/a.png`]);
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
