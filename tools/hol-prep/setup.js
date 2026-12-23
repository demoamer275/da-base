import { VERSIONS } from './api.js';

const DEFAULT_SHEET = 'data';

function validateApi(api) {
  return ['source', 'target'].flatMap((side) => {
    const { version, endpoint } = api?.[side] || {};
    const errors = [];
    if (!VERSIONS.includes(version)) errors.push(`api.${side}.version must be one of: ${VERSIONS.join(', ')}.`);
    if (!/^https:\/\/[^/]+/.test(endpoint)) errors.push(`api.${side}.endpoint must be an https URL.`);
    return errors;
  });
}

function getExtension(path) {
  return path.match(/[^/](\.[^/.]+)$/)?.[1] || '';
}

function validateCopy(copy) {
  if (!Array.isArray(copy)) return ['"copy" must be an array.'];
  return copy.flatMap(({ from, to }, i) => {
    const errors = [];
    if (!/^\/[^/]+\/[^/]+\/[^/]+/.test(from)) errors.push(`copy ${i + 1}: "from" must look like /org/site/path.`);
    if (!/^\/[^/]+/.test(to)) errors.push(`copy ${i + 1}: "to" must look like /path.`);
    if (errors.length) return errors;
    const extension = getExtension(from);
    if (extension === getExtension(to)) return [];
    return [`copy ${i + 1}: "to" must ${extension ? `end in "${extension}"` : 'be a folder'}, like "from".`];
  });
}

function validateSheets(sheets) {
  if (!Array.isArray(sheets)) return ['"sheets" must be an array.'];
  return sheets.flatMap(({ name, columns, values }, i) => {
    if (!name) return [`Sheet ${i + 1}: "name" is required.`];
    if (!Array.isArray(columns) || !columns.length) return [`Sheet "${name}": "columns" is required.`];
    if (!Array.isArray(values)) return [`Sheet "${name}": "values" must be an array.`];
    return values.flatMap((row, r) => {
      const where = `Sheet "${name}" row ${r + 1}`;
      const errors = Object.keys(row)
        .filter((key) => !columns.includes(key))
        .map((key) => `${where}: "${key}" is not in columns.`);
      if (!row[columns[0]]) errors.push(`${where}: "${columns[0]}" is required.`);
      return errors;
    });
  });
}

export function validateConfig(config) {
  return [
    ...validateApi(config?.api),
    ...validateCopy(config?.copy),
    ...validateSheets(config?.sheets),
  ];
}

export function resolvePlaceholders(value, { org, site }) {
  if (typeof value === 'string') return value.replaceAll('{{org}}', () => org).replaceAll('{{site}}', () => site);
  if (Array.isArray(value)) return value.map((item) => resolvePlaceholders(item, { org, site }));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, resolvePlaceholders(item, { org, site })]),
    );
  }
  return value;
}

function toMultiSheet(config) {
  if (!config) return { ':names': [], ':type': 'multi-sheet' };
  if (config[':type'] === 'multi-sheet') return structuredClone(config);
  const { ':type': type, ':sheetname': name = DEFAULT_SHEET, ...sheet } = structuredClone(config);
  return { [name]: sheet, ':names': [name], ':type': 'multi-sheet' };
}

// DA stores a config with one tab as a plain sheet.
function toStored(config) {
  if (config[':names'].length !== 1) return config;
  const [name] = config[':names'];
  return { ...config[name], ':sheetname': name, ':type': 'sheet' };
}

function mergeRows(existing, columns, values) {
  const headers = [...new Set([...existing.flatMap(Object.keys), ...columns])];
  const blank = Object.fromEntries(headers.map((header) => [header, '']));
  const rows = existing.map((row) => ({ ...blank, ...row }));
  const [key] = columns;
  const isSame = (row, value) => Object.keys(value).every((col) => row[col] === value[col]);

  // Keys can repeat (e.g. editor.path), so each value claims its own row, identical rows first.
  const claimed = new Set();
  const claim = (test) => {
    const index = rows.findIndex((row, i) => !claimed.has(i) && test(row));
    if (index >= 0) claimed.add(index);
    return index;
  };
  const changed = values.filter((value) => claim((row) => isSame(row, value)) < 0);

  let added = 0;
  changed.forEach((value) => {
    const index = claim((row) => row[key] === value[key]);
    if (index >= 0) {
      Object.assign(rows[index], value);
    } else {
      claimed.add(rows.push({ ...blank, ...value }) - 1);
      added += 1;
    }
  });
  return { rows, added, updated: changed.length - added };
}

export function applySheets(config, sheets) {
  const next = toMultiSheet(config);
  const results = sheets.map(({ name, columns, values }) => {
    const created = !next[':names'].includes(name);
    if (created) next[':names'].push(name);
    const { rows, added, updated } = mergeRows(next[name]?.data || [], columns, values);
    next[name] = {
      ...next[name], total: rows.length, limit: rows.length, offset: 0, data: rows,
    };
    return {
      name, created, added, updated,
    };
  });
  return { config: toStored(next), results };
}

export function parseSource(from) {
  const [org, site, ...parts] = from.split('/').filter(Boolean);
  return { org, site, path: `/${parts.join('/')}` };
}

// A single file is copied relative to its parent folder, so its hidden images keep their place.
function createJob({ from, to }) {
  const source = parseSource(from);
  const dest = to.replace(/\/+$/, '');
  const job = { from, files: new Set(), assets: new Set() };
  if (!getExtension(source.path)) return { ...job, source, to: dest };
  const parent = (path) => path.slice(0, path.lastIndexOf('/'));
  return {
    ...job,
    source: { ...source, path: parent(source.path) },
    to: parent(dest),
    file: { from: source.path, to: dest },
  };
}

function isInFolder(path, source) {
  return path === source.path || path.startsWith(`${source.path}/`);
}

function isHiddenInFolder(path, source) {
  return isInFolder(path, source) && path.slice(source.path.length).includes('/.');
}

// Files outside the copied folder keep their path in the target site.
function getDestination(path, { source, to, file }) {
  if (path === file?.from) return file.to;
  const moves = file ? isHiddenInFolder(path, source) : isInFolder(path, source);
  return moves ? `${to}${path.slice(source.path.length)}` : path;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sourceUrlPattern(source) {
  const org = escapeRegExp(source.org);
  const site = escapeRegExp(source.site);
  const hosts = `content\\.da\\.live/${org}/${site}|main--${site}--${org}\\.aem\\.(page|live)`;
  return new RegExp(`https://(?:${hosts})(?=[/\\s"'<>)]|$)([^\\s"'<>),\\\\]*)`, 'gi');
}

function decodePath(path) {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

const URL_ATTRIBUTES = /(\s(src|srcset|poster|href)=")([^"]*)"/gi;
const IMAGE = /\.(avif|bmp|gif|ico|jpe?g|png|svg|webp)$/i;
const PAGE_ORIGIN = 'https://page';

// Calls `fn` for every URL in an HTML page that is relative to that page.
function replaceRelativeUrls(html, page, fn) {
  const base = `${PAGE_ORIGIN}${encodePath(page)}`;
  const replaceUrl = (value) => {
    if (!URL.canParse(value, base)) return value;
    const url = new URL(value, base);
    return url.origin === PAGE_ORIGIN ? fn(value, url) : value;
  };
  return html.replace(URL_ATTRIBUTES, (attribute, start, name, value) => {
    const replaced = name.toLowerCase() === 'srcset'
      ? value.split(',').map((candidate) => candidate.replace(/\S+/, replaceUrl)).join(',')
      : replaceUrl(value);
    return `${start}${replaced}"`;
  });
}

// Finds files the listing does not include: images stored anywhere in the source site, and
// anything in the hidden folders (e.g. `.hero/a.png`) of the copied folder.
function findAssets(text, { source, page }) {
  const paths = [...text.matchAll(sourceUrlPattern(source))]
    .filter(([, tier]) => !tier)
    .map(([, , rest]) => rest.replace(/[?#].*$/, ''));
  if (page.endsWith('.html')) {
    replaceRelativeUrls(text, page, (value, { pathname }) => {
      paths.push(pathname);
      return value;
    });
  }
  return [...new Set(paths.map(decodePath))].filter((path) => IMAGE.test(path)
    || (isHiddenInFolder(path, source) && getExtension(path)));
}

export function rewriteLinks(text, {
  source, target, files, file, page,
}) {
  const unresolved = new Set();
  let count = 0;
  const job = { source, to: target.path, file };
  const isCopied = (path) => {
    if (files.has(path) || files.has(`${path}.html`)) return true;
    return !file && isInFolder(path, source)
      && [...files].some((name) => name.startsWith(`${path.replace(/\/$/, '')}/`));
  };
  const relocate = (path) => (`${path}.html` === file?.from
    ? file.to.replace(/\.html$/, '') : getDestination(path, job));

  const relative = !page?.endsWith('.html') ? text : replaceRelativeUrls(text, page, (value, url) => {
    const path = decodePath(url.pathname);
    if (!isCopied(path)) return value;
    const dest = relocate(path);
    const current = new URL(value, `${PAGE_ORIGIN}${encodePath(getDestination(page, job))}`);
    if (decodePath(current.pathname) === dest) return value;
    count += 1;
    return `${encodePath(dest)}${url.search}${url.hash}`;
  });

  const rewritten = relative.replace(sourceUrlPattern(source), (url, tier, rest) => {
    const [, encoded, suffix] = rest.match(/^([^?#]*)(.*)$/);
    const path = decodePath(encoded);
    // Images copied from elsewhere are not previewed, so aem.page and aem.live cannot serve them.
    if (!isCopied(path) || (tier && !isInFolder(path, source))) {
      unresolved.add(url);
      return url;
    }
    count += 1;
    const host = tier
      ? `main--${target.site}--${target.org}.aem.${tier}`
      : `content.da.live/${target.org}/${target.site}`;
    return `https://${host}${encodePath(relocate(path))}${suffix}`;
  });
  return { text: rewritten, count, unresolved: [...unresolved] };
}
async function listFiles(client, { org, site, path }) {
  const items = await client.list(org, site, path);
  const nested = await Promise.all(items.map((item) => (
    item.folder ? listFiles(client, { org, site, path: item.path }) : [item.path]
  )));
  return nested.flat();
}

async function configureSheets({
  config, target, client, log,
}) {
  const { org, site } = target;
  const current = await client.readConfig(org, site);
  const resolved = resolvePlaceholders(config.sheets, target);
  const { config: next, results } = applySheets(current, resolved);
  await client.writeConfig(org, site, next);
  results.forEach(({
    name, created, added, updated,
  }) => log(`Sheet "${name}"${created ? ' created' : ''}: ${added} added, ${updated} updated`));
}

export async function runSetup({
  config, target, sourceClient, targetClient, sheets, copy, log,
}) {
  const jobs = copy ? config.copy.map(createJob) : [];
  const isTarget = ({ source }) => `${source.org}/${source.site}`.toLowerCase() === `${target.org}/${target.site}`.toLowerCase();
  if (jobs.some(isTarget)) throw new Error('This is the source site. Open the app from the site you want to set up.');

  const failures = [];
  const unresolved = new Map();

  if (sheets) {
    try {
      await configureSheets({
        config, target, client: targetClient, log,
      });
    } catch (e) {
      failures.push(`Config sheet: ${e.message}`);
    }
  }

  async function copyAsset(path, job) {
    const { source, files } = job;
    const dest = getDestination(path, job);
    try {
      const blob = await sourceClient.read(source.org, source.site, path);
      await targetClient.write(target.org, target.site, dest, blob);
      files.add(path);
      log(`Copied ${dest}`);
    } catch (e) {
      // Other missing images may be served from the code repo, so they are not failures.
      if (e.status === 404 && !isHiddenInFolder(path, source)) return;
      failures.push(`${dest}: ${e.message}`);
    }
  }

  async function copyFile(path, job) {
    const {
      source, to, files, assets, file,
    } = job;
    const dest = getDestination(path, job);
    try {
      let blob = await sourceClient.read(source.org, source.site, path);
      let links = 0;
      if (/\.(html|json)$/.test(path)) {
        const text = await blob.text();
        const found = findAssets(text, { source, page: path })
          .filter((name) => !files.has(name) && !assets.has(name));
        found.forEach((name) => assets.add(name));
        await Promise.all(found.map((name) => copyAsset(name, job)));
        const res = rewriteLinks(text, {
          source, target: { ...target, path: to }, files, file, page: path,
        });
        links = res.count;
        res.unresolved.forEach((url) => {
          unresolved.set(url, [...(unresolved.get(url) || []), dest]);
        });
        blob = new Blob([res.text], { type: path.endsWith('.json') ? 'application/json' : 'text/html' });
      }
      await targetClient.write(target.org, target.site, dest, blob);
      log(`Copied ${dest}${links ? `, ${links} links updated` : ''}`);
    } catch (e) {
      failures.push(`${dest}: ${e.message}`);
    }
  }

  await jobs.reduce(async (previous, job) => {
    await previous;
    try {
      const paths = job.file ? [job.file.from] : await listFiles(sourceClient, job.source);
      if (!paths.length) throw new Error('no files found');
      paths.forEach((path) => job.files.add(path));
      await paths.reduce(
        (prev, path) => prev.then(() => copyFile(path, job)),
        Promise.resolve(),
      );
    } catch (e) {
      failures.push(`${job.from}: ${e.message}`);
    }
  }, Promise.resolve());

  return {
    failures,
    unresolved: [...unresolved].map(([url, pages]) => ({ url, pages })),
  };
}
