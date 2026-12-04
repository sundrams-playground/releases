import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const statuses = new Set(['stable', 'beta', 'experimental', 'example']);

function fail(source, field, message) {
  throw new Error(`${source}: ${field} ${message}`);
}

function object(value, source, field) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(source, field, 'must be an object.');
}

function string(value, source, field, { optional = false, blank = false } = {}) {
  if (optional && value === undefined) return;
  if (typeof value !== 'string' || (!blank && !value.trim())) fail(source, field, 'must be a non-empty string.');
}

function slug(value, source, field) {
  if (typeof value !== 'string' || !slugPattern.test(value)) fail(source, field, 'must use lowercase letters, numbers, and single hyphens.');
}

function strings(value, source, field, optional = false) {
  if (optional && value === undefined) return;
  if (!Array.isArray(value)) fail(source, field, 'must be an array of strings.');
  value.forEach((item, index) => string(item, source, `${field}[${index}]`));
}

export function validateUrl(value, source, field) {
  string(value, source, field);
  let parsed;
  try { parsed = new URL(value); } catch { fail(source, field, 'must be an absolute http:// or https:// URL.'); }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    fail(source, field, 'must be an absolute http:// or https:// URL without embedded credentials.');
  }
}

function date(value, source, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) fail(source, field, 'must be a calendar date in YYYY-MM-DD format.');
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) fail(source, field, 'must be a valid calendar date.');
}

export function validateDevices(devices, source = 'content/devices.json') {
  if (!Array.isArray(devices)) fail(source, 'devices', 'must be an array (empty is fine until the first device is added).');
  const ids = new Set();
  devices.forEach((device, index) => {
    const field = `devices[${index}]`;
    object(device, source, field);
    slug(device.id, source, `${field}.id`);
    if (ids.has(device.id)) fail(source, `${field}.id`, `duplicates device "${device.id}".`);
    ids.add(device.id);
    ['name', 'manufacturer', 'codename'].forEach(key => string(device[key], source, `${field}.${key}`));
  });
  return devices;
}

export function validateSite(site, source = 'content/site.json') {
  object(site, source, 'site');
  string(site.author, source, 'author');
  if (site.url !== undefined) validateUrl(site.url, source, 'url');
  ['telegram', 'github'].forEach(key => validateUrl(site[key], source, key));
  return site;
}

export function validateRelease(release, devices, source = 'release.json') {
  object(release, source, 'release');
  for (const key of ['draft', 'example']) {
    if (release[key] !== undefined && typeof release[key] !== 'boolean') fail(source, key, 'must be true or false.');
  }
  // Draft files may be incomplete while a new release is being prepared.
  if (release.draft === true) return release;
  slug(release.slug, source, 'slug');
  string(release.device, source, 'device');
  if (!devices.some(device => device.id === release.device)) fail(source, 'device', `"${release.device}" is not listed in content/devices.json.`);
  string(release.title, source, 'title');
  if (!statuses.has(release.status)) fail(source, 'status', 'must be stable, beta, experimental, or example.');
  const example = release.example === true;
  if (example !== (release.status === 'example')) fail(source, 'example/status', 'must both identify a sample release (example: true and status: "example").');
  if (example && release.date === null) {
    // Samples intentionally have no release date.
  } else {
    date(release.date, source, 'date');
  }
  if (release.android !== undefined && release.android !== null) string(release.android, source, 'android');
  for (const key of ['version', 'summary']) string(release[key], source, key, { optional: true });
  strings(release.changelog, source, 'changelog');
  strings(release.notes, source, 'notes');
  strings(release.installation, source, 'installation', true);
  strings(release.knownIssues, source, 'knownIssues', true);
  if (!Array.isArray(release.downloads) || release.downloads.length === 0) fail(source, 'downloads', 'must be a non-empty array.');
  release.downloads.forEach((download, index) => {
    const field = `downloads[${index}]`;
    object(download, source, field);
    string(download.label, source, `${field}.label`);
    string(download.filename, source, `${field}.filename`);
    if (/[\\/]/.test(download.filename) || ['.', '..'].includes(download.filename)) fail(source, `${field}.filename`, 'must contain only a filename, without directory separators.');
    string(download.size, source, `${field}.size`, { optional: true, blank: true });
    if (example && download.url === null) {
      // The UI disables sample download buttons instead of inventing a link.
    } else {
      validateUrl(download.url, source, `${field}.url`);
    }
    for (const [algorithm, length] of [['md5', 32], ['sha256', 64]]) {
      const hash = download[algorithm];
      if (hash !== undefined && hash !== null && !(typeof hash === 'string' && new RegExp(`^[a-f0-9]{${length}}$`, 'i').test(hash))) {
        fail(source, `${field}.${algorithm}`, `must contain exactly ${length} hexadecimal characters, or be null when unavailable.`);
      }
    }
  });
  return release;
}

function readJson(filename, root) {
  const source = path.relative(root, filename).replaceAll(path.sep, '/');
  try { return JSON.parse(readFileSync(filename, 'utf8').replace(/^\uFEFF/, '')); }
  catch (error) { throw new Error(`${source}: cannot read valid JSON (${error.message}).`); }
}

/** Discover every release JSON automatically. Drafts are omitted; examples sort last. */
export function loadContent(root = process.cwd()) {
  const directory = path.join(root, 'content');
  const devices = validateDevices(readJson(path.join(directory, 'devices.json'), root));
  const site = validateSite(readJson(path.join(directory, 'site.json'), root));
  const releaseDirectory = path.join(directory, 'releases');
  const releases = [];
  const slugs = new Map();
  for (const entry of readdirSync(releaseDirectory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isFile() || !entry.name.endsWith('.json')) continue;
    const filename = path.join(releaseDirectory, entry.name);
    const source = `content/releases/${entry.name}`;
    const release = validateRelease(readJson(filename, root), devices, source);
    if (release.draft) continue;
    if (slugs.has(release.slug)) fail(source, 'slug', `"${release.slug}" duplicates ${slugs.get(release.slug)}.`);
    slugs.set(release.slug, source);
    releases.push(release);
  }
  releases.sort((a, b) => Number(!!a.example) - Number(!!b.example) || (b.date ?? '').localeCompare(a.date ?? '') || a.slug.localeCompare(b.slug));
  return { devices, releases, site };
}
