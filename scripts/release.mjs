#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { readFile, writeFile, rename, access } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir } from 'node:os';
import path from 'node:path';
import { loadContent, validateDevices, validateRelease, validateUrl } from './lib/content.mjs';
import { listFiles, parseSelection, hashFile, slugify } from './lib/release-files.mjs';
import { preflight, publishRelease, resumeRelease } from './lib/release-publish.mjs';
import { ensureGitHubAuth, interactiveLogin } from './lib/github-auth.mjs';
import { runDoctor, formatDoctor } from './lib/doctor.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const configFile = '.release-config.local.json';
const exec = promisify(execFile);
const commands = new Set(['new', 'edit', 'list', 'add-device', 'config', 'check', 'doctor', 'resume']);
const help = `ROM release wizard

  bash release.sh                         Open the menu
  bash release.sh new                     Create and publish a release
  bash release.sh edit                    Edit an existing release
  bash release.sh list                    List local release pages
  bash release.sh add-device              Add a supported device
  bash release.sh config                  Configure the GitHub repository
  bash release.sh check                   Health check: Node, Git, GitHub login, repository, sync (alias: doctor)
  bash release.sh resume <slug>           Continue an interrupted publication

Options:
  --files-dir <folder>                    Folder to list for uploads (default: current folder)
  --dry-run                              Walk through without saving, uploading or committing
  --help                                 Show this help

Requires Node.js >=22.13, Git and GitHub CLI (gh). An existing gh login is reused; the tool only offers to log in when you are not logged in.
Type :cancel at any question to exit. Run from your website's GitHub checkout.
`;

export function parseArgs(args) {
  const options = { command: '', slug: '', dryRun: false, filesDir: process.cwd(), help: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--files-dir') {
      if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error('--files-dir requires a folder.');
      options.filesDir = args[++index];
    } else if (!options.command && commands.has(arg)) options.command = arg;
    else if (options.command === 'resume' && !options.slug && !arg.startsWith('-')) options.slug = arg;
    else throw new Error(`Unknown argument: ${arg}. Run bash release.sh --help.`);
  }
  if (options.dryRun && ['resume', 'check', 'doctor'].includes(options.command)) throw new Error('--dry-run is for new, edit, config and add-device.');
  return options;
}

export function guessLabel(filename) {
  const lower = filename.toLowerCase();
  if (lower.includes('vendor_boot')) return 'Vendor boot';
  if (lower.includes('init_boot')) return 'Init boot';
  if (lower.includes('recovery')) return 'Recovery';
  if (lower.includes('boot') && lower.endsWith('.img')) return 'Boot image';
  if (lower.endsWith('.zip')) return 'ROM';
  return 'Additional file';
}

export function githubRepoFromRemote(remote) {
  return remote.trim().match(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/i)?.[1] ?? '';
}

export function releasePageLink(site, slug) {
  if (!site.url) return `/releases/${slug}/`;
  const base = new URL(site.url);
  if (!base.pathname.endsWith('/')) base.pathname += '/';
  base.search = ''; base.hash = '';
  return new URL(`releases/${encodeURIComponent(slug)}/`, base).href;
}

class Cancelled extends Error {}
function createPrompts() {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: !!process.stdin.isTTY });
  const lines = rl[Symbol.asyncIterator]();
  rl.on('SIGINT', () => rl.close());
  async function ask(label, fallback = '') {
    process.stdout.write(`${label}${fallback !== '' ? ` [${fallback}]` : ''}: `);
    const next = await lines.next();
    if (next.done || next.value.trim() === ':cancel') throw new Cancelled('Cancelled.');
    const value = next.value.trim();
    return value || String(fallback);
  }
  async function required(label, fallback = '', validate = value => !!value) {
    while (true) {
      const value = await ask(label, fallback);
      try { if (validate(value)) return value; } catch (error) { console.log(error.message); continue; }
      console.log('Enter a valid value.');
    }
  }
  async function yes(label, fallback = false) {
    while (true) {
      const value = (await ask(`${label} (y/n)`, fallback ? 'y' : 'n')).toLowerCase();
      if (['y', 'yes'].includes(value)) return true;
      if (['n', 'no'].includes(value)) return false;
      console.log('Enter y or n.');
    }
  }
  async function choose(label, choices) {
    choices.forEach((choice, index) => console.log(`  ${index + 1}. ${choice}`));
    return Number(await required(label, '', value => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= choices.length)) - 1;
  }
  async function paragraphs(label, previous) {
    if (previous?.length) {
      console.log(`\n${label}:\n${previous.map(item => `  - ${item}`).join('\n')}`);
      const action = await choose(`${label}: action`, ['Keep existing entries', 'Replace entries', 'Clear entries']);
      if (action === 0) return previous;
      if (action === 2) return [];
    }
    console.log(`\n${label}: one entry per line. A line containing . finishes; :cancel exits.`);
    const items = [];
    while (true) {
      const item = await ask('  Entry');
      if (item === '.') return items;
      if (item) items.push(item);
    }
  }
  // Hand the terminal to another program (gh login, an editor) without both reading keystrokes.
  return { ask, required, yes, choose, paragraphs, suspend: () => rl.pause(), resume: () => rl.resume(), close: () => rl.close() };
}

async function readJson(filename) { return JSON.parse((await readFile(path.join(root, filename), 'utf8')).replace(/^\uFEFF/, '')); }
async function atomicJson(filename, value) {
  const absolute = path.join(root, filename);
  const temporary = `${absolute}.tmp-${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' });
  await rename(temporary, absolute);
}
async function git(args) { return (await exec('git', args, { cwd: root, windowsHide: true })).stdout.trim(); }
async function tryGit(args) { try { return await git(args); } catch { return ''; } }
export function resolveFolder(value, { platform = process.platform, cwd = process.cwd(), home = homedir() } = {}) {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  let entered = value.trim();
  if ((entered.startsWith('"') && entered.endsWith('"')) || (entered.startsWith("'") && entered.endsWith("'"))) entered = entered.slice(1, -1);
  if (entered === '~') entered = home;
  else if (/^~[\\/]/.test(entered)) entered = paths.join(home, entered.slice(2));
  // MSYS translates command-line arguments, but not text typed into a prompt.
  if (platform === 'win32') entered = entered.replace(/^\/([a-z])(?:\/|$)/i, (_, drive) => `${drive.toUpperCase()}:/`);
  return paths.resolve(cwd, entered);
}
function validSlug(value) { return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value); }
function localDate() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

async function configure(p, dryRun) {
  let previous = {};
  try { previous = await readJson(configFile); } catch { /* First setup. */ }
  const remoteDefault = previous.remote || 'origin';
  const remoteUrl = await tryGit(['remote', 'get-url', remoteDefault]);
  console.log('\nUse the GitHub repository containing this website. ROM files go into GitHub Release assets, not Git history.');
  const repository = await p.required('GitHub repository (owner/repository)', previous.repository || githubRepoFromRemote(remoteUrl), value => /^[\w.-]+\/[\w.-]+$/.test(value) && !value.split('/').some(part => part === '.' || part === '..' || part.startsWith('-')));
  const remote = await p.required('Git remote to push', remoteDefault, value => /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value));
  const branch = await p.required('Branch to publish from', previous.branch || await tryGit(['branch', '--show-current']) || 'main', value => !!value && !value.startsWith('-') && !/\s/.test(value));
  const config = { repository, remote, branch };
  console.log(JSON.stringify(config, null, 2));
  if (!dryRun && await p.yes('Save this setup', true)) {
    await atomicJson(configFile, config);
    console.log(`Saved ${configFile}. It contains no credentials and is ignored by Git.`);
  }
  return config;
}
async function getConfig(p, dryRun) {
  try { return await readJson(configFile); } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`Could not read ${configFile}: ${error.message}`);
    return configure(p, dryRun);
  }
}

let authVerified = false;
/** Reuse an existing GitHub login, then run the repository preflight. */
async function githubReady(p, config) {
  if (!authVerified) {
    await ensureGitHubAuth({
      root, remoteUrl: await tryGit(['remote', 'get-url', config.remote]),
      confirm: label => p.yes(label, true),
      login: async () => { p.suspend(); try { await interactiveLogin(); } finally { p.resume(); } },
    });
    authVerified = true;
  }
  return preflight({ root, config });
}

async function allReleaseFiles() {
  const files = await listFiles(path.join(root, 'content/releases'));
  return Promise.all(files.filter(file => file.filename.endsWith('.json')).map(async file => ({
    filename: `content/releases/${file.filename}`, release: JSON.parse(await readFile(file.path, 'utf8')),
  })));
}
async function showReleases() {
  const rows = await allReleaseFiles();
  if (!rows.length) console.log('No release JSON files found.');
  for (const {release} of rows) console.log(`${release.slug || '(draft)'}  |  ${release.device || 'no device'}  |  ${release.title || 'Untitled'}  |  ${release.draft ? 'draft' : release.example ? 'example' : release.status}`);
}

async function collectUploads(p, options, downloads) {
  const uploads = [];
  if (!await p.yes('Add local files to upload', downloads.length === 0)) return uploads;
  let directory = resolveFolder(await p.required('Folder containing ROM/recovery/boot files', options.filesDir));
  let files;
  while (true) {
    try { files = await listFiles(directory); if (!files.length) throw new Error('No regular, non-hidden files in this folder.'); break; }
    catch (error) { console.log(error.message); directory = resolveFolder(await p.required('Choose another folder')); }
  }
  console.log('\nAvailable files (multiple selections: 1,3 or 1-3 or all):');
  files.forEach((file, index) => console.log(`  ${index + 1}. ${file.filename}  (${(file.sizeBytes / (1024 * 1024)).toFixed(1)} MiB)`));
  let selected;
  while (true) {
    try { selected = parseSelection(await p.required('Files to upload'), files.length); break; }
    catch (error) { console.log(error.message); }
  }
  for (const index of selected) {
    const file = files[index];
    if (downloads.some(download => download.filename === file.filename)) throw new Error(`A download named ${file.filename} is already in this page. Remove that link first or use a new filename. Existing GitHub assets are never overwritten.`);
    console.log(`Hashing ${file.filename}…`);
    const hashed = await hashFile(file.path);
    const label = await p.required(`Label for ${file.filename}`, guessLabel(file.filename));
    uploads.push({ ...hashed, label });
    downloads.push({ label, filename: file.filename, size: hashed.size, url: null, md5: hashed.md5, sha256: hashed.sha256 });
    console.log(`  MD5: ${hashed.md5}\n  SHA-256: ${hashed.sha256}`);
  }
  return uploads;
}

async function collectExternal(p, downloads) {
  while (await p.yes('Add an externally hosted download link', false)) {
    const label = await p.required('File label (ROM, Recovery, Boot image, etc.)');
    const filename = await p.required('Filename', '', value => !!value && !/[\\/\r\n]/.test(value) && !downloads.some(file => file.filename === value));
    const url = await p.required('Download URL', '', value => { validateUrl(value, 'download', 'url'); return true; });
    const size = await p.ask('File size (optional, e.g. 2.4 GB)');
    const md5 = await p.required('MD5 (optional: enter - to omit)', '-', value => value === '-' || /^[a-f0-9]{32}$/i.test(value));
    const sha256 = await p.required('SHA-256 (optional: enter - to omit)', '-', value => value === '-' || /^[a-f0-9]{64}$/i.test(value));
    downloads.push({ label, filename, url, ...(size ? {size} : {}), md5: md5 === '-' ? null : md5, sha256: sha256 === '-' ? null : sha256 });
  }
}

async function releaseWizard(p, options) {
  let content = loadContent(root);
  if (options.command === 'new' && !content.devices.length) {
    console.log('\nNo devices yet. A release needs a device.');
    if (!await p.yes('Add a device now', true)) { console.log('Cancelled. Run bash release.sh add-device first.'); return; }
    await addDevice(p, options);
    content = loadContent(root);
    if (!content.devices.length) { console.log('No device was saved, so no release was created.'); return; }
  }
  let existing, filename;
  if (options.command === 'edit') {
    const candidates = (await allReleaseFiles()).filter(item => !item.release.example && !item.release.draft);
    if (!candidates.length) { console.log('No published releases to edit yet. Choose new to create your first release.'); return; }
    const index = await p.choose('Release to edit', candidates.map(item => `${item.release.title} — ${item.release.device} (${item.release.slug})`));
    ({release: existing, filename} = candidates[index]);
  }
  const config = await getConfig(p, options.dryRun);
  if (!options.dryRun) {
    const info = await githubReady(p, config);
    console.log(`Repository: ${info.repository} (${info.private ? 'private; downloads require access' : 'public'})`);
  }
  const device = existing ? content.devices.find(item => item.id === existing.device) : content.devices[await p.choose('Device', content.devices.map(item => `${item.name} (${item.codename})`))];
  console.log(`\nDevice: ${device.name}. Published device IDs, slugs and tags stay fixed when editing.`);
  const title = await p.required('Release name', existing?.title || '');
  const version = await p.ask('Version (optional; - clears)', existing?.version || '');
  const android = await p.ask('Android version (optional; - clears)', existing?.android || '');
  const date = await p.required('Release date (YYYY-MM-DD)', existing?.date || localDate(), validDate);
  const statusIndex = await p.choose('Release type', ['Stable', 'Beta', 'Experimental']);
  const status = ['stable', 'beta', 'experimental'][statusIndex];
  const summary = await p.ask('Short description (optional; - clears)', existing?.summary || '');
  const slug = existing?.slug || await p.required('Page slug and GitHub tag', slugify(`${device.id}-${title}-${version === '-' ? '' : version}-${date}`), value => validSlug(value) && !content.releases.some(release => release.slug === value));
  filename ||= `content/releases/${slug}.json`;
  if (!existing) { try { await access(path.join(root, filename)); throw new Error(`${filename} already exists. Use a different slug.`); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  const release = { ...(existing || {}), slug, device: device.id, title, date, status, example: false, draft: false,
    changelog: await p.paragraphs('Changelog', existing?.changelog),
    installation: await p.paragraphs('Installation steps', existing?.installation),
    notes: await p.paragraphs('Notes', existing?.notes),
    knownIssues: await p.paragraphs('Known issues', existing?.knownIssues),
    downloads: structuredClone(existing?.downloads || []),
    github: existing?.github || { repository: config.repository, tag: slug },
  };
  for (const [key, value] of Object.entries({version, android, summary})) {
    if (value && value !== '-') release[key] = value; else delete release[key];
  }
  if (existing?.github?.repository && existing.github.repository.toLowerCase() !== config.repository.toLowerCase()) throw new Error('This release belongs to a different GitHub repository. Configure its repository before editing.');
  if (release.downloads.length) {
    console.log('\nExisting downloads (removing a link here does not delete the GitHub asset):');
    release.downloads.forEach((file, index) => console.log(`  ${index + 1}. ${file.label}: ${file.filename}`));
    const remove = await p.ask('Remove links: numbers/ranges, or Enter to keep all');
    if (remove) {
      const selected = parseSelection(remove, release.downloads.length);
      release.downloads = release.downloads.filter((_, index) => !selected.includes(index));
    }
  }
  const uploads = await collectUploads(p, options, release.downloads);
  await collectExternal(p, release.downloads);
  // URLs below are provisional, for validation/review only. The publisher replaces
  // them with GitHub's returned asset URLs after successful upload verification.
  for (const file of uploads) release.downloads.find(download => download.filename === file.filename).url =
    `https://github.com/${config.repository}/releases/download/${encodeURIComponent(release.github.tag)}/${encodeURIComponent(file.filename)}`;
  validateRelease(release, content.devices, filename);
  console.log(`\n--- Review ---\nRepository: ${config.repository}\nBranch: ${config.remote}/${config.branch}\nJSON: ${filename}\nPage: ${releasePageLink(content.site, release.slug)}\nGitHub tag: ${release.github.tag}\nUploads: ${uploads.length}\n`);
  console.log(JSON.stringify(release, null, 2));
  if (options.dryRun) { console.log('\nDry run complete. No files saved, uploads, commits, pushes or GitHub releases made.'); return; }
  if (!await p.yes('Upload files, commit/push the JSON and publish this GitHub Release', false)) { console.log('Cancelled.'); return; }
  const result = await publishRelease({ root, config, release, filename, uploads, mode: existing?.github ? 'edit' : 'new', log: console.log });
  console.log(`\nRelease ready: ${result.releaseUrl}\nWebsite page: ${releasePageLink(content.site, release.slug)}\nThe pushed commit triggers website deployment when automatic hosting is configured.`);
}

async function addDevice(p, options) {
  const {devices} = loadContent(root);
  const name = await p.required('Device name (e.g. Galaxy M30s)');
  const id = await p.required('Device ID', slugify(name), value => validSlug(value) && !devices.some(device => device.id === value));
  const manufacturer = await p.required('Manufacturer');
  const codename = await p.required('Codename');
  const updated = [...devices, {id, name, manufacturer, codename}];
  validateDevices(updated);
  console.log(JSON.stringify(updated.at(-1), null, 2));
  if (options.dryRun) { console.log('Dry run complete. Device not saved.'); return; }
  if (!await p.yes('Save this device', false)) return;
  if (await p.yes('Also commit and push the device', true)) {
    const config = await getConfig(p, false);
    await githubReady(p, config);
    await atomicJson('content/devices.json', updated);
    await git(['add', '--', 'content/devices.json']);
    await git(['commit', '--only', '-m', `Add device: ${name}`, '--', 'content/devices.json']);
    const commit = await git(['rev-parse', 'HEAD']);
    try { await git(['push', config.remote, `${commit}:refs/heads/${config.branch}`]); }
    catch { throw new Error(`Device committed locally but push failed. Run git push ${config.remote} ${commit}:refs/heads/${config.branch} before making a release.`); }
  } else {
    await atomicJson('content/devices.json', updated);
    console.log('Device saved locally. Commit/push content/devices.json before publishing a release.');
  }
}

export async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (options.help) { console.log(help); return; }
  const p = createPrompts();
  try {
    if (!options.command) {
      const items = ['New release', 'Edit release', 'List releases', 'Add device', 'Configure GitHub', 'Check setup', 'Resume interrupted release', 'Exit'];
      const index = await p.choose('Action', items);
      if (index === 7) return;
      options.command = ['new', 'edit', 'list', 'add-device', 'config', 'check', 'resume'][index];
    }
    // Menu selection happens after argument parsing; enforce the same guarantee
    // here so a menu opened with --dry-run can never resume a real publication.
    if (options.dryRun && ['resume', 'check', 'doctor'].includes(options.command)) {
      throw new Error('--dry-run is for new, edit, config and add-device.');
    }
    if (options.command === 'list') return await showReleases();
    if (options.command === 'config') return await configure(p, options.dryRun);
    if (options.command === 'add-device') return await addDevice(p, options);
    if (options.command === 'check' || options.command === 'doctor') {
      let config = null;
      try { config = await readJson(configFile); } catch { /* Not configured yet. */ }
      const results = await runDoctor({ root, config });
      console.log(`\n${formatDoctor(results)}`);
      if (results.some(item => item.status === 'fail')) process.exitCode = 1;
      return;
    }
    if (options.command === 'resume') {
      const slug = options.slug || await p.required('Release slug to resume', '', validSlug);
      if (!validSlug(slug)) throw new Error('Invalid release slug.');
      console.log(`Resume the saved publication for ${slug}. Uploaded files may already exist; local JSON/commit/push/publication will continue from the saved phase.`);
      if (await p.yes('Continue this saved publication', false)) {
        const result = await resumeRelease({root, slug, log: console.log});
        console.log(`Release ready: ${result.releaseUrl}`);
      }
      return;
    }
    await releaseWizard(p, options);
  } catch (error) {
    if (error instanceof Cancelled) console.log('Cancelled.');
    else throw error;
  } finally { p.close(); }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(`\nRelease tool: ${error.message}`); process.exitCode = 1; });
}
