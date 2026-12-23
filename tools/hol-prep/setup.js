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
  const job = { from, files: new Set(), hidden: new Set() };
  if (!getExtension(source.path)) return { ...job, source, to: dest };
  const parent = (path) => path.slice(0, path.lastIndexOf('/'));
  return {
    ...job,
    source: { ...source, path: parent(source.path) },
    to: parent(dest),
    file: { from: source.path, to: dest },
  };
}

function getDestination(path, { source, to, file }) {
  return path === file?.from ? file.to : `${to}${path.slice(source.path.length)}`;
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

const URL_ATTRIBUTES = /(\s(src|srcset|poster|href)=")([^"]*)"/gi;

function attributeUrls(name, value) {
  if (name.toLowerCase() !== 'srcset') return [value];
  return value.split(',').map((candidate) => candidate.trim().split(/\s/)[0]);
}

// Finds files in hidden folders (e.g. `.hero/a.png`), which the list API leaves out.
function findHiddenFiles(text, { source, page }) {
  const paths = [...text.matchAll(sourceUrlPattern(source))].map(([, , rest]) => rest.replace(/[?#].*$/, ''));
  if (page.endsWith('.html')) {
    const base = `https://page${page}`;
    [...text.matchAll(URL_ATTRIBUTES)]
      .flatMap(([, , name, value]) => attributeUrls(name, value))
      .filter((url) => URL.canParse(url, base))
      .map((url) => new URL(url, base))
      .filter(({ host }) => host === 'page')
      .forEach(({ pathname }) => paths.push(pathname));
  }
  return [...new Set(paths.map(decodePath))].filter((path) => path.startsWith(`${source.path}/`)
    && path.slice(source.path.length).includes('/.') && getExtension(path));
}

export function rewriteLinks(text, {
  source, target, files, file,
}) {
  const unresolved = new Set();
  let count = 0;
  const isCopied = (encoded) => {
    const path = decodePath(encoded);
    if (files.has(path) || files.has(`${path}.html`)) return true;
    return !file && [...files].some((name) => name.startsWith(`${path.replace(/\/$/, '')}/`));
  };
  const relocate = (encoded) => {
    const path = decodePath(encoded);
    if (path === file?.from) return encodeURI(file.to);
    if (`${path}.html` === file?.from) return encodeURI(file.to.replace(/\.html$/, ''));
    return `${target.path}${encoded.slice(source.path.length)}`;
  };

  // Page-relative URLs stay valid because the folder structure is kept.
  const rootRelative = new RegExp(`(^|,\\s*)${escapeRegExp(source.path)}(/[^\\s,?#]*)`, 'g');
  const relative = target.path === source.path && !file ? text : text.replace(
    URL_ATTRIBUTES,
    (attribute, start, name, value) => `${start}${value.replace(rootRelative, (url, before, rest) => {
      const path = `${source.path}${rest}`;
      if (!isCopied(path)) return url;
      count += 1;
      return `${before}${relocate(path)}`;
    })}"`,
  );

  const rewritten = relative.replace(sourceUrlPattern(source), (url, tier, rest) => {
    const [, path, suffix] = rest.match(/^([^?#]*)(.*)$/);
    const inFolder = path === source.path || path.startsWith(`${source.path}/`);
    if (!inFolder || !isCopied(path)) {
      unresolved.add(url);
      return url;
    }
    count += 1;
    const host = tier
      ? `main--${target.site}--${target.org}.aem.${tier}`
      : `content.da.live/${target.org}/${target.site}`;
    return `https://${host}${relocate(path)}${suffix}`;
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
  const unresolved = new Set();

  if (sheets) {
    try {
      await configureSheets({
        config, target, client: targetClient, log,
      });
    } catch (e) {
      failures.push(`Config sheet: ${e.message}`);
    }
  }

  async function copyHiddenFile(path, job) {
    const { source, files } = job;
    const dest = getDestination(path, job);
    try {
      const blob = await sourceClient.read(source.org, source.site, path);
      await targetClient.write(target.org, target.site, dest, blob);
      files.add(path);
      log(`Copied ${dest}`);
    } catch (e) {
      failures.push(`${dest}: ${e.message}`);
    }
  }

  async function copyFile(path, job) {
    const {
      source, to, files, hidden, file,
    } = job;
    const dest = getDestination(path, job);
    try {
      let blob = await sourceClient.read(source.org, source.site, path);
      let links = 0;
      if (/\.(html|json)$/.test(path)) {
        const text = await blob.text();
        const found = findHiddenFiles(text, { source, page: path })
          .filter((name) => !hidden.has(name));
        found.forEach((name) => hidden.add(name));
        await Promise.all(found.map((name) => copyHiddenFile(name, job)));
        const res = rewriteLinks(text, {
          source, target: { ...target, path: to }, files, file,
        });
        links = res.count;
        res.unresolved.forEach((url) => unresolved.add(url));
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

  return { failures, unresolved: [...unresolved] };
}
