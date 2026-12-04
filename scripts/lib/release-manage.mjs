import { readdir, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createCaller, preflight } from './release-publish.mjs';

const filePattern = /^content\/releases\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/;
const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export async function unfinishedPublication(root, slug) {
  if (!slugPattern.test(slug)) throw new Error('Invalid release slug.');
  try {
    const state = JSON.parse(await readFile(path.join(root, '.release-state', `${slug}.json`), 'utf8'));
    return state.phase && state.phase !== 'complete';
  } catch { return false; }
}

/** Tags of publications that were started but not finished; their GitHub releases must not be deleted. */
export async function unfinishedTags(root) {
  const tags = new Set();
  let names = [];
  try { names = await readdir(path.join(root, '.release-state')); } catch { return tags; }
  for (const name of names.filter(item => item.endsWith('.json'))) {
    try {
      const state = JSON.parse(await readFile(path.join(root, '.release-state', name), 'utf8'));
      if (state.phase && state.phase !== 'complete') tags.add(state.tag ?? state.release?.github?.tag ?? state.release?.slug);
    } catch { /* Ignore unreadable state. */ }
  }
  tags.delete(undefined);
  return tags;
}

/** GitHub releases on the repository, newest first (what `gh release list` returns). */
export async function listGitHubReleases({ root, config }, dependencies = {}) {
  const call = createCaller(root, dependencies);
  const out = await call('gh', ['release', 'list', '--repo', config.repository, '--limit', '100', '--json', 'tagName,name,isDraft,isPrerelease']);
  return JSON.parse(out.stdout || '[]');
}

export async function deleteGitHubRelease({ root, config, tag }, dependencies = {}) {
  if (typeof tag !== 'string' || !tag || tag.startsWith('-')) throw new Error('Invalid GitHub release tag.');
  const call = createCaller(root, dependencies);
  await call('gh', ['release', 'delete', tag, '--repo', config.repository, '--cleanup-tag', '--yes']);
}

/**
 * Remove a release page: delete its JSON, commit just that file and push. The site
 * is updated first; the GitHub release/tag (and its files) are removed only afterwards
 * and only when asked, so a failed push can never leave the site linking to deleted files.
 */
export async function unpublishRelease({ root, config, release, filename, deleteRemote = false, log = () => {} }, dependencies = {}) {
  root = await realpath(root);
  if (!filePattern.test(filename)) throw new Error('Release JSON must be a file directly under content/releases/.');
  if (await unfinishedPublication(root, release.slug)) throw new Error(`${release.slug} has an unfinished publication. Run bash release.sh resume ${release.slug} first.`);
  const absolute = path.join(root, filename);
  if (JSON.parse(await readFile(absolute, 'utf8')).slug !== release.slug) throw new Error('That JSON file belongs to a different release.');
  await preflight({ root, config }, dependencies);
  const call = createCaller(root, dependencies);
  await call('git', ['rm', '-q', '--', filename]);
  await call('git', ['commit', '--only', '-m', `Remove release: ${release.slug}`, '--', filename]);
  const head = (await call('git', ['rev-parse', 'HEAD'])).stdout.trim();
  try { await call('git', ['push', config.remote, `${head}:refs/heads/${config.branch}`]); }
  catch (error) {
    throw new Error(`The release page was removed locally (commit ${head}) but the push failed: ${error.message}\nRun git push ${config.remote} ${head}:refs/heads/${config.branch}. The GitHub release was not touched.`);
  }
  log(`Removed ${filename} and pushed it.`);
  let remoteDeleted = false;
  if (deleteRemote && release.github?.tag) {
    try { await deleteGitHubRelease({ root, config, tag: release.github.tag }, dependencies); remoteDeleted = true; log(`Deleted GitHub release and tag ${release.github.tag}.`); }
    catch (error) { log(`The page is gone, but deleting the GitHub release failed: ${error.message}\nRetry with: gh release delete ${release.github.tag} --repo ${config.repository} --cleanup-tag --yes`); }
  }
  return { commit: head, remoteDeleted };
}
