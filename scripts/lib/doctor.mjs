import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createCaller, repositoryFromRemote, runCommand } from './release-publish.mjs';
import { githubLoginStatus, hasCredentialHelper } from './github-auth.mjs';

export function nodeIsSupported(version) {
  const [major, minor] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 13);
}

/** Read-only health check. Returns [{ name, status: 'ok' | 'warn' | 'fail', detail }]. Never logs in or changes anything. */
export async function runDoctor({ root, config, nodeVersion = process.versions.node, run = runCommand }) {
  const results = [];
  const add = (name, status, detail = '') => results.push({ name, status, detail });
  const step = async (name, work) => { try { await work(); } catch (error) { add(name, 'fail', error.message.split('\n')[0]); } };
  const call = createCaller(root, { run });

  nodeIsSupported(nodeVersion)
    ? add('Node.js', 'ok', `v${nodeVersion}`)
    : add('Node.js', 'warn', `v${nodeVersion}; the release tool needs 22.13 or newer. Upgrade before publishing.`);

  await step('Git', async () => { add('Git', 'ok', (await call('git', ['--version'])).stdout.trim()); });
  const gh = await githubLoginStatus(run, root);
  if (!gh.installed) add('GitHub CLI', 'fail', 'gh is not installed (https://cli.github.com/).');
  else if (!gh.loggedIn) add('GitHub login', 'fail', 'Not logged in. Run gh auth login (the release tool will offer it).');
  else add('GitHub login', 'ok', `Already logged in${gh.user ? ` as ${gh.user}` : ''}; no new login needed.`);

  if (!config) {
    add('Release setup', 'warn', 'No repository configured yet. Run bash release.sh config.');
  } else {
    add('Release setup', 'ok', `${config.repository} via ${config.remote}/${config.branch}`);
    await step('Branch', async () => {
      const branch = (await call('git', ['branch', '--show-current'])).stdout.trim();
      branch === config.branch ? add('Branch', 'ok', branch) : add('Branch', 'fail', `On ${branch || 'detached HEAD'}; check out ${config.branch}.`);
    });
    let remoteUrl = '';
    await step('Git remote', async () => {
      remoteUrl = (await call('git', ['remote', 'get-url', config.remote])).stdout.trim();
      repositoryFromRemote(remoteUrl)?.toLowerCase() === config.repository.toLowerCase()
        ? add('Git remote', 'ok', remoteUrl) : add('Git remote', 'fail', `${config.remote} points at ${remoteUrl}, not github.com/${config.repository}.`);
    });
    await step('Working tree', async () => {
      const changes = (await call('git', ['status', '--porcelain=v1', '--untracked-files=no'])).stdout.trim();
      changes ? add('Working tree', 'warn', 'Uncommitted tracked changes; commit or stash them before publishing.') : add('Working tree', 'ok', 'Clean');
    });
    if (/^https:\/\//i.test(remoteUrl)) {
      (await hasCredentialHelper(run, root)) ? add('Push credentials', 'ok', 'Git has a credential helper.')
        : add('Push credentials', 'warn', 'No credential helper; run gh auth setup-git.');
    }
    if (gh.loggedIn) {
      await step('Repository access', async () => {
        const repo = JSON.parse((await call('gh', ['repo', 'view', config.repository, '--json', 'nameWithOwner,isPrivate,viewerPermission'])).stdout);
        ['ADMIN', 'MAINTAIN', 'WRITE'].includes(repo.viewerPermission)
          ? add('Repository access', 'ok', `${repo.viewerPermission} on ${repo.nameWithOwner} (${repo.isPrivate ? 'private' : 'public'})`)
          : add('Repository access', 'fail', `Your account has ${repo.viewerPermission || 'no'} access; write access is required.`);
      });
      await step('In sync with GitHub', async () => {
        await call('git', ['fetch', '--no-tags', config.remote, `refs/heads/${config.branch}`]);
        const remote = (await call('git', ['rev-parse', 'FETCH_HEAD'])).stdout.trim();
        const head = (await call('git', ['rev-parse', 'HEAD'])).stdout.trim();
        remote === head ? add('In sync with GitHub', 'ok', `${config.remote}/${config.branch} matches your checkout`)
          : add('In sync with GitHub', 'fail', `Local and ${config.remote}/${config.branch} differ; pull or push first.`);
      });
    }
  }
  await step('.release-state ignored', async () => {
    (await call('git', ['check-ignore', '--quiet', '--', '.release-state/x.json'], { allowFailure: true })).code === 0
      ? add('.release-state ignored', 'ok', 'Saved progress stays out of Git.') : add('.release-state ignored', 'fail', 'Add .release-state/ to .gitignore.');
  });
  try {
    const entries = await readdir(path.join(root, '.release-state'), { withFileTypes: true });
    const unfinished = [];
    for (const entry of entries.filter(item => item.isFile() && item.name.endsWith('.json'))) {
      try { const state = JSON.parse(await readFile(path.join(root, '.release-state', entry.name), 'utf8')); if (state.phase && state.phase !== 'complete') unfinished.push(entry.name.replace(/\.json$/, '')); } catch { /* Ignore unreadable state. */ }
    }
    if (unfinished.length) add('Unfinished releases', 'warn', `Run bash release.sh resume ${unfinished[0]}${unfinished.length > 1 ? ` (and ${unfinished.length - 1} more)` : ''}.`);
    const drafts = await readdir(path.join(root, '.release-state', 'drafts')).catch(() => []);
    if (drafts.length) add('Saved drafts', 'ok', `${drafts.length} draft${drafts.length === 1 ? '' : 's'}; bash release.sh new offers to continue.`);
  } catch { /* No saved state yet. */ }
  return results;
}

export function formatDoctor(results) {
  const mark = { ok: '✓', warn: '!', fail: '✗' };
  const lines = results.map(item => `  ${mark[item.status]} ${item.name}${item.detail ? `: ${item.detail}` : ''}`);
  const failed = results.filter(item => item.status === 'fail').length;
  const warned = results.filter(item => item.status === 'warn').length;
  lines.push('', failed ? `${failed} problem${failed === 1 ? '' : 's'} to fix before publishing.`
    : warned ? 'Ready, with warnings above.' : 'Everything looks ready.');
  return lines.join('\n');
}
