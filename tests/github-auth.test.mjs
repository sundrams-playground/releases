import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureGitHubAuth, githubLoginStatus, hasCredentialHelper } from '../scripts/lib/github-auth.mjs';
import { runDoctor, formatDoctor, nodeIsSupported } from '../scripts/lib/doctor.mjs';

const ok = stdout => ({ code: 0, stdout, stderr: '' });
const fail = () => ({ code: 1, stdout: '', stderr: 'not logged in' });
function fake(table) {
  const calls = [];
  const run = async (program, args) => {
    const key = `${program} ${args.join(' ')}`; calls.push(key);
    for (const [pattern, result] of table) if (key.includes(pattern)) return typeof result === 'function' ? result() : result;
    return ok('');
  };
  return { run, calls };
}

test('already logged in: reports the user and never starts a login', async () => {
  const { run, calls } = fake([['auth status', ok('')], ['api user', ok('sundram\n')]]);
  const logs = []; let loginCalls = 0;
  const status = await ensureGitHubAuth({ root: '.', run, log: line => logs.push(line), confirm: async () => { throw new Error('must not ask'); }, login: async () => { loginCalls++; } });
  assert.equal(status.user, 'sundram');
  assert.equal(loginCalls, 0);
  assert.match(logs[0], /already logged in as sundram/);
  assert.ok(!calls.some(call => call.includes('auth login')));
});

test('not logged in: asks first, logs in once, and re-checks', async () => {
  let loggedIn = false;
  const { run } = fake([['auth status', () => loggedIn ? ok('') : fail()], ['api user', ok('me')]]);
  let asked = 0, logins = 0;
  await ensureGitHubAuth({ root: '.', run, log() {}, confirm: async () => { asked++; return true; }, login: async () => { logins++; loggedIn = true; } });
  assert.deepEqual([asked, logins], [1, 1]);
});

test('declining login stops with a clear message; failed login is not trusted', async () => {
  const { run } = fake([['auth status', fail()]]);
  await assert.rejects(ensureGitHubAuth({ root: '.', run, log() {}, confirm: async () => false }), /login is required/);
  await assert.rejects(ensureGitHubAuth({ root: '.', run, log() {}, confirm: async () => true, login: async () => {} }), /did not complete/);
});

test('missing gh is reported as not installed', async () => {
  const run = async () => { throw new Error('gh is not installed or is not on PATH.'); };
  assert.equal((await githubLoginStatus(run)).installed, false);
  await assert.rejects(ensureGitHubAuth({ root: '.', run, log() {}, confirm: async () => true }), /not installed/);
});

test('setup-git only runs for HTTPS remotes without a credential helper', async () => {
  const table = [['auth status', ok('')], ['api user', ok('me')], ['config --get-all', { code: 1, stdout: '', stderr: '' }]];
  let { run, calls } = fake(table);
  await ensureGitHubAuth({ root: '.', run, log() {}, confirm: async () => true, remoteUrl: 'https://github.com/a/b.git' });
  assert.ok(calls.some(call => call.includes('auth setup-git')));
  ({ run, calls } = fake(table));
  await ensureGitHubAuth({ root: '.', run, log() {}, confirm: async () => true, remoteUrl: 'git@github.com:a/b.git' });
  assert.ok(!calls.some(call => call.includes('setup-git')));
  ({ run, calls } = fake([['auth status', ok('')], ['config --get-all', ok('!gh auth git-credential\n')]]));
  assert.equal(await hasCredentialHelper(run), true);
  await ensureGitHubAuth({ root: '.', run, log() {}, confirm: async () => true, remoteUrl: 'https://github.com/a/b.git' });
  assert.ok(!calls.some(call => call.includes('setup-git')));
});

test('doctor warns on old Node, reports an existing login, and flags a wrong branch', async () => {
  assert.equal(nodeIsSupported('20.20.2'), false);
  assert.equal(nodeIsSupported('22.13.0'), true);
  assert.equal(nodeIsSupported('24.0.0'), true);
  const { run } = fake([
    ['--version', ok('git version 2.50')], ['branch --show-current', ok('dev\n')],
    ['remote get-url', ok('git@github.com:sundram/roms.git\n')], ['status --porcelain', ok('')],
    ['auth status', ok('')], ['api user', ok('sundram')], ['check-ignore', ok('')],
    ['repo view', ok(JSON.stringify({ nameWithOwner: 'sundram/roms', isPrivate: false, viewerPermission: 'ADMIN' }))],
    ['rev-parse', ok('abc\n')],
  ]);
  const results = await runDoctor({ root: '/nonexistent-root', nodeVersion: '20.20.2', run, config: { repository: 'sundram/roms', remote: 'origin', branch: 'main' } });
  const by = name => results.find(item => item.name === name);
  assert.equal(by('Node.js').status, 'warn');
  assert.match(by('GitHub login').detail, /Already logged in as sundram/);
  assert.equal(by('Branch').status, 'fail');
  assert.equal(by('Repository access').status, 'ok');
  assert.match(formatDoctor(results), /1 problem to fix/);
});

test('doctor without setup warns instead of prompting or failing', async () => {
  const { run } = fake([['auth status', fail()]]);
  const results = await runDoctor({ root: '/nonexistent-root', nodeVersion: '22.13.0', run, config: null });
  assert.equal(results.find(item => item.name === 'Release setup').status, 'warn');
  assert.equal(results.find(item => item.name === 'GitHub login').status, 'fail');
});
