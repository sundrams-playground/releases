import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { loadContent, validateDevices } from '../scripts/lib/content.mjs';

const sample = () => ({
  slug: 'm30s-test', device: 'm30s', title: 'Test release', date: '2026-11-30', status: 'stable',
  changelog: ['A change'], notes: [],
  downloads: [{ label: 'ROM', filename: 'rom.zip', url: 'https://downloads.example.org/rom.zip', md5: 'a'.repeat(32) }],
});

function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'sundram-content-test-'));
  const content = path.join(root, 'content');
  mkdirSync(path.join(content, 'releases'), { recursive: true });
  const write = (filename, value) => writeFileSync(path.join(content, filename), JSON.stringify(value));
  write('devices.json', [{ id: 'm30s', name: 'Galaxy M30s', manufacturer: 'Samsung', codename: 'm30s' }]);
  write('site.json', { author: 'Sundram', telegram: 'https://t.me/sundramsprojeckts', github: 'https://github.com/xyz-sundram' });
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('sundram-content-test-'));
    rmSync(root, { recursive: true, force: true });
  });
  return { root, write };
}

test('discovers a newly added JSON and sorts real releases before samples', t => {
  const { root, write } = fixture(t);
  write('releases/first.json', sample());
  assert.equal(loadContent(root).releases.length, 1);
  write('releases/second.json', { ...sample(), slug: 'second-release', date: '2026-12-01' });
  write('releases/example.json', { ...sample(), slug: 'example', example: true, status: 'example', date: null });
  assert.deepEqual(loadContent(root).releases.map(release => release.slug), ['second-release', 'm30s-test', 'example']);
});

test('rejects duplicate slugs with filenames', t => {
  const { root, write } = fixture(t);
  write('releases/one.json', sample());
  write('releases/two.json', sample());
  assert.throws(() => loadContent(root), /content\/releases\/two.json: slug.*duplicates.*one.json/);
});

test('rejects malformed checksums and unsafe URLs', t => {
  const { root, write } = fixture(t);
  const release = sample();
  release.downloads[0].md5 = 'not-a-checksum';
  write('releases/release.json', release);
  assert.throws(() => loadContent(root), /downloads\[0\].md5.*32 hexadecimal/);
  release.downloads[0].md5 = null;
  release.downloads[0].sha256 = 'a'.repeat(63);
  write('releases/release.json', release);
  assert.throws(() => loadContent(root), /downloads\[0\].sha256.*64 hexadecimal/);
  delete release.downloads[0].sha256;
  release.downloads[0].url = 'javascript:alert(1)';
  write('releases/release.json', release);
  assert.throws(() => loadContent(root), /downloads\[0\].url.*http/);
});

test('rejects unknown devices and impossible dates', t => {
  const { root, write } = fixture(t);
  write('releases/release.json', { ...sample(), device: 'unknown' });
  assert.throws(() => loadContent(root), /device.*not listed/);
  write('releases/release.json', { ...sample(), date: '2026-02-30' });
  assert.throws(() => loadContent(root), /date.*valid calendar date/);
});

test('omits incomplete drafts without generating release pages', t => {
  const { root, write } = fixture(t);
  write('releases/draft.json', { draft: true });
  assert.deepEqual(loadContent(root).releases, []);
});

test('requires real links for published releases but permits null links in examples', t => {
  const { root, write } = fixture(t);
  const release = sample();
  release.downloads[0].url = null;
  write('releases/release.json', release);
  assert.throws(() => loadContent(root), /downloads\[0\].url/);
  write('releases/release.json', { ...release, example: true, status: 'example', date: null });
  assert.equal(loadContent(root).releases[0].downloads[0].url, null);
});

test('an empty device list is valid so a new site can start with no devices', () => {
  assert.deepEqual(validateDevices([]), []);
});
