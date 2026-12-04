import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { parseArgs, guessLabel, assembleRelease, reviewLoop } from '../scripts/release.mjs';
import { fileWarnings } from '../scripts/lib/file-hints.mjs';
import { saveDraft, listDrafts, deleteDraft, readPrefs, updatePrefs, newDraftKey } from '../scripts/lib/drafts.mjs';
import { withTicker } from '../scripts/lib/release-publish.mjs';

async function tempRoot(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'rom-release-tools-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}
async function cliFixture(t, devices = [{ id: 'm30s', name: 'Galaxy M30s', manufacturer: 'Samsung', codename: 'm30s' }]) {
  const directory = await tempRoot(t);
  await cp(new URL('../scripts', import.meta.url), path.join(directory, 'scripts'), { recursive: true });
  // Copy the site's content but none of its real releases, so tests do not change as releases are published.
  await cp(new URL('../content', import.meta.url), path.join(directory, 'content'), { recursive: true,
    filter: source => !/[\\/]content[\\/]releases[\\/][^\\/]+\.json$/.test(source) });
  await writeFile(path.join(directory, 'content/devices.json'), JSON.stringify(devices));
  await writeFile(path.join(directory, '.release-config.local.json'), JSON.stringify({ repository: 'a/b', remote: 'origin', branch: 'main' }));
  return directory;
}
const cli = (directory, args, input, env = {}) => spawnSync(process.execPath, [path.join(directory, 'scripts/release.mjs'), ...args],
  { cwd: directory, input, encoding: 'utf8', timeout: 20000, env: { ...process.env, EDITOR: '', VISUAL: '', ...env } });
const device = { id: 'm30s', name: 'Galaxy M30s', manufacturer: 'Samsung', codename: 'm30s' };
const config = { repository: 'a/b', remote: 'origin', branch: 'main' };

test('new commands parse, and labels recognise recovery and vbmeta files', () => {
  for (const command of ['doctor', 'edit-device', 'remove-device', 'delete-release']) assert.equal(parseArgs([command]).command, command);
  assert.equal(parseArgs(['new', '--files-dir', 'x']).filesDirExplicit, true);
  assert.equal(parseArgs(['new']).filesDirExplicit, false);
  assert.equal(guessLabel('twrp-m30s.img'), 'Recovery');
  assert.equal(guessLabel('vbmeta.img'), 'vbmeta');
});

test('file warnings flag identical, reused-name and suspiciously small files without blocking', () => {
  const previous = [{ slug: 'old', title: 'Old build', downloads: [{ filename: 'rom.zip', sha256: 'a'.repeat(64) }] }];
  assert.match(fileWarnings({ filename: 'rom.zip', sizeBytes: 2 * 1024 ** 3, sha256: 'a'.repeat(64) }, 'ROM', previous)[0], /Identical to rom.zip in "Old build"/);
  assert.match(fileWarnings({ filename: 'rom.zip', sizeBytes: 2 * 1024 ** 3, sha256: 'b'.repeat(64) }, 'ROM', previous)[0], /already has a file named rom.zip/);
  assert.match(fileWarnings({ filename: 'new.zip', sizeBytes: 5 * 1024 ** 2, sha256: 'c'.repeat(64) }, 'ROM', previous)[0], /small for a ROM/);
  assert.deepEqual(fileWarnings({ filename: 'new.zip', sizeBytes: 2 * 1024 ** 3, sha256: 'c'.repeat(64) }, 'ROM', previous), []);
  assert.deepEqual(fileWarnings({ filename: 'rom.zip', sizeBytes: 2 * 1024 ** 3, sha256: 'a'.repeat(64) }, 'ROM', previous, 'old'), []);
});

test('drafts and preferences are stored under .release-state and can be listed, filtered and deleted', async t => {
  const root = await tempRoot(t);
  const key = newDraftKey('new', 'm30s');
  await saveDraft(root, key, { kind: 'new', deviceId: 'm30s', answers: { title: 'A' } });
  await saveDraft(root, 'edit-x-1', { kind: 'edit', slug: 'x', deviceId: 'm30s', answers: { title: 'B' } });
  assert.deepEqual((await listDrafts(root, 'new')).map(item => item.data.answers.title), ['A']);
  assert.deepEqual((await listDrafts(root, 'edit', 'x')).map(item => item.data.answers.title), ['B']);
  assert.deepEqual(await listDrafts(root, 'edit', 'other'), []);
  await deleteDraft(root, key);
  assert.deepEqual(await listDrafts(root, 'new'), []);
  assert.deepEqual(await readPrefs(root), {});
  await updatePrefs(root, { filesDir: '/builds' });
  assert.equal((await readPrefs(root)).filesDir, '/builds');
  await assert.rejects(saveDraft(root, '../escape', { kind: 'new', answers: {} }), /Invalid draft name/);
});

test('assembleRelease builds the page JSON, clears optional fields and sets provisional upload URLs', () => {
  const answers = { title: 'T', version: '', android: '16', date: '2026-12-01', status: 'beta', summary: '-', slug: 'm30s-t', changelog: ['c'], installation: [], notes: [], knownIssues: [] };
  const downloads = [{ label: 'ROM', filename: 'a b.zip', url: null, md5: 'x', sha256: 'y' }];
  const release = assembleRelease(answers, { existing: null, device, config, downloads, uploads: [{ filename: 'a b.zip' }] });
  assert.equal(release.android, '16');
  assert.ok(!('version' in release) && !('summary' in release));
  assert.equal(release.github.tag, 'm30s-t');
  assert.equal(release.downloads[0].url, 'https://github.com/a/b/releases/download/m30s-t/a%20b.zip');
  assert.equal(downloads[0].url, null, 'does not mutate the collected downloads');
});

function scripted(answers) {
  const queue = [...answers]; const seen = [];
  return { seen, choose: async (label, choices) => { seen.push(choices); return queue.shift(); } };
}

test('review loop: change a field, rebuild, then publish; unfixable problems hide Publish', async () => {
  let title = 'Wrong'; let rebuilt = 0;
  const p = scripted([1, 0, 0]);           // Change something -> field 0 -> Publish
  const result = await reviewLoop(p, {
    build: () => { rebuilt++; return { title }; }, render() {}, saveDraftNow: async () => {},
    fields: [{ label: 'Title', run: async () => { title = 'Right'; } }],
  });
  assert.equal(result.action, 'publish');
  assert.equal(result.release.title, 'Right');
  assert.equal(rebuilt, 2);

  // While the release is invalid there is no Publish option, and the user can still save a draft.
  let saved = 0;
  const q = scripted([1]);
  const saving = await reviewLoop(q, {
    build: () => { throw new Error('title missing'); }, render() {}, saveDraftNow: async () => { saved++; },
    fields: [{ label: 'Title', run: async () => {} }],
  });
  assert.deepEqual(q.seen[0], ['Change something', 'Save as a draft and exit', 'Cancel without saving']);
  assert.equal(saving.action, 'draft');
  assert.equal(saved, 1);
});

test('review loop can save a draft or cancel', async () => {
  let saved = 0;
  const base = { build: () => ({}), render() {}, fields: [], saveDraftNow: async () => { saved++; } };
  assert.equal((await reviewLoop(scripted([2]), base)).action, 'draft');
  assert.equal(saved, 1);
  assert.equal((await reviewLoop(scripted([3]), base)).action, 'cancel');
});

test(':cancel part-way through saves a draft, and the next run offers to continue it', async t => {
  const directory = await cliFixture(t);
  const env = { ROM_RELEASE_SKIP_PREFLIGHT: '1' };
  const first = cli(directory, ['new'], ['1', 'Half done ROM', '1.2', ':cancel'].join('\n') + '\n', env);
  assert.match(first.stdout, /Draft saved/);
  const drafts = await readdir(path.join(directory, '.release-state/drafts'));
  assert.equal(drafts.length, 1);
  const saved = JSON.parse(await readFile(path.join(directory, '.release-state/drafts', drafts[0]), 'utf8'));
  assert.equal(saved.answers.title, 'Half done ROM');
  // Continue the draft: it is offered, title default is kept, then cancel again.
  const second = cli(directory, ['new'], ['2', '', '', ':cancel'].join('\n') + '\n', env);
  assert.match(second.stdout, /Saved drafts found/);
  assert.match(second.stdout, /Continue: Half done ROM/);
  assert.match(second.stdout, /Release name \[Half done ROM\]/);
  assert.match(second.stdout, /Version \(optional; - clears\) \[1.2\]/);
});

test('review screen in a real run: change the title, then cancel without saving', async t => {
  const directory = await cliFixture(t);
  const env = { ROM_RELEASE_SKIP_PREFLIGHT: '1' };
  const input = ['1', 'First name', '', '16', '2026-12-01', '1', '', 'first-name',
    '.', '.', '.', '.',        // list answers
    'n', 'y', 'ROM', 'a.zip', 'https://example.com/a.zip', '', '', '', 'n', // no local files; one external link
    '2', '1', 'Second name',   // review: Change something -> Release name
    '4'].join('\n') + '\n';    // Cancel without saving
  const result = cli(directory, ['new'], input, env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /"title": "First name"/);
  assert.match(result.stdout, /"title": "Second name"/);
  assert.match(result.stdout, /Cancelled. Nothing was saved/);
  assert.deepEqual(await readdir(path.join(directory, 'content/releases')), ['.gitkeep']);
  assert.deepEqual(await readdir(path.join(directory, '.release-state/drafts')).catch(() => []), []);
});

test('new release can reuse the previous release for the same device', async t => {
  const directory = await cliFixture(t);
  await writeFile(path.join(directory, 'content/releases/old.json'), JSON.stringify({ slug: 'old', device: 'm30s', title: 'Old', date: '2026-11-01', status: 'beta',
    android: '15', changelog: ['x'], installation: ['Flash it'], notes: [], knownIssues: ['Camera'], downloads: [{ label: 'ROM', filename: 'a.zip', url: 'https://example.com/a.zip' }] }));
  // device 1, reuse yes, title, version, android (default 15), date, type (default Beta), summary, slug,
  // changelog '.', install keep, notes '.', known issues keep, no local files, one external link, no more links.
  const input = ['xyz/roms', 'origin', 'main', '1', 'y', 'New', '', '', '2026-12-01', '', '', 'new-build',
    '.', '1', '.', '1', 'n', 'y', 'ROM', 'b.zip', 'https://example.com/b.zip', '', '', '', 'n'].join('\n') + '\n';
  const result = cli(directory, ['new', '--dry-run'], input);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Dry run complete/);
  assert.match(result.stdout, /Reuse settings from your previous Galaxy M30s release "Old"/);
  assert.match(result.stdout, /Android version \(optional; - clears\) \[15\]/);
  const json = JSON.parse(result.stdout.slice(result.stdout.indexOf('{\n  "slug"'), result.stdout.indexOf('\n\nDry run complete')));
  assert.equal(json.android, '15');
  assert.equal(json.status, 'beta');
  assert.deepEqual(json.installation, ['Flash it']);
  assert.deepEqual(json.knownIssues, ['Camera']);
  assert.deepEqual(json.changelog, []);
  assert.equal(json.slug, 'new-build');
});

test('edit-device keeps the ID fixed; remove-device refuses while releases use the device', async t => {
  const directory = await cliFixture(t);
  const edit = cli(directory, ['edit-device', '--dry-run'], '1\nGalaxy M30s (2019)\n\nSM-M307F\n');
  assert.equal(edit.status, 0, edit.stderr);
  assert.match(edit.stdout, /ID "m30s" is part of page URLs/);
  assert.match(edit.stdout, /"id": "m30s"/);
  assert.match(edit.stdout, /"name": "Galaxy M30s \(2019\)"/);
  assert.match(edit.stdout, /"codename": "SM-M307F"/);
  await writeFile(path.join(directory, 'content/releases/r.json'), JSON.stringify({ slug: 'r', device: 'm30s', title: 'R', date: '2026-11-01', status: 'stable',
    changelog: [], notes: [], downloads: [{ label: 'ROM', filename: 'a.zip', url: 'https://example.com/a.zip' }] }));
  const refused = cli(directory, ['remove-device'], '1\n');
  assert.equal(refused.status, 0, refused.stderr);
  assert.match(refused.stdout, /still has 1 release: r/);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'content/devices.json'), 'utf8')).length, 1);
  await rm(path.join(directory, 'content/releases/r.json'));
  const dry = cli(directory, ['remove-device', '--dry-run'], '1\n');
  assert.match(dry.stdout, /would be removed/);
  assert.equal(JSON.parse(await readFile(path.join(directory, 'content/devices.json'), 'utf8')).length, 1);
});

test('delete-release dry-run changes nothing and says what it would do', async t => {
  const directory = await cliFixture(t);
  const file = path.join(directory, 'content/releases/r.json');
  await writeFile(file, JSON.stringify({ slug: 'r', device: 'm30s', title: 'R', date: '2026-11-01', status: 'stable', changelog: [], notes: [],
    downloads: [{ label: 'ROM', filename: 'a.zip', url: 'https://example.com/a.zip' }], github: { repository: 'a/b', tag: 'r' } }));
  const result = cli(directory, ['delete-release', '--dry-run'], '1\ny\n');
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Would remove content\/releases\/r.json and GitHub release r/);
  assert.ok((await readFile(file, 'utf8')).includes('"slug"'));
  await writeFile(path.join(directory, '.release-state-test'), '');
});

test('the upload ticker reports elapsed time for slow work and stays quiet for fast work', async () => {
  const lines = [];
  assert.equal(await withTicker('Uploading', line => lines.push(line), async () => 'ok', { every: 5 }), 'ok');
  assert.deepEqual(lines, []);
  await withTicker('Uploading', line => lines.push(line), () => new Promise(resolve => setTimeout(resolve, 40)), { every: 10 });
  assert.ok(lines.length >= 1 && /Uploading… \d+s elapsed/.test(lines[0]));
});

import { realpath } from 'node:fs/promises';
import { unpublishRelease, deleteGitHubRelease, listGitHubReleases } from '../scripts/lib/release-manage.mjs';

async function manageFixture(t, { pushFails = false, unfinished = false, ghDeleteFails = false } = {}) {
  const root = await realpath(await tempRoot(t));
  await mkdir(path.join(root, 'content/releases'), { recursive: true });
  const release = { slug: 'r', device: 'm30s', title: 'R', date: '2026-11-01', status: 'stable', github: { repository: 'a/b', tag: 'r' } };
  await writeFile(path.join(root, 'content/releases/r.json'), JSON.stringify(release));
  if (unfinished) { await mkdir(path.join(root, '.release-state')); await writeFile(path.join(root, '.release-state/r.json'), JSON.stringify({ phase: 'uploads' })); }
  const calls = [];
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const run = async (program, args) => {
    calls.push(`${program} ${args.join(' ')}`);
    if (program === 'git') {
      if (args[0] === 'rev-parse') return ok(args[1] === '--show-toplevel' ? root : 'c'.repeat(40));
      if (args[0] === 'branch') return ok('main');
      if (args[0] === 'remote') return ok('https://github.com/a/b.git');
      if (args[0] === 'push' && pushFails) return { code: 1, stdout: '', stderr: 'rejected' };
      return ok();
    }
    if (args[0] === 'repo') return ok(JSON.stringify({ nameWithOwner: 'a/b', isPrivate: false, viewerPermission: 'WRITE' }));
    if (args[0] === 'release' && args[1] === 'delete' && ghDeleteFails) return { code: 1, stdout: '', stderr: 'boom' };
    if (args[0] === 'release' && args[1] === 'list') return ok(JSON.stringify([{ tagName: 'orphan', name: 'Orphan', isDraft: false, isPrerelease: true }]));
    return ok();
  };
  return { root, release, calls, run };
}

test('unpublish removes the page and pushes first; the GitHub release is deleted only afterwards and only if asked', async t => {
  const f = await manageFixture(t);
  const logs = [];
  const result = await unpublishRelease({ root: f.root, config, release: f.release, filename: 'content/releases/r.json', deleteRemote: true, log: line => logs.push(line) }, { run: f.run });
  assert.equal(result.remoteDeleted, true);
  const order = f.calls.map(call => call.split(' ').slice(0, 2).join(' '));
  assert.ok(order.indexOf('git rm') < order.indexOf('git commit') && order.indexOf('git commit') < order.indexOf('git push') && order.indexOf('git push') < order.indexOf('gh release'));
  assert.ok(f.calls.some(call => call === 'gh release delete r --repo a/b --cleanup-tag --yes'));
  const keep = await manageFixture(t);
  await unpublishRelease({ root: keep.root, config, release: keep.release, filename: 'content/releases/r.json' }, { run: keep.run });
  assert.ok(!keep.calls.some(call => call.startsWith('gh release delete')));
});

test('unpublish never touches GitHub when the push fails, and survives a failed remote delete', async t => {
  const failed = await manageFixture(t, { pushFails: true });
  await assert.rejects(unpublishRelease({ root: failed.root, config, release: failed.release, filename: 'content/releases/r.json', deleteRemote: true }, { run: failed.run }), /push failed[\s\S]*GitHub release was not touched/);
  assert.ok(!failed.calls.some(call => call.startsWith('gh release delete')));
  const partial = await manageFixture(t, { ghDeleteFails: true });
  const logs = [];
  const result = await unpublishRelease({ root: partial.root, config, release: partial.release, filename: 'content/releases/r.json', deleteRemote: true, log: line => logs.push(line) }, { run: partial.run });
  assert.equal(result.remoteDeleted, false);
  assert.match(logs.join('\n'), /Retry with: gh release delete r/);
});

test('unpublish refuses unfinished publications, bad filenames and unsafe tags', async t => {
  const busy = await manageFixture(t, { unfinished: true });
  await assert.rejects(unpublishRelease({ root: busy.root, config, release: busy.release, filename: 'content/releases/r.json' }, { run: busy.run }), /unfinished publication/);
  const f = await manageFixture(t);
  await assert.rejects(unpublishRelease({ root: f.root, config, release: f.release, filename: '../outside.json' }, { run: f.run }), /directly under content\/releases/);
  await assert.rejects(deleteGitHubRelease({ root: f.root, config, tag: '--repo' }, { run: f.run }), /Invalid GitHub release tag/);
  assert.equal((await listGitHubReleases({ root: f.root, config }, { run: f.run }))[0].tagName, 'orphan');
});

import { unfinishedTags } from '../scripts/lib/release-manage.mjs';
test('GitHub releases used by an unfinished publication are never offered for deletion', async t => {
  const root = await tempRoot(t);
  await mkdir(path.join(root, '.release-state'));
  await writeFile(path.join(root, '.release-state/half.json'), JSON.stringify({ phase: 'uploads', tag: 'half-done', release: { slug: 'half' } }));
  await writeFile(path.join(root, '.release-state/done.json'), JSON.stringify({ phase: 'complete', tag: 'finished' }));
  assert.deepEqual([...await unfinishedTags(root)], ['half-done']);
  assert.deepEqual([...await unfinishedTags(path.join(root, 'nowhere'))], []);
});

test('changing the slug on the review screen changes the file name', async t => {
  const directory = await cliFixture(t);
  const env = { ROM_RELEASE_SKIP_PREFLIGHT: '1' };
  const input = ['1', 'Name', '', '16', '2026-12-01', '1', '', 'first-slug', '.', '.', '.', '.',
    'n', 'y', 'ROM', 'a.zip', 'https://example.com/a.zip', '', '', '', 'n',
    '2', '7', 'second-slug',   // Change something -> Page slug and GitHub tag
    '4'].join('\n') + '\n';
  const result = cli(directory, ['new'], input, env);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /JSON: content\/releases\/first-slug.json/);
  assert.match(result.stdout, /JSON: content\/releases\/second-slug.json/);
});
