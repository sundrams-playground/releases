import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { loadContent, validateRelease } from './content.mjs';
import { hashFile, verifyFileUnchanged } from './release-files.mjs';

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const json = value => `${JSON.stringify(value, null, 2)}\n`;

// Commands always receive argument arrays. User text is never shell code.
export async function runCommand(program, args, { cwd, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(program, args, {
      cwd, shell: false, windowsHide: true,
      env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '', stderr = '';
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.on('error', error => reject(new Error(error.code === 'ENOENT'
      ? `${program} is not installed or is not on PATH.` : `${program} could not be started: ${error.message}`)));
    child.on('close', code => resolve({ code, stdout, stderr }));
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

export function createCaller(root, dependencies) {
  const runner = dependencies.run ?? runCommand;
  return async (program, args, options = {}) => {
    const result = await runner(program, args, { cwd: root, ...options });
    if (result.code !== 0 && !options.allowFailure) {
      throw new Error(`${program} ${args.slice(0, 2).join(' ')} failed: ${(result.stderr || result.stdout || `exit ${result.code}`).trim().slice(0, 1200)}`);
    }
    return result;
  };
}

function validateConfig(config) {
  if (!config || !/^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9._-]+$/.test(config.repository ?? '')) {
    throw new Error('Configure a GitHub repository as owner/repository.');
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(config.remote ?? '')) throw new Error('Configure a Git remote name such as origin.');
  if (typeof config.branch !== 'string' || !config.branch || config.branch.startsWith('-')) throw new Error('Configure a Git branch such as main.');
}

/** `gh release upload` reports no byte progress, so show elapsed time instead of a fake bar. */
export async function withTicker(label, log, work, { every = 10_000 } = {}) {
  const started = Date.now();
  const timer = setInterval(() => log?.(`${label}… ${Math.round((Date.now() - started) / 1000)}s elapsed`), every);
  timer.unref?.();
  try { return await work(); } finally { clearInterval(timer); }
}

export function repositoryFromRemote(url) {
  const value = url.trim();
  let match = /^git@github\.com:([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(value);
  if (!match) match = /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/)([^/\s]+\/[^/\s]+?)(?:\.git)?\/?$/i.exec(value);
  return match?.[1] ?? null;
}

async function inspectRepository({ root, config, allowedFilename, expectedRemote, expectedHead }, dependencies = {}) {
  validateConfig(config);
  const call = createCaller(root, dependencies);
  const top = (await call('git', ['rev-parse', '--show-toplevel'])).stdout.trim();
  if (path.resolve(top).toLowerCase() !== path.resolve(root).toLowerCase()) throw new Error('Run this tool from its website repository checkout.');
  await call('git', ['check-ref-format', '--branch', config.branch]);
  const branch = (await call('git', ['branch', '--show-current'])).stdout.trim();
  if (branch !== config.branch) throw new Error(`Check out branch ${config.branch} before publishing (current: ${branch || 'detached HEAD'}).`);
  for (const kind of [[], ['--push']]) {
    const urls = (await call('git', ['remote', 'get-url', ...kind, '--all', config.remote])).stdout.trim().split(/\r?\n/);
    if (urls.some(url => repositoryFromRemote(url)?.toLowerCase() !== config.repository.toLowerCase())) {
      throw new Error(`Git remote ${config.remote} must fetch and push only github.com/${config.repository}. Configure the website's GitHub remote first.`);
    }
  }
  const status = (await call('git', ['status', '--porcelain=v1', '-z', '--untracked-files=no'])).stdout;
  const changes = status.split('\0').filter(Boolean);
  if (changes.some(record => !allowedFilename || record.slice(3) !== allowedFilename || /[RCU]/.test(record.slice(0, 2)))) {
    throw new Error('Commit or stash tracked/staged changes before publishing. The tool will not commit unrelated work.');
  }
  await call('gh', ['auth', 'status', '--hostname', 'github.com']);
  const repo = JSON.parse((await call('gh', ['repo', 'view', config.repository, '--json', 'nameWithOwner,isPrivate,viewerPermission'])).stdout);
  if (repo.nameWithOwner?.toLowerCase() !== config.repository.toLowerCase() || !['ADMIN', 'MAINTAIN', 'WRITE'].includes(repo.viewerPermission)) {
    throw new Error(`Your GitHub account needs write permission to ${config.repository}.`);
  }
  const ignored = await call('git', ['check-ignore', '--quiet', '--', '.release-state/preflight.json'], { allowFailure: true });
  if (ignored.code !== 0) throw new Error('Add .release-state/ to .gitignore before using the release tool.');
  await call('git', ['fetch', '--no-tags', config.remote, `refs/heads/${config.branch}`]);
  const remoteHead = (await call('git', ['rev-parse', 'FETCH_HEAD'])).stdout.trim();
  const head = (await call('git', ['rev-parse', 'HEAD'])).stdout.trim();
  if (expectedHead && head !== expectedHead) throw new Error('HEAD changed since this release started. Restore the saved release commit before resuming.');
  if (expectedRemote ? !expectedRemote.includes(remoteHead) : remoteHead !== head) {
    throw new Error(`Local and GitHub branch ${config.branch} differ. Synchronize them before publishing; no release files have been uploaded in this attempt.`);
  }
  return { head, private: !!repo.isPrivate, repository: repo.nameWithOwner, remoteHead };
}

export async function preflight({ root, config }, dependencies = {}) {
  return inspectRepository({ root: await realpath(root), config }, dependencies);
}

async function readOptional(filename) {
  try { return await readFile(filename, 'utf8'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

async function atomicWrite(filename, value, create = false) {
  await mkdir(path.dirname(filename), { recursive: true });
  if (create) return writeFile(filename, json(value), { flag: 'wx' });
  const temporary = `${filename}.${process.pid}.tmp`;
  await writeFile(temporary, json(value));
  await rename(temporary, filename);
}

function journalFile(root, slug) {
  if (!slugPattern.test(slug)) throw new Error('Invalid release slug.');
  return path.join(root, '.release-state', `${slug}.json`);
}

async function targetFile(root, filename) {
  if (!/^content\/releases\/[a-zA-Z0-9][a-zA-Z0-9._-]*\.json$/.test(filename)) throw new Error('Release JSON must be a file directly under content/releases/.');
  const parent = await realpath(path.join(root, 'content', 'releases'));
  if (parent !== path.join(root, 'content', 'releases')) throw new Error('content/releases must not be a symlink.');
  const absolute = path.join(root, filename);
  try { if ((await lstat(absolute)).isSymbolicLink()) throw new Error('Release JSON must not be a symlink.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return absolute;
}

export function releaseNotes(release) {
  const lines = [`# ${release.title}${release.version ? ` ${release.version}` : ''}`, '',
    `Device: ${release.device}`, `Android: ${release.android || 'Not specified'}`, `Date: ${release.date}`, `Status: ${release.status}`, ''];
  if (release.summary) lines.push(release.summary, '');
  for (const [title, field] of [['Changelog', 'changelog'], ['Installation', 'installation'], ['Notes', 'notes'], ['Known issues', 'knownIssues']]) {
    if (release[field]?.length) lines.push(`## ${title}`, ...release[field].map((entry, index) => field === 'installation' ? `${index + 1}. ${entry}` : `- ${entry}`), '');
  }
  lines.push('## Downloads', '');
  for (const file of release.downloads) {
    lines.push(`### ${file.label}`, `File: ${file.filename}`, ...(file.size ? [`Size: ${file.size}`] : []),
      ...(file.url ? [`Download: ${file.url}`] : []), ...(file.md5 ? [`MD5: \`${file.md5}\``] : []),
      ...(file.sha256 ? [`SHA-256: \`${file.sha256}\``] : []), '');
  }
  return lines.join('\n');
}

async function fetchRelease(call, state, missing = false) {
  const result = await call('gh', ['release', 'view', state.tag, '--repo', state.config.repository, '--json', 'assets,url,isDraft,tagName,isImmutable,body'], { allowFailure: missing });
  if (result.code !== 0) {
    if (/release not found|could not resolve to a release|HTTP 404|not found/i.test(`${result.stderr} ${result.stdout}`)) return null;
    throw new Error(`Unable to check GitHub release: ${(result.stderr || result.stdout).trim()}`);
  }
  return JSON.parse(result.stdout);
}

async function ensureUnusedTag(call, state) {
  const result = await call('git', ['ls-remote', '--exit-code', '--tags', state.config.remote, `refs/tags/${state.tag}`], { allowFailure: true });
  if (result.code === 0) throw new Error(`Git tag ${state.tag} already exists on GitHub without this release. Choose a new tag; the tool will not reuse or move an existing tag.`);
  if (result.code !== 2) throw new Error(`Unable to check the remote release tag: ${(result.stderr || result.stdout || `exit ${result.code}`).trim()}`);
}

function checkedAsset(asset, upload) {
  if (!asset || asset.state && asset.state !== 'uploaded' || asset.size !== upload.sizeBytes) return false;
  if (asset.digest && asset.digest.toLowerCase() !== `sha256:${upload.sha256.toLowerCase()}`) return false;
  if (typeof asset.url !== 'string' || !asset.url.startsWith('https://github.com/')) return false;
  return true;
}

function managedDownload(url, state) {
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  const prefix = `/${state.config.repository}/releases/download/`;
  if (parsed.origin !== 'https://github.com' || !parsed.pathname.toLowerCase().startsWith(prefix.toLowerCase())) return null;
  const remainder = parsed.pathname.slice(prefix.length);
  const separator = remainder.lastIndexOf('/');
  if (separator < 1) return null;
  try {
    const tag = decodeURIComponent(remainder.slice(0, separator));
    if (tag !== state.tag && !/^untagged-[a-f\d]+$/i.test(tag)) return null;
    return { parsed, prefix: parsed.pathname.slice(0, prefix.length), encodedFilename: remainder.slice(separator + 1),
      filename: decodeURIComponent(remainder.slice(separator + 1)) };
  } catch { return null; }
}

function plannedAssetUrl(asset, state, isDraft) {
  // Draft assets use temporary /download/untagged-... URLs. They stop working
  // when the release is published, so commit the final tag route instead.
  const managed = managedDownload(asset.url, state);
  if (!managed || managed.filename !== asset.name) throw new Error(`GitHub returned an unexpected download URL for ${asset.name}.`);
  return isDraft
    ? `https://github.com${managed.prefix}${encodeURIComponent(state.tag)}/${managed.encodedFilename}`
    : asset.url;
}

function reconcileManagedDownloads(state, github) {
  for (const file of state.release.downloads) {
    if (!managedDownload(file.url, state)) continue; // Keep independent external links untouched.
    const asset = github.assets.find(item => item.name === file.filename);
    if (!asset) throw new Error(`Managed GitHub asset ${file.filename} was not found in release ${state.tag}.`);
    const url = plannedAssetUrl(asset, state, github.isDraft);
    if (state.commit && file.url !== url) throw new Error('The saved commit contains outdated GitHub download URLs. Repair the release with a new edit instead of resuming this old workflow.');
    file.url = url;
  }
}

function verifyPublishedLinks(state, github) {
  for (const file of state.release.downloads) {
    if (!managedDownload(file.url, state)) continue;
    const asset = github.assets.find(item => item.name === file.filename);
    if (!asset || asset.url !== file.url) throw new Error(`Published GitHub download URL for ${file.filename} does not match the committed JSON. Verify the asset and repair the release before sharing it.`);
  }
}

function savedResult(state) {
  return { release: state.release, filename: state.filename, commit: state.commit, releaseUrl: state.releaseUrl };
}

function notesForState(state) {
  return `${releaseNotes(state.release)}\n<!-- rom-release-workflow:${state.workflowId} -->\n`;
}

async function continueRelease(root, state, dependencies) {
  const log = dependencies.log ?? (() => {});
  const call = createCaller(root, dependencies);
  const journal = journalFile(root, state.release.slug);
  const save = () => atomicWrite(journal, state);
  const absolute = await targetFile(root, state.filename);
  try {
    if (state.phase === 'complete') return savedResult(state);
    // A resume may have one generated JSON edit or the saved publication commit.
    const expected = state.commit ?? state.baseHead;
    await inspectRepository({ root, config: state.config, allowedFilename: state.filename,
      expectedHead: expected, expectedRemote: [state.baseHead, ...(state.commit ? [state.commit] : [])] }, dependencies);
    if (!state.commit) {
      const current = await readOptional(absolute);
      if (current !== state.original && current !== json(state.release)) throw new Error('Release JSON changed outside this workflow. Keep a backup, then restore the saved JSON before resuming.');
    }
    let github = await fetchRelease(call, state, true);
    if (!github) {
      if (state.mode === 'edit') throw new Error('The original GitHub release no longer exists; restore it before editing.');
      await ensureUnusedTag(call, state);
      log(`Creating draft GitHub release ${state.tag}…`);
      await call('gh', ['release', 'create', state.tag, '--repo', state.config.repository, '--draft', '--target', state.baseHead,
        '--title', state.release.title, '--notes-file', '-', ...(state.release.status === 'stable' ? [] : ['--prerelease'])], { input: notesForState(state) });
      state.createdDraft = true;
      state.phase = 'draft-created'; await save();
      github = await fetchRelease(call, state);
    } else if (state.mode === 'new' && !state.createdDraft && state.phase === 'prepared') {
      // Only resume a draft created by this saved workflow, never adopt an unrelated release.
      if (!state.createStarted || !github.isDraft || github.tagName !== state.tag || !github.body?.includes(`<!-- rom-release-workflow:${state.workflowId} -->`)) throw new Error(`GitHub release ${state.tag} already exists. Use edit or choose another tag.`);
      state.createdDraft = true; state.phase = 'draft-created'; await save();
    }
    if (state.phase === 'pushed' && !github.isDraft && github.body === notesForState(state)) {
      verifyPublishedLinks(state, github);
      state.releaseUrl = github.url; state.phase = 'complete'; delete state.lastError; await save();
      return savedResult(state);
    }
    if (github.isImmutable) throw new Error('GitHub marks this release immutable. Create a new release instead of editing it.');
    state.releaseUrl = github.url;
    for (const upload of state.uploads) {
      const saved = state.uploaded[upload.filename];
      const priorNames = state.uploadBaseline?.[upload.filename];
      let asset = github.assets.find(item => item.name === (saved?.serverName ?? upload.filename));
      if (!asset && priorNames) {
        // GitHub may normalize punctuation/spaces in an asset's filename.
        // On resume only a uniquely new asset with the exact SHA-256 is proof.
        const matching = github.assets.filter(item => !priorNames.includes(item.name) &&
          item.digest?.toLowerCase() === `sha256:${upload.sha256.toLowerCase()}` && checkedAsset(item, upload));
        if (matching.length === 1) asset = matching[0];
      }
      if (asset) {
        const proof = saved?.sha256 === upload.sha256 || asset.digest?.toLowerCase() === `sha256:${upload.sha256.toLowerCase()}`;
        if (!proof || !checkedAsset(asset, upload)) throw new Error(`GitHub already has an unverified or different asset named ${upload.filename}. Use a new filename; this tool never replaces assets.`);
      } else {
        const current = await hashFile(upload.path, { onProgress: dependencies.hashProgress?.(upload.filename) });
        if (current.md5 !== upload.md5 || current.sha256 !== upload.sha256 || current.sizeBytes !== upload.sizeBytes) throw new Error(`${upload.filename} changed after it was selected. Start a new release plan with the current file.`);
        state.uploadStarted = upload.filename;
        state.uploadBaseline ??= {};
        state.uploadBaseline[upload.filename] = github.assets.map(item => item.name);
        await save();
        log(`Uploading ${upload.filename} (${upload.size})…`);
        await verifyFileUnchanged(current);
        await withTicker(`Still uploading ${upload.filename} (${upload.size})`, log, () => call('gh', ['release', 'upload', state.tag, upload.path, '--repo', state.config.repository]));
        github = await fetchRelease(call, state);
        asset = github.assets.find(item => item.name === upload.filename);
        if (!asset) {
          const added = github.assets.filter(item => !state.uploadBaseline[upload.filename].includes(item.name) && checkedAsset(item, upload));
          // Immediately after a successful upload, the new returned asset is
          // trusted even on GH versions without a digest. Interrupted uploads
          // use the stricter SHA-256 reconciliation above.
          if (added.length === 1) asset = added[0];
        }
        if (!checkedAsset(asset, upload)) throw new Error(`GitHub did not verify the uploaded ${upload.filename} size/checksum. The workflow is saved for resume.`);
      }
      if (state.release.downloads.some((file, index) => index !== upload.downloadIndex && file.filename === asset.name)) {
        throw new Error(`GitHub renamed ${upload.filename} to ${asset.name}, which conflicts with another download entry. Rename the local asset before creating a release.`);
      }
      const downloadUrl = plannedAssetUrl(asset, state, github.isDraft);
      state.uploaded[upload.filename] = { sha256: upload.sha256, md5: upload.md5, url: downloadUrl, serverName: asset.name, sizeBytes: upload.sizeBytes };
      const file = state.release.downloads[upload.downloadIndex];
      file.filename = asset.name; file.url = downloadUrl; file.md5 = upload.md5; file.sha256 = upload.sha256; file.size = upload.size;
      state.phase = 'uploads'; await save();
    }
    reconcileManagedDownloads(state, github);
    const content = loadContent(root);
    validateRelease(state.release, content.devices, state.filename);
    if (!state.commit) {
      // Long uploads must not let work from another terminal enter this commit
      // or get overwritten by the generated JSON.
      await inspectRepository({ root, config: state.config, allowedFilename: state.filename,
        expectedHead: state.baseHead, expectedRemote: [state.baseHead] }, dependencies);
      const current = await readOptional(absolute);
      if (current !== state.original && current !== json(state.release)) throw new Error('Release JSON changed while files were uploading. Restore the saved JSON before resuming.');
      await atomicWrite(absolute, state.release);
      loadContent(root); // Includes duplicate slug checks before any commit.
      state.phase = 'json-written'; await save();
      const changed = await call('git', ['diff', '--quiet', 'HEAD', '--', state.filename], { allowFailure: true });
      const tracked = await call('git', ['ls-files', '--error-unmatch', '--', state.filename], { allowFailure: true });
      if (changed.code !== 0 || tracked.code !== 0) {
        log(`Committing ${state.filename}…`);
        await call('git', ['add', '--', state.filename]);
        // Save intent before the commit so a crash can be reconciled on resume.
        state.commitStarted = true; await save();
        await call('git', ['commit', '--only', '-m', `${state.mode === 'edit' ? 'Update' : 'Release'} ${state.release.slug}`, '--', state.filename]);
      }
      state.commit = (await call('git', ['rev-parse', 'HEAD'])).stdout.trim();
      state.phase = 'committed'; await save();
    }
    if (state.phase !== 'pushed') {
      await inspectRepository({ root, config: state.config, expectedHead: state.commit,
        expectedRemote: [state.baseHead, state.commit] }, dependencies);
      log(`Pushing ${state.config.branch}…`);
      await call('git', ['push', state.config.remote, `${state.commit}:refs/heads/${state.config.branch}`]);
      state.phase = 'pushed'; await save();
    }
    log('Updating GitHub release notes and publishing…');
    await call('gh', ['release', 'edit', state.tag, '--repo', state.config.repository, '--title', state.release.title,
      '--notes-file', '-', `--prerelease=${state.release.status !== 'stable'}`, '--draft=false',
      ...(state.createdDraft ? ['--target', state.commit] : [])], { input: notesForState(state) });
    github = await fetchRelease(call, state);
    if (github.isDraft) throw new Error('The release is still a GitHub draft. Retry resume to publish it.');
    verifyPublishedLinks(state, github);
    state.releaseUrl = github.url; state.phase = 'complete'; delete state.lastError; await save();
    log(`Published ${state.releaseUrl}`);
    return savedResult(state);
  } catch (error) {
    state.lastError = error.message; await save();
    throw new Error(`${error.message}\nProgress saved. Retry with: bash release.sh resume ${state.release.slug}`);
  }
}

export async function publishRelease({ root, config, release, filename, uploads = [], mode = 'new', log }, dependencies = {}) {
  root = await realpath(root);
  validateConfig(config);
  if (!['new', 'edit'].includes(mode)) throw new Error('Publication mode must be new or edit.');
  release = structuredClone(release);
  const tag = release.github?.tag ?? release.slug;
  if (release.github?.repository && release.github.repository.toLowerCase() !== config.repository.toLowerCase()) throw new Error('This release belongs to another GitHub repository.');
  if (typeof tag !== 'string' || !tag || tag.startsWith('-')) throw new Error('The GitHub release tag is invalid.');
  release.github = { repository: config.repository, tag };
  if (release.draft || release.example || release.status === 'example') throw new Error('Publish a real release with example/draft disabled.');
  const content = loadContent(root);
  validateRelease(release, content.devices, filename);
  const absolute = await targetFile(root, filename);
  const original = await readOptional(absolute);
  if (original && JSON.parse(original).slug !== release.slug) throw new Error('The selected JSON filename belongs to another release.');
  if (!original && content.releases.some(item => item.slug === release.slug)) throw new Error('The release slug is already used by another JSON file.');
  if (mode === 'edit') {
    if (!original) throw new Error('Cannot edit a release JSON that does not exist.');
    const previous = JSON.parse(original);
    if (previous.slug !== release.slug || previous.device !== release.device || previous.github?.tag !== tag || previous.github?.repository?.toLowerCase() !== config.repository.toLowerCase()) throw new Error('Published release device, slug, repository and tag cannot be changed when editing.');
  }
  const names = new Set();
  for (const file of release.downloads) {
    if (names.has(file.filename)) throw new Error(`Duplicate download filename: ${file.filename}`);
    names.add(file.filename);
  }
  const uploadNames = new Set();
  for (const upload of uploads) {
    if (!path.isAbsolute(upload.path) || path.basename(upload.path) !== upload.filename || /[#\x00-\x1f]/.test(upload.path)) throw new Error('Upload files must have absolute paths and simple filenames without # or control characters.');
    if (!names.has(upload.filename) || uploadNames.has(upload.filename)) throw new Error(`Upload ${upload.filename} must match one unique download entry.`);
    uploadNames.add(upload.filename);
    if (!Number.isSafeInteger(upload.sizeBytes) || upload.sizeBytes <= 0 || upload.sizeBytes >= 2 ** 31) throw new Error(`${upload.filename} must be non-empty and under GitHub's 2 GiB per-file limit.`);
    if (!/^[a-f\d]{32}$/i.test(upload.md5) || !/^[a-f\d]{64}$/i.test(upload.sha256)) throw new Error(`Compute MD5 and SHA-256 for ${upload.filename} before publishing.`);
  }
  const call = createCaller(root, dependencies);
  await call('git', ['check-ref-format', `refs/tags/${tag}`]);
  const ready = await preflight({ root, config }, dependencies);
  const journal = journalFile(root, release.slug);
  const prior = await readOptional(journal);
  if (prior && JSON.parse(prior).phase !== 'complete') throw new Error(`An unfinished release exists. Run: bash release.sh resume ${release.slug}`);
  const state = { version: 1, workflowId: randomUUID(), config, release, filename,
    uploads: uploads.map(upload => ({ ...structuredClone(upload), downloadIndex: release.downloads.findIndex(file => file.filename === upload.filename) })), mode, tag,
    baseHead: ready.head, original, phase: 'prepared', uploaded: {}, createdDraft: false, createStarted: false };
  const existing = await fetchRelease(call, state, true);
  if (mode === 'new' && existing) throw new Error(`GitHub release ${tag} already exists. Use edit or another tag.`);
  if (mode === 'new' && !existing) await ensureUnusedTag(call, state);
  if (mode === 'edit' && !existing) throw new Error('The original GitHub release was not found.');
  if (existing?.isImmutable) throw new Error('This GitHub release is immutable; create a new release.');
  for (const upload of uploads) {
    if (existing?.assets.some(item => item.name === upload.filename)) throw new Error(`GitHub already has ${upload.filename}. Upload with a different filename; existing assets will not be replaced.`);
  }
  // Save creation intent before the network call so a successful-but-interrupted
  // draft creation can be found by the same tag during resume.
  state.createStarted = mode === 'new';
  await atomicWrite(journal, state, !prior);
  return continueRelease(root, state, { ...dependencies, log: log ?? dependencies.log });
}

export async function resumeRelease({ root, slug, log }, dependencies = {}) {
  root = await realpath(root);
  const filename = journalFile(root, slug);
  const text = await readOptional(filename);
  if (!text) throw new Error(`No saved publication was found for ${slug}.`);
  const state = JSON.parse(text);
  if (state.version !== 1 || state.release?.slug !== slug) throw new Error('Unsupported or mismatched saved release state.');
  // Reconcile a commit that succeeded just before the journal update was interrupted.
  if (state.commitStarted && !state.commit) {
    const call = createCaller(root, dependencies);
    const head = (await call('git', ['rev-parse', 'HEAD'])).stdout.trim();
    if (head !== state.baseHead) {
      const parent = (await call('git', ['rev-parse', 'HEAD^'])).stdout.trim();
      const changed = (await call('git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'])).stdout.trim();
      const body = (await call('git', ['show', `HEAD:${state.filename}`])).stdout;
      if (parent !== state.baseHead || changed !== state.filename || body !== json(state.release)) throw new Error('A different commit was created after the interrupted publication. Restore the release commit before resuming.');
      state.commit = head; state.phase = 'committed'; await atomicWrite(filename, state);
    }
  }
  return continueRelease(root, state, { ...dependencies, log: log ?? dependencies.log });
}
