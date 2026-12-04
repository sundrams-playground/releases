import { createHash } from 'node:crypto';
import { lstat, open, readdir } from 'node:fs/promises';
import path from 'node:path';

export const MAX_GITHUB_ASSET_BYTES = 2 * 1024 ** 3;

/** Scan the chosen folder only. Dotfiles, directories and symbolic links stay out. */
export async function listFiles(directory) {
  const absolute = path.resolve(directory);
  const entries = await readdir(absolute, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') || !entry.isFile()) continue;
    const filename = path.join(absolute, entry.name);
    const stat = await lstat(filename);
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    files.push({ path: filename, filename: entry.name, sizeBytes: stat.size });
  }
  return files.sort((a, b) => a.filename.localeCompare(b.filename, 'en', { numeric: true }));
}

/** Convert a numbered multi-selection to unique zero-based indices, in chosen order. */
export function parseSelection(input, count) {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error('No files are available to select.');
  if (typeof input !== 'string' || !input.trim()) throw new Error('Choose file numbers, such as 1,3 or 1-3, or type all.');
  if (input.trim().toLowerCase() === 'all') return Array.from({ length: count }, (_, index) => index);
  const result = new Set();
  for (const token of input.trim().split(/[,\s]+/)) {
    if (!token) continue;
    const match = /^(\d+)(?:-(\d+))?$/.exec(token);
    if (!match) throw new Error(`Invalid selection "${token}". Use numbers, commas, spaces, or ranges such as 1-3.`);
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end > count || start > end) {
      throw new Error(`Selection "${token}" is outside 1-${count} or is a reversed range.`);
    }
    for (let value = start; value <= end; value++) result.add(value - 1);
  }
  if (!result.size) throw new Error('Select at least one file.');
  return [...result];
}

export function slugify(value) {
  if (typeof value !== 'string') throw new Error('A release name is required.');
  const slug = value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) throw new Error('Use at least one ASCII letter or number in the release name or slug.');
  return slug;
}

export function validateAssetSize(sizeBytes, filename = 'Asset') {
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 1) throw new Error(`${filename}: upload files must not be empty.`);
  if (sizeBytes >= MAX_GITHUB_ASSET_BYTES) {
    throw new Error(`${filename}: GitHub release files must be under 2 GiB. Use an external download link for this file.`);
  }
}

export function formatSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KiB', 'MiB', 'GiB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit++; }
  return `${Number(value.toFixed(2))} ${units[unit]}`;
}

function snapshot(stat) {
  return { sizeBytes: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, ino: String(stat.ino), dev: String(stat.dev) };
}

function sameSnapshot(left, right) {
  return ['sizeBytes', 'mtimeMs', 'ctimeMs', 'ino', 'dev'].every(key => left[key] === right[key]);
}

function validateFilename(filename) {
  if (/[#\u0000-\u001f\u007f]/.test(filename)) {
    throw new Error(`${JSON.stringify(filename)}: rename this file without # or control characters before uploading.`);
  }
}

function regularFile(stat, filename) {
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`${filename}: choose a regular file, not a directory or symbolic link.`);
}

/** Hash each byte once with bounded memory, then ensure the file stayed unchanged. */
export async function hashFile(filename, { onProgress } = {}) {
  const absolute = path.resolve(filename);
  const basename = path.basename(absolute);
  validateFilename(basename);
  const before = await lstat(absolute);
  regularFile(before, basename);
  validateAssetSize(before.size, basename);
  const expected = snapshot(before);
  const handle = await open(absolute, 'r');
  try {
    const opened = await handle.stat();
    regularFile(opened, basename);
    if (!sameSnapshot(expected, snapshot(opened))) throw new Error(`${basename}: the file changed before hashing. Select it again.`);
    const md5 = createHash('md5');
    const sha256 = createHash('sha256');
    let sizeBytes = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      sizeBytes += chunk.length;
      if (sizeBytes >= MAX_GITHUB_ASSET_BYTES) validateAssetSize(sizeBytes, basename);
      md5.update(chunk);
      sha256.update(chunk);
      onProgress?.(sizeBytes, before.size);
    }
    const after = await handle.stat();
    if (sizeBytes !== before.size || !sameSnapshot(expected, snapshot(after))) {
      throw new Error(`${basename}: the file changed while hashing. Select it again.`);
    }
    const file = {
      path: absolute, filename: basename, sizeBytes, size: formatSize(sizeBytes),
      md5: md5.digest('hex'), sha256: sha256.digest('hex'), snapshot: expected,
    };
    await verifyFileUnchanged(file);
    return file;
  } finally {
    await handle.close();
  }
}

/** Call immediately before upload; a checksum must describe the uploaded bytes. */
export async function verifyFileUnchanged(file) {
  if (!file?.path || !file.snapshot) throw new Error('Hash the file before checking it for upload.');
  let stat;
  try { stat = await lstat(file.path); }
  catch { throw new Error(`${file.filename}: the selected file is missing. Select and hash it again.`); }
  regularFile(stat, file.filename);
  if (!sameSnapshot(file.snapshot, snapshot(stat))) {
    throw new Error(`${file.filename}: the file changed after hashing. Select and hash it again before uploading.`);
  }
  return true;
}
