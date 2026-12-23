export const VERSIONS = ['helix5', 'helix6'];

function encodePath(path) {
  return path.split('/').map(encodeURIComponent).join('/');
}

// Converts Helix 6 `{ name: rows[] }` config to the multi-sheet JSON used by DA.
function toSheets(rowsByName) {
  const names = Object.keys(rowsByName);
  const sheets = names.map((name) => {
    const data = rowsByName[name];
    return [name, {
      total: data.length, limit: data.length, offset: 0, data,
    }];
  });
  return { ...Object.fromEntries(sheets), ':names': names, ':type': 'multi-sheet' };
}

function fromSheets(json) {
  if (json[':type'] === 'sheet') return { [json[':sheetname']]: json.data };
  return Object.fromEntries(json[':names'].map((name) => [name, json[name].data]));
}

export function createClient({
  version, endpoint, token, fetchFn = (...args) => fetch(...args),
}) {
  if (!VERSIONS.includes(version)) throw new Error(`Unknown API version: ${version}`);
  const base = endpoint.replace(/\/+$/, '');

  async function request(method, path, { headers = {}, body, allow404 = false } = {}) {
    const resp = await fetchFn(`${base}${path}`, {
      method,
      headers: { ...headers, Authorization: `Bearer ${token}` },
      body,
    });
    if (resp.ok || (allow404 && resp.status === 404)) return resp;
    const reason = resp.headers.get('x-error');
    const message = `${method} ${path} failed: ${resp.status}${reason ? ` (${reason})` : ''}`;
    throw Object.assign(new Error(message), { status: resp.status });
  }

  async function getJson(path) {
    const resp = await request('GET', path, { allow404: true });
    return resp.status === 404 ? null : resp.json();
  }

  if (version === 'helix6') {
    const source = (org, site, path) => `/${org}/sites/${site}/source${encodePath(path)}`;
    const config = (org, site) => `/${org}/sites/${site}/config/editor/da.json`;
    return {
      async list(org, site, path) {
        const items = await getJson(`${source(org, site, path)}/`) || [];
        return items.filter(({ name }) => !name.startsWith('.')).map(({ name }) => ({
          path: `${path}/${name.replace(/\/$/, '')}`,
          folder: name.endsWith('/'),
        }));
      },
      async read(org, site, path) {
        return (await request('GET', source(org, site, path))).blob();
      },
      async write(org, site, path, blob) {
        // POST rather than PUT: PUT rejects pages that contain external images.
        await request('POST', source(org, site, path), {
          headers: { 'Content-Type': blob.type }, body: blob,
        });
      },
      async readConfig(org, site) {
        const rows = await getJson(config(org, site));
        return rows && toSheets(rows);
      },
      async writeConfig(org, site, json) {
        await request('POST', config(org, site), {
          headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(fromSheets(json)),
        });
      },
    };
  }

  const source = (org, site, path) => `/source/${org}/${site}${encodePath(path)}`;
  return {
    async list(org, site, path) {
      const prefix = `/${org}/${site}`;
      const items = [];
      let next;
      do {
        // eslint-disable-next-line no-await-in-loop
        const resp = await request('GET', `/list${prefix}${encodePath(path)}`, {
          headers: next ? { 'da-continuation-token': next } : {}, allow404: true,
        });
        if (resp.status === 404) break;
        // eslint-disable-next-line no-await-in-loop
        items.push(...await resp.json());
        next = resp.headers.get('da-continuation-token');
      } while (next);
      return items.map((item) => ({ path: item.path.slice(prefix.length), folder: !item.ext }));
    },
    async read(org, site, path) {
      return (await request('GET', source(org, site, path))).blob();
    },
    async write(org, site, path, blob) {
      const body = new FormData();
      body.append('data', blob);
      await request('PUT', source(org, site, path), { body });
    },
    readConfig: (org, site) => getJson(`/config/${org}/${site}/`),
    async writeConfig(org, site, json) {
      const body = new FormData();
      body.append('config', JSON.stringify(json));
      await request('POST', `/config/${org}/${site}/`, { body });
    },
  };
}
