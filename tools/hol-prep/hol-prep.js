/*
 * HOL Prep - DA fullscreen app.
 *
 * Applies setupconfig.json to the current site's config sheet and copies the
 * block library into the site.
 */
// eslint-disable-next-line import/no-unresolved
import DA_SDK from 'https://da.live/nx/utils/sdk.js';
import { createClient } from './api.js';
import { runSetup, validateConfig } from './setup.js';

const SDK_TIMEOUT_MS = 10000;

function $(id) {
  return document.getElementById(id);
}

function setStatus(text, kind = '') {
  const status = $('status');
  status.textContent = text;
  status.className = `status ${kind}`.trim();
}

function addItem(list, text, note) {
  const li = document.createElement('li');
  li.textContent = text;
  if (note) {
    const p = document.createElement('p');
    p.className = 'note';
    p.textContent = note;
    li.append(p);
  }
  $(list).append(li);
  $(`${list}-view`).hidden = false;
}

function resetResults() {
  ['failures', 'links', 'log'].forEach((id) => {
    $(id).replaceChildren();
    $(`${id}-view`).hidden = true;
  });
}

async function loadConfig() {
  const resp = await fetch(new URL('./setupconfig.json', import.meta.url), { cache: 'no-store' });
  if (!resp.ok) throw new Error(`Could not load setupconfig.json (${resp.status}).`);
  let config;
  try {
    config = await resp.json();
  } catch (e) {
    throw new Error(`setupconfig.json is not valid JSON: ${e.message}`);
  }
  const errors = validateConfig(config);
  if (errors.length) {
    errors.forEach((error) => addItem('failures', error));
    throw new Error('Fix setupconfig.json, then reload.');
  }
  return config;
}

async function run(config, target, token) {
  const sheets = $('do-sheets').checked;
  const copy = $('do-copy').checked;
  if (!sheets && !copy) {
    setStatus('Select at least one step.', 'warn');
    return;
  }
  const controls = [...$('setup').elements];
  controls.forEach((control) => { control.disabled = true; });
  resetResults();
  setStatus('Running setup. Keep this tab open.');
  try {
    const { failures, unresolved } = await runSetup({
      config,
      target,
      sheets,
      copy,
      sourceClient: createClient({ ...config.api.source, token }),
      targetClient: createClient({ ...config.api.target, token }),
      log: (message) => addItem('log', message),
    });
    failures.forEach((failure) => addItem('failures', failure));
    unresolved.forEach(({ url, pages }) => addItem('links', url, `Used in: ${pages.join(', ')}`));
    if (failures.length) setStatus(`Finished with ${failures.length} failed. You can run setup again.`, 'error');
    else setStatus('Setup complete.', 'success');
  } catch (e) {
    setStatus(e.message, 'error');
  } finally {
    controls.forEach((control) => { control.disabled = false; });
  }
}

async function init() {
  // DA_SDK only resolves inside da.live.
  const timeout = new Promise((resolve) => { setTimeout(resolve, SDK_TIMEOUT_MS, null); });
  const sdk = await Promise.race([DA_SDK, timeout]);
  if (!sdk?.token || !sdk.context?.org || !sdk.context?.repo) {
    setStatus('Open this app from da.live and sign in.', 'warn');
    return;
  }
  const target = { org: sdk.context.org, site: sdk.context.repo };

  let config;
  try {
    config = await loadConfig();
  } catch (e) {
    setStatus(e.message, 'error');
    return;
  }

  const { version, endpoint } = config.api.target;
  $('target').textContent = `${target.org}/${target.site}`;
  $('api').textContent = `${version} (${endpoint})`;
  $('sheets-label').textContent = `Configure sheets: ${config.sheets.map(({ name, values }) => `${name} (${values.length} rows)`).join(', ')}`;
  $('copy-label').textContent = `Copy ${config.copy.map(({ from, to }) => `${from} to ${to}`).join(', ')}`;
  $('setup').addEventListener('submit', (e) => {
    e.preventDefault();
    run(config, target, sdk.token);
  });
  $('setup').hidden = false;
  setStatus('Ready. Files with the same name in the target will be overwritten.');
}

init();
