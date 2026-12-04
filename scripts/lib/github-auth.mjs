import { spawn } from 'node:child_process';
import { runCommand } from './release-publish.mjs';

/** Is gh installed, and is it already logged in to github.com? Never starts a login. */
export async function githubLoginStatus(run = runCommand, cwd) {
  let status;
  try { status = await run('gh', ['auth', 'status', '--hostname', 'github.com'], { cwd }); }
  catch (error) { return { installed: false, loggedIn: false, error: error.message }; }
  if (status.code !== 0) return { installed: true, loggedIn: false };
  let user = '';
  try { const who = await run('gh', ['api', 'user', '--jq', '.login'], { cwd }); if (who.code === 0) user = who.stdout.trim(); } catch { /* Name is only a courtesy. */ }
  return { installed: true, loggedIn: true, user };
}

/** True when Git already has some credential helper, so pushes over HTTPS can authenticate. */
export async function hasCredentialHelper(run = runCommand, cwd) {
  for (const key of ['credential.https://github.com.helper', 'credential.helper']) {
    try {
      const result = await run('git', ['config', '--get-all', key], { cwd });
      if (result.code === 0 && result.stdout.trim()) return true;
    } catch { /* Treat as not configured. */ }
  }
  return false;
}

/** Hands the terminal to `gh auth login`. The caller must pause its own input first. */
export function interactiveLogin() {
  return new Promise((resolve, reject) => {
    const child = spawn('gh', ['auth', 'login', '--hostname', 'github.com'], { stdio: 'inherit' });
    child.on('error', error => reject(new Error(`Could not start gh: ${error.message}`)));
    child.on('close', code => code === 0 ? resolve() : reject(new Error('gh auth login did not finish.')));
  });
}

/**
 * Reuse an existing GitHub login. The login flow starts only when gh is not
 * already authenticated and the user agrees; `gh auth setup-git` only when a
 * push over HTTPS would have no credentials.
 */
export async function ensureGitHubAuth({ root, confirm, log = console.log, run = runCommand, login = interactiveLogin, remoteUrl = '' }) {
  let status = await githubLoginStatus(run, root);
  if (!status.installed) throw new Error('GitHub CLI (gh) is not installed. Install it from https://cli.github.com/ and run bash release.sh check.');
  if (status.loggedIn) log(`GitHub: already logged in${status.user ? ` as ${status.user}` : ''}.`);
  else {
    log('GitHub: not logged in.');
    if (!await confirm('Log in with the GitHub CLI now')) throw new Error('GitHub login is required. Run gh auth login, then try again.');
    await login();
    status = await githubLoginStatus(run, root);
    if (!status.loggedIn) throw new Error('GitHub login did not complete. Run gh auth login and try again.');
    log(`GitHub: logged in${status.user ? ` as ${status.user}` : ''}.`);
  }
  if (/^https:\/\//i.test(remoteUrl) && !await hasCredentialHelper(run, root)) {
    log('Git has no credential helper, so pushing over HTTPS would ask for a password.');
    if (await confirm('Run gh auth setup-git to reuse your GitHub login for pushes')) {
      const result = await run('gh', ['auth', 'setup-git', '--hostname', 'github.com'], { cwd: root });
      if (result.code !== 0) throw new Error(`gh auth setup-git failed: ${(result.stderr || result.stdout).trim().slice(0, 300)}`);
    }
  }
  return status;
}
