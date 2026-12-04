import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

// Drafts and preferences live in .release-state/ (ignored by Git). Drafts sit in a
// subfolder so they can never collide with a publication journal named after a slug.
const keyPattern = /^[a-z0-9][a-z0-9-]*$/;
const draftDir = root => path.join(root, '.release-state', 'drafts');
const draftFile = (root, key) => {
  if (!keyPattern.test(key)) throw new Error('Invalid draft name.');
  return path.join(draftDir(root), `${key}.json`);
};

async function writeJson(filename, value) {
  await mkdir(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temporary, filename);
}

export const newDraftKey = (kind, name) => `${kind}-${String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'release'}-${Date.now().toString(36)}`;

export async function saveDraft(root, key, data) {
  await writeJson(draftFile(root, key), { version: 1, savedAt: new Date().toISOString(), ...data });
}

/** Drafts of one kind ('new' | 'edit'); for edits, only those for `slug`. Newest first. */
export async function listDrafts(root, kind, slug) {
  let names;
  try { names = await readdir(draftDir(root)); } catch { return []; }
  const drafts = [];
  for (const name of names.filter(item => item.endsWith('.json'))) {
    try {
      const data = JSON.parse(await readFile(path.join(draftDir(root), name), 'utf8'));
      if (data.kind === kind && (kind === 'new' || data.slug === slug) && data.answers) drafts.push({ key: name.replace(/\.json$/, ''), data });
    } catch { /* Skip unreadable drafts. */ }
  }
  return drafts.sort((a, b) => b.data.savedAt.localeCompare(a.data.savedAt));
}

export async function deleteDraft(root, key) {
  if (key) await rm(draftFile(root, key), { force: true });
}

const prefsFile = root => path.join(root, '.release-state', 'prefs.json');
export async function readPrefs(root) {
  try { return JSON.parse(await readFile(prefsFile(root), 'utf8')); } catch { return {}; }
}
export async function updatePrefs(root, changes) {
  await writeJson(prefsFile(root), { ...(await readPrefs(root)), ...changes });
}
