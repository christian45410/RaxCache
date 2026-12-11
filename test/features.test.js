'use strict';

// Tests for archive features: removal detection, snapshot permalinks, deduplication, compare,
// branches/tags, search, raw files, submodules, LFS pointers, admin, takedowns and SEO pages.
process.env.CACHE_WIKIS = '0';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'raxcache-features-'));
process.env.REPO_CACHE_DIR = path.join(root, 'cache');
process.env.ADMIN_PASSWORD = 'correct horse';
process.env.ADMIN_PATH = '/control-room-test';
process.env.PUBLIC_URL = 'https://archive.example.test';
const server = require('../server');

after(() => fs.rm(root, { recursive: true, force: true }));

const gitEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_AUTHOR_NAME: 'Octo Cat', GIT_AUTHOR_EMAIL: 'octo@example.test', GIT_COMMITTER_NAME: 'Octo Cat', GIT_COMMITTER_EMAIL: 'octo@example.test' };
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { env: gitEnv, encoding: 'utf8' }).trim();

// Builds an upstream repository with two commits, a dev branch, a tag, a submodule link and an LFS pointer.
async function upstream(name) {
  const dir = path.join(root, 'upstream', name);
  await fs.mkdir(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  await fs.writeFile(path.join(dir, 'README.md'), '# Example\n\nHello archive.\n');
  await fs.writeFile(path.join(dir, 'app.js'), 'const answer = 42;\nconsole.log(answer);\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Initial commit');
  await fs.mkdir(path.join(dir, 'assets'));
  await fs.writeFile(path.join(dir, 'assets', 'big.bin'), `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 123456789\n`);
  await fs.writeFile(path.join(dir, '.gitmodules'), '[submodule "libs/sub"]\n\tpath = libs/sub\n\turl = https://github.com/octocat/other-lib.git\n');
  git(dir, 'add', '.');
  git(dir, 'update-index', '--add', '--cacheinfo', `160000,${'b'.repeat(40)},libs/sub`);
  git(dir, 'commit', '-q', '-m', 'Add assets and submodule');
  git(dir, 'tag', 'v1.0');
  git(dir, 'checkout', '-q', '-b', 'dev');
  await fs.writeFile(path.join(dir, 'dev-only.txt'), 'only on dev\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Dev work');
  git(dir, 'checkout', '-q', 'main');
  return dir;
}

function remote(owner, repo, sha, extra = {}) {
  return {
    api: async url => {
      if (extra.fail) throw extra.fail;
      if (url.includes('/releases?')) return [];
      if (url.includes('/commits/')) return { sha };
      return { full_name: extra.fullName || `${owner}/${repo}`, html_url: `https://github.com/${owner}/${repo}`, default_branch: 'main', private: false, description: 'An example repository', stargazers_count: 5, updated_at: '2026-01-01T00:00:00Z' };
    }
  };
}

function localClone(source) {
  return async (url, destination) => {
    execFileSync('git', ['clone', '-q', source, destination], { env: gitEnv });
    git(destination, 'fetch', '-q', 'origin', '+refs/heads/dev:refs/heads/dev', '+refs/tags/v1.0:refs/tags/v1.0');
  };
}

async function listen() {
  const instance = server.createServer();
  await new Promise(resolve => instance.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${instance.address().port}`;
  return { base, close: () => new Promise(resolve => instance.close(resolve)) };
}

async function json(response) {
  const body = await response.json();
  return { status: response.status, body };
}

test('GitHub token is sent to the API host only, never to redirected download hosts', () => {
  const script = `
    process.env.GITHUB_TOKEN = 'secret-token';
    const seen = [];
    globalThis.fetch = async (url, options) => {
      seen.push([String(url), options.headers.Authorization || null]);
      if (String(url).startsWith('https://api.github.com/')) return new Response(null, { status: 302, headers: { location: 'https://codeload.github.com/file.zip' } });
      return new Response('data', { status: 200 });
    };
    const { download } = require(${JSON.stringify(path.join(__dirname, '..', 'server.js'))});
    const dest = require('node:path').join(${JSON.stringify(root)}, 'token-download.bin');
    download('https://api.github.com/repos/o/r/zipball/v1', dest).then(() => console.log(JSON.stringify(seen)));
  `;
  const result = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', env: { ...process.env, REPO_CACHE_DIR: path.join(root, 'token-cache') } });
  assert.equal(result.status, 0, result.stderr);
  const seen = JSON.parse(result.stdout.trim());
  assert.deepEqual(seen, [['https://api.github.com/repos/o/r/zipball/v1', 'Bearer secret-token'], ['https://codeload.github.com/file.zip', null]]);
});

test('real clone fetches extra branches and tags when requested', async () => {
  const source = await upstream('clone-source');
  const destination = path.join(root, 'clone-dest');
  await server.clone(pathToFileURL(source).href, destination, { allRefs: true, branch: 'main' });
  const refs = git(destination, 'for-each-ref', '--format=%(refname)');
  assert.match(refs, /refs\/heads\/dev/);
  assert.match(refs, /refs\/tags\/v1\.0/);
  assert.equal(git(destination, 'rev-parse', '--is-shallow-repository'), 'true');
});

test('snapshots get stable IDs, unchanged files are shared, and removals are detected', async () => {
  const source = await upstream('timeline');
  const deps = { ...remote('octocat', 'timeline', 'c'.repeat(40)), clone: localClone(source) };
  const first = await server.checkRepo({ owner: 'octocat', repo: 'timeline' }, {}, deps);
  assert.match(first.result.id, /^[a-f0-9-]{36}$/);
  assert.equal(first.result.commitInfo.message, 'Add assets and submodule');

  await fs.writeFile(path.join(source, 'app.js'), 'const answer = 43;\n');
  await fs.writeFile(path.join(source, 'NEW.md'), 'new file\n');
  git(source, 'add', '.');
  git(source, 'commit', '-q', '-m', 'Second');
  const second = await server.checkRepo({ owner: 'octocat', repo: 'timeline' }, {}, { ...deps, ...remote('octocat', 'timeline', 'd'.repeat(40)) });
  assert.equal(second.changed, true);
  const historyDir = path.join(process.env.REPO_CACHE_DIR, 'octocat', '.history', 'timeline', first.result.id);
  const latestReadme = await fs.stat(path.join(process.env.REPO_CACHE_DIR, 'octocat', 'timeline', 'files', 'README.md'), { bigint: true });
  const oldReadme = await fs.stat(path.join(historyDir, 'files', 'README.md'), { bigint: true });
  assert.equal(latestReadme.ino, oldReadme.ino, 'unchanged README should be a shared hard link');
  assert.equal(latestReadme.nlink >= 2n, true);

  const comparison = await server.compareSnapshots('octocat', 'timeline', first.result.id, undefined);
  assert.deepEqual(comparison.files.map(item => `${item.status}:${item.path}`), ['modified:app.js', 'added:NEW.md'].sort((a, b) => a.split(':')[1].localeCompare(b.split(':')[1])));

  const removed = Object.assign(new Error('GitHub request failed (404).'), { status: 404 });
  await assert.rejects(server.checkRepo({ owner: 'octocat', repo: 'timeline' }, {}, { ...deps, ...remote('octocat', 'timeline', 'd'.repeat(40), { fail: removed }) }));
  const listed = (await server.listRepos()).find(item => item.repo === 'timeline');
  assert.equal(listed.removed.reason, 'not_found');
  assert.ok(listed.removed.detectedAt);

  await server.checkRepo({ owner: 'octocat', repo: 'timeline' }, {}, { ...deps, ...remote('octocat', 'timeline', 'd'.repeat(40), { fullName: 'new-owner/timeline' }) });
  const after = (await server.listRepos()).find(item => item.repo === 'timeline');
  assert.equal(after.removed, undefined, 'a successful check clears the removal');
  assert.equal(after.renamedTo, 'new-owner/timeline');

  const { base, close } = await listen();
  try {
    const latestById = await json(await fetch(`${base}/api/repos/octocat/timeline?version=${second.result.id}`));
    assert.equal(latestById.status, 200);
    assert.equal(latestById.body.cachedAt, second.result.cachedAt, 'the latest snapshot ID resolves to the latest snapshot');
    const old = await json(await fetch(`${base}/api/repos/octocat/timeline?version=${first.result.id}`));
    assert.equal(old.body.cachedAt, first.result.cachedAt, 'the old latest ID now resolves to its history copy');
    const diff = await json(await fetch(`${base}/api/repos/octocat/timeline/compare-file?from=${first.result.id}&to=latest&path=app.js`));
    assert.match(diff.body.diff, /^@@/);
    assert.match(diff.body.diff, /^-const answer = 42;$/m);
    assert.match(diff.body.diff, /^\+const answer = 43;$/m);
    const added = await json(await fetch(`${base}/api/repos/octocat/timeline/compare-file?from=${first.result.id}&to=latest&path=NEW.md`));
    assert.match(added.body.diff, /^\+new file$/m);
  } finally { await close(); }
});

test('branches, tags, search, raw files, commits, submodules and LFS pointers', async () => {
  const source = await upstream('browse');
  await server.checkRepo({ owner: 'octocat', repo: 'browse' }, {}, { ...remote('octocat', 'browse', 'e'.repeat(40)), clone: localClone(source) });
  const { base, close } = await listen();
  const api = `${base}/api/repos/octocat/browse`;
  try {
    const refs = await json(await fetch(`${api}/refs`));
    assert.deepEqual(refs.body.branches.map(item => item.name).sort(), ['dev', 'main']);
    assert.deepEqual(refs.body.tags.map(item => item.name), ['v1.0']);

    const dev = await json(await fetch(`${api}/files?ref=refs/heads/dev`));
    assert.ok(dev.body.entries.some(entry => entry.name === 'dev-only.txt'));
    const devFile = await json(await fetch(`${api}/files?ref=refs/heads/dev&path=dev-only.txt`));
    assert.equal(devFile.body.content, 'only on dev\n');
    const main = await json(await fetch(`${api}/files`));
    assert.ok(!main.body.entries.some(entry => entry.name === 'dev-only.txt'));
    assert.equal((await fetch(`${api}/files?ref=refs/heads/missing`)).status, 404);
    assert.equal((await fetch(`${api}/files?ref=--upload-pack=evil`)).status, 400);

    const libs = await json(await fetch(`${api}/files?path=libs`));
    const sub = libs.body.entries.find(entry => entry.name === 'sub');
    assert.equal(sub.type, 'submodule');
    assert.equal(sub.url, 'https://github.com/octocat/other-lib');
    assert.equal(sub.commit, 'b'.repeat(40));

    const lfs = await json(await fetch(`${api}/files?path=assets/big.bin`));
    assert.equal(lfs.body.type, 'lfs');
    assert.equal(lfs.body.lfs.size, 123456789);

    const tree = await json(await fetch(`${api}/tree`));
    assert.ok(tree.body.paths.includes('app.js'));
    assert.ok(tree.body.paths.includes('assets/big.bin'));

    const search = await json(await fetch(`${api}/search?q=ANSWER`));
    assert.deepEqual(search.body.results.map(item => `${item.path}:${item.line}`), ['app.js:1', 'app.js:2']);
    assert.equal((await fetch(`${api}/search?q=a`)).status, 400);

    const commits = await json(await fetch(`${api}/commits`));
    assert.equal(commits.body.total, 2);
    assert.equal(commits.body.shallow, false);
    assert.equal(commits.body.commits[0].message, 'Add assets and submodule');
    const atFirst = await json(await fetch(`${api}/files?ref=${commits.body.commits[1].sha}`));
    assert.ok(!atFirst.body.entries.some(entry => entry.name === 'assets'), 'browsing an older commit shows its files');

    const raw = await fetch(`${base}/raw/octocat/browse/app.js`);
    assert.equal(raw.headers.get('content-type'), 'text/plain; charset=utf-8');
    assert.match(raw.headers.get('content-security-policy'), /sandbox/);
    assert.equal(await raw.text(), 'const answer = 42;\nconsole.log(answer);\n');
    const rawDev = await fetch(`${base}/raw/octocat/browse/dev-only.txt?ref=refs/heads/dev`);
    assert.equal(await rawDev.text(), 'only on dev\n');
    assert.equal((await fetch(`${base}/raw/octocat/browse/.git/config`)).status, 400);

    const zip = await fetch(`${api}/archive?ref=refs/tags/v1.0`);
    assert.equal(zip.status, 200);
    assert.match(zip.headers.get('content-disposition'), /browse-v1\.0\.zip/);
  } finally { await close(); }
});

test('admin can hide, take down, lock and delete repositories; visitors can request removal', async () => {
  const source = await upstream('moderated');
  await server.checkRepo({ owner: 'octocat', repo: 'moderated' }, {}, { ...remote('octocat', 'moderated', 'f'.repeat(40)), clone: localClone(source) });
  const { base, close } = await listen();
  const post = (url, body, cookie) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  try {
    assert.equal((await post('/control-room-test/api/login', { password: 'wrong' })).status, 401);
    const login = await post('/control-room-test/api/login', { password: 'correct horse' });
    assert.equal(login.status, 200);
    const setCookie = login.headers.get('set-cookie');
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Strict/);
    assert.match(setCookie, /Secure/);
    const cookie = setCookie.split(';')[0];
    assert.equal((await fetch(`${base}/control-room-test/api/overview`)).status, 401);
    const crossSite = await fetch(`${base}/control-room-test/api/repos/octocat/moderated`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookie, Origin: 'https://evil.example' }, body: '{"visibility":"hidden"}' });
    assert.equal(crossSite.status, 403);

    assert.equal((await post('/control-room-test/api/repos/octocat/moderated', { visibility: 'hidden' }, cookie)).status, 200);
    assert.ok(!(await (await fetch(`${base}/api/repos`)).json()).some(item => item.repo === 'moderated'));
    assert.equal((await fetch(`${base}/api/repos/octocat/moderated`)).status, 404);
    assert.equal((await fetch(`${base}/api/repos/octocat/moderated`, { headers: { Cookie: cookie } })).status, 200);
    assert.ok((await (await fetch(`${base}/api/repos`, { headers: { Cookie: cookie } })).json()).some(item => item.repo === 'moderated'));

    assert.equal((await post('/control-room-test/api/repos/octocat/moderated', { visibility: 'takedown', takedownReason: 'DMCA notice' }, cookie)).status, 200);
    const takedown = await json(await fetch(`${base}/api/repos/octocat/moderated/files`));
    assert.equal(takedown.status, 451);
    assert.ok(takedown.body.takedown.at);
    assert.equal((await fetch(`${base}/git/octocat/moderated.git/info/refs?service=git-upload-pack`)).status, 451);
    assert.equal((await fetch(`${base}/raw/octocat/moderated/README.md`)).status, 451);
    assert.equal((await post('/api/cache', { url: 'https://github.com/octocat/moderated' })).status, 451);

    assert.equal((await post('/control-room-test/api/repos/octocat/moderated', { visibility: 'public', locked: true }, cookie)).status, 200);
    assert.equal((await post('/api/cache', { url: 'https://github.com/octocat/moderated' })).status, 423);

    assert.equal((await post('/control-room-test/api/settings', { submissionsOpen: false }, cookie)).status, 200);
    assert.equal((await post('/api/cache', { url: 'https://github.com/octocat/brand-new' })).status, 403);
    assert.equal((await post('/control-room-test/api/settings', { submissionsOpen: true }, cookie)).status, 200);

    assert.equal((await post('/api/takedown-requests', { repository: 'octocat/moderated' })).status, 400);
    assert.equal((await post('/api/takedown-requests', { repository: 'octocat/moderated', reason: 'I own this code.', contact: 'me@example.test' })).status, 201);
    // Disk usage is added up in the background; the overview answers at once and fills it in later.
    let overview = await json(await fetch(`${base}/control-room-test/api/overview`, { headers: { Cookie: cookie } }));
    assert.equal(overview.body.requests[0].reason, 'I own this code.');
    for (let tries = 0; (overview.body.usage.total === null || overview.body.usage.calculating) && tries < 100; tries++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      overview = await json(await fetch(`${base}/control-room-test/api/overview`, { headers: { Cookie: cookie } }));
    }
    assert.ok(overview.body.usage.total > 0);
    assert.ok(overview.body.usage.perRepo['octocat/moderated'].bytes > 0);

    const site = await json(await fetch(`${base}/api/site`));
    assert.equal('contactEmail' in site.body, false);
    assert.equal('adminEnabled' in site.body, false);

    const removed = await fetch(`${base}/control-room-test/api/repos/octocat/moderated`, { method: 'DELETE', headers: { 'Content-Type': 'application/json', Cookie: cookie } });
    assert.equal(removed.status, 200);
    await assert.rejects(fs.access(path.join(process.env.REPO_CACHE_DIR, 'octocat', 'moderated')));
    await assert.rejects(fs.access(path.join(process.env.REPO_CACHE_DIR, 'octocat', '.status', 'moderated.json')));
  } finally { await close(); }
});

test('the admin page lives only at its private address and is not linked publicly', async () => {
  const { base, close } = await listen();
  try {
    assert.equal((await fetch(`${base}/admin`)).status, 404);
    assert.equal((await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 404);
    const page = await fetch(`${base}/control-room-test`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<meta name="raxcache-page" content="admin">/);
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
    for (const url of ['/', '/explore', '/legal', '/robots.txt', '/sitemap.xml', '/app.js', '/api/site']) {
      const body = await (await fetch(`${base}${url}`)).text();
      assert.doesNotMatch(body, /control-room-test/, `${url} must not reveal the admin address`);
      assert.doesNotMatch(body, /href="\/admin"|Disallow: \/admin/, `${url} must not link to an admin page`);
    }
  } finally { await close(); }
});

test('admin address is derived from the password when ADMIN_PATH is unset, and is validated', () => {
  const serverFile = JSON.stringify(path.join(__dirname, '..', 'server.js'));
  const run = env => spawnSync(process.execPath, ['-e', `try { require(${serverFile}); console.log('loaded'); } catch (error) { console.log('error:' + error.message); }`], { encoding: 'utf8', env: { ...process.env, REPO_CACHE_DIR: path.join(root, 'path-cache'), ...env } }).stdout.trim();
  assert.equal(run({ ADMIN_PATH: '/api' }).startsWith('error:ADMIN_PATH'), true);
  assert.equal(run({ ADMIN_PATH: '/a/b' }).startsWith('error:ADMIN_PATH'), true);
  assert.equal(run({ ADMIN_PATH: '/my-private-admin' }), 'loaded');
  const derived = spawnSync(process.execPath, ['-e', `process.env.ADMIN_PATH=''; const s=require(${serverFile}).createServer(); s.listen(0,'127.0.0.1',async()=>{const p=s.address().port; const r=await fetch('http://127.0.0.1:'+p+'/admin-'+require('crypto').createHash('sha256').update('raxcache-admin\\0'+process.env.ADMIN_PASSWORD).digest('hex').slice(0,16)); console.log(r.status); s.close();});`], { encoding: 'utf8', env: { ...process.env, ADMIN_PATH: '', REPO_CACHE_DIR: path.join(root, 'path-cache') } });
  assert.equal(derived.stdout.trim(), '200', derived.stderr);
});

test('search engines get robots.txt, a sitemap and server-rendered repository pages', async () => {
  const source = await upstream('seo');
  await server.checkRepo({ owner: 'octocat', repo: 'seo' }, {}, { ...remote('octocat', 'seo', '1'.repeat(40)), clone: localClone(source) });
  const { base, close } = await listen();
  try {
    const robots = await (await fetch(`${base}/robots.txt`)).text();
    assert.match(robots, /Disallow: \/api\//);
    assert.match(robots, /Sitemap: https:\/\/archive\.example\.test\/sitemap\.xml/);
    const sitemap = await (await fetch(`${base}/sitemap.xml`)).text();
    assert.match(sitemap, /<loc>https:\/\/archive\.example\.test\/repo\/octocat\/seo<\/loc>/);
    const page = await fetch(`${base}/repo/octocat/seo`);
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /<title>octocat\/seo — Raxcache archive<\/title>/);
    assert.match(html, /<meta property="og:description" content="An example repository">/);
    assert.match(html, /<link rel="canonical" href="https:\/\/archive\.example\.test\/repo\/octocat\/seo">/);
    assert.match(html, /id="ssr-content"[\s\S]*Hello archive\./);
    assert.equal((await fetch(`${base}/repo/octocat/does-not-exist`)).status, 404);
  } finally { await close(); }
});

test('admin settings are saved with the archive, apply live, and never reveal the GitHub token', async () => {
  const { base, close } = await listen();
  const post = (url, body, cookie) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  try {
    const cookie = (await post('/control-room-test/api/login', { password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await fetch(`${base}/control-room-test/api/config`)).status, 401);
    const initial = await json(await fetch(`${base}/control-room-test/api/config`, { headers: { Cookie: cookie } }));
    const find = (view, key) => view.settings.find(item => item.key === key);
    assert.equal(find(initial.body, 'MAX_REPOSITORIES').source, 'default');
    assert.equal(find(initial.body, 'ADMIN_PATH').source, 'env');
    assert.ok(initial.body.server.some(item => item.key === 'PORT'));

    const bad = await json(await post('/control-room-test/api/config', { values: { MAX_REPOSITORIES: '0' } }, cookie));
    assert.equal(bad.status, 400);
    assert.match(bad.body.error, /MAX_REPOSITORIES must be a positive integer/);
    assert.equal((await json(await post('/control-room-test/api/config', { values: { ADMIN_PATH: '/explore' } }, cookie))).status, 400);

    const saved = await json(await post('/control-room-test/api/config', { values: { MAX_REPOSITORIES: '1', GITHUB_TOKEN: 'ghp_example', DEDUPE_SNAPSHOTS: false } }, cookie));
    assert.equal(saved.status, 200);
    assert.equal(find(saved.body, 'MAX_REPOSITORIES').value, 1);
    assert.equal(find(saved.body, 'MAX_REPOSITORIES').source, 'saved');
    assert.equal(find(saved.body, 'GITHUB_TOKEN').value, null);
    assert.equal(find(saved.body, 'GITHUB_TOKEN').isSet, true);
    assert.doesNotMatch(JSON.stringify(saved.body), /ghp_example/);
    const onDisk = JSON.parse(await fs.readFile(path.join(process.env.REPO_CACHE_DIR, '.admin', 'config.json'), 'utf8'));
    assert.deepEqual(onDisk, { MAX_REPOSITORIES: 1, GITHUB_TOKEN: 'ghp_example', DEDUPE_SNAPSHOTS: false });

    const limited = await json(await post('/api/cache', { url: 'https://github.com/octocat/one-too-many' }));
    assert.equal(limited.status, 503, 'the new repository limit applies without a restart');
    assert.match(limited.body.error, /repository limit/);

    const reset = await json(await post('/control-room-test/api/config', { values: { MAX_REPOSITORIES: null, GITHUB_TOKEN: null, DEDUPE_SNAPSHOTS: null } }, cookie));
    assert.equal(find(reset.body, 'MAX_REPOSITORIES').source, 'default');
    assert.equal(find(reset.body, 'MAX_REPOSITORIES').value, 100);
    assert.equal(find(reset.body, 'GITHUB_TOKEN').isSet, false);
  } finally { await close(); }
});

test('without any environment variables, the first start saves the admin address and a temporary password in .admin', async () => {
  const cacheDir = path.join(root, 'no-env-cache');
  const loginFile = path.join(cacheDir, '.admin', 'admin-login.txt');
  const env = { ...process.env, REPO_CACHE_DIR: cacheDir, PORT: '0', HOST: '127.0.0.1' };
  for (const key of ['ADMIN_PASSWORD', 'ADMIN_PATH', 'PUBLIC_URL', 'GITHUB_TOKEN']) delete env[key];
  const start = () => new Promise((resolve, reject) => {
    const child = require('node:child_process').spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env });
    let output = '';
    const timer = setTimeout(() => reject(new Error(`Server did not start: ${output}`)), 10000);
    child.stdout.on('data', chunk => {
      output += chunk;
      const port = output.match(/listening on 127\.0\.0\.1:(\d+)/);
      if (port && /admin-login\.txt/.test(output)) { clearTimeout(timer); resolve({ child, output, base: `http://127.0.0.1:${port[1]}` }); }
    });
  });
  const stop = child => new Promise(resolve => { child.once('close', resolve); child.kill(); });
  const post = (base, url, body, cookie) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  const readLogin = async () => {
    const text = await fs.readFile(loginFile, 'utf8');
    return { text, path: (text.match(/^Address only: (\/\S+)$/m) || [])[1], password: (text.match(/^Temporary password: (\S+)$/m) || [])[1] };
  };

  let server = await start();
  let first;
  try {
    assert.match(server.output, /Admin account created\. The admin page address and a temporary password are in .*admin-login\.txt/);
    assert.doesNotMatch(server.output, /Temporary password/, 'the password is not printed to the log');
    first = await readLogin();
    assert.match(first.path, /^\/admin-[a-f0-9]{12}$/);
    assert.match(first.password, /^[A-Za-z0-9_-]{20}$/);
    assert.match(server.output, new RegExp(`Admin page: ${first.path}`));
    const stored = await fs.readFile(path.join(cacheDir, '.admin', 'credentials.json'), 'utf8');
    assert.doesNotMatch(stored, new RegExp(first.password), 'credentials.json holds only a hash');
    assert.equal(JSON.parse(await fs.readFile(path.join(cacheDir, '.admin', 'config.json'), 'utf8')).ADMIN_PATH, first.path);

    assert.equal((await fetch(`${server.base}${first.path}`)).status, 200);
    const login = await post(server.base, `${first.path}/api/login`, { password: first.password });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];
    const view = await json(await fetch(`${server.base}${first.path}/api/config`, { headers: { Cookie: cookie } }));
    assert.equal(view.body.temporaryPassword, true);
    assert.match(view.body.loginFile, /admin-login\.txt$/);

    const moved = await json(await post(server.base, `${first.path}/api/config`, { values: { ADMIN_PATH: '/back-office' } }, cookie));
    assert.equal(moved.body.adminPath, '/back-office');
    const afterMove = await readLogin();
    assert.equal(afterMove.path, '/back-office', 'the file follows a new address');
    assert.equal(afterMove.password, first.password, 'the temporary password stays in the file until it is changed');

    const changed = await post(server.base, '/back-office/api/password', { current: first.password, password: 'a long enough password' }, cookie);
    assert.equal(changed.status, 200);
    const afterChange = await readLogin();
    assert.equal(afterChange.password, undefined, 'the temporary password is removed from the file');
    assert.equal(afterChange.path, '/back-office');
    assert.doesNotMatch(afterChange.text, /a long enough password/);
  } finally { await stop(server.child); }

  server = await start();
  try {
    assert.match(server.output, /Admin page: \/back-office/);
    assert.doesNotMatch(server.output, /Admin account created/);
    assert.equal((await post(server.base, '/back-office/api/login', { password: first.password })).status, 401);
    assert.equal((await post(server.base, '/back-office/api/login', { password: 'a long enough password' })).status, 200);
  } finally { await stop(server.child); }

  // Lost password: deleting credentials.json gives a new temporary password at the same address.
  await fs.rm(path.join(cacheDir, '.admin', 'credentials.json'));
  server = await start();
  try {
    const recovered = await readLogin();
    assert.equal(recovered.path, '/back-office');
    assert.ok(recovered.password && recovered.password !== first.password);
    assert.equal((await post(server.base, '/back-office/api/login', { password: recovered.password })).status, 200);
  } finally { await stop(server.child); }
});

function richApi(owner, repo, sha, extra = {}) {
  const releases = Array.from({ length: 8 }, (_, i) => ({ id: i, tag_name: `v${8 - i}`, zipball_url: `https://api.github.com/zip/${i}`, assets: [] }));
  const issues = extra.issues || [
    { id: 11, number: 2, title: 'Crash on start', state: 'open', user: { login: 'alice' }, labels: [{ name: 'bug', color: 'd73a4a' }], created_at: '2026-01-02T00:00:00Z', updated_at: extra.issueUpdated || '2026-01-05T00:00:00Z', body: 'It **crashes**.', comments: 2 },
    { id: 10, number: 1, title: 'Add dark mode', state: 'closed', user: { login: 'bob' }, labels: [], created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-03T00:00:00Z', closed_at: '2026-01-03T00:00:00Z', body: 'Please.', comments: 0, pull_request: { merged_at: '2026-01-03T00:00:00Z' } }
  ];
  const calls = [];
  return {
    calls,
    api: async url => {
      calls.push(url);
      if (url.includes('/releases?')) return releases.slice(0, Number(new URL(url).searchParams.get('per_page')));
      if (url.includes('/commits/')) return { sha };
      if (url.includes('/issues/comments')) return [
        { issue_url: `https://api.github.com/repos/${owner}/${repo}/issues/2`, user: { login: 'carol' }, created_at: '2026-01-03T00:00:00Z', body: 'Same here.' },
        { issue_url: `https://api.github.com/repos/${owner}/${repo}/issues/2`, user: { login: 'alice' }, created_at: '2026-01-04T00:00:00Z', body: 'Fixed by #1?' }
      ];
      if (url.includes('/issues?')) return new URL(url).searchParams.get('per_page') === '1' ? issues.slice(0, 1) : issues;
      return { full_name: `${owner}/${repo}`, html_url: `https://github.com/${owner}/${repo}`, default_branch: 'main', private: false, description: 'Rich repo', stargazers_count: 1, updated_at: '2026-01-01T00:00:00Z' };
    }
  };
}

test('per-repository release counts, wikis and issues are cached and served', async () => {
  const source = await upstream('rich');
  const headSha = git(source, 'rev-parse', 'main');
  const remoteApi = richApi('octocat', 'rich', headSha);
  const deps = {
    api: remoteApi.api, clone: localClone(source), download: async (url, dest) => { await fs.writeFile(dest, url); return url.length; },
    wikiHead: async () => '3'.repeat(40),
    cloneWiki: async (url, dir) => {
      assert.equal(url, 'https://github.com/octocat/rich.wiki.git');
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'Home.md'), '# Welcome\n\nSee [[Install Guide]] or [[the FAQ|FAQ]].\n');
      await fs.writeFile(path.join(dir, 'Install-Guide.md'), 'Run `npm ci`.\n');
      await fs.writeFile(path.join(dir, 'FAQ.md'), 'Questions.\n');
      await fs.writeFile(path.join(dir, '_Sidebar.md'), '* [[Home]]\n');
    },
    options: { releases: 5, wiki: true, issues: true }
  };
  const first = await server.checkRepo({ owner: 'octocat', repo: 'rich' }, {}, deps);
  assert.equal(first.result.releases.length, 5);
  assert.ok(remoteApi.calls.some(url => url.endsWith('/releases?per_page=5')));
  assert.deepEqual(first.result.contents, { fullHistory: false, allRefs: false, releases: 5, wiki: true, issues: true });
  assert.equal(first.result.wiki.commit, '3'.repeat(40));
  assert.equal(first.result.issues.count, 2);
  assert.equal(first.result.issues.comments, 2);

  const again = await server.checkRepo({ owner: 'octocat', repo: 'rich' }, {}, { ...deps, options: undefined });
  assert.equal(again.changed, false, 'nothing changed, so no new snapshot');
  const issueActivity = richApi('octocat', 'rich', headSha, { issueUpdated: '2026-02-01T00:00:00Z' });
  const updated = await server.checkRepo({ owner: 'octocat', repo: 'rich' }, {}, { ...deps, api: issueActivity.api, options: undefined });
  assert.equal(updated.changed, true, 'new issue activity makes a new snapshot');

  const { base, close } = await listen();
  const api = `${base}/api/repos/octocat/rich`;
  try {
    const wiki = await json(await fetch(`${api}/wiki`));
    assert.equal(wiki.body.available, true);
    assert.deepEqual(wiki.body.pages.map(page => page.name), ['Home', 'FAQ', 'Install Guide']);
    assert.equal(wiki.body.page.name, 'Home');
    assert.match(wiki.body.sidebar, /\[\[Home\]\]/);
    const guide = await json(await fetch(`${api}/wiki?page=Install-Guide`));
    assert.equal(guide.body.page.content, 'Run `npm ci`.\n');
    assert.equal((await fetch(`${api}/wiki?page=Missing`)).status, 404);

    const list = await json(await fetch(`${api}/issues`));
    assert.deepEqual(list.body.counts, { open: 1, closed: 1, issues: 1, pulls: 1, openIssues: 1, openPulls: 0 });
    const openIssues = await json(await fetch(`${api}/issues?type=issue&state=open`));
    assert.deepEqual(openIssues.body.shown, { open: 1, closed: 0 });
    assert.deepEqual(openIssues.body.issues.map(item => item.number), [2]);
    assert.equal(list.body.issues[0].commentCount, 2);
    assert.equal(list.body.issues[0].body, undefined, 'the list leaves out bodies');
    const prs = await json(await fetch(`${api}/issues?type=pr`));
    assert.deepEqual(prs.body.issues.map(item => [item.number, item.merged]), [[1, true]]);
    const search = await json(await fetch(`${api}/issues?q=crash`));
    assert.deepEqual(search.body.issues.map(item => item.number), [2]);
    const one = await json(await fetch(`${api}/issues?number=2`));
    assert.deepEqual(one.body.issue.comments.map(item => item.user), ['carol', 'alice']);
    assert.equal(one.body.issue.labels[0].color, 'd73a4a');

    const integrity = JSON.parse(await fs.readFile(path.join(process.env.REPO_CACHE_DIR, 'octocat', 'rich', 'integrity.json'), 'utf8'));
    assert.ok(integrity.entries.some(entry => entry.path === 'wiki/Home.md'), 'the wiki is covered by the SHA-256 manifest');
    assert.ok(integrity.entries.some(entry => entry.path === 'extras/issues.json'));
  } finally { await close(); }
});

test('issue caching stays bounded and never costs the code snapshot', async () => {
  const { fetchIssues } = require('../lib/github');
  // A busy repository: every comments page is full of comments on issues outside the snapshot.
  let commentPages = 0;
  const busy = await fetchIssues('octocat', 'busy', async url => {
    if (url.includes('/issues/comments')) {
      commentPages++;
      return Array.from({ length: 100 }, () => ({ issue_url: 'https://api.github.com/repos/octocat/busy/issues/999999', created_at: '2026-01-01T00:00:00Z' }));
    }
    return [{ number: 1, title: 'One', state: 'open', comments: 3, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-02T00:00:00Z' }];
  });
  assert.equal(busy.length, 1);
  assert.ok(commentPages <= 60, `comment pages are capped (${commentPages})`);
  assert.equal((await fetchIssues('octocat', 'off', async () => { throw Object.assign(new Error('Issues are disabled.'), { status: 410 }); })).length, 0, 'issues turned off on GitHub');

  const source = await upstream('limited');
  const headSha = git(source, 'rev-parse', 'main');
  const healthy = richApi('octocat', 'limited', headSha);
  const limitedApi = async url => {
    if (url.includes('/issues')) throw Object.assign(new Error('GitHub request failed (403). Rate limit reached.'), { status: 403 });
    return healthy.api(url);
  };
  const deps = { api: limitedApi, clone: localClone(source), download: async (url, dest) => { await fs.writeFile(dest, url); return url.length; }, options: { issues: true } };
  const first = await server.checkRepo({ owner: 'octocat', repo: 'limited' }, {}, deps);
  assert.equal(first.result.commit, headSha, 'the code is saved even though GitHub refused the issues');
  assert.match(first.result.issues.error, /could not be saved.*Rate limit/);
  const retry = await server.checkRepo({ owner: 'octocat', repo: 'limited' }, {}, { ...deps, api: healthy.api, options: undefined });
  assert.equal(retry.changed, true, 'the next check tries the issues again');
  assert.equal(retry.result.issues.count, 2);
  assert.equal(retry.result.issues.error, undefined);
});

test('webhook messages, the Atom feed and the activity list report what happened', async () => {
  const received = [];
  const hook = http.createServer((req, res) => { let body = ''; req.on('data', c => { body += c; }); req.on('end', () => { received.push(JSON.parse(body)); res.end('ok'); }); });
  await new Promise(resolve => hook.listen(0, '127.0.0.1', resolve));
  const { base, close } = await listen();
  const post = (url, body, cookie) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  try {
    const cookie = (await post('/control-room-test/api/login', { password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
    assert.equal((await post('/control-room-test/api/webhook-test', {}, cookie)).status, 400, 'no webhook saved yet');
    await post('/control-room-test/api/config', { values: { WEBHOOK_URL: `http://127.0.0.1:${hook.address().port}/hook` } }, cookie);
    assert.equal((await post('/control-room-test/api/webhook-test', {}, cookie)).status, 200);
    assert.equal(received.at(-1).event, 'test');

    const source = await upstream('watched');
    const deps = { ...remote('octocat', 'watched', '4'.repeat(40)), clone: localClone(source) };
    await server.checkRepo({ owner: 'octocat', repo: 'watched' }, {}, deps);
    const gone = Object.assign(new Error('GitHub request failed (404).'), { status: 404 });
    await assert.rejects(server.checkRepo({ owner: 'octocat', repo: 'watched' }, {}, { ...deps, ...remote('octocat', 'watched', '4'.repeat(40), { fail: gone }) }));
    await assert.rejects(server.checkRepo({ owner: 'octocat', repo: 'watched' }, {}, { ...deps, ...remote('octocat', 'watched', '4'.repeat(40), { fail: gone }) }));
    await new Promise(resolve => setTimeout(resolve, 300));
    const types = received.filter(item => item.repo === 'octocat/watched').map(item => item.event);
    assert.deepEqual(types, ['snapshot', 'removed'], 'a removal is reported once, not on every failed check');
    assert.match(received.find(item => item.event === 'removed').text, /disappeared from GitHub/);

    const feed = await (await fetch(`${base}/feed.xml`)).text();
    assert.match(feed, /<feed xmlns="http:\/\/www\.w3\.org\/2005\/Atom">/);
    assert.match(feed, /octocat\/watched disappeared from GitHub/);
    assert.match(feed, /<link href="https:\/\/archive\.example\.test\/repo\/octocat\/watched"\/>/);
    assert.match(await (await fetch(`${base}/`)).text(), /<link rel="alternate" type="application\/atom\+xml"/);

    // The home page shows public numbers and activity, and leaves hidden repositories out.
    let home = await json(await fetch(`${base}/api/home`));
    assert.equal(home.status, 200);
    assert.ok(home.body.stats.repositories >= 1 && home.body.stats.snapshots >= home.body.stats.repositories);
    assert.ok(home.body.stats.removed >= 1);
    assert.ok(home.body.activity.some(item => item.type === 'removed' && item.repo === 'octocat/watched'));
    assert.ok(home.body.activity.every(item => !('message' in item)), 'only the fields the page needs are public');
    assert.equal((await post('/control-room-test/api/repos/octocat/watched', { visibility: 'hidden' }, cookie)).status, 200);
    home = await json(await fetch(`${base}/api/home`));
    assert.ok(!home.body.activity.some(item => item.repo === 'octocat/watched'), 'hidden repositories are not in the activity list');
    assert.equal((await post('/control-room-test/api/repos/octocat/watched', { visibility: 'public' }, cookie)).status, 200);

    const job = await json(await post('/api/cache', { url: 'https://github.com/octocat/watched' }, cookie));
    const activity = await json(await fetch(`${base}/control-room-test/api/activity`, { headers: { Cookie: cookie } }));
    assert.ok(activity.body.jobs.some(item => item.id === job.body.id && item.repo === 'octocat/watched'));
    assert.ok(activity.body.events.some(item => item.type === 'removed' && item.repo === 'octocat/watched'));
    for (let i = 0; i < 100 && (await json(await fetch(`${base}/api/jobs/${job.body.id}`))).body.status === 'running'; i++) await new Promise(resolve => setTimeout(resolve, 100));
    await post('/control-room-test/api/config', { values: { WEBHOOK_URL: null } }, cookie);
  } finally { await close(); await new Promise(resolve => hook.close(resolve)); }
});

test('the total disk limit refuses new snapshots once the archive is full', async () => {
  const { base, close } = await listen();
  const post = (url, body, cookie) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  const filler = path.join(process.env.REPO_CACHE_DIR, '.admin', 'filler.bin');
  try {
    const cookie = (await post('/control-room-test/api/login', { password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
    await post('/control-room-test/api/config', { values: { MAX_TOTAL_DISK_GB: '1' } }, cookie);
    const handle = await fs.open(filler, 'w');
    await handle.truncate(1024 * 1024 * 1024 + 1);
    await handle.close();
    const source = await upstream('too-big');
    await assert.rejects(server.checkRepo({ owner: 'octocat', repo: 'too-big' }, {}, { ...remote('octocat', 'too-big', '5'.repeat(40)), clone: localClone(source) }), /disk limit \(1 GB\)/);
    await assert.rejects(fs.access(path.join(process.env.REPO_CACHE_DIR, 'octocat', 'too-big')));
  } finally {
    await fs.rm(filler, { force: true });
    const cookie = (await post('/control-room-test/api/login', { password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
    await post('/control-room-test/api/config', { values: { MAX_TOTAL_DISK_GB: null } }, cookie);
    await close();
  }
});

test('code search covers every public repository and skips hidden ones', async () => {
  const sourceA = await upstream('search-a');
  const sourceB = await upstream('search-b');
  await server.checkRepo({ owner: 'octocat', repo: 'search-a' }, {}, { ...remote('octocat', 'search-a', '6'.repeat(40)), clone: localClone(sourceA) });
  await server.checkRepo({ owner: 'octocat', repo: 'search-b' }, {}, { ...remote('octocat', 'search-b', '7'.repeat(40)), clone: localClone(sourceB) });
  const { base, close } = await listen();
  const post = (url, body, cookie) => fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: JSON.stringify(body) });
  try {
    const all = await json(await fetch(`${base}/api/search?q=console.log`));
    const repos = all.body.groups.map(group => group.repo);
    assert.ok(repos.includes('search-a') && repos.includes('search-b'));
    assert.deepEqual(all.body.groups.find(group => group.repo === 'search-a').results.map(item => `${item.path}:${item.line}`), ['app.js:2']);
    const cookie = (await post('/control-room-test/api/login', { password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
    await post('/control-room-test/api/repos/octocat/search-b', { visibility: 'hidden' }, cookie);
    const visible = await json(await fetch(`${base}/api/search?q=console.log`));
    assert.ok(!visible.body.groups.some(group => group.repo === 'search-b'), 'hidden repositories are not searched for visitors');
    assert.equal((await fetch(`${base}/api/search?q=x`)).status, 400);
  } finally { await close(); }
});

test('a wiki that cannot be saved does not stop the snapshot', async () => {
  const source = await upstream('bad-wiki');
  const result = await server.checkRepo({ owner: 'octocat', repo: 'bad-wiki' }, {}, {
    ...remote('octocat', 'bad-wiki', '8'.repeat(40)), clone: localClone(source), options: { wiki: true },
    wikiHead: async () => '9'.repeat(40),
    cloneWiki: async (url, dir) => { await fs.mkdir(dir, { recursive: true }); await fs.writeFile(path.join(dir, 'partial.md'), 'x'); throw new Error('Git wiki clone failed.'); }
  });
  assert.equal(result.changed, true);
  assert.match(result.result.wiki.error, /could not be saved/);
  await assert.rejects(fs.access(path.join(process.env.REPO_CACHE_DIR, 'octocat', 'bad-wiki', 'wiki')), 'the partial wiki is removed');
  await fs.access(path.join(process.env.REPO_CACHE_DIR, 'octocat', 'bad-wiki', 'files', 'README.md'));
});

test('snapshot limits per repository, "Clean up now" and deleting a single snapshot', async () => {
  const source = await upstream('keeper');
  const target = { owner: 'octocat', repo: 'keeper' };
  const deps = { clone: localClone(source) };
  const snapshot = async n => {
    await fs.writeFile(path.join(source, 'count.txt'), `${n}\n`);
    git(source, 'add', '.');
    git(source, 'commit', '-q', '-m', `Change ${n}`);
    return server.checkRepo(target, {}, { ...deps, ...remote('octocat', 'keeper', String(n).repeat(40)) });
  };
  for (let n = 1; n <= 4; n++) await snapshot(n);
  const { base, close } = await listen();
  const post = (url, body, cookie, method = 'POST') => fetch(`${base}${url}`, { method, headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    const cookie = (await post('/control-room-test/api/login', { password: 'correct horse' })).headers.get('set-cookie').split(';')[0];
    const list = async () => (await json(await fetch(`${base}/control-room-test/api/repos/octocat/keeper/snapshots`, { headers: { Cookie: cookie } }))).body;
    assert.equal((await fetch(`${base}/control-room-test/api/repos/octocat/keeper/snapshots`)).status, 401, 'the snapshot list is admin-only');
    let snapshots = await list();
    assert.equal(snapshots.snapshots.length, 4);
    assert.equal(snapshots.snapshots[0].current, true);
    assert.equal(snapshots.limit, 0);

    // A per-repository limit, then "Clean up now": preview first, then delete.
    const saved = await json(await post('/control-room-test/api/repos/octocat/keeper', { options: { maxSnapshots: 1 } }, cookie));
    assert.equal(saved.body.options.maxSnapshots, 1);
    const preview = await json(await fetch(`${base}/control-room-test/api/cleanup`, { headers: { Cookie: cookie } }));
    assert.ok(preview.body.snapshots >= 2 && preview.body.repositories >= 1);
    assert.equal((await list()).snapshots.length, 4, 'the preview deletes nothing');
    const cleaned = await json(await post('/control-room-test/api/cleanup', {}, cookie));
    assert.ok(cleaned.body.snapshots >= 2);
    assert.ok(cleaned.body.freedBytes >= 0);
    snapshots = await list();
    assert.equal(snapshots.limit, 1);
    assert.equal(snapshots.snapshots.length, 2, 'the current snapshot plus one older one are left');
    assert.equal((await json(await fetch(`${base}/control-room-test/api/cleanup`, { headers: { Cookie: cookie } }))).body.snapshots, 0);

    // The limit also applies when the next snapshot is saved.
    await snapshot(5);
    assert.equal((await list()).snapshots.length, 2);

    // Deleting one snapshot.
    const older = (await list()).snapshots.find(item => !item.current);
    assert.equal((await post(`/control-room-test/api/repos/octocat/keeper/snapshots/${older.version}`, undefined, cookie, 'DELETE')).status, 200);
    snapshots = await list();
    assert.equal(snapshots.snapshots.length, 1);
    assert.equal(snapshots.snapshots[0].current, true);
    assert.equal((await post(`/control-room-test/api/repos/octocat/keeper/snapshots/${older.version}`, undefined, cookie, 'DELETE')).status, 404);

    // 0 keeps every snapshot for this repository; an empty value follows Settings again.
    assert.equal((await json(await post('/control-room-test/api/repos/octocat/keeper', { options: { maxSnapshots: 0 } }, cookie))).body.options.maxSnapshots, 0);
    assert.equal((await json(await post('/control-room-test/api/repos/octocat/keeper', { options: { maxSnapshots: null } }, cookie))).body.options.maxSnapshots, null);
  } finally { await close(); }
});
