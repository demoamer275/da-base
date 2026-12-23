import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  validateConfig, resolvePlaceholders, applySheets, parseSource, rewriteLinks,
} from './setup.js';

const shipped = JSON.parse(await readFile(new URL('./setupconfig.json', import.meta.url)));
const data = (values) => ({ name: 'data', columns: ['key', 'value'], values });

test('shipped setupconfig.json is valid', () => {
  assert.deepEqual(validateConfig(shipped), []);
});

test('validateConfig reports a value that is not in columns', () => {
  const config = structuredClone(shipped);
  config.sheets[1].values[1] = { title: 'Templates', value: 'x' };
  assert.deepEqual(validateConfig(config), ['Sheet "library" row 2: "value" is not in columns.']);
});

test('validateConfig reports a row without its first column', () => {
  const config = { ...shipped, sheets: [data([{ value: 'x' }])] };
  assert.deepEqual(validateConfig(config), ['Sheet "data" row 1: "key" is required.']);
});

test('validateConfig reports bad API and copy settings', () => {
  const config = {
    api: { source: { version: 'helix7', endpoint: 'https://a.b' }, target: { version: 'helix6', endpoint: 'http://a.b' } },
    copy: [{ from: '/only-org', to: 'docs' }],
    sheets: [],
  };
  assert.deepEqual(validateConfig(config), [
    'api.source.version must be one of: helix5, helix6.',
    'api.target.endpoint must be an https URL.',
    'copy 1: "from" must look like /org/site/path.',
    'copy 1: "to" must look like /path.',
  ]);
});

test('validateConfig survives missing sections', () => {
  assert.ok(validateConfig(null).length);
  assert.ok(validateConfig({}).length);
});

test('resolvePlaceholders replaces every org and site', () => {
  assert.deepEqual(
    resolvePlaceholders([{ a: '/{{org}}/{{site}}/{{org}}', b: 1 }], { org: 'o$&', site: 's' }),
    [{ a: '/o$&/s/o$&', b: 1 }],
  );
});

test('applySheets creates a sheet in an empty config', () => {
  const { config, results } = applySheets(null, [data([{ key: 'a', value: '1' }])]);
  assert.deepEqual(config, {
    total: 1, limit: 1, offset: 0, data: [{ key: 'a', value: '1' }], ':sheetname': 'data', ':type': 'sheet',
  });
  assert.deepEqual(results, [{
    name: 'data', created: true, added: 1, updated: 0,
  }]);
});

test('applySheets keeps the original tab of a single-sheet config', () => {
  const single = {
    ':type': 'sheet', ':sheetname': 'permissions', total: 1, limit: 1, offset: 0, data: [{ path: 'CONFIG' }],
  };
  const { config } = applySheets(single, [data([{ key: 'a', value: '1' }])]);
  assert.equal(config[':type'], 'multi-sheet');
  assert.deepEqual(config[':names'], ['permissions', 'data']);
  assert.deepEqual(config.permissions.data, [{ path: 'CONFIG' }]);
  assert.deepEqual(config.data.data, [{ key: 'a', value: '1' }]);
});

test('applySheets treats an unnamed single sheet as data', () => {
  const single = { ':type': 'sheet', data: [{ key: 'x', value: '9' }] };
  const { config } = applySheets(single, [data([{ key: 'a', value: '1' }])]);
  assert.deepEqual(config.data.map((r) => r.key), ['x', 'a']);
});

test('applySheets updates the matching row, keeps other rows and columns', () => {
  const multi = {
    ':type': 'multi-sheet',
    ':names': ['data', 'other'],
    ':version': 3,
    data: {
      total: 2, limit: 2, offset: 0, data: [{ key: 'keep', value: 'k', note: 'n1' }, { key: 'a', value: 'old', note: 'n2' }],
    },
    other: { total: 1, data: [{ z: 1 }] },
  };
  const before = structuredClone(multi);
  const { config, results } = applySheets(multi, [data([{ key: 'a', value: 'new' }, { key: 'b', value: '2' }])]);
  assert.deepEqual(config.data.data, [
    { key: 'keep', value: 'k', note: 'n1' },
    { key: 'a', value: 'new', note: 'n2' },
    { key: 'b', value: '2', note: '' },
  ]);
  assert.equal(config.data.total, 3);
  assert.deepEqual(config.other, before.other);
  assert.equal(config[':version'], 3);
  assert.deepEqual(results[0], {
    name: 'data', created: false, added: 1, updated: 1,
  });
  assert.deepEqual(multi, before);
});

test('applySheets adds columns missing from an existing sheet to every row', () => {
  const single = { ':type': 'sheet', ':sheetname': 'library', data: [{ title: 'Mine', path: '/m' }] };
  const { config } = applySheets(single, [{
    name: 'library', columns: ['title', 'path', 'format'], values: [{ title: 'Icons', path: '/i' }],
  }]);
  assert.deepEqual(config.data, [
    { title: 'Mine', path: '/m', format: '' },
    { title: 'Icons', path: '/i', format: '' },
  ]);
});

test('applySheets writes repeated keys once each and is stable on rerun', () => {
  const sheets = [data([{ key: 'editor.path', value: 'A' }, { key: 'editor.path', value: 'B' }])];
  const first = applySheets(null, sheets).config;
  assert.deepEqual(first.data.map((r) => r.value), ['A', 'B']);
  const second = applySheets({ ...first, data: [...first.data].reverse() }, sheets);
  assert.deepEqual(second.config.data.map((r) => r.value), ['B', 'A']);
  assert.deepEqual(second.results[0], {
    name: 'data', created: false, added: 0, updated: 0,
  });
});

test('parseSource splits org, site and path', () => {
  assert.deepEqual(parseSource('/o/s/docs/library/'), { org: 'o', site: 's', path: '/docs/library' });
});

const link = {
  source: { org: 'demoamer275', site: 'da-base', path: '/docs/library' },
  target: { org: 'o', site: 's', path: '/lib' },
  files: new Set(['/docs/library/blocks.json', '/docs/library/blocks/hero.html']),
};
const SRC = 'https://content.da.live/demoamer275/da-base';

test('rewriteLinks repoints copied files with or without extension', () => {
  const text = JSON.stringify({ a: `${SRC}/docs/library/blocks/hero`, b: `${SRC}/docs/library/blocks.json`, c: `${SRC}/docs/library/blocks/hero.html#x` });
  const res = rewriteLinks(text, link);
  assert.deepEqual(JSON.parse(res.text), {
    a: 'https://content.da.live/o/s/lib/blocks/hero',
    b: 'https://content.da.live/o/s/lib/blocks.json',
    c: 'https://content.da.live/o/s/lib/blocks/hero.html#x',
  });
  assert.equal(res.count, 3);
  assert.deepEqual(res.unresolved, []);
});

test('rewriteLinks repoints page links on aem.page and aem.live', () => {
  const res = rewriteLinks('<a href="https://main--da-base--demoamer275.aem.live/docs/library/blocks/hero">', link);
  assert.equal(res.text, '<a href="https://main--s--o.aem.live/lib/blocks/hero">');
});

test('rewriteLinks leaves and reports source links that were not copied', () => {
  const image = `${SRC}/docs/library/blocks/.hero/a.png`;
  const text = `<img src="${image}"><img src="${image}"><a href="https://example.com/docs/library/blocks/hero">`;
  const res = rewriteLinks(text, link);
  assert.equal(res.text, text);
  assert.deepEqual(res.unresolved, [image]);
});

test('rewriteLinks ignores a site whose name starts with the source site', () => {
  const text = 'https://content.da.live/demoamer275/da-base-2/docs/library/blocks/hero';
  assert.deepEqual(rewriteLinks(text, link), { text, count: 0, unresolved: [] });
});

test('validateConfig accepts matching file paths and rejects mixed ones', () => {
  const errors = (from, to) => validateConfig({ ...shipped, copy: [{ from, to }] });
  assert.deepEqual(errors('/o/s/docs/page.html', '/docs/other.html'), []);
  assert.deepEqual(errors('/o/s/docs/page.html', '/docs'), ['copy 1: "to" must end in ".html", like "from".']);
  assert.deepEqual(errors('/o/s/docs/page.html', '/docs/page.json'), ['copy 1: "to" must end in ".html", like "from".']);
  assert.deepEqual(errors('/o/s/docs', '/docs/page.html'), ['copy 1: "to" must be a folder, like "from".']);
});
