import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { parseArgs, guessLabel, githubRepoFromRemote, resolveFolder, releasePageLink } from '../scripts/release.mjs';

test('CLI parses explicit actions and does not treat unknown flags as values', () => {
  assert.equal(parseArgs(['new', '--dry-run', '--files-dir', 'folder with spaces']).filesDir, 'folder with spaces');
  assert.equal(parseArgs(['resume', 'm30s-build']).slug, 'm30s-build');
  assert.throws(() => parseArgs(['--files-dir', '--dry-run']), /requires a folder/);
  assert.throws(() => parseArgs(['resume', 'build', '--dry-run']), /dry-run/);
  assert.throws(() => parseArgs(['--yes']), /Unknown argument/);
});

test('labels and GitHub remote detection keep device files and repositories distinct', () => {
  assert.equal(guessLabel('vendor_boot.img'), 'Vendor boot');
  assert.equal(guessLabel('recovery.img'), 'Recovery');
  assert.equal(guessLabel('rom.zip'), 'ROM');
  assert.equal(githubRepoFromRemote('git@github.com:xyz-sundram/roms.git'), 'xyz-sundram/roms');
  assert.equal(githubRepoFromRemote('https://github.com/xyz-sundram/roms.git'), 'xyz-sundram/roms');
  assert.equal(githubRepoFromRemote('https://github.com.evil.test/xyz-sundram/roms'), '');
});

test('folder prompts support Git Bash drive paths and quoted Windows paths', () => {
  const options = {platform:'win32',cwd:'C:\\repo',home:'C:\\Users\\Sundram'};
  assert.equal(resolveFolder('/d/ROM builds',options),'D:\\ROM builds');
  assert.equal(resolveFolder('"C:\\ROM builds"',options),'C:\\ROM builds');
  assert.equal(resolveFolder('~/builds',options),'C:\\Users\\Sundram\\builds');
  assert.equal(resolveFolder('"../builds"',{platform:'linux',cwd:'/repo/site',home:'/home/test'}),'/repo/builds');
});

test('wizard prints the deployed project page URL and retains local-only fallback', () => {
  assert.equal(releasePageLink({url:'https://sundrams-playground.github.io/releases/'},'m30s-test'), 'https://sundrams-playground.github.io/releases/releases/m30s-test/');
  assert.equal(releasePageLink({url:'https://example.com'},'m30s-test'), 'https://example.com/releases/m30s-test/');
  assert.equal(releasePageLink({},'m30s-test'), '/releases/m30s-test/');
});

async function fixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'rom-release-cli-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  await cp(new URL('../scripts', import.meta.url), path.join(directory, 'scripts'), {recursive: true});
  // Copy the site's content but none of its real releases, so tests do not change as releases are published.
  await cp(new URL('../content', import.meta.url), path.join(directory, 'content'), {recursive: true,
    filter: source => !/[\\/]content[\\/]releases[\\/][^\\/]+\.json$/.test(source)});
  // Tests use their own device so they do not depend on the site's real content.
  await writeFile(path.join(directory, 'content/devices.json'), JSON.stringify([{id:'m30s',name:'Galaxy M30s',manufacturer:'Samsung',codename:'m30s'}]));
  const assets = path.join(directory, 'build files');
  await mkdir(assets);
  await writeFile(path.join(assets, 'boot image.img'), 'boot image test content');
  await writeFile(path.join(assets, 'rom;literal.zip'), 'ROM test content');
  return {directory, assets};
}

test('dry-run menu cannot invoke live resume or a setup-writing check', async t => {
  const {directory} = await fixture(t);
  for (const action of ['6', '7']) {
    const result = spawnSync(process.execPath, [path.join(directory, 'scripts/release.mjs'), '--dry-run'],
      {cwd: directory, input: `${action}\n`, encoding:'utf8', timeout:15000});
    assert.equal(result.status, 1);
    assert.match(result.stderr, /dry-run is for/);
    assert.ok(!(await readdir(directory)).includes('.release-config.local.json'));
    assert.ok(!(await readdir(directory)).includes('.release-state'));
  }
});

test('new-release dry-run accepts multiple local files, computes hashes, and writes nothing', async t => {
  const {directory, assets} = await fixture(t);
  const before = await readdir(path.join(directory, 'content/releases'));
  const input = [
    'xyz-sundram/roms', 'origin', 'main', // config (not saved in dry-run)
    '1', 'Test ROM', '1.0', '16', '2026-11-30', '1', 'Test summary', 'm30s-test-v1',
    'Fixed test item', '.', '.', '.', '.', // changelog, install, notes, issues
    'y', '', '1,2', '', '', 'n', // files, folder, selection, labels, external link
  ].join('\n') + '\n';
  const result = spawnSync(process.execPath, [path.join(directory, 'scripts/release.mjs'), 'new', '--dry-run', '--files-dir', assets],
    {cwd: directory, input, encoding:'utf8', timeout:15000});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Dry run complete/);
  assert.match(result.stdout, /"label": "Boot image"/);
  assert.match(result.stdout, /"label": "ROM"/);
  assert.match(result.stdout, /"md5": "[a-f0-9]{32}"/);
  assert.match(result.stdout, /"sha256": "[a-f0-9]{64}"/);
  assert.match(result.stdout, /rom%3Bliteral.zip/);
  assert.deepEqual(await readdir(path.join(directory, 'content/releases')), before);
  assert.ok(!(await readdir(directory)).includes('.release-config.local.json'));
  assert.ok(!(await readdir(directory)).includes('.release-state'));
});

test('edit dry-run preserves the published slug and existing download while updating metadata', async t => {
  const {directory} = await fixture(t);
  const old = {slug:'existing-rom',device:'m30s',title:'Old ROM',version:'1',android:'16',date:'2026-11-30',status:'stable',
    changelog:['Old change'],notes:['Old note'],downloads:[{label:'ROM',filename:'rom.zip',url:'https://example.com/rom.zip'}],
    github:{repository:'xyz-sundram/roms',tag:'existing-rom'}};
  const filename = path.join(directory, 'content/releases/existing.json');
  await writeFile(filename, JSON.stringify(old));
  await writeFile(path.join(directory, '.release-config.local.json'), JSON.stringify({repository:'xyz-sundram/roms',remote:'origin',branch:'main'}));
  const input = ['1', 'Updated ROM', '', '', '', '2', '', '1', '.', '1', '.', '', '', 'n', 'n'].join('\n') + '\n';
  const result = spawnSync(process.execPath, [path.join(directory,'scripts/release.mjs'),'edit','--dry-run'],
    {cwd:directory,input,encoding:'utf8',timeout:15000});
  assert.equal(result.status, 0, result.stderr || result.stdout);
  assert.match(result.stdout, /Dry run complete/);
  assert.match(result.stdout, /"title": "Updated ROM"/);
  assert.match(result.stdout, /"status": "beta"/);
  assert.match(result.stdout, /"slug": "existing-rom"/);
  assert.match(result.stdout, /https:\/\/example.com\/rom.zip/);
  assert.deepEqual(JSON.parse(await readFile(filename,'utf8')), old);
});

test('new release with no devices offers to add one instead of crashing', async t => {
  const {directory} = await fixture(t);
  await writeFile(path.join(directory, 'content/devices.json'), '[]\n');
  const run = input => spawnSync(process.execPath, [path.join(directory,'scripts/release.mjs'),'new','--dry-run'],
    {cwd:directory,input,encoding:'utf8',timeout:15000});
  const declined = run('n\n');
  assert.equal(declined.status, 0, declined.stderr || declined.stdout);
  assert.match(declined.stdout, /No devices yet/);
  assert.match(declined.stdout, /add-device first/);
  const added = run('y\nGalaxy Test\n\nSamsung\ntest\n');
  assert.equal(added.status, 0, added.stderr || added.stdout);
  assert.match(added.stdout, /"id": "galaxy-test"/);
  assert.equal((await readFile(path.join(directory, 'content/devices.json'), 'utf8')).trim(), '[]');
});
