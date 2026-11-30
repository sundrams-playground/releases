import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  formatSize, hashFile, listFiles, MAX_GITHUB_ASSET_BYTES, parseSelection,
  slugify, validateAssetSize, verifyFileUnchanged,
} from '../scripts/lib/release-files.mjs';

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'rom-release-files-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('selects multiple files and ranges without duplicates', () => {
  assert.deepEqual(parseSelection('1,3 2-4 1', 5), [0, 2, 1, 3]);
  assert.deepEqual(parseSelection('all', 3), [0, 1, 2]);
  for (const value of ['', '0', '6', '4-2', '1;2', '1.5', '1-999999999999999999999']) {
    assert.throws(() => parseSelection(value, 5));
  }
  assert.throws(() => parseSelection('all', 0), /No files/);
});

test('lists only immediate visible regular files and preserves spaces', async t => {
  const directory = await fixture(t);
  await writeFile(path.join(directory, 'ROM 2.zip'), 'abc');
  await writeFile(path.join(directory, 'ROM 10.zip'), 'abcd');
  await writeFile(path.join(directory, '.hidden.zip'), 'hidden');
  await mkdir(path.join(directory, 'subfolder'));
  await writeFile(path.join(directory, 'subfolder', 'nested.img'), 'nested');
  try { await symlink(path.join(directory, 'ROM 2.zip'), path.join(directory, 'linked.img')); }
  catch (error) { if (!['EPERM', 'EACCES'].includes(error.code)) throw error; }
  assert.deepEqual((await listFiles(directory)).map(file => [file.filename, file.sizeBytes]), [['ROM 2.zip', 3], ['ROM 10.zip', 4]]);
});

test('hashes a real file to known MD5 and SHA256 values in one stream', async t => {
  const directory = await fixture(t);
  const filename = path.join(directory, 'my ROM.zip');
  await writeFile(filename, 'abc');
  const file = await hashFile(filename);
  assert.equal(file.md5, '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(file.sha256, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  assert.equal(file.sizeBytes, 3);
  assert.equal(file.filename, 'my ROM.zip');
  assert.equal(await verifyFileUnchanged(file), true);
  await writeFile(filename, 'different bytes');
  await assert.rejects(verifyFileUnchanged(file), /changed after hashing/);
});

test('rejects empty files, directories, ambiguous filenames and symlinks', async t => {
  const directory = await fixture(t);
  const empty = path.join(directory, 'empty.img');
  await writeFile(empty, '');
  await assert.rejects(hashFile(empty), /must not be empty/);
  await assert.rejects(hashFile(directory), /regular file/);
  const ambiguous = path.join(directory, 'rom#asset.zip');
  await writeFile(ambiguous, 'abc');
  await assert.rejects(hashFile(ambiguous), /without #/);
  const target = path.join(directory, 'real.img');
  await writeFile(target, 'abc');
  const linked = path.join(directory, 'linked.img');
  try { await symlink(target, linked); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return; throw error; }
  await assert.rejects(hashFile(linked), /symbolic link/);
});

test('enforces GitHub size boundary before reading and makes safe slug defaults', () => {
  assert.doesNotThrow(() => validateAssetSize(MAX_GITHUB_ASSET_BYTES - 1));
  assert.throws(() => validateAssetSize(MAX_GITHUB_ASSET_BYTES), /under 2 GiB/);
  assert.throws(() => validateAssetSize(0), /empty/);
  assert.equal(formatSize(1024 ** 3 + 512 * 1024 ** 2), '1.5 GiB');
  assert.equal(slugify('  M30s / My ROM v1.0! '), 'm30s-my-rom-v1-0');
  assert.equal(slugify('Café release'), 'cafe-release');
  assert.throws(() => slugify('---'), /letter or number/);
});
