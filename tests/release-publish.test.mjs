import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hashFile } from '../scripts/lib/release-files.mjs';
import { publishRelease, resumeRelease, preflight, repositoryFromRemote } from '../scripts/lib/release-publish.mjs';

async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(), 'sundram-publish-test-'));
  await mkdir(path.join(root, 'content/releases'), { recursive: true });
  await writeFile(path.join(root, 'content/devices.json'), JSON.stringify([{ id: 'm30s', name: 'Galaxy M30s', manufacturer: 'Samsung', codename: 'm30s' }]));
  await writeFile(path.join(root, 'content/site.json'), JSON.stringify({ author: 'Sundram', telegram: 'https://t.me/test', github: 'https://github.com/test' }));
  t.after(async () => {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('sundram-publish-test-'));
    await rm(root, { recursive: true, force: true });
  });
  const filename = 'content/releases/m30s-build.json';
  const absolute = path.join(root, filename);
  const config = { repository: 'sundram/roms', remote: 'origin', branch: 'main' };
  const binary = path.join(root, 'a ROM with spaces.zip');
  await writeFile(binary, 'a small fake ROM file for the tests');
  const upload = { ...await hashFile(binary), label: 'ROM' };
  const release = { slug: 'm30s-build', device: 'm30s', title: 'Test ROM', date: '2026-11-30', status: 'stable',
    changelog: ['Change with `$(literal shell text)`'], notes: ['A note'], downloads: [{ label: 'ROM', filename: upload.filename,
      url: 'https://github.com/sundram/roms/releases/download/m30s-build/provisional.zip', md5: upload.md5, sha256: upload.sha256 }] };
  const state = { head: 'a'.repeat(40), remoteHead: 'a'.repeat(40), remote: 'https://github.com/sundram/roms.git',
    github: null, commitCount: 0, uploadCount: 0, createCount: 0, calls: [], committed: null, staged: false };
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const failure = (stderr) => ({ code: 1, stdout: '', stderr });
  const body = async () => { try { return await readFile(absolute, 'utf8'); } catch { return null; } };
  const run = async (program, args, options) => {
    state.calls.push({ program, args, input: options.input });
    if (program === 'git') {
      if (args[0] === 'check-ref-format') return ok();
      if (args[0] === 'rev-parse') {
        if (args[1] === '--show-toplevel') return ok(root);
        if (args[1] === 'HEAD^') return ok(state.parent);
        return ok(args[1] === 'FETCH_HEAD' ? state.remoteHead : state.head);
      }
      if (args[0] === 'branch') return ok('main');
      if (args[0] === 'remote') return ok(state.remote);
      if (args[0] === 'ls-remote') {
        if (state.tagLookupFailure) return failure('network unavailable');
        return state.preExistingTag ? ok(`${state.head}\trefs/tags/m30s-build\n`) : {code:2,stdout:'',stderr:''};
      }
      if (args[0] === 'status') {
        if (state.dirty) return ok(' M unrelated.txt\0');
        if (state.staged) return ok(`A  ${filename}\0`);
        if (state.committed !== null && await body() !== state.committed) return ok(` M ${filename}\0`);
        return ok();
      }
      if (['check-ignore', 'fetch'].includes(args[0])) return ok();
      if (args[0] === 'diff') return await body() === state.committed ? ok() : failure('changed');
      if (args[0] === 'ls-files') return state.committed === null ? failure('untracked') : ok(filename);
      if (args[0] === 'add') { assert.deepEqual(args, ['add', '--', filename]); state.staged = true; return ok(); }
      if (args[0] === 'commit') {
        assert.ok(args.includes('--only'));
        assert.equal(args.at(-1), filename);
        state.parent = state.head; state.head = 'b'.repeat(39) + (++state.commitCount);
        state.committed = await body(); state.staged = false;
        if (state.failAfterCommit) { state.failAfterCommit = false; return failure('connection interrupted after commit'); }
        return ok();
      }
      if (args[0] === 'push') {
        assert.equal(args[2], `${state.head}:refs/heads/main`, 'pushes the saved exact commit');
        if (state.failPush) { state.failPush = false; return failure('temporary network failure'); }
        state.remoteHead = state.head; return ok();
      }
      if (args[0] === 'diff-tree') return ok(filename);
      if (args[0] === 'show') return ok(state.committed);
    }
    if (program === 'gh') {
      if (args[0] === 'auth') return ok();
      if (args[0] === 'repo') return ok(JSON.stringify({ nameWithOwner: config.repository, isPrivate: false, viewerPermission: 'WRITE' }));
      const action = args[1];
      if (action === 'view') return state.github ? ok(JSON.stringify(state.github)) : failure('release not found');
      if (action === 'create') {
        state.createCount++;
        state.github = { assets: [], url: `https://github.com/sundram/roms/releases/tag/${encodeURIComponent(args[2])}`, tagName: args[2], isDraft: true, isImmutable: false, body: options.input };
        if (state.failAfterCreate) { state.failAfterCreate = false; return failure('timeout after create'); }
        return ok();
      }
      if (action === 'upload') {
        assert.equal(args[3], binary);
        assert.ok(!args.includes('--clobber'));
        const current = await hashFile(binary);
        state.uploadCount++;
        const serverName = state.normalizeFilename ? 'a.ROM.with.spaces.zip' : upload.filename;
        state.github.assets.push({ name: serverName, size: current.sizeBytes, state: 'uploaded',
          url: `https://github.com/sundram/roms/releases/download/${state.github.isDraft ? 'untagged-1e7fa592aa73feec971f' : encodeURIComponent(state.github.tagName)}/${encodeURIComponent(serverName)}`, digest: `sha256:${current.sha256}` });
        if (state.concurrentCommit) state.head = 'c'.repeat(40);
        if (state.failAfterUpload) { state.failAfterUpload = false; return failure('timeout after upload'); }
        return ok();
      }
      if (action === 'edit') {
        assert.equal(state.remoteHead, state.head, 'commit is pushed before publication');
        state.github.isDraft = false; state.github.body = options.input;
        for (const asset of state.github.assets) asset.url = asset.url.replace(/\/download\/untagged-[a-f\d]+\//, `/download/${encodeURIComponent(state.github.tagName)}/`);
        if (state.failAfterPublish) { state.github.isImmutable = true; state.failAfterPublish = false; return failure('timeout after publish'); }
        return ok();
      }
    }
    throw new Error(`Unexpected command: ${program} ${args.join(' ')}`);
  };
  return { root, filename, absolute, config, release, upload, state, run, input: { root, config, release, filename, uploads: [upload], mode: 'new' } };
}

test('publishes uploaded assets with server URLs, exact hashes and one scoped commit', async t => {
  const f = await fixture(t);
  const result = await publishRelease(f.input, { run: f.run });
  const release = JSON.parse(await readFile(f.absolute, 'utf8'));
  assert.equal(release.downloads[0].url, f.state.github.assets[0].url);
  assert.equal(release.downloads[0].md5, f.upload.md5);
  assert.equal(release.downloads[0].sha256, f.upload.sha256);
  assert.deepEqual(release.github, { repository: f.config.repository, tag: f.release.slug });
  assert.equal(result.releaseUrl, f.state.github.url);
  assert.equal(f.state.commitCount, 1);
  assert.equal(f.state.uploadCount, 1);
  assert.equal(JSON.parse(await readFile(path.join(f.root, '.release-state/m30s-build.json'))).phase, 'complete');
  assert.ok(f.state.calls.find(call => call.program === 'gh' && call.args[1] === 'edit').input.includes('$(literal shell text)'));
});

test('preflight refuses unrelated work and wrong remotes before any upload', async t => {
  const f = await fixture(t);
  f.state.remote = 'https://github.com/another/repository.git';
  await assert.rejects(preflight({ root: f.root, config: f.config }, { run: f.run }), /must fetch and push only/);
  f.state.remote = 'git@github.com:sundram/roms.git'; f.state.dirty = true;
  await assert.rejects(publishRelease(f.input, { run: f.run }), /unrelated work/);
  assert.equal(f.state.createCount, 0);
  assert.equal(f.state.uploadCount, 0);
});

test('refuses same-name remote assets without replacing or deleting them', async t => {
  const f = await fixture(t);
  const old = { ...f.release, github: { repository: f.config.repository, tag: f.release.slug } };
  f.state.committed = `${JSON.stringify(old, null, 2)}\n`;
  await writeFile(f.absolute, f.state.committed);
  f.input.release = old; f.input.mode = 'edit';
  f.state.github = { assets: [{ name: f.upload.filename }], isDraft: false, isImmutable: false, tagName: f.release.slug };
  await assert.rejects(publishRelease(f.input, { run: f.run }), /already has/);
  assert.equal(f.state.uploadCount, 0);
  assert.equal(f.state.commitCount, 0);
  assert.ok(!f.state.calls.some(call => call.args.includes('--clobber') || call.args.includes('delete-asset')));
});

test('resume after failed push does not duplicate upload or commit', async t => {
  const f = await fixture(t); f.state.failPush = true;
  await assert.rejects(publishRelease(f.input, { run: f.run }), /Progress saved/);
  assert.equal(f.state.github.isDraft, true);
  await resumeRelease({ root: f.root, slug: f.release.slug }, { run: f.run });
  assert.equal(f.state.createCount, 1);
  assert.equal(f.state.uploadCount, 1);
  assert.equal(f.state.commitCount, 1);
  assert.equal(f.state.github.isDraft, false);
});

test('resume reconciles an upload that succeeded before a timeout by its GitHub sha256 digest', async t => {
  const f = await fixture(t); f.state.failAfterUpload = true;
  await assert.rejects(publishRelease(f.input, { run: f.run }), /Progress saved/);
  await resumeRelease({ root: f.root, slug: f.release.slug }, { run: f.run });
  assert.equal(f.state.uploadCount, 1);
  assert.equal(f.state.commitCount, 1);
});

test('resume reconciles draft creation and commit success before journal updates', async t => {
  const f = await fixture(t); f.state.failAfterCreate = true;
  await assert.rejects(publishRelease(f.input, { run: f.run }), /Progress saved/);
  f.state.failAfterCommit = true;
  await assert.rejects(resumeRelease({ root: f.root, slug: f.release.slug }, { run: f.run }), /Progress saved/);
  await resumeRelease({ root: f.root, slug: f.release.slug }, { run: f.run });
  assert.equal(f.state.createCount, 1);
  assert.equal(f.state.commitCount, 1);
  assert.equal(f.state.uploadCount, 1);
});

test('resume recognizes successful publication even if the new release became immutable', async t => {
  const f = await fixture(t); f.state.failAfterPublish = true;
  await assert.rejects(publishRelease(f.input, { run: f.run }), /Progress saved/);
  const result = await resumeRelease({ root: f.root, slug: f.release.slug }, { run: f.run });
  assert.equal(result.releaseUrl, f.state.github.url);
  assert.equal(f.state.commitCount, 1);
});

test('changed local bytes are rejected before upload', async t => {
  const f = await fixture(t);
  await writeFile(f.upload.path, 'different ROM data');
  await assert.rejects(publishRelease(f.input, { run: f.run }), /changed after it was selected/);
  assert.equal(f.state.uploadCount, 0);
  assert.equal(f.state.commitCount, 0);
});

test('uses GitHub-normalized filenames and retains mapping through interrupted upload/push', async t => {
  const f = await fixture(t); f.state.normalizeFilename = true; f.state.failAfterUpload = true;
  await assert.rejects(publishRelease(f.input, { run: f.run }), /Progress saved/);
  f.state.failPush = true;
  await assert.rejects(resumeRelease({ root: f.root, slug: f.release.slug }, { run: f.run }), /Progress saved/);
  await resumeRelease({ root: f.root, slug: f.release.slug }, { run: f.run });
  const release = JSON.parse(await readFile(f.absolute, 'utf8'));
  assert.equal(release.downloads[0].filename, 'a.ROM.with.spaces.zip');
  assert.equal(release.downloads[0].url, f.state.github.assets[0].url);
  assert.equal(f.state.uploadCount, 1);
  assert.equal(f.state.commitCount, 1);
});

test('editing cannot move a published release to another device', async t => {
  const f = await fixture(t);
  await writeFile(path.join(f.root, 'content/devices.json'), JSON.stringify([
    {id:'m30s',name:'Galaxy M30s',manufacturer:'Samsung',codename:'m30s'},
    {id:'tulip',name:'Redmi Note 6 Pro',manufacturer:'Xiaomi',codename:'tulip'},
  ]));
  const previous = {...f.release, github:{repository:f.config.repository,tag:f.release.slug}};
  f.state.committed = `${JSON.stringify(previous, null, 2)}\n`; await writeFile(f.absolute, f.state.committed);
  await assert.rejects(publishRelease({...f.input,mode:'edit',release:{...previous,device:'tulip'}},{run:f.run}), /device, slug, repository and tag/);
  assert.equal(f.state.createCount, 0);
});

test('a concurrent commit during long uploads is never included in the publication push', async t => {
  const f = await fixture(t); f.state.concurrentCommit = true;
  await assert.rejects(publishRelease(f.input, {run:f.run}), /HEAD changed since this release started/);
  assert.equal(f.state.commitCount, 0);
  assert.ok(!f.state.calls.some(call => call.program === 'git' && call.args[0] === 'push'));
  assert.equal(f.state.github.isDraft, true);
});

test('new release refuses a pre-existing remote Git tag before creating a draft', async t => {
  const f = await fixture(t); f.state.preExistingTag = true;
  await assert.rejects(publishRelease(f.input, {run:f.run}), /Git tag m30s-build already exists/);
  assert.equal(f.state.createCount, 0);
  assert.equal(f.state.uploadCount, 0);
  assert.equal(f.state.commitCount, 0);
});

test('tag lookup network failures are not mistaken for an unused tag', async t => {
  const f = await fixture(t); f.state.tagLookupFailure = true;
  await assert.rejects(publishRelease(f.input, {run:f.run}), /Unable to check the remote release tag/);
  assert.equal(f.state.createCount, 0);
});

test('committed JSON, journal and release notes use final tagged URLs before draft publication', async t => {
  const f = await fixture(t);
  f.input.release.github = {repository:f.config.repository,tag:'devices/m30s-v1'};
  await publishRelease(f.input, {run:f.run});
  const committed = JSON.parse(f.state.committed);
  const finalUrl = `https://github.com/sundram/roms/releases/download/devices%2Fm30s-v1/${encodeURIComponent(f.upload.filename)}`;
  assert.equal(committed.downloads[0].url, finalUrl);
  const journal = JSON.parse(await readFile(path.join(f.root, '.release-state/m30s-build.json'), 'utf8'));
  assert.equal(journal.uploaded[f.upload.filename].url, finalUrl);
  assert.ok(f.state.github.body.includes(finalUrl));
  assert.ok(!f.state.committed.includes('/untagged-'));
  assert.ok(!f.state.github.body.includes('/untagged-'));
  assert.equal(f.state.github.assets[0].url, finalUrl);
});

test('metadata-only editing repairs old temporary URLs while preserving independent links', async t => {
  const f = await fixture(t);
  const finalUrl = `https://github.com/sundram/roms/releases/download/m30s-build/${encodeURIComponent(f.upload.filename)}`;
  const previous = {...f.release,github:{repository:f.config.repository,tag:f.release.slug},downloads:[
    {...f.release.downloads[0],url:`https://github.com/sundram/roms/releases/download/untagged-1e7fa592aa73feec971f/${encodeURIComponent(f.upload.filename)}`},
    {label:'External recovery',filename:'external.img',url:'https://github.com/sundram/roms/releases/download/another-release/external.img'},
    {label:'Mirror',filename:'mirror.zip',url:'https://downloads.example.org/mirror.zip'},
  ]};
  f.state.committed = `${JSON.stringify(previous, null, 2)}\n`; await writeFile(f.absolute, f.state.committed);
  f.state.github = {tagName:f.release.slug,url:'https://github.com/sundram/roms/releases/tag/m30s-build',isDraft:false,isImmutable:false,body:'Old notes',
    assets:[{name:f.upload.filename,size:f.upload.sizeBytes,state:'uploaded',url:finalUrl,digest:`sha256:${f.upload.sha256}`} ]};
  await publishRelease({...f.input,release:previous,mode:'edit',uploads:[]},{run:f.run});
  const repaired = JSON.parse(f.state.committed);
  assert.equal(repaired.downloads[0].url, finalUrl);
  assert.equal(repaired.downloads[1].url, previous.downloads[1].url);
  assert.equal(repaired.downloads[2].url, previous.downloads[2].url);
  assert.equal(f.state.uploadCount, 0);
  assert.ok(f.state.github.body.includes(finalUrl));
  assert.ok(!f.state.github.body.includes('/untagged-'));
});

test('publication is not marked complete if GitHub final asset URLs differ from committed links', async t => {
  const f = await fixture(t);
  const run = async (program,args,options) => {
    const result = await f.run(program,args,options);
    if (program==='gh' && args[1]==='edit') f.state.github.assets[0].url = 'https://github.com/sundram/roms/releases/download/wrong-tag/file.zip';
    return result;
  };
  await assert.rejects(publishRelease(f.input,{run}), /does not match the committed JSON/);
  const journal = JSON.parse(await readFile(path.join(f.root,'.release-state/m30s-build.json'),'utf8'));
  assert.equal(journal.phase,'pushed');
});

test('normalizes GitHub HTTPS and SSH remote URLs, rejecting other hosts or credentials', () => {
  assert.equal(repositoryFromRemote('https://github.com/Owner/roms.git'), 'Owner/roms');
  assert.equal(repositoryFromRemote('git@github.com:Owner/roms.git'), 'Owner/roms');
  assert.equal(repositoryFromRemote('ssh://git@github.com/Owner/roms.git'), 'Owner/roms');
  assert.equal(repositoryFromRemote('https://token@github.com/Owner/roms.git'), null);
  assert.equal(repositoryFromRemote('https://github.example/Owner/roms.git'), null);
});
