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

function validateCopy(copy) {
  if (!Array.isArray(copy)) return ['"copy" must be an array.'];
  return copy.flatMap(({ from, to }, i) => {
    const errors = [];
    if (!/^\/[^/]+\/[^/]+\/[^/]+/.test(from)) errors.push(`copy ${i + 1}: "from" must look like /org/site/path.`);
    if (!/^\/[^/]+/.test(to)) errors.push(`copy ${i + 1}: "to" must look like /path.`);
    return errors;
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
    && path.slice(source.path.length).includes('/.') && /[^/]\.[^/.]+$/.test(path));
}

export function rewriteLinks(text, { source, target, files }) {
  const unresolved = new Set();
  let count = 0;
  const isCopied = (encoded) => {
    const path = decodePath(encoded);
    return files.has(path) || files.has(`${path}.html`)
      || [...files].some((file) => file.startsWith(`${path.replace(/\/$/, '')}/`));
  };

  // Page-relative URLs stay valid because the folder structure is kept.
  const rootRelative = new RegExp(`(^|,\\s*)${escapeRegExp(source.path)}(/[^\\s,?#]*)`, 'g');
  const relative = target.path === source.path ? text : text.replace(
    URL_ATTRIBUTES,
    (attribute, start, name, value) => `${start}${value.replace(rootRelative, (url, before, rest) => {
      if (!isCopied(`${source.path}${rest}`)) return url;
      count += 1;
      return `${before}${target.path}${rest}`;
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
    return `https://${host}${target.path}${path.slice(source.path.length)}${suffix}`;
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
  const jobs = copy ? config.copy.map(({ from, to }) => ({ from, to: to.replace(/\/+$/, ''), source: parseSource(from) })) : [];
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

  async function copyHiddenFile(path, { source, to, files }) {
    const dest = `${to}${path.slice(source.path.length)}`;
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
      source, to, files, hidden,
    } = job;
    const dest = `${to}${path.slice(source.path.length)}`;
    try {
      let blob = await sourceClient.read(source.org, source.site, path);
      let links = 0;
      if (/\.(html|json)$/.test(path)) {
        const text = await blob.text();
        const found = findHiddenFiles(text, { source, page: path })
          .filter((file) => !hidden.has(file));
        found.forEach((file) => hidden.add(file));
        await Promise.all(found.map((file) => copyHiddenFile(file, job)));
        const res = rewriteLinks(text, {
          source, target: { ...target, path: to }, files,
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

  await jobs.reduce(async (previous, { from, to, source }) => {
    await previous;
    try {
      const files = new Set(await listFiles(sourceClient, source));
      if (!files.size) throw new Error('no files found');
      const job = {
        source, to, files, hidden: new Set(),
      };
      await [...files].reduce(
        (prev, path) => prev.then(() => copyFile(path, job)),
        Promise.resolve(),
      );
    } catch (e) {
      failures.push(`${from}: ${e.message}`);
    }
  }, Promise.resolve());

  return { failures, unresolved: [...unresolved] };
}
