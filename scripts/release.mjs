#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { readFile, writeFile, rename, access } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { homedir, tmpdir } from 'node:os';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, mkdir } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { loadContent, validateDevices, validateRelease, validateUrl } from './lib/content.mjs';
import { listFiles, parseSelection, hashFile, slugify } from './lib/release-files.mjs';
import { preflight, publishRelease, resumeRelease } from './lib/release-publish.mjs';
import { ensureGitHubAuth, interactiveLogin } from './lib/github-auth.mjs';
import { runDoctor, formatDoctor } from './lib/doctor.mjs';
import { guessLabel, fileWarnings } from './lib/file-hints.mjs';
import { unpublishRelease, deleteGitHubRelease, listGitHubReleases, unfinishedPublication, unfinishedTags } from './lib/release-manage.mjs';
import { saveDraft, listDrafts, deleteDraft, newDraftKey, readPrefs, updatePrefs } from './lib/drafts.mjs';

export { guessLabel };

const root = fileURLToPath(new URL('../', import.meta.url));
const configFile = '.release-config.local.json';
const exec = promisify(execFile);
const commands = new Set(['new', 'edit', 'list', 'add-device', 'edit-device', 'remove-device', 'delete-release', 'config', 'check', 'doctor', 'resume']);
const help = `ROM release wizard

  bash release.sh                         Open the menu
  bash release.sh new                     Create and publish a release
  bash release.sh edit                    Edit an existing release
  bash release.sh list                    List local release pages
  bash release.sh add-device              Add a supported device
  bash release.sh edit-device             Change a device's name, manufacturer or codename
  bash release.sh remove-device           Remove a device that has no releases
  bash release.sh delete-release          Remove a release page (and optionally its GitHub release)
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
  const options = { command: '', slug: '', dryRun: false, filesDir: process.cwd(), filesDirExplicit: false, help: false };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--files-dir') {
      if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error('--files-dir requires a folder.');
      options.filesDir = args[++index];
      options.filesDirExplicit = true;
    } else if (!options.command && commands.has(arg)) options.command = arg;
    else if (options.command === 'resume' && !options.slug && !arg.startsWith('-')) options.slug = arg;
    else throw new Error(`Unknown argument: ${arg}. Run bash release.sh --help.`);
  }
  if (options.dryRun && ['resume', 'check', 'doctor'].includes(options.command)) throw new Error('--dry-run is for new, edit, delete-release, config and the device commands.');
  return options;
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

/** Let the user write a list in their own editor. One entry per line; lines starting with # are ignored. */
async function editInEditor(editor, label, previous) {
  const directory = await mkdtemp(path.join(tmpdir(), 'rom-release-'));
  const file = path.join(directory, `${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}.txt`);
  try {
    await writeFile(file, `# ${label}: one entry per line. Lines starting with # are ignored.\n${previous.join('\n')}${previous.length ? '\n' : ''}`);
    await new Promise((resolve, reject) => {
      const child = spawn(`${editor} "${file}"`, { shell: true, stdio: 'inherit' });
      child.on('error', reject);
      child.on('close', code => code === 0 ? resolve() : reject(new Error(`Editor exited with code ${code}.`)));
    });
    return (await readFile(file, 'utf8')).split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith('#'));
  } finally { await rm(directory, { recursive: true, force: true }); }
}

/** Try to open a URL in the user's browser. Never throws: on WSL/headless machines the printed link is enough. */
export async function openUrl(url) {
  const candidates = process.platform === 'darwin' ? [['open', [url]]]
    : process.platform === 'win32' ? [['cmd', ['/c', 'start', '', url]]]
    : [['wslview', [url]], ['xdg-open', [url]]];
  for (const [program, args] of candidates) {
    const opened = await new Promise(resolve => {
      const child = spawn(program, args, { stdio: 'ignore', detached: true });
      child.on('error', () => resolve(false));
      child.on('spawn', () => { child.unref(); resolve(true); });
    });
    if (opened) return true;
  }
  return false;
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
  async function choose(label, choices, fallbackIndex) {
    choices.forEach((choice, index) => console.log(`  ${index + 1}. ${choice}`));
    const fallback = fallbackIndex === undefined ? '' : String(fallbackIndex + 1);
    return Number(await required(label, fallback, value => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= choices.length)) - 1;
  }
  const suspend = () => rl.pause();
  const resume = () => rl.resume();
  async function paragraphs(label, previous) {
    const editor = process.stdin.isTTY ? (process.env.VISUAL || process.env.EDITOR || '') : '';
    const edit = async () => { suspend(); try { return await editInEditor(editor, label, previous ?? []); } finally { resume(); } };
    if (previous?.length) {
      console.log(`\n${label}:\n${previous.map(item => `  - ${item}`).join('\n')}`);
      const action = await choose(`${label}: action`, ['Keep existing entries', 'Replace entries', 'Clear entries', ...(editor ? ['Edit entries in your editor'] : [])]);
      if (action === 0) return previous;
      if (action === 2) return [];
      if (action === 3) return edit();
    } else if (editor && await choose(`${label}: how to enter it`, ['Type line by line', `Open ${editor}`]) === 1) return edit();
    console.log(`\n${label}: one entry per line. A line containing . finishes; :cancel exits.`);
    const items = [];
    while (true) {
      const item = await ask('  Entry');
      if (item === '.') return items;
      if (item) items.push(item);
    }
  }
  // suspend/resume hand the terminal to another program (gh login, an editor) without both reading keystrokes.
  return { ask, required, yes, choose, paragraphs, suspend, resume, close: () => rl.close() };
}

async function readJson(filename) { return JSON.parse((await readFile(path.join(root, filename), 'utf8')).replace(/^\uFEFF/, '')); }
async function atomicJson(filename, value) {
  const absolute = path.join(root, filename);
  await mkdir(path.dirname(absolute), { recursive: true });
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

function hashProgress(name) {
  let lastStep = -1;
  return (done, total) => {
    const percent = Math.floor((done / total) * 100);
    if (process.stdout.isTTY) process.stdout.write(`\r  Hashing ${name}… ${percent}%${done >= total ? '\n' : ''}`);
    else if (Math.floor(percent / 25) !== lastStep) { lastStep = Math.floor(percent / 25); console.log(`  Hashing ${name}… ${percent}%`); }
  };
}

async function collectUploads(p, options, state, prefs, otherReleases) {
  const { downloads, uploads } = state;
  if (!await p.yes('Add local files to upload', downloads.length === 0)) return;
  const startFolder = options.filesDirExplicit ? options.filesDir : (prefs.filesDir || options.filesDir);
  let directory = resolveFolder(await p.required('Folder containing ROM/recovery/boot files', startFolder));
  let files;
  while (true) {
    try { files = await listFiles(directory); if (!files.length) throw new Error('No regular, non-hidden files in this folder.'); break; }
    catch (error) { console.log(error.message); directory = resolveFolder(await p.required('Choose another folder')); }
  }
  if (!options.dryRun) await updatePrefs(root, { filesDir: directory }).catch(() => {});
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
    const hashed = await hashFile(file.path, { onProgress: hashProgress(file.filename) });
    const label = await p.required(`Label for ${file.filename}`, guessLabel(file.filename));
    for (const warning of fileWarnings(hashed, label, otherReleases, state.slug)) console.log(`  ⚠ ${warning}`);
    uploads.push({ ...hashed, label });
    downloads.push({ label, filename: file.filename, size: hashed.size, url: null, md5: hashed.md5, sha256: hashed.sha256 });
    console.log(`  MD5: ${hashed.md5}\n  SHA-256: ${hashed.sha256}`);
  }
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

/** Remove links, rename labels, then add files or links. Used first-time and again from the review screen. */
async function manageDownloads(p, options, state, prefs, otherReleases) {
  const { downloads, uploads } = state;
  if (downloads.length) {
    console.log('\nCurrent downloads (removing a link does not delete a file already on GitHub; to replace a build, remove it and add the new file under a new name):');
    downloads.forEach((file, index) => console.log(`  ${index + 1}. ${file.label}: ${file.filename}${uploads.some(upload => upload.filename === file.filename) ? '  (new, uploads when you publish)' : ''}`));
    while (true) {
      const remove = await p.ask('Remove links: numbers/ranges, or Enter to keep all');
      if (!remove) break;
      try {
        const selected = parseSelection(remove, downloads.length);
        const gone = new Set(selected.map(index => downloads[index].filename));
        state.downloads = downloads.filter(file => !gone.has(file.filename));
        state.uploads = uploads.filter(upload => !gone.has(upload.filename));
        break;
      } catch (error) { console.log(error.message); }
    }
    while (state.downloads.length) {
      const number = await p.ask('Rename a label: number, or Enter to skip');
      if (!number) break;
      const file = state.downloads[Number(number) - 1];
      if (!file || !/^\d+$/.test(number)) { console.log(`Enter a number from 1 to ${state.downloads.length}.`); continue; }
      file.label = await p.required(`New label for ${file.filename}`, file.label);
      const upload = state.uploads.find(item => item.filename === file.filename);
      if (upload) upload.label = file.label;
    }
  }
  await collectUploads(p, options, state, prefs, otherReleases);
  await collectExternal(p, state.downloads);
}

/** Pure: turn the collected answers into a release object. Throws via validateRelease when something is missing. */
export function assembleRelease(answers, { existing, device, config, downloads, uploads }) {
  const release = { ...(existing || {}), slug: answers.slug, device: device.id, title: answers.title, date: answers.date, status: answers.status,
    example: false, draft: false,
    changelog: answers.changelog ?? [], installation: answers.installation ?? [], notes: answers.notes ?? [], knownIssues: answers.knownIssues ?? [],
    downloads: structuredClone(downloads),
    github: existing?.github || { repository: config.repository, tag: answers.slug },
  };
  for (const key of ['version', 'android', 'summary']) {
    const value = (answers[key] ?? '').trim();
    if (value && value !== '-') release[key] = value; else delete release[key];
  }
  // Provisional URLs for review only; the publisher replaces them with GitHub's verified asset URLs.
  for (const file of uploads) release.downloads.find(download => download.filename === file.filename).url =
    `https://github.com/${config.repository}/releases/download/${encodeURIComponent(release.github.tag)}/${encodeURIComponent(file.filename)}`;
  return release;
}

/**
 * The review screen: publish, change one field and review again, save a draft, or cancel.
 * `build()` returns the release or throws a validation error; `fields[i].run()` re-asks one thing.
 */
export async function reviewLoop(p, { build, render, fields, saveDraftNow }) {
  while (true) {
    let release = null;
    try { release = build(); render(release); } catch (error) { console.log(`\nSomething needs fixing before this can be published: ${error.message}`); }
    const choices = [...(release ? ['Publish now (upload files, commit, push, create the GitHub Release)'] : []), 'Change something', 'Save as a draft and exit', 'Cancel without saving'];
    const pick = choices[await p.choose('What next', choices)];
    if (pick.startsWith('Publish')) return { action: 'publish', release };
    if (pick === 'Change something') {
      const field = fields[await p.choose('What to change', fields.map(item => item.label))];
      await field.run();
    } else if (pick.startsWith('Save')) { await saveDraftNow(); return { action: 'draft' }; }
    else return { action: 'cancel' };
  }
}

const statusKeys = ['stable', 'beta', 'experimental'];
const emptyAnswers = () => ({ title: '', version: '', android: '', date: '', status: '', summary: '', slug: '', changelog: [], installation: [], notes: [], knownIssues: [] });

function answerFields(p, a, { existing, device, content }) {
  const optional = key => async () => {
    const value = await p.ask(`${{ version: 'Version', android: 'Android version', summary: 'Short description' }[key]} (optional; - clears)`, a[key] || '');
    a[key] = value === '-' ? '' : value;
  };
  const fields = [
    { key: 'title', label: 'Release name', run: async () => { a.title = await p.required('Release name', a.title || ''); } },
    { key: 'version', label: 'Version', run: optional('version') },
    { key: 'android', label: 'Android version', run: optional('android') },
    { key: 'date', label: 'Release date', run: async () => { a.date = await p.required('Release date (YYYY-MM-DD)', a.date || localDate(), validDate); } },
    { key: 'status', label: 'Release type (stable, beta, experimental)', run: async () => { a.status = statusKeys[await p.choose('Release type', ['Stable', 'Beta', 'Experimental'], statusKeys.indexOf(a.status) >= 0 ? statusKeys.indexOf(a.status) : undefined)]; } },
    { key: 'summary', label: 'Short description', run: optional('summary') },
  ];
  if (!existing) fields.push({ key: 'slug', label: 'Page slug and GitHub tag', run: async () => {
    a.slug = await p.required('Page slug and GitHub tag', a.slug || slugify(`${device.id}-${a.title}-${a.version}-${a.date}`), value => validSlug(value) && !content.releases.some(release => release.slug === value));
  } });
  for (const [key, label] of [['changelog', 'Changelog'], ['installation', 'Installation steps'], ['notes', 'Notes'], ['knownIssues', 'Known issues']]) {
    fields.push({ key, label, run: async () => { a[key] = await p.paragraphs(label, a[key]); } });
  }
  return fields;
}

async function releaseWizard(p, options) {
  let content = loadContent(root);
  if (options.command === 'new' && !content.devices.length) {
    console.log('\nNo devices yet. A release needs a device.');
    if (!await p.yes('Add a device now', true)) { console.log('Cancelled. Run bash release.sh add-device first.'); return; }
    await addDevice(p, options, { commit: 'always' });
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
  if (!options.dryRun && process.env.ROM_RELEASE_SKIP_PREFLIGHT !== '1') {
    const info = await githubReady(p, config);
    console.log(`Repository: ${info.repository} (${info.private ? 'private; downloads require access' : 'public'})`);
  }

  // Saved drafts (text answers from an interrupted session).
  let draftKey = null, continuedDraft = false, publishing = false, a = null, device = existing ? content.devices.find(item => item.id === existing.device) : null;
  const drafts = options.dryRun ? [] : await listDrafts(root, existing ? 'edit' : 'new', existing?.slug);
  if (drafts.length) {
    const pick = await p.choose('Saved drafts found', ['Start fresh', ...drafts.map(item => `Continue: ${item.data.answers.title || 'Untitled'} (${item.data.deviceId}, saved ${item.data.savedAt.slice(0, 10)})`)]);
    if (pick > 0) {
      const chosen = drafts[pick - 1];
      draftKey = chosen.key; continuedDraft = true; a = { ...emptyAnswers(), ...chosen.data.answers };
      device = content.devices.find(item => item.id === chosen.data.deviceId) ?? device;
      if (!device) throw new Error(`The draft's device (${chosen.data.deviceId}) no longer exists. Add it again or start fresh.`);
    }
  }
  device ??= content.devices[await p.choose('Device', content.devices.map(item => `${item.name} (${item.codename})`))];
  console.log(`\nDevice: ${device.name}. Published device IDs, slugs and tags stay fixed when editing.`);

  if (!a) {
    a = emptyAnswers();
    if (existing) Object.assign(a, { title: existing.title, version: existing.version || '', android: existing.android || '', date: existing.date || '',
      status: existing.status, summary: existing.summary || '', slug: existing.slug, changelog: existing.changelog ?? [],
      installation: existing.installation ?? [], notes: existing.notes ?? [], knownIssues: existing.knownIssues ?? [] });
    else {
      const previous = content.releases.find(release => release.device === device.id && !release.example && !release.draft);
      if (previous && await p.yes(`Reuse settings from your previous ${device.name} release "${previous.title}" (Android version, type, install steps, notes, known issues)`, true)) {
        Object.assign(a, { android: previous.android || '', status: previous.status, installation: [...(previous.installation ?? [])],
          notes: [...(previous.notes ?? [])], knownIssues: [...(previous.knownIssues ?? [])] });
      }
    }
  }
  const seed = JSON.stringify(a);
  draftKey ??= newDraftKey(existing ? 'edit' : 'new', existing?.slug || device.id);
  const state = { downloads: structuredClone(existing?.downloads || []), uploads: [], slug: existing?.slug || '' };
  const prefs = await readPrefs(root);
  const otherReleases = content.releases;
  const fields = answerFields(p, a, { existing, device, content });
  const saveDraftNow = async () => {
    await saveDraft(root, draftKey, { kind: existing ? 'edit' : 'new', slug: existing?.slug, deviceId: device.id, answers: a });
    console.log('Draft saved. Text answers are kept; files are chosen again next time. Run the same command to continue.');
  };

  try {
    for (const field of fields) await field.run();
    state.slug = a.slug;
    if (existing?.github?.repository && existing.github.repository.toLowerCase() !== config.repository.toLowerCase()) throw new Error('This release belongs to a different GitHub repository. Configure its repository before editing.');
    await manageDownloads(p, options, state, prefs, otherReleases);
    const build = () => {
      const release = assembleRelease(a, { existing, device, config, downloads: state.downloads, uploads: state.uploads });
      validateRelease(release, content.devices, fileFor());
      if (!existing && existsSync(path.join(root, fileFor()))) throw new Error(`${fileFor()} already exists. Use a different slug.`);
      return release;
    };
    // A new release's file name follows its slug, even if the slug is changed on the review screen.
    const fileFor = () => existing ? filename : `content/releases/${a.slug}.json`;
    const render = release => console.log(`\n--- Review ---\nRepository: ${config.repository}\nBranch: ${config.remote}/${config.branch}\nJSON: ${fileFor()}\nPage: ${releasePageLink(content.site, release.slug)}\nGitHub tag: ${release.github.tag}\nUploads: ${state.uploads.length}\n\n${JSON.stringify(release, null, 2)}`);
    if (options.dryRun) {
      render(build());
      console.log('\nDry run complete. No files saved, uploads, commits, pushes or GitHub releases made.');
      return;
    }
    const reviewFields = [...fields, { key: 'downloads', label: 'Downloads (remove, rename, add files or links)', run: () => manageDownloads(p, options, state, prefs, otherReleases) }];
    const result = await reviewLoop(p, { build, render, fields: reviewFields.map(field => ({ ...field, run: async () => { await field.run(); state.slug = a.slug; } })), saveDraftNow });
    if (result.action === 'cancel') {
      console.log('Cancelled. Nothing was saved or uploaded.');
      if (!continuedDraft) await deleteDraft(root, draftKey); // a draft you chose to continue is kept
      return;
    }
    if (result.action === 'draft') return;
    publishing = true;
    const published = await publishRelease({ root, config, release: result.release, filename: fileFor(), uploads: state.uploads, mode: existing?.github ? 'edit' : 'new', log: console.log }, { hashProgress });
    await deleteDraft(root, draftKey);
    const pageUrl = releasePageLink(content.site, result.release.slug);
    console.log(`\nRelease ready: ${published.releaseUrl}\nWebsite page: ${pageUrl}\nThe pushed commit triggers website deployment when automatic hosting is configured (the page can take a minute to appear).`);
    if (process.stdin.isTTY && await p.yes('Open the GitHub release in your browser', false)) {
      if (!await openUrl(published.releaseUrl)) console.log(`Could not open a browser here. Open the link above.`);
    }
  } catch (error) {
    // Keep typed answers after :cancel or any failure before publication starts (publication has its own resume journal).
    if (!publishing && !options.dryRun && JSON.stringify(a) !== seed && a.title) await saveDraftNow().catch(() => {});
    throw error;
  }
}

/** Save content/devices.json, optionally committing and pushing just that file. */
async function saveDevices(p, updated, message, commit) {
  validateDevices(updated);
  if (commit === 'always' || (commit === 'ask' && await p.yes('Also commit and push this change', true))) {
    const config = await getConfig(p, false);
    await githubReady(p, config);
    await atomicJson('content/devices.json', updated);
    await git(['add', '--', 'content/devices.json']);
    await git(['commit', '--only', '-m', message, '--', 'content/devices.json']);
    const head = await git(['rev-parse', 'HEAD']);
    try { await git(['push', config.remote, `${head}:refs/heads/${config.branch}`]); }
    catch { throw new Error(`Device change committed locally but push failed. Run git push ${config.remote} ${head}:refs/heads/${config.branch} before making a release.`); }
    console.log('Saved, committed and pushed.');
  } else {
    await atomicJson('content/devices.json', updated);
    console.log('Device list saved locally. Commit/push content/devices.json before publishing a release.');
  }
}

async function addDevice(p, options, { commit = 'ask' } = {}) {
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
  await saveDevices(p, updated, `Add device: ${name}`, commit);
}

async function editDevice(p, options) {
  const {devices} = loadContent(root);
  if (!devices.length) { console.log('No devices yet. Run bash release.sh add-device first.'); return; }
  const device = devices[await p.choose('Device to edit', devices.map(item => `${item.name} (${item.codename})`))];
  console.log(`\nThe device ID "${device.id}" is part of page URLs and release files, so it stays fixed.`);
  const name = await p.required('Device name', device.name);
  const manufacturer = await p.required('Manufacturer', device.manufacturer);
  const codename = await p.required('Codename', device.codename);
  const changed = {...device, name, manufacturer, codename};
  if (JSON.stringify(changed) === JSON.stringify(device)) { console.log('Nothing changed.'); return; }
  console.log(JSON.stringify(changed, null, 2));
  if (options.dryRun) { console.log('Dry run complete. Device not saved.'); return; }
  if (!await p.yes('Save these changes', false)) return;
  await saveDevices(p, devices.map(item => item.id === device.id ? changed : item), `Update device: ${name}`, 'ask');
}

async function removeDevice(p, options) {
  const {devices, releases} = loadContent(root);
  if (!devices.length) { console.log('No devices to remove.'); return; }
  const device = devices[await p.choose('Device to remove', devices.map(item => `${item.name} (${item.id})`))];
  const using = releases.filter(release => release.device === device.id);
  if (using.length) {
    console.log(`\n${device.name} still has ${using.length} release${using.length === 1 ? '' : 's'}: ${using.map(release => release.slug).join(', ')}.\nDelete those first (bash release.sh delete-release); removing the device now would break the site build.`);
    return;
  }
  if (options.dryRun) { console.log(`Dry run complete. ${device.name} would be removed.`); return; }
  await p.required(`Type the device ID (${device.id}) to confirm removal`, '', value => value === device.id);
  await saveDevices(p, devices.filter(item => item.id !== device.id), `Remove device: ${device.name}`, 'ask');
}

async function deleteReleaseFlow(p, options) {
  const rows = await allReleaseFiles();
  const choices = [...rows.map(({release}) => `${release.title || 'Untitled'} — ${release.device || 'no device'} (${release.slug || 'no slug'})`), 'A GitHub release that has no page on the site'];
  const pick = await p.choose('Release to delete', choices);
  const config = await getConfig(p, options.dryRun);
  if (pick === rows.length) {
    if (options.dryRun) { console.log('Dry run complete. Listing GitHub releases needs a network call, so nothing was done.'); return; }
    await githubReady(p, config);
    const known = new Set(rows.map(({release}) => release.github?.tag).filter(Boolean));
    const inProgress = await unfinishedTags(root);
    const remote = (await listGitHubReleases({ root, config })).filter(item => !known.has(item.tagName) && !inProgress.has(item.tagName));
    if (inProgress.size) console.log(`Skipping ${[...inProgress].join(', ')}: an unfinished publication uses it (bash release.sh resume <slug>).`);
    if (!remote.length) { console.log('Every GitHub release has a page on the site. Nothing to clean up.'); return; }
    const chosen = remote[await p.choose('GitHub release to delete', remote.map(item => `${item.name || item.tagName} (${item.tagName})${item.isDraft ? ' [draft]' : ''}`))];
    console.log(`\nThis permanently deletes the GitHub release and tag ${chosen.tagName}, including its uploaded files.`);
    await p.required(`Type the tag (${chosen.tagName}) to confirm`, '', value => value === chosen.tagName);
    await deleteGitHubRelease({ root, config, tag: chosen.tagName });
    console.log(`Deleted ${chosen.tagName}.`);
    return;
  }
  const { release, filename } = rows[pick];
  if (!release.slug) throw new Error(`${filename} has no slug; remove it by hand.`);
  if (await unfinishedPublication(root, release.slug)) throw new Error(`${release.slug} has an unfinished publication. Run bash release.sh resume ${release.slug} first.`);
  const hasRemote = !!release.github?.tag;
  console.log(`\nThis removes the page ${filename} from the site${hasRemote ? '' : ' (it has no GitHub release recorded)'}.`);
  const deleteRemote = hasRemote && await p.yes(`Also delete the GitHub release and tag ${release.github.tag}, with its uploaded files (people lose the downloads)`, false);
  if (options.dryRun) { console.log(`Dry run complete. Would remove ${filename}${deleteRemote ? ` and GitHub release ${release.github.tag}` : ''}.`); return; }
  await p.required(`Type the slug (${release.slug}) to confirm`, '', value => value === release.slug);
  await githubReady(p, config);
  const result = await unpublishRelease({ root, config, release, filename, deleteRemote, log: console.log });
  console.log(`Done (commit ${result.commit.slice(0, 7)}). The site updates when deployment runs.`);
}

export async function main(args = process.argv.slice(2)) {
  const options = parseArgs(args);
  if (options.help) { console.log(help); return; }
  const p = createPrompts();
  try {
    if (!options.command) {
      const menu = [['New release', 'new'], ['Edit release', 'edit'], ['List releases', 'list'], ['Add device', 'add-device'], ['Configure GitHub', 'config'],
        ['Check setup', 'check'], ['Resume interrupted release', 'resume'], ['Edit device', 'edit-device'], ['Remove device', 'remove-device'],
        ['Delete release', 'delete-release'], ['Exit', '']];
      const index = await p.choose('Action', menu.map(item => item[0]));
      if (!menu[index][1]) return;
      options.command = menu[index][1];
    }
    // Menu selection happens after argument parsing; enforce the same guarantee
    // here so a menu opened with --dry-run can never resume a real publication.
    if (options.dryRun && ['resume', 'check', 'doctor'].includes(options.command)) {
      throw new Error('--dry-run is for new, edit, delete-release, config and the device commands.');
    }
    if (options.command === 'list') return await showReleases();
    if (options.command === 'config') return await configure(p, options.dryRun);
    if (options.command === 'add-device') return await addDevice(p, options);
    if (options.command === 'edit-device') return await editDevice(p, options);
    if (options.command === 'remove-device') return await removeDevice(p, options);
    if (options.command === 'delete-release') return await deleteReleaseFlow(p, options);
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
        const result = await resumeRelease({root, slug, log: console.log}, { hashProgress });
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
