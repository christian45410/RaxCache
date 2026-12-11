'use strict';

process.env.CACHE_WIKIS = '0';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const vm = require('node:vm');
const http = require('node:http');
const { JSDOM } = require('jsdom');
const createDOMPurify = require('dompurify');
const marked = require('marked');
const markedHighlight = require('marked-highlight');
const execFileAsync = promisify(execFile);

const rootPromise = fs.mkdtemp(path.join(os.tmpdir(), 'repo-cache-test-'));
process.env.MAX_ASSETS = '30';
process.env.MAX_FILE_SIZE_MB = '250';
process.env.MAX_RELEASE_SIZE_MB = '2048';

async function markdownEnvironment() {
  const [{ refractor }, { toHtml }] = await Promise.all([import('refractor/all'), import('hast-util-to-html')]);
  refractor.alias({ csharp: ['c#'], cpp: ['c++'], powershell: ['ps1'], batch: ['cmd', 'bat'] });
  const { window } = new JSDOM('');
  return {
    marked, markedHighlight, DOMPurify: createDOMPurify(window), syntaxHighlighter: { refractor, toHtml },
    createElement: window.document.createElement.bind(window.document),
    createTextNode: window.document.createTextNode.bind(window.document)
  };
}

test('repository URL validation accepts only GitHub repository URLs', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { parseRepo, allowedDownload } = require('../server');
  assert.deepEqual(parseRepo('https://github.com/Octocat/Hello-World.git'), { owner: 'octocat', repo: 'hello-world' });
  for (const url of ['https://github.com/a/b/issues', 'https://github.com.evil.test/a/b', 'https://user@github.com/a/b', 'http://github.com/a/b', 'https://github.com/a/b?x=1']) {
    assert.throws(() => parseRepo(url));
  }
  assert.equal(allowedDownload(new URL('https://release-assets.githubusercontent.com/file')), true);
  assert.equal(allowedDownload(new URL('https://github.com.evil.test/file')), false);
});

test('container binding serves on the configured port without public-origin settings', async () => {
  const env = {
    ...process.env, HOST: '0.0.0.0', PORT: '0', MAX_REPOSITORIES: '100',
    REPO_CACHE_DIR: path.join(await rootPromise, '.fixtures', 'container')
  };
  const serverFile = path.join(__dirname, '..', 'server.js');
  const child = spawn(process.execPath, [serverFile], { env });
  const closed = new Promise(resolve => child.once('close', resolve));
  try {
    const port = await new Promise((resolve, reject) => {
      let output = '';
      const timer = setTimeout(() => reject(new Error('Container-mode server did not start.')), 5000);
      child.once('error', error => { clearTimeout(timer); reject(error); });
      child.once('exit', code => { clearTimeout(timer); reject(new Error(`Server exited before startup: ${code}`)); });
      child.stdout.on('data', chunk => {
        output += chunk;
        const match = output.match(/listening on 0\.0\.0\.0:(\d+)/);
        if (match) { clearTimeout(timer); resolve(Number(match[1])); }
      });
    });
    for (const resource of ['/', '/vendor/marked.js', '/vendor/marked-highlight.js', '/vendor/purify.js', '/vendor/highlight.css']) {
      assert.equal((await fetch(`http://127.0.0.1:${port}${resource}`)).status, 200);
    }
    const highlight = await fetch(`http://127.0.0.1:${port}/vendor/highlight.js`);
    assert.equal(highlight.status, 200);
    const browser = { document: new JSDOM('').window.document };
    vm.runInNewContext(`${await highlight.text()}\nglobalThis.library = syntaxHighlighter;`, browser);
    for (const language of ['js', 'c#', 'c++', 'ps1', 'cmd', 'bat', 'xml', 'html', 'css']) {
      assert.ok(browser.library.refractor.registered(language), language);
    }
    assert.match(browser.library.toHtml(browser.library.refractor.highlight('const x = 42;', 'js')), /token keyword/);
    const app = await fetch(`http://127.0.0.1:${port}/app.js?v=1`);
    assert.equal(app.status, 200);
    assert.equal(app.headers.get('cache-control'), 'no-store');
    assert.match(await app.text(), /markdown-alert-label/);
    const page = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.match(page, /\/app\.js\?v=\d+"/, 'the page loads app.js with a version so caches fetch new releases');
    assert.match(page, /src="\/vendor\/highlight\.js"/);
    assert.match(page, /href="\/vendor\/highlight\.css"/);
  } finally {
    if (child.exitCode === null) child.kill();
    await closed;
  }
});

test('Docker image build excludes the Docker Hub push helper', async () => {
  const dockerfile = await fs.readFile(path.join(__dirname, '..', 'Dockerfile'), 'utf8');
  const dockerignore = await fs.readFile(path.join(__dirname, '..', '.dockerignore'), 'utf8');
  assert.match(dockerignore, /^push-docker\.ps1$/m);
  assert.doesNotMatch(dockerfile, /^COPY\s+\.\s/m);
  assert.match(dockerfile, /COPY --chown=node:node package\.json package-lock\.json \.\//);
  assert.match(dockerfile, /npm ci --omit=dev/);
  assert.match(dockerfile, /COPY --chown=node:node server\.js \.\//);
  assert.match(dockerfile, /COPY --chown=node:node lib \.\/lib/);
  assert.match(dockerfile, /COPY --chown=node:node public \.\/public/);
});

test('saves three releases and preserves the previous snapshot on failure', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { cacheRepo } = require('../server');
  const repo = { owner: 'octocat', repo: 'example' };
  const info = { full_name: 'octocat/example', html_url: 'https://github.com/octocat/example', default_branch: 'main', private: false };
  const releases = Array.from({ length: 4 }, (_, i) => ({
    tag_name: `v${i}`, zipball_url: `https://api.github.com/zip/${i}`,
    assets: [{ name: `asset-${i}.zip`, browser_download_url: `https://github.com/asset/${i}` }]
  }));
  const downloaded = [];
  const deps = {
    api: async url => url.includes('/releases?') ? releases : url.includes('/commits/') ? { sha: 'a'.repeat(40) } : info,
    clone: async (url, dir) => { await fs.mkdir(dir); await fs.writeFile(path.join(dir, 'README.md'), '# Example'); },
    download: async (url, dest) => { downloaded.push(url); await fs.writeFile(dest, 'cached'); return 6; },
    head: async () => 'a'.repeat(40)
  };
  const result = await cacheRepo(repo, {}, deps);
  assert.equal(result.releases.length, 3);
  assert.equal(downloaded.length, 6);
  assert.equal(result.releases[0].downloads[1].name, 'asset-0.zip');
  const snapshot = path.join(await rootPromise, 'octocat', 'example', 'snapshot.json');
  const original = await fs.readFile(snapshot, 'utf8');
  await assert.rejects(cacheRepo(repo, {}, { ...deps, download: async () => { throw new Error('download failed'); } }), /download failed/);
  assert.equal(await fs.readFile(snapshot, 'utf8'), original);
  assert.equal(await fs.readFile(path.join(await rootPromise, 'octocat', 'example', 'files', 'README.md'), 'utf8'), '# Example');
});

test('cache job reports the current download and completed bytes', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { createServer } = require('../server');
  const pending = [];
  const started = [];
  const ready = [0, 1].map(index => new Promise(resolve => { started[index] = resolve; }));
  const deps = {
    api: async url => url.includes('/releases?') ? [{
      tag_name: 'v1', zipball_url: 'https://api.github.com/zip/1',
      assets: [{ name: 'asset.zip', browser_download_url: 'https://github.com/asset/1' }]
    }] : url.includes('/commits/') ? { sha: 'a'.repeat(40) } : {
      full_name: 'progress/sample', default_branch: 'main', private: false
    },
    clone: async (url, dir) => { await fs.mkdir(dir); },
    head: async () => 'a'.repeat(40),
    download: async (url, dest, maxBytes, limitMessage, onProgress) => {
      const index = pending.length;
      const bytes = index === 0 ? 3 : 5;
      const wait = new Promise(resolve => { pending.push(resolve); });
      onProgress(bytes, index === 0 ? 10 : null);
      started[index]();
      await wait;
      await fs.writeFile(dest, Buffer.alloc(bytes));
      return bytes;
    }
  };
  const server = createServer({ dependencies: deps });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${base}/api/cache`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: 'https://github.com/progress/sample' })
    });
    assert.equal(response.status, 202);
    const { id } = await response.json();
    const currentJob = async () => (await fetch(`${base}/api/jobs/${id}`)).json();
    await ready[0];
    let job = await currentJob();
    assert.equal(job.status, 'running');
    assert.match(job.message, /release 1 of 1 \(v1\)/);
    assert.deepEqual(job.progress, {
      fileName: 'v1-source.zip', fileNumber: 1, fileCount: 2,
      bytesDownloaded: 3, totalBytes: 10, completedBytes: 0
    });
    pending[0]();
    await ready[1];
    job = await currentJob();
    assert.deepEqual(job.progress, {
      fileName: 'asset.zip', fileNumber: 2, fileCount: 2,
      bytesDownloaded: 5, totalBytes: null, completedBytes: 3
    });
    pending[1]();
    for (let i = 0; i < 100; i++) {
      job = await currentJob();
      if (job.status !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(job.status, 'complete');
    assert.equal(job.progress, undefined);
  } finally {
    pending.forEach(resolve => resolve());
    await new Promise(resolve => server.close(resolve));
  }
});

test('cache status formats file progress as plain text', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const noticeElement = { addEventListener() {}, hidden: true };
  const element = { addEventListener() {} };
  const context = {
    document: {
      querySelector: selector => selector === '#notice' ? noticeElement : element,
      querySelectorAll: () => [], addEventListener() {}
    },
    window: { addEventListener() {} }, location: { pathname: '/' }, fetch: () => new Promise(() => {}),
    setInterval() {}, URL, URLSearchParams, marked, markedHighlight
  };
  vm.createContext(context);
  vm.runInContext(`${script}\nglobalThis.showProgress = job => notice(cacheProgress(job), 'progress');`, context);
  context.showProgress({
    message: 'Caching release 1 of 2…',
    progress: { fileName: '<asset>.zip', fileNumber: 2, fileCount: 4, bytesDownloaded: 1024, totalBytes: 2048, completedBytes: 512 }
  });
  assert.equal(noticeElement.textContent, 'Caching release 1 of 2…\nDownload 2 of 4: <asset>.zip\n1.0 KB / 2.0 KB downloaded · 512 B in completed downloads');
  assert.equal(noticeElement.className, 'notice progress');
  assert.equal(noticeElement.hidden, false);
  context.showProgress({
    message: 'Downloading…',
    progress: { fileName: 'file.zip', fileNumber: 1, fileCount: 1, bytesDownloaded: 3, totalBytes: null, completedBytes: 0 }
  });
  assert.match(noticeElement.textContent, /3 B downloaded/);
  assert.doesNotMatch(noticeElement.textContent, /3 B \//);
  context.showProgress({ message: 'Saving snapshot…' });
  assert.equal(noticeElement.textContent, 'Saving snapshot…');
});

test('cache progress appears on the page after submitting a repository', async () => {
  const [html, script, css] = await Promise.all(['index.html', 'app.js', 'styles.css'].map(file =>
    fs.readFile(path.join(__dirname, '..', 'public', file), 'utf8')));
  const dom = new JSDOM(html, { url: 'http://localhost:3000/', runScripts: 'outside-only' });
  const { window } = dom;
  const style = window.document.createElement('style');
  style.textContent = css;
  window.document.head.append(style);
  window.marked = marked;
  window.markedHighlight = markedHighlight;
  window.fetch = async url => {
    if (url === '/api/repos') return { ok: true, text: async function () { return JSON.stringify(await this.json()); }, json: async () => [] };
    if (url === '/api/cache') return { ok: true, text: async function () { return JSON.stringify(await this.json()); }, json: async () => ({
      id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', status: 'running', message: 'Caching release 1 of 1 (v1)…',
      progress: { fileName: 'release.zip', fileNumber: 1, fileCount: 2, bytesDownloaded: 1024, totalBytes: 2048, completedBytes: 0 }
    }) };
    return new Promise(() => {});
  };
  window.setInterval = () => 0;
  try {
    window.eval(script);
    await new Promise(resolve => setTimeout(resolve, 0));
    window.document.querySelector('#repo-url').value = 'https://github.com/progress/sample';
    window.document.querySelector('#cache-form').dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
    const notice = window.document.querySelector('#notice');
    for (let i = 0; i < 50 && !notice.textContent.includes('release.zip'); i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.equal(notice.hidden, false);
    assert.match(notice.textContent, /Caching release 1 of 1/);
    assert.match(notice.textContent, /Download 1 of 2: release\.zip/);
    assert.match(notice.textContent, /1\.0 KB \/ 2\.0 KB downloaded/);
    assert.equal(window.getComputedStyle(notice).whiteSpace, 'pre-line');
  } finally { window.close(); }
});

test('caches the newest 30 uploaded assets across releases and ignores skipped oversized assets', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { checkRepo } = require('../server');
  const target = { owner: 'assetlimit', repo: 'sample' };
  const info = { full_name: 'assetlimit/sample', html_url: 'https://github.com/assetlimit/sample', default_branch: 'main', private: false };
  const releases = Array.from({ length: 3 }, (_, i) => ({
    id: i, tag_name: `v${i}`, zipball_url: `https://api.github.com/zip/${i}`, assets: []
  }));
  for (let i = 0; i < 35; i++) {
    releases[i % 3].assets.push({
      id: i, name: `asset-${i}`, size: i === 0 ? 251 * 1024 * 1024 : 1,
      created_at: new Date(Date.UTC(2025, 0, i + 1)).toISOString(),
      browser_download_url: `https://github.com/asset/${i}`
    });
  }
  let clones = 0;
  const downloads = [];
  const deps = {
    api: async url => url.includes('/releases?') ? releases : url.includes('/commits/') ? { sha: 'a'.repeat(40) } : info,
    clone: async (url, dir) => { clones++; await fs.mkdir(dir); await fs.writeFile(path.join(dir, 'README.md'), 'test'); },
    head: async () => 'a'.repeat(40),
    download: async (url, dest) => { downloads.push(url); await fs.writeFile(dest, 'x'); return 1; }
  };
  const first = await checkRepo(target, {}, deps);
  assert.equal(first.changed, true);
  assert.equal(downloads.length, 33);
  assert.deepEqual(downloads.filter(url => url.includes('/asset/')).map(url => Number(url.split('/').pop())).sort((a, b) => a - b),
    Array.from({ length: 30 }, (_, i) => i + 5));
  assert.equal(first.result.releases.reduce((sum, release) => sum + (release.omittedAssets || 0), 0), 5);
  assert.ok(first.result.releases.every(release => release.downloads[0].name.endsWith('-source.zip')));
  const unchanged = await checkRepo(target, {}, deps);
  assert.equal(unchanged.changed, false);
  assert.equal(clones, 1);
  releases[0].assets.push({ id: 35, name: 'asset-35', size: 1, created_at: '2025-03-01T00:00:00Z', browser_download_url: 'https://github.com/asset/35' });
  const updated = await checkRepo(target, {}, deps);
  assert.equal(updated.changed, true);
  assert.equal(clones, 2);
  assert.ok(updated.result.releases.some(release => release.downloads.some(download => download.name === 'asset-35')));
  assert.ok(!updated.result.releases.some(release => release.downloads.some(download => download.name === 'asset-5')));
});

test('MAX_ASSETS controls selection and rejects invalid values', async () => {
  const serverFile = path.join(__dirname, '..', 'server.js');
  const script = `
    const { checkRepo } = require(${JSON.stringify(serverFile)});
    const assets = Array.from({ length: 4 }, (_, i) => ({
      id: i, name: 'asset-' + i, size: 1, created_at: '2025-01-0' + (i + 1) + 'T00:00:00Z',
      browser_download_url: 'https://github.com/asset/' + i
    }));
    const deps = {
      api: async url => url.includes('/releases?') ? [{ tag_name: 'v1', zipball_url: 'https://api.github.com/zip/1', assets }] :
        url.includes('/commits/') ? { sha: 'a'.repeat(40) } : { full_name: 'config/sample', default_branch: 'main', private: false },
      clone: async (url, dir) => { const fs = require('node:fs/promises'); await fs.mkdir(dir); },
      head: async () => 'a'.repeat(40),
      download: async (url, dest) => { await require('node:fs/promises').writeFile(dest, 'x'); return 1; }
    };
    checkRepo({ owner: 'config', repo: 'sample' }, {}, deps).then(({ result }) => console.log(JSON.stringify(result.releases[0])))
      .catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const env = { ...process.env, MAX_ASSETS: '2', REPO_CACHE_DIR: path.join(await rootPromise, '.fixtures', 'asset-limit') };
  const result = await execFileAsync(process.execPath, ['-e', script], { env });
  const release = JSON.parse(result.stdout);
  assert.equal(release.omittedAssets, 2);
  assert.deepEqual(release.downloads.map(item => item.name), ['v1-source.zip', 'asset-2', 'asset-3']);
  const updated = await execFileAsync(process.execPath, ['-e', script], { env: { ...env, MAX_ASSETS: '3' } });
  const expanded = JSON.parse(updated.stdout);
  assert.equal(expanded.omittedAssets, 1);
  assert.deepEqual(expanded.downloads.map(item => item.name), ['v1-source.zip', 'asset-1', 'asset-2', 'asset-3']);
  const all = await execFileAsync(process.execPath, ['-e', script], { env: { ...env, MAX_ASSETS: '40' } });
  const complete = JSON.parse(all.stdout);
  assert.equal(complete.omittedAssets, undefined);
  assert.equal(complete.downloads.length, 5);
  await assert.rejects(execFileAsync(process.execPath, ['-e', `require(${JSON.stringify(serverFile)})`], {
    env: { ...env, MAX_ASSETS: '0' }
  }), /MAX_ASSETS must be a positive integer/);
});

test('retries locked snapshot renames and restores the previous snapshot if promotion fails', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { cacheRepo, checkRepo } = require('../server');
  const target = { owner: 'locks', repo: 'sample' };
  const info = { full_name: 'locks/sample', html_url: 'https://github.com/locks/sample', default_branch: 'main', private: false };
  let content = 'original';
  let sha = 'a'.repeat(40);
  const deps = {
    api: async url => url.includes('/releases?') ? [] : url.includes('/commits/') ? { sha } : info,
    clone: async (url, dir) => { await fs.mkdir(dir); await fs.writeFile(path.join(dir, 'README.md'), content); },
    head: async () => sha,
    wait: async () => {}
  };
  await cacheRepo(target, {}, deps);
  const dir = path.join(await rootPromise, target.owner, target.repo);
  const readCurrent = () => fs.readFile(path.join(dir, 'files', 'README.md'), 'utf8');
  let attempts = 0;
  content = 'updated';
  await cacheRepo(target, {}, {
    ...deps,
    rename: async (from, to) => {
      if (path.basename(from).startsWith('.staging-') && ++attempts <= 2) throw Object.assign(new Error('locked'), { code: 'EPERM' });
      return fs.rename(from, to);
    }
  });
  assert.equal(attempts, 3);
  assert.equal(await readCurrent(), 'updated');
  const history = path.join(await rootPromise, target.owner, '.history', target.repo);
  const versions = await fs.readdir(history);
  assert.equal(versions.length, 1);
  assert.equal(await fs.readFile(path.join(history, versions[0], 'files', 'README.md'), 'utf8'), 'original');

  attempts = 0;
  content = 'not promoted';
  sha = 'b'.repeat(40);
  await assert.rejects(checkRepo(target, {}, {
    ...deps,
    rename: async (from, to) => {
      if (path.basename(from).startsWith('.staging-')) {
        attempts++;
        throw Object.assign(new Error('locked'), { code: 'EPERM' });
      }
      return fs.rename(from, to);
    }
  }), { code: 'EPERM' });
  assert.equal(attempts, 6);
  assert.equal(await readCurrent(), 'updated');
  assert.deepEqual(await fs.readdir(history), versions);
  const status = JSON.parse(await fs.readFile(path.join(await rootPromise, target.owner, '.status', `${target.repo}.json`), 'utf8'));
  assert.match(status.error, /locked \(EPERM\).*permissions.*sync or antivirus/i);
});

test('checks for changes without re-downloading and preserves removed content in browsable snapshots', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { checkRepo, createServer, recoverSnapshots } = require('../server');
  const target = { owner: 'octocat', repo: 'archive' };
  const info = { full_name: 'octocat/archive', html_url: 'https://github.com/octocat/archive', default_branch: 'main', private: false,
    updated_at: '2024-01-01T00:00:00Z', stargazers_count: 10 };
  let sha = 'a'.repeat(40);
  let releases = [{ id: 1, tag_name: 'v1', name: 'First', body: 'notes', published_at: '2025-01-01', prerelease: false,
    zipball_url: 'https://api.github.com/zip/1', assets: [{ id: 1, name: 'old.zip', size: 6, browser_download_url: 'https://github.com/old.zip' }] }];
  let clones = 0;
  const deps = {
    api: async url => url.includes('/releases?') ? releases : url.includes('/commits/') ? { sha } : info,
    clone: async (url, dir) => {
      clones++;
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, sha.startsWith('a') ? 'removed.txt' : 'new.txt'), sha);
      if (sha.startsWith('a')) await fs.writeFile(path.join(dir, 'old.png'), 'old image');
    },
    head: async () => sha,
    download: async (url, dest) => { await fs.writeFile(dest, 'cached'); return 6; }
  };
  const first = await checkRepo(target, {}, deps);
  assert.equal(first.changed, true);
  const root = await rootPromise;
  const snapshotFile = path.join(root, 'octocat', 'archive', 'snapshot.json');
  const legacy = JSON.parse(await fs.readFile(snapshotFile, 'utf8'));
  delete legacy.commit;
  delete legacy.fingerprint;
  await fs.writeFile(snapshotFile, JSON.stringify(legacy));
  const statusFile = path.join(root, 'octocat', '.status', 'archive.json');
  const legacyStatus = JSON.parse(await fs.readFile(statusFile, 'utf8'));
  delete legacyStatus.fingerprint;
  await fs.writeFile(statusFile, JSON.stringify(legacyStatus));
  info.updated_at = '2025-01-01T00:00:00Z';
  info.stargazers_count = 20;
  const unchanged = await checkRepo(target, {}, deps);
  assert.equal(unchanged.changed, false);
  assert.equal(unchanged.result.githubUpdatedAt, info.updated_at);
  assert.equal(unchanged.result.stars, 20);
  assert.equal(JSON.parse(await fs.readFile(snapshotFile, 'utf8')).stars, 10);
  assert.equal(clones, 1);
  sha = 'b'.repeat(40);
  releases = [];
  assert.equal((await checkRepo(target, {}, deps)).changed, true);
  assert.equal(clones, 2);
  await assert.rejects(checkRepo(target, {}, { ...deps, api: async () => { throw new Error('GitHub unavailable'); } }), /GitHub unavailable/);

  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/repos/octocat/archive`;
    const listing = await (await fetch(`http://127.0.0.1:${server.address().port}/api/repos`)).json();
    const listed = listing.find(item => item.repo === 'archive');
    assert.equal(listed.githubUpdatedAt, '2025-01-01T00:00:00Z');
    assert.equal(listed.stars, 20);
    const history = await (await fetch(`${base}/versions`)).json();
    assert.equal(history.versions.length, 1);
    assert.equal(history.versions[0].stars, 10);
    assert.equal(history.versions[0].githubUpdatedAt, '2024-01-01T00:00:00Z');
    assert.match(history.status.error, /GitHub unavailable/);
    const version = history.versions[0].version;
    const oldFile = await (await fetch(`${base}/files?version=${version}&path=removed.txt`)).json();
    assert.equal(oldFile.content, 'a'.repeat(40));
    const oldImage = await fetch(`${base}/files?version=${version}&path=old.png&image=1`);
    assert.equal(oldImage.headers.get('content-type'), 'image/png');
    assert.equal(await oldImage.text(), 'old image');
    const oldAsset = await fetch(`${base}/download?version=${version}&id=0-1`);
    assert.equal(await oldAsset.text(), 'cached');
    const current = await (await fetch(base)).json();
    assert.equal(current.releases.length, 0);
    assert.equal((await fetch(`${base}/files?path=removed.txt`)).status, 404);
  } finally { await new Promise(resolve => server.close(resolve)); }

  const currentDir = path.join(root, 'octocat', 'archive');
  const interrupted = path.join(root, 'octocat', '.history', 'archive', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
  await fs.rename(currentDir, interrupted);
  await recoverSnapshots();
  assert.equal(await fs.readFile(path.join(currentDir, 'files', 'new.txt'), 'utf8'), 'b'.repeat(40));
});

test('SHA-256 checks report changes and preserve separate historical and legacy baselines', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { checkRepo, createServer } = require('../server');
  const target = { owner: 'integrity', repo: 'sample' };
  let sha = 'a'.repeat(40);
  const info = { full_name: 'integrity/sample', html_url: 'https://github.com/integrity/sample', default_branch: 'main', private: false };
  const releases = [{ id: 1, tag_name: 'v1', zipball_url: 'https://api.github.com/zip/1',
    assets: [{ id: 1, name: 'asset.zip', size: 6, browser_download_url: 'https://github.com/asset.zip' }] }];
  const deps = {
    api: async url => url.includes('/releases?') ? releases : url.includes('/commits/') ? { sha } : info,
    clone: async (url, dir) => {
      await fs.mkdir(dir);
      await fs.writeFile(path.join(dir, 'README.md'), 'original');
      await fs.writeFile(path.join(dir, 'removed.txt'), 'present');
      await fs.mkdir(path.join(dir, '.git'));
      await fs.writeFile(path.join(dir, '.git', 'config'), 'git metadata');
    },
    head: async () => sha,
    download: async (url, dest) => { await fs.writeFile(dest, 'cached'); return 6; }
  };
  await checkRepo(target, {}, deps);
  const dir = path.join(await rootPromise, target.owner, target.repo);
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/repos/integrity/sample`;
  const status = async suffix => (await fetch(`${base}/integrity${suffix || ''}`)).json();
  try {
    let result = await status();
    assert.equal(result.state, 'verified');
    assert.equal(result.baselineAfterCache, false);
    assert.equal(result.fileCount, 4);
    assert.ok(Date.parse(result.checkedAt));
    const manifest = JSON.parse(await fs.readFile(path.join(dir, 'integrity.json'), 'utf8'));
    assert.equal(manifest.entries.find(entry => entry.path === 'files/README.md').sha256, createHash('sha256').update('original').digest('hex'));
    assert.ok(!manifest.entries.some(entry => entry.path.includes('.git')));
    await fs.writeFile(path.join(dir, 'files', '.git', 'config'), 'changed git metadata');
    await checkRepo(target, {}, deps);
    assert.equal((await status()).state, 'verified');

    await fs.writeFile(path.join(dir, 'files', 'README.md'), 'changed');
    await fs.rm(path.join(dir, 'files', 'removed.txt'));
    await fs.writeFile(path.join(dir, 'files', 'added.txt'), 'new');
    await fs.writeFile(path.join(dir, 'downloads', '0-1'), 'altered');
    assert.equal((await checkRepo(target, {}, deps)).changed, false);
    result = await status();
    assert.equal(result.state, 'mismatch');
    assert.equal(result.mismatches, 4);

    await fs.writeFile(path.join(dir, 'files', 'README.md'), 'original');
    await fs.writeFile(path.join(dir, 'files', 'removed.txt'), 'present');
    await fs.rm(path.join(dir, 'files', 'added.txt'));
    await fs.writeFile(path.join(dir, 'downloads', '0-1'), 'cached');
    await checkRepo(target, {}, deps);
    assert.equal((await status()).state, 'verified');

    await fs.rm(path.join(dir, 'integrity.json'));
    assert.equal((await status()).state, 'not_checked');
    await assert.rejects(checkRepo(target, {}, { ...deps, api: async () => { throw new Error('GitHub unavailable'); } }), /GitHub unavailable/);
    assert.equal((await status()).state, 'not_checked');
    await checkRepo(target, {}, deps);
    result = await status();
    assert.equal(result.state, 'verified');
    assert.equal(result.baselineAfterCache, true);

    sha = 'b'.repeat(40);
    await checkRepo(target, {}, deps);
    const history = await (await fetch(`${base}/versions`)).json();
    assert.equal(history.versions.length, 1);
    assert.equal((await status()).baselineAfterCache, false);
    result = await status(`?version=${history.versions[0].version}`);
    assert.equal(result.state, 'verified');
    assert.equal(result.baselineAfterCache, true);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('scheduled checks run overdue repositories but skip recent ones', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { checkRepo, runScheduledChecks } = require('../server');
  const target = { owner: 'octocat', repo: 'scheduled' };
  const info = { full_name: 'octocat/scheduled', html_url: 'https://github.com/octocat/scheduled', default_branch: 'main', private: false };
  let calls = 0;
  const deps = {
    // Issues are cached by default; count only the core repository requests here.
    api: async url => { if (url.includes('/issues')) return []; calls++; return url.includes('/releases?') ? [] : url.includes('/commits/') ? { sha: 'c'.repeat(40) } : info; },
    clone: async (url, dir) => fs.mkdir(dir),
    head: async () => 'c'.repeat(40)
  };
  await checkRepo(target, {}, deps);
  const statusFile = path.join(await rootPromise, 'octocat', '.status', 'scheduled.json');
  const status = JSON.parse(await fs.readFile(statusFile, 'utf8'));
  calls = 0;
  await runScheduledChecks(deps);
  assert.equal(calls, 0);
  status.lastAttempt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
  await fs.writeFile(statusFile, JSON.stringify(status));
  await runScheduledChecks(deps);
  for (let i = 0; i < 100; i++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    const updated = JSON.parse(await fs.readFile(statusFile, 'utf8'));
    if (updated.lastAttempt !== status.lastAttempt) break;
    if (i === 99) assert.fail('Overdue scheduled check did not finish');
  }
  assert.equal(calls, 3);
});

test('clones files with long checkout paths', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { clone } = require('../server');
  const root = await rootPromise;
  const source = path.join(root, '.fixtures', 'source');
  const destination = path.join(root, '.fixtures', 'long-checkout');
  const relative = path.join(...Array.from({ length: 5 }, (_, i) => `${i}-${'directory'.repeat(5)}`), 'example.txt');
  await fs.mkdir(path.join(source, path.dirname(relative)), { recursive: true });
  await fs.writeFile(path.join(source, relative), 'long path');
  const git = async (...args) => execFileAsync('git', ['-c', 'core.longpaths=true', ...args], { cwd: source });
  await git('init');
  await git('add', '.');
  await git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-m', 'fixture');
  assert.ok(path.join(destination, relative).length > 260);
  await clone(source, destination);
  assert.equal(await fs.readFile(path.join(destination, relative), 'utf8'), 'long path');
});

test('requests release source archives with an API-compatible Accept header', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { download } = require('../server');
  const originalFetch = global.fetch;
  let accept;
  global.fetch = async (url, options) => {
    accept = options.headers.Accept;
    return new Response('source zip', { status: 200 });
  };
  try {
    const destination = path.join(await rootPromise, 'source.zip');
    const progress = [];
    assert.equal(await download('https://api.github.com/repos/a/b/zipball/v1', destination, 100, 'too large',
      (bytes, total) => progress.push([bytes, total])), 10);
    assert.equal(accept, 'application/vnd.github+json');
    assert.equal(await fs.readFile(destination, 'utf8'), 'source zip');
    assert.deepEqual(progress[0], [0, null]);
    assert.deepEqual(progress.at(-1), [10, null]);
    global.fetch = async () => new Response('source zip', { status: 200, headers: { 'content-length': '10' } });
    const known = [];
    await download('https://github.com/file', path.join(await rootPromise, 'known.zip'), 100, 'too large',
      (bytes, total) => known.push([bytes, total]));
    assert.deepEqual(known[0], [0, 10]);
    assert.deepEqual(known.at(-1), [10, 10]);
  } finally {
    global.fetch = originalFetch;
  }
});

test('GitHub API and release download timeouts are configurable and identify the failed stage', async () => {
  const serverFile = path.join(__dirname, '..', 'server.js');
  const script = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs/promises');
    const path = require('node:path');
    const { download, checkRepo } = require(${JSON.stringify(serverFile)});
    const root = process.env.REPO_CACHE_DIR;
    const stalled = (url, { signal }) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Timeout signal was not delivered')), 3000);
      signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
    });
    (async () => {
      await fs.mkdir(root, { recursive: true });
      let firstSignal;
      global.fetch = async (url, { signal }) => {
        if (!firstSignal) {
          firstSignal = signal;
          return new Response(null, { status: 302, headers: { location: 'https://github.com/final' } });
        }
        assert.equal(signal, firstSignal);
        return new Response('ok');
      };
      assert.equal(await download('https://github.com/redirect', path.join(root, 'redirect')), 2);
      global.fetch = stalled;
      await assert.rejects(download('https://github.com/stall', path.join(root, 'request')), /GitHub release download timed out after 1 seconds.*GITHUB_DOWNLOAD_TIMEOUT_SECONDS/);
      global.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); } }));
      const keepAlive = setInterval(() => {}, 100);
      try {
        await assert.rejects(download('https://github.com/stall', path.join(root, 'body')), /GitHub release download timed out after 1 seconds.*GITHUB_DOWNLOAD_TIMEOUT_SECONDS/);
      } finally { clearInterval(keepAlive); }
      global.fetch = stalled;
      const target = { owner: 'timeouts', repo: 'sample' };
      await assert.rejects(checkRepo(target, {}), /GitHub API request timed out after 1 seconds.*GITHUB_API_TIMEOUT_SECONDS/);
      const status = JSON.parse(await fs.readFile(path.join(root, 'timeouts', '.status', 'sample.json'), 'utf8'));
      assert.match(status.error, /GitHub API request timed out/);
      let sha = 'a'.repeat(40);
      const deps = {
        api: async url => url.includes('/releases?') ? [{ tag_name: 'v1', zipball_url: 'https://api.github.com/zip/1', assets: [] }] :
          url.includes('/commits/') ? { sha } : { full_name: 'timeouts/snapshot', default_branch: 'main', private: false },
        clone: async (url, dir) => { await fs.mkdir(dir); await fs.writeFile(path.join(dir, 'README.md'), 'original'); },
        head: async () => sha
      };
      global.fetch = async () => new Response('ok');
      const snapshot = { owner: 'timeouts', repo: 'snapshot' };
      await checkRepo(snapshot, {}, deps);
      const snapshotFile = path.join(root, 'timeouts', 'snapshot', 'snapshot.json');
      const saved = await fs.readFile(snapshotFile, 'utf8');
      sha = 'b'.repeat(40);
      global.fetch = async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array([1])); } }));
      const keepSnapshotAlive = setInterval(() => {}, 100);
      try {
        await assert.rejects(checkRepo(snapshot, {}, deps), /GitHub release download timed out/);
      } finally { clearInterval(keepSnapshotAlive); }
      assert.equal(await fs.readFile(snapshotFile, 'utf8'), saved);
      const failedStatus = JSON.parse(await fs.readFile(path.join(root, 'timeouts', '.status', 'snapshot.json'), 'utf8'));
      assert.match(failedStatus.error, /GitHub release download timed out/);
      global.fetch = async () => { throw new Error('ordinary network failure'); };
      await assert.rejects(download('https://github.com/error', path.join(root, 'error')), /ordinary network failure/);
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const env = {
    ...process.env, REPO_CACHE_DIR: path.join(await rootPromise, '.fixtures', 'timeouts'),
    GITHUB_API_TIMEOUT_SECONDS: '1', GITHUB_DOWNLOAD_TIMEOUT_SECONDS: '1'
  };
  await execFileAsync(process.execPath, ['-e', script], { env, timeout: 10000 });
  const defaultScript = `
    const assert = require('node:assert/strict');
    const fs = require('node:fs/promises');
    const path = require('node:path');
    const actualTimeout = AbortSignal.timeout;
    const timeouts = [];
    AbortSignal.timeout = ms => { timeouts.push(ms); return actualTimeout(ms); };
    const { download, checkRepo } = require(${JSON.stringify(serverFile)});
    global.fetch = async input => {
      const url = String(input);
      if (url.includes('/releases?')) return new Response('[]');
      if (url.includes('/issues')) return new Response('[]');
      if (url.includes('/commits/')) return new Response(JSON.stringify({ sha: 'a'.repeat(40) }));
      if (url.includes('/repos/')) return new Response(JSON.stringify({ full_name: 'timeouts/defaults', default_branch: 'main', private: false }));
      return new Response('ok');
    };
    (async () => {
      await fs.mkdir(process.env.REPO_CACHE_DIR, { recursive: true });
      await download('https://github.com/file', path.join(process.env.REPO_CACHE_DIR, 'file'));
      await checkRepo({ owner: 'timeouts', repo: 'defaults' }, {}, {
        clone: async (url, dir) => { await fs.mkdir(dir); }, head: async () => 'a'.repeat(40)
      });
      // Download, then repository info, releases, commit, and the issues check and fetch: every API call uses the default timeout.
      assert.deepEqual(timeouts, [3600000, 120000, 120000, 120000, 120000, 120000]);
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const defaultEnv = { ...process.env, REPO_CACHE_DIR: path.join(await rootPromise, '.fixtures', 'timeout-defaults') };
  delete defaultEnv.GITHUB_API_TIMEOUT_SECONDS;
  delete defaultEnv.GITHUB_DOWNLOAD_TIMEOUT_SECONDS;
  await execFileAsync(process.execPath, ['-e', defaultScript], { env: defaultEnv });
  for (const [name, value] of [['GITHUB_API_TIMEOUT_SECONDS', '0'], ['GITHUB_DOWNLOAD_TIMEOUT_SECONDS', '1.5'], ['GITHUB_DOWNLOAD_TIMEOUT_SECONDS', '4294968']]) {
    await assert.rejects(execFileAsync(process.execPath, ['-e', `require(${JSON.stringify(serverFile)})`], {
      env: { ...env, [name]: value }
    }), new RegExp(`${name} must be a positive integer`));
  }
});

test('configured size limits apply to metadata and streamed downloads', async () => {
  const serverFile = path.join(__dirname, '..', 'server.js');
  const root = path.join(await rootPromise, '.fixtures', 'size-limits');
  const script = `
    const assert = require('node:assert/strict');
    const path = require('node:path');
    const fs = require('node:fs/promises');
    const { download, checkRepo } = require(${JSON.stringify(serverFile)});
    const root = process.env.REPO_CACHE_DIR;
    const mib = 1024 * 1024;
    global.fetch = async input => {
      const url = String(input);
      return new Response(
        url.includes('empty') ? Buffer.alloc(0) : url.includes('/zip/') ? Buffer.from('z') : Buffer.alloc(url.includes('oversized') ? mib + 1 : mib),
        { status: 200, ...(url.includes('with-header') ? { headers: { 'content-length': String(mib + 1) } } : {}) }
      );
    };
    const deps = {
      api: async url => url.includes('/releases?') ? [{
        tag_name: 'v1', zipball_url: 'https://api.github.com/zip/1',
        assets: [0, 1].map(i => ({ id: i, name: 'asset-' + i, size: mib, browser_download_url: 'https://github.com/asset/' + i }))
      }] : url.includes('/commits/') ? { sha: 'a'.repeat(40) } : { full_name: 'sizes/sample', default_branch: 'main', private: false },
      clone: async (url, dir) => { await fs.mkdir(dir); },
      head: async () => 'a'.repeat(40)
    };
    (async () => {
      await fs.mkdir(root, { recursive: true });
      if (process.env.EXPECT_LIMITS === 'small') {
        assert.equal(await download('https://github.com/exact', path.join(root, 'exact')), mib);
        await assert.rejects(download('https://github.com/oversized', path.join(root, 'stream')), /MAX_FILE_SIZE_MB/);
        await assert.rejects(download('https://github.com/oversized-with-header', path.join(root, 'header')), /MAX_FILE_SIZE_MB/);
        await assert.rejects(checkRepo({ owner: 'sizes', repo: 'sample' }, {}, deps), /MAX_RELEASE_SIZE_MB/);
        const totalDeps = { ...deps, api: async url => url.includes('/releases?') ?
          [{ assets: [0, 1, 2].map(() => ({ size: mib })) }] : { private: false, size: 1 } };
        await assert.rejects(checkRepo({ owner: 'sizes', repo: 'sample' }, {}, totalDeps), /MAX_RELEASE_SIZE_MB/);
        const exactDeps = { ...deps, api: async url => url.includes('/releases?') ? [{
          tag_name: 'v1', zipball_url: 'https://api.github.com/zip/empty',
          assets: [0, 1, 2].map(i => ({ id: i, name: 'asset-' + i, size: i === 2 ? 0 : mib, browser_download_url: 'https://github.com/asset/' + (i === 2 ? 'empty' : i) }))
        }] : url.includes('/commits/') ? { sha: 'a'.repeat(40) } : { full_name: 'sizes/exact', default_branch: 'main', private: false } };
        const exact = await checkRepo({ owner: 'sizes', repo: 'exact' }, {}, exactDeps);
        assert.equal(exact.result.releases[0].downloads.length, 4);
        deps.api = async url => url.includes('/releases?') ? [{ assets: [{ size: mib + 1 }] }] : { private: false, size: 1 };
        await assert.rejects(checkRepo({ owner: 'sizes', repo: 'sample' }, {}, deps), /MAX_FILE_SIZE_MB/);
      } else {
        const { result } = await checkRepo({ owner: 'sizes', repo: 'sample' }, {}, deps);
        assert.equal(result.releases[0].downloads.length, 3);
        assert.equal(await download('https://github.com/oversized', path.join(root, 'allowed')), mib + 1);
      }
    })().catch(error => { console.error(error); process.exitCode = 1; });
  `;
  const env = { ...process.env, REPO_CACHE_DIR: root, MAX_FILE_SIZE_MB: '1', MAX_RELEASE_SIZE_MB: '2', EXPECT_LIMITS: 'small' };
  await execFileAsync(process.execPath, ['-e', script], { env });
  await execFileAsync(process.execPath, ['-e', script], {
    env: { ...env, MAX_FILE_SIZE_MB: '2', MAX_RELEASE_SIZE_MB: '3', EXPECT_LIMITS: 'large' }
  });
  for (const [name, value] of [['MAX_FILE_SIZE_MB', '0'], ['MAX_RELEASE_SIZE_MB', '1.5'], ['MAX_FILE_SIZE_MB', '9007199254740991']]) {
    await assert.rejects(execFileAsync(process.execPath, ['-e', `require(${JSON.stringify(serverFile)})`], {
      env: { ...env, [name]: value }
    }), new RegExp(`${name} must be a positive integer`));
  }
});

test('README images and links render safely with snapshot-aware local targets', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const element = { addEventListener() {} };
  const { marked, markedHighlight, DOMPurify, syntaxHighlighter, createElement, createTextNode } = await markdownEnvironment();
  const context = {
    document: { querySelector: () => element, querySelectorAll: () => [], addEventListener() {}, createElement, createTextNode },
    window: { addEventListener() {} }, location: { pathname: '/' },
    fetch: () => new Promise(() => {}), setInterval() {}, URL, URLSearchParams, marked, markedHighlight, DOMPurify, syntaxHighlighter
  };
  vm.createContext(context);
  vm.runInContext(`${script}\nglobalThis.render = markdown;`, context);
  const repo = { owner: 'octocat', repo: 'example', version: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' };
  const html = context.render('<p align="center"><img src="docs/images/navi.png" alt="NX2navi" width="160" onerror="alert(1)"></p>', repo);
  assert.match(html, /class="readme-image-center"/);
  assert.match(html, /path=docs%2Fimages%2Fnavi.png&amp;image=1&amp;version=aaaaaaaa/);
  assert.match(html, /alt="NX2navi" width="160"/);
  assert.doesNotMatch(html, /onerror/);
  assert.match(context.render('![Example](docs/images/navi.png)', repo), /<img src=/);
  assert.match(context.render('![Remote](https://example.com/image.png)', repo), /<img src="https:\/\/example\.com\/image\.png"[^>]+referrerpolicy="no-referrer"/);
  const discord = context.render('[![Join our Discord community](https://img.shields.io/badge/Join%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/WjKsjEqxF)', repo);
  assert.match(discord, /href="https:\/\/discord\.gg\/WjKsjEqxF"/);
  assert.match(discord, /<img src="https:\/\/img\.shields\.io\/badge\/Join%20Discord-5865F2\?style=for-the-badge&amp;logo=discord&amp;logoColor=white"/);
  const local = context.render('[![View compatibility](https://img.shields.io/badge/Compatibility-455A64)](docs/COMPATIBILITY.en.md)', repo);
  assert.match(local, /class="cached-file-link"/);
  assert.match(local, /href="\/repo\/octocat\/example\?file=docs%2FCOMPATIBILITY\.en\.md&amp;version=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"/);
  const badges = [
    '[![Join our Discord community](https://img.shields.io/badge/Join%20Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white)](https://discord.gg/WjKsjEqxF)',
    '[![View compatibility and supported configurations](https://img.shields.io/badge/Compatibility-455A64?style=for-the-badge)](docs/COMPATIBILITY.en.md)',
    '[![Contribute research and improvements](https://img.shields.io/badge/Contribute-37474F?style=for-the-badge&logo=github&logoColor=white)](docs/CONTRIBUTING.en.md)'
  ];
  const row = context.render(badges.join('\n'), repo);
  assert.equal((row.match(/<p>/g) || []).length, 1);
  assert.equal((row.match(/<img /g) || []).length, 3);
  assert.match(row, /file=docs%2FCOMPATIBILITY\.en\.md&amp;version=/);
  assert.match(row, /file=docs%2FCONTRIBUTING\.en\.md&amp;version=/);
  assert.equal((context.render(badges.join('\n\n'), repo).match(/<p>/g) || []).length, 3);
  assert.match(context.render('first\nsecond\n\nthird\n## Heading\nfourth', repo), /<p>first\nsecond<\/p>\s*<p>third<\/p>\s*<h3 id="md-heading">Heading<\/h3>\s*<p>fourth<\/p>/);
  assert.match(context.render('[Contribute](docs/CONTRIBUTING.en.md)', repo), /file=docs%2FCONTRIBUTING\.en\.md/);
  const anchored = context.render('[Check those files offline](docs/START-HERE.en.md#2--check-existing-files)', repo, 'README.md');
  assert.match(anchored, /href="\/repo\/octocat\/example\?file=docs%2FSTART-HERE\.en\.md&amp;version=aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa#2--check-existing-files" class="cached-file-link"/);
  assert.match(context.render('[Next](../other.md#section)', repo, 'docs/guide.md'), /file=other\.md&amp;version=[^"]+#section/);
  assert.match(context.render('[Section](#section)', repo, 'docs/guide.md'), /file=docs%2Fguide\.md&amp;version=[^"]+#section/);
  assert.match(context.render('![Image](images/test.png)', repo, 'docs/guide.md'), /path=docs%2Fimages%2Ftest\.png/);
  assert.match(context.render('## 2. Check existing files\n## 2. Check existing files', repo), /id="md-2-check-existing-files"[\s\S]*id="md-2-check-existing-files-1"/);
  const tip = new JSDOM(context.render('> [!TIP] After launching some games over a period of time, those files may accumulate. For a little maintenance, you can manually delete the created folders under the `games/` folder if you need to.', repo)).window.document.querySelector('blockquote');
  assert.ok(tip.classList.contains('markdown-alert-tip'));
  assert.equal(tip.querySelector('.markdown-alert-label').textContent, 'Tip');
  assert.equal(tip.querySelector('svg').namespaceURI, 'http://www.w3.org/2000/svg');
  assert.ok(tip.querySelector('svg.octicon-light-bulb path').getAttribute('d'));
  assert.equal(tip.querySelector('code').textContent, 'games/');
  assert.doesNotMatch(tip.textContent, /\[!TIP\]/);
  const standaloneNote = new JSDOM(context.render('> [!NOTE]\n> Note details.', repo)).window.document.querySelector('blockquote');
  assert.equal(standaloneNote.querySelector('.markdown-alert-label').textContent, 'Note');
  assert.ok(standaloneNote.querySelector('svg.octicon-info path').getAttribute('d'));
  assert.equal(standaloneNote.querySelector('p').textContent, 'Note details.');
  for (const [type, label, icon] of [['NOTE', 'Note', 'info'], ['IMPORTANT', 'Important', 'report'], ['WARNING', 'Warning', 'alert'], ['CAUTION', 'Caution', 'stop']]) {
    const alert = new JSDOM(context.render(`> [!${type}] First paragraph.\n>\n> Second paragraph.`, repo)).window.document.querySelector('blockquote');
    assert.ok(alert.classList.contains(`markdown-alert-${type.toLowerCase()}`));
    assert.equal(alert.querySelector('.markdown-alert-label').textContent, label);
    assert.ok(alert.querySelector(`svg.octicon-${icon} path`).getAttribute('d'));
    assert.deepEqual([...alert.querySelectorAll('p')].map(paragraph => paragraph.textContent.trim()), ['First paragraph.', 'Second paragraph.']);
    assert.doesNotMatch(alert.textContent, /\[!(NOTE|IMPORTANT|WARNING|CAUTION)\]/);
  }
  const emoji = new JSDOM(context.render('### :heart: Support :heart:', repo)).window.document.body.querySelector('h4');
  assert.ok(emoji, 'h4 element should exist');
  assert.equal(emoji.textContent, '❤️ Support ❤️');
  const mixed = new JSDOM(context.render('Great :tada: and :fire: for everyone!', repo)).window.document.body.querySelector('p');
  assert.ok(mixed, 'p element should exist');
  assert.equal(mixed.textContent, 'Great 🎉 and 🔥 for everyone!');
  assert.doesNotMatch(context.render('[Unsafe](docs/file.md?x=1#heading)', repo), /<a/);
  assert.doesNotMatch(context.render('[![bad](https://example.com/x.png)](javascript:alert)', repo), /<a/);
  assert.doesNotMatch(context.render('![bad](javascript:alert)', repo), /<img/);
  assert.doesNotMatch(context.render('![bad](//example.com/x.png)', repo), /<img/);
  assert.match(context.render('![Remote](https://example.com/image.png)'), /<img src=/);
  assert.doesNotMatch(context.render('<script>alert(1)</script>', repo), /<script/);
  assert.doesNotMatch(context.render('```html\n<img src="x.png">\n```', repo), /<img/);
  assert.doesNotMatch(context.render('`![Example](logo.png)`', repo), /<img/);
});

test('Markdown pipe tables render formatted cells, links and alignment', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const element = { addEventListener() {} };
  const { marked, markedHighlight, DOMPurify, syntaxHighlighter, createElement, createTextNode } = await markdownEnvironment();
  const context = {
    document: { querySelector: () => element, querySelectorAll: () => [], addEventListener() {}, createElement, createTextNode },
    window: { addEventListener() {} }, location: { pathname: '/' },
    fetch: () => new Promise(() => {}), setInterval() {}, URL, URLSearchParams, marked, markedHighlight, DOMPurify, syntaxHighlighter
  };
  vm.createContext(context);
  vm.runInContext(`${script}\nglobalThis.render = markdown;`, context);
  const repo = { owner: 'octocat', repo: 'example', version: 'snapshot' };
  const html = context.render([
    '| Your goal | What to do |',
    '| :--- | :--- |',
    "| **I'm new. What information should I report?** | [Beginner guide](docs/START-HERE.en.md) |",
    '| **I already have capture files from my PC** | [Check those files offline](docs/START-HERE.en.md#2--check-existing-files) |',
    '| **I want to know which setups have worked** | [Reported setups](docs/CONFIRMED-SETUPS.en.md) |',
    '| **I\'m ready to investigate an unlock** | [Check the exact configuration](docs/COMPATIBILITY.en.md) |'
  ].join('\n'), repo, 'README.md');
  const table = new JSDOM(html).window.document.querySelector('table');
  assert.deepEqual([...table.querySelectorAll('th')].map(cell => cell.textContent), ['Your goal', 'What to do']);
  assert.equal(table.querySelectorAll('tr').length, 5);
  assert.equal(table.querySelector('td strong').textContent, "I'm new. What information should I report?");
  assert.equal(table.querySelectorAll('a')[1].getAttribute('href'), '/repo/octocat/example?file=docs%2FSTART-HERE.en.md&version=snapshot#2--check-existing-files');
  const aligned = context.render('Left | Center | Right\n:--- | :---: | ---:\na\\|b | `x\\|y` | &lt;script&gt;\nshort', repo);
  const alignedTable = new JSDOM(aligned).window.document.querySelector('table');
  assert.equal(alignedTable.querySelectorAll('th')[1].className, 'align-center');
  assert.equal(alignedTable.querySelectorAll('th')[2].className, 'align-right');
  assert.equal(alignedTable.querySelectorAll('td')[0].textContent, 'a|b');
  assert.equal(alignedTable.querySelectorAll('td')[1].querySelector('code').textContent, 'x|y');
  assert.equal(alignedTable.querySelectorAll('td')[2].textContent, '<script>');
  assert.deepEqual([...alignedTable.querySelectorAll('tr')[2].cells].map(cell => cell.textContent), ['short', '', '']);
  assert.doesNotMatch(context.render('a | b\n--- | nope\nx | y', repo), /<table>/);
  assert.doesNotMatch(context.render('```\na | b\n--- | ---\nx | y\n```', repo), /<table>/);
  assert.match(context.render('a | b\n--- | ---\nx | y\n## Heading', repo), /<\/table><\/div>\s*<h3 id="md-heading">Heading<\/h3>/);
});

test('Markdown supports safe collapsible details and common GitHub formatting', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const element = { addEventListener() {} };
  const { marked, markedHighlight, DOMPurify, syntaxHighlighter, createElement, createTextNode } = await markdownEnvironment();
  const context = {
    document: { querySelector: () => element, querySelectorAll: () => [], addEventListener() {}, createElement, createTextNode },
    window: { addEventListener() {} }, location: { pathname: '/' }, fetch: () => new Promise(() => {}),
    setInterval() {}, URL, URLSearchParams, marked, markedHighlight, DOMPurify, syntaxHighlighter
  };
  vm.createContext(context);
  vm.runInContext(`${script}\nglobalThis.render = markdown;`, context);
  const repo = { owner: 'octocat', repo: 'example', version: 'snapshot' };
  const source = [
    '## Internal headless quick start', '',
    '<details>', '<summary><strong>Advanced · Exact-profile internal headless setup</strong></summary>', '',
    '**Important:** Read the [full guide](docs/HEADLESS.en.md#recovery). ~~Old~~ <kbd>F8</kbd>', '',
    '1. First', '2. Second with *emphasis*', '',
    '- [x] Done', '- [ ] Pending', '',
    '> A quoted note', '',
    '```powershell', '<script>alert(1)</script>', '```', '',
    '### Recovery', '', '</details>', '',
    '<img src="logo.png" onerror="alert(1)">',
    '<a href="javascript:alert(1)" onclick="alert(1)">Unsafe</a>',
    '<script>alert(1)</script>'
  ].join('\n');
  const html = context.render(source, repo, 'README.md');
  const doc = new JSDOM(html).window.document;
  assert.equal(doc.querySelector('h3').textContent, 'Internal headless quick start');
  const details = doc.querySelector('details');
  assert.ok(details);
  assert.equal(details.open, false);
  assert.equal(details.querySelector('summary strong').textContent, 'Advanced · Exact-profile internal headless setup');
  assert.equal(details.querySelector('a').getAttribute('href'), '/repo/octocat/example?file=docs%2FHEADLESS.en.md&version=snapshot#recovery');
  assert.equal(details.querySelector('del').textContent, 'Old');
  assert.equal(details.querySelector('kbd').textContent, 'F8');
  assert.deepEqual([...details.querySelectorAll('ol li')].map(item => item.textContent.trim()), ['First', 'Second with emphasis']);
  const checkboxes = details.querySelectorAll('input');
  assert.equal(checkboxes.length, 2);
  assert.equal(checkboxes[0].checked, true);
  assert.ok([...checkboxes].every(input => input.disabled));
  assert.equal(details.querySelector('blockquote').textContent.trim(), 'A quoted note');
  assert.equal(details.querySelector('pre code').textContent.trim(), '<script>alert(1)</script>');
  assert.equal(details.querySelector('h4').id, 'md-recovery');
  assert.equal(doc.querySelector('script'), null);
  assert.equal(doc.querySelector('[onerror], [onclick]'), null);
  assert.equal(doc.querySelector('a:not(.cached-file-link)'), null);
  assert.match(doc.querySelector('img').getAttribute('src'), /^\/api\/repos\/octocat\/example\/files\?/);
});

test('Markdown files render by default while other files remain raw and anchors scroll', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  let scrolled = false;
  const details = { tagName: 'DETAILS', open: false };
  const heading = { id: 'md-2--check-existing-files', parentElement: details, scrollIntoView() { scrolled = true; } };
  const panel = { innerHTML: '', addEventListener() {}, querySelectorAll: () => [heading] };
  const element = { addEventListener() {} };
  const { marked, markedHighlight, DOMPurify, syntaxHighlighter, createElement, createTextNode } = await markdownEnvironment();
  const context = {
    document: { querySelector: selector => selector === '#panel-files' ? panel : element, querySelectorAll: () => [], addEventListener() {}, createElement, createTextNode },
    window: { addEventListener() {} }, location: { pathname: '/' }, setInterval() {}, URL, URLSearchParams, marked, markedHighlight, DOMPurify, syntaxHighlighter,
    fetch: url => url === '/api/repos' || url === '/api/site' ? new Promise(() => {}) : Promise.resolve({
      ok: true, text: async function () { return JSON.stringify(await this.json()); }, json: async () => ({ type: 'file', size: 31, content: '## 2 \u2014 Check existing files\n\n[Next](next.md) ![Image](img.png)' })
    })
  };
  vm.createContext(context);
  vm.runInContext(`${script}\nstate.repo = { owner: 'octocat', repo: 'example', version: 'snapshot' }; globalThis.show = showFiles;`, context);
  await context.show('docs/START-HERE.en.md', '#2--check-existing-files');
  assert.match(panel.innerHTML, /id="md-2--check-existing-files"/);
  assert.equal(scrolled, true);
  assert.equal(details.open, true);
  scrolled = false;
  await context.show('docs/START-HERE.en.MD');
  assert.match(panel.innerHTML, /<div class="markdown"><h3 id="md-2--check-existing-files">/);
  assert.match(panel.innerHTML, /file=docs%2Fnext\.md&amp;version=snapshot/);
  assert.match(panel.innerHTML, /path=docs%2Fimg\.png&amp;image=1&amp;version=snapshot/);
  assert.match(panel.innerHTML, /download=1&amp;version=snapshot/);
  assert.doesNotMatch(panel.innerHTML, /<pre class="file-content">/);
  await context.show('docs/guide.markdown');
  assert.match(panel.innerHTML, /<div class="markdown"><h3/);
  await context.show('docs/guide.txt');
  assert.match(panel.innerHTML, /<tr id="L1"><td class="line-number" data-line="1">1<\/td><td class="line-code">## 2/);
  assert.equal(scrolled, false);
});

test('Markdown syntax highlighting colors code blocks', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const element = { addEventListener() {} };
  const { marked, markedHighlight, DOMPurify, syntaxHighlighter, createElement, createTextNode } = await markdownEnvironment();
  const context = {
    document: { querySelector: () => element, querySelectorAll: () => [], addEventListener() {}, createElement, createTextNode },
    window: { addEventListener() {} }, location: { pathname: '/' },
    fetch: () => new Promise(() => {}), setInterval() {}, URL, URLSearchParams, marked, markedHighlight, DOMPurify, syntaxHighlighter
  };
  vm.createContext(context);
  vm.runInContext(`${script}\nglobalThis.render = markdown;`, context);
  const repo = { owner: 'octocat', repo: 'example' };
  for (const [language, code] of [
    ['js', "// Set this to your Client ID.\nconst clientId = '356875221078245376';\nDiscordRPC.register(clientId);"],
    ['python', 'def hello():\n    return "world"'],
    ['c#', 'public class Example { public int Value = 42; }'],
    ['c++', 'int main() { return 42; }'],
    ['bash', 'echo "Hello" && if true; then echo done; fi'],
    ['ps1', 'Write-Host "Hello"'],
    ['cmd', '@echo off\necho Hello'],
    ['bat', '@echo off\necho Hello'],
    ['xml', '<root attr="value">text</root>'],
    ['html', '<script>alert("x")</script>'],
    ['css', 'body { color: red; }']
  ]) {
    const doc = new JSDOM(context.render(`\`\`\`${language}\n${code}\n\`\`\``, repo)).window.document;
    const element = doc.querySelector('pre code');
    assert.ok(element.classList.contains(`language-${language}`), language);
    assert.ok(element.querySelector('span.token'), `${language} must have highlighted tokens`);
    assert.equal(element.textContent.trimEnd(), code);
    assert.equal(doc.querySelector('script'), null);
  }
  const unknown = new JSDOM(context.render('```unknown\nsome <code>\n```', repo)).window.document;
  assert.equal(unknown.querySelector('pre code').textContent.trimEnd(), 'some <code>');
  assert.equal(unknown.querySelector('pre code span'), null);
  const inline = new JSDOM(context.render('Use `const x = 42;` for constants.', repo)).window.document;
  assert.equal(inline.querySelector('code').textContent, 'const x = 42;');
  assert.equal(inline.querySelector('code span'), null);
  const commands = 'pnpm build:runner:win && pnpm copy:runner:win';
  const emoji = new JSDOM(context.render([
    ':heart: **:tada:**',
    `\`build:runner:win\``,
    `\`\`\`bash\n${commands}\n\`\`\``,
    '<pre><code>copy:runner:win</code></pre>',
    '[Link :heart:](https://example.com/:runner:)'
  ].join('\n\n'), repo)).window.document;
  assert.equal(emoji.querySelector('p').textContent, '❤️ 🎉');
  assert.equal(emoji.querySelector('p code').textContent, 'build:runner:win');
  assert.equal(emoji.querySelector('pre code').textContent.trimEnd(), commands);
  assert.equal(emoji.querySelector('pre code .token.operator').textContent, '&&');
  assert.equal(emoji.querySelectorAll('pre code')[1].textContent, 'copy:runner:win');
  assert.equal(emoji.querySelector('a').textContent, 'Link ❤️');
  assert.equal(emoji.querySelector('a').href, 'https://example.com/:runner:');
});

test('a later file anchor navigation wins when previews load out of order', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const scrolled = [];
  const panel = {
    innerHTML: '', addEventListener() {},
    querySelectorAll: () => ['first', 'second'].map(id => ({ id: `md-${id}`, scrollIntoView() { scrolled.push(id); } }))
  };
  const element = { addEventListener() {} };
  const pending = [];
  const { marked, markedHighlight, DOMPurify, syntaxHighlighter, createElement, createTextNode } = await markdownEnvironment();
  const context = {
    document: { querySelector: selector => selector === '#panel-files' ? panel : element, querySelectorAll: () => [], addEventListener() {}, createElement, createTextNode },
    window: { addEventListener() {} }, location: { pathname: '/' }, setInterval() {}, URL, URLSearchParams, marked, markedHighlight, DOMPurify, syntaxHighlighter,
    fetch: url => url === '/api/repos' || url === '/api/site' ? new Promise(() => {}) : new Promise(resolve => pending.push(resolve))
  };
  vm.createContext(context);
  vm.runInContext(`${script}\nstate.repo = { owner: 'octocat', repo: 'example' }; globalThis.show = showFiles;`, context);
  const first = context.show('guide.md', '#first');
  const second = context.show('guide.md', '#second');
  const response = { ok: true, text: async function () { return JSON.stringify(await this.json()); }, json: async () => ({ type: 'file', size: 20, content: '## First\n## Second' }) };
  pending[1](response);
  await second;
  pending[0](response);
  await first;
  assert.deepEqual(scrolled, ['second']);
});

test('repository search and sorting use GitHub details and handle missing values', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const elements = new Map();
  const document = {
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, { addEventListener() {}, innerHTML: '', textContent: '' });
      return elements.get(selector);
    },
    querySelectorAll: () => [],
    addEventListener() {}
  };
  const context = { document, window: { addEventListener() {} }, location: { pathname: '/' }, fetch: () => new Promise(() => {}), setInterval() {}, URL, URLSearchParams, marked, markedHighlight };
  vm.createContext(context);
  vm.runInContext(`${script}
    state.repos = [
      {owner:'alice',repo:'zeta',fullName:'alice/zeta',description:'web browser',stars:100,githubUpdatedAt:'2025-01-01T00:00:00Z',cachedAt:'2026-01-01T00:00:00Z'},
      {owner:'bob',repo:'beta',fullName:'bob/beta',description:'image archive',stars:1,githubUpdatedAt:'2026-01-01T00:00:00Z',cachedAt:'2025-01-01T00:00:00Z'},
      {owner:'zoe',repo:'gamma',fullName:'zoe/gamma',description:'missing metadata'}
    ];
    globalThis.search = (term, sort = 'updated') => { state.search = term; state.sort = sort; renderList(); };
  `, context);
  context.search('ALICE');
  assert.match(elements.get('#repo-list').innerHTML, /zeta/);
  assert.doesNotMatch(elements.get('#repo-list').innerHTML, /beta/);
  context.search('IMAGE');
  assert.match(elements.get('#repo-list').innerHTML, /beta/);
  context.search('not found');
  assert.match(elements.get('#repo-list').innerHTML, /No repositories match/);
  assert.equal(elements.get('#repo-count').textContent, '0 repositories');
  const order = () => [...elements.get('#repo-list').innerHTML.matchAll(/href="\/repo\/([^"]+)"/g)].map(match => match[1]);
  context.search('', 'updated');
  assert.deepEqual(order(), ['bob/beta', 'alice/zeta', 'zoe/gamma']);
  context.search('', 'name');
  assert.deepEqual(order(), ['bob/beta', 'zoe/gamma', 'alice/zeta']);
  context.search('', 'stars');
  assert.deepEqual(order(), ['alice/zeta', 'bob/beta', 'zoe/gamma']);
  assert.match(elements.get('#repo-list').innerHTML, /Unknown/);
});

test('legal notice route works without the repository list', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const elements = new Map();
  const context = {
    document: {
      querySelector(selector) {
        if (!elements.has(selector)) elements.set(selector, { addEventListener() {}, hidden: false });
        return elements.get(selector);
      },
      querySelectorAll: () => [], addEventListener() {}
    },
    location: { pathname: '/legal', search: '' },
    window: { addEventListener() {} }, fetch: () => new Promise(() => {}), setInterval() {}, URL, URLSearchParams, marked, markedHighlight
  };
  vm.createContext(context);
  vm.runInContext(script, context);
  assert.equal(elements.get('#legal-view').hidden, false);
  assert.equal(elements.get('#home-view').hidden, true);
  assert.equal(elements.get('#explore-view').hidden, true);
  assert.equal(elements.get('#workspace').hidden, true);

  const { createServer } = require('../server');
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/legal`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    const page = await response.text();
    assert.match(page, /GitHub is a registered trademark of GitHub, Inc\./);
    assert.match(page, /not owned by, affiliated with, endorsed by, or sponsored by GitHub/);
    assert.match(page, /href="\/legal"/);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('file browser exposes cached files but rejects traversal and .git', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { createServer } = require('../server');
  const server = createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    for (const route of ['/explore', '/repo/octocat/example']) {
      const page = await fetch(`${base}${route}`);
      assert.equal(page.status, 200);
      assert.match(page.headers.get('content-type'), /text\/html/);
      assert.match(page.headers.get('content-security-policy'), /img-src 'self' https:/);
    }
    const ipv6HostStatus = await new Promise((resolve, reject) => {
      http.get(`${base}/api/repos`, { headers: { Host: `[::1]:${server.address().port}` } }, res => {
        res.resume();
        resolve(res.statusCode);
      }).on('error', reject);
    });
    assert.equal(ipv6HostStatus, 200);
    let response = await fetch(`${base}/logo.png`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), await fs.readFile(path.join(__dirname, '..', 'public', 'logo.png')));
    response = await fetch(`${base}/api/repos/octocat/example/files`);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).entries, [{ name: 'README.md', type: 'file' }]);
    response = await fetch(`${base}/api/repos/octocat/example/files?path=README.md`);
    assert.equal((await response.json()).content, '# Example');
    const files = path.join(await rootPromise, 'octocat', 'example', 'files');
    const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/r+8AAAAASUVORK5CYII=', 'base64');
    await fs.writeFile(path.join(files, 'pixel.png'), bytes);
    await fs.writeFile(path.join(files, 'unsafe.svg'), '<svg><script>alert(1)</script></svg>');
    response = await fetch(`${base}/api/repos/octocat/example/files?path=pixel.png&image=1`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('content-type'), 'image/png');
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    for (const file of ['unsafe.svg', 'README.md']) {
      response = await fetch(`${base}/api/repos/octocat/example/files?path=${file}&image=1`);
      assert.equal(response.status, 400);
    }
    for (const file of ['../snapshot.json', '.git/config', 'README.md:secret']) {
      response = await fetch(`${base}/api/repos/octocat/example/files?path=${encodeURIComponent(file)}`);
      assert.equal(response.status, 400);
    }
    response = await fetch(`${base}/api/repos/octocat/example/download?id=0-1`);
    assert.equal(await response.text(), 'cached');
    assert.match(response.headers.get('content-disposition'), /asset-0.zip/);
    response = await fetch(`${base}/api/cache`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://evil.test' }, body: JSON.stringify({ url: 'https://github.com/a/b' }) });
    assert.equal(response.status, 403);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('public deployment accepts submissions from any host while validating cross-origin requests', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { createServer } = require('../server');
  const info = { full_name: 'public/example', html_url: 'https://github.com/public/example', default_branch: 'main', private: false, size: 10 };
  const dependencies = {
    api: async url => url.includes('/releases?') ? [] : url.includes('/commits/') ? { sha: 'd'.repeat(40) } : info,
    clone: async (url, dir) => { await fs.mkdir(dir); await fs.writeFile(path.join(dir, 'README.md'), 'public repo archive'); },
    head: async () => 'd'.repeat(40)
  };
  const server = createServer({ dependencies, maxRepositories: 10 });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const headers = { Host: 'archive.example.test', Origin: 'https://archive.example.test', 'Content-Type': 'application/json', 'X-Real-IP': '203.0.113.1' };
  const request = (instance, route, options = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: instance.address().port, path: route, method: options.method || 'GET', headers: options.headers }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, json: async () => JSON.parse(body) }));
    });
    req.on('error', reject);
    req.end(options.body);
  });
  try {
    let response = await request(server, '/api/repos', { headers: { Host: 'archive.example.test' } });
    assert.equal(response.status, 200);
    response = await request(server, '/api/cache', { method: 'POST', headers: { ...headers, Origin: 'https://elsewhere.test' }, body: '{}' });
    assert.equal(response.status, 403);
    response = await request(server, '/api/cache', { method: 'POST', headers: { ...headers, Origin: 'not-an-origin' }, body: '{}' });
    assert.equal(response.status, 403);
    const url = 'https://github.com/public/example';
    response = await request(server, '/api/cache', { method: 'POST', headers, body: JSON.stringify({ url }) });
    assert.equal(response.status, 202);
    let job = await response.json();
    for (let i = 0; i < 100 && job.status === 'running'; i++) {
      await new Promise(resolve => setTimeout(resolve, 10));
      job = await (await request(server, `/api/jobs/${job.id}`, { headers: { Host: 'archive.example.test' } })).json();
    }
    assert.equal(job.status, 'complete');
    response = await request(server, '/api/repos/public/example', { method: 'DELETE', headers });
    assert.equal(response.status, 404);
    response = await request(server, '/api/repos/public/example', { headers });
    assert.equal((await response.json()).fullName, 'public/example');
  } finally { await new Promise(resolve => server.close(resolve)); }

  const full = createServer({ maxRepositories: 1 });
  await new Promise(resolve => full.listen(0, '127.0.0.1', resolve));
  try {
    const response = await request(full, '/api/cache', {
      method: 'POST', headers: { ...headers, 'X-Real-IP': '203.0.113.3' },
      body: JSON.stringify({ url: 'https://github.com/public/another' })
    });
    assert.equal(response.status, 503);
    for (let i = 0; i < 29; i++) {
      const limited = await request(full, '/api/cache', {
        method: 'POST', headers,
        body: JSON.stringify({ url: 'https://github.com/public/new' })
      });
      assert.equal(limited.status, 503);
    }
    const limited = await request(full, '/api/cache', { method: 'POST', headers, body: '{}' });
    assert.equal(limited.status, 429);
  } finally { await new Promise(resolve => full.close(resolve)); }
});

test('oversized public repositories and releases are rejected before cloning', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { checkRepo } = require('../server');
  const target = { owner: 'limited', repo: 'large' };
  let cloned = false;
  const deps = {
    api: async url => url.includes('/releases?') ? [] : { private: false, size: 1048577 },
    clone: async () => { cloned = true; }
  };
  await assert.rejects(checkRepo(target, {}, deps), /size estimate limit/);
  assert.equal(cloned, false);
  deps.api = async url => url.includes('/releases?') ? [{ assets: [{ size: 251 * 1024 * 1024 }] }] : { private: false, size: 1 };
  await assert.rejects(checkRepo(target, {}, deps), /MAX_FILE_SIZE_MB/);
  assert.equal(cloned, false);
});

test('default archive location is the same regardless of request hostname', async () => {
  const fixture = path.join(await rootPromise, '.fixtures', 'default-cache');
  await fs.mkdir(path.join(fixture, 'cache', 'existing', 'repo'), { recursive: true });
  await fs.copyFile(path.join(__dirname, '..', 'server.js'), path.join(fixture, 'server.js'));
  await fs.cp(path.join(__dirname, '..', 'lib'), path.join(fixture, 'lib'), { recursive: true });
  await fs.writeFile(path.join(fixture, 'cache', 'existing', 'repo', 'snapshot.json'), JSON.stringify({ owner: 'existing', repo: 'repo', fullName: 'existing/repo', cachedAt: new Date().toISOString() }));
  const env = { ...process.env };
  delete env.REPO_CACHE_DIR;
  const script = `
    const http = require('node:http');
    const server = require('./server').createServer();
    server.listen(0, '127.0.0.1', () => {
      http.get({host:'127.0.0.1', port:server.address().port, path:'/api/repos', headers:{Host:'archive.example.test'}}, response => {
        let body = ''; response.on('data', chunk => body += chunk);
        response.on('end', () => { console.log(body); server.close(); });
      });
    });
  `;
  const result = await execFileAsync(process.execPath, ['-e', script], { cwd: fixture, env });
  assert.deepEqual(JSON.parse(result.stdout).map(repo => repo.fullName), ['existing/repo']);
  await fs.access(path.join(fixture, 'cache', 'existing', 'repo', 'snapshot.json'));
});

test('public submissions cannot start more than two cache jobs at once', async () => {
  process.env.REPO_CACHE_DIR = await rootPromise;
  const { createServer } = require('../server');
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const dependencies = {
    api: async url => {
      await gate;
      if (url.includes('/releases?')) return [];
      if (url.includes('/commits/')) return { sha: 'e'.repeat(40) };
      return { full_name: 'capacity/test', html_url: 'https://github.com/capacity/test', default_branch: 'main', private: false, size: 1 };
    },
    clone: async (url, dir) => fs.mkdir(dir),
    head: async () => 'e'.repeat(40)
  };
  const server = createServer({ dependencies });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const submit = name => fetch(`${base}/api/cache`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: `https://github.com/capacity/${name}` })
  });
  try {
    const first = await submit('first');
    const second = await submit('second');
    assert.equal(first.status, 202);
    assert.equal(second.status, 202);
    assert.equal((await submit('third')).status, 503);
    const jobs = [await first.json(), await second.json()];
    release();
    for (const job of jobs) {
      let state = job;
      for (let i = 0; i < 100 && state.status === 'running'; i++) {
        await new Promise(resolve => setTimeout(resolve, 10));
        state = await (await fetch(`${base}/api/jobs/${job.id}`)).json();
      }
      assert.equal(state.status, 'complete');
    }
  } finally {
    release();
    await new Promise(resolve => server.close(resolve));
  }
});

after(async () => { await fs.rm(await rootPromise, { recursive: true, force: true }); });

test('file views are syntax highlighted line by line, keeping multi-line tokens and escaping', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const element = { addEventListener() {} };
  const { marked, markedHighlight, DOMPurify, syntaxHighlighter, createElement, createTextNode } = await markdownEnvironment();
  const context = {
    document: { querySelector: () => element, querySelectorAll: () => [], addEventListener() {}, createElement, createTextNode },
    window: { addEventListener() {} }, location: { pathname: '/' },
    fetch: () => new Promise(() => {}), setInterval() {}, URL, URLSearchParams, marked, markedHighlight, DOMPurify, syntaxHighlighter
  };
  vm.createContext(context);
  vm.runInContext(`${script}\nglobalThis.lines = codeLines; globalThis.languageOf = languageFor;`, context);
  assert.equal(context.languageOf('src/app.ts'), 'typescript');
  assert.equal(context.languageOf('Dockerfile'), 'docker');
  assert.equal(context.languageOf('scripts/build.ps1'), 'powershell');
  assert.equal(context.languageOf('notes.txt'), '');

  const html = context.lines('const greeting = `hello\nworld`; // <script>\nfunction run() { return 42; }\n', 'app.js');
  const doc = new JSDOM(html).window.document;
  const rows = doc.querySelectorAll('tr');
  assert.equal(rows.length, 3);
  assert.ok(doc.querySelector('table').classList.contains('language-javascript'));
  assert.equal(rows[0].querySelector('.token.keyword').textContent, 'const');
  const templateText = row => [...row.querySelectorAll('.line-code > .token.template-string')].map(span => span.textContent).join('');
  assert.equal(templateText(rows[0]), '`hello');
  assert.equal(templateText(rows[1]), 'world`', 'a multi-line string stays coloured on its second line');
  assert.equal(rows[1].querySelector('.token.comment').textContent, '// <script>');
  assert.equal(doc.querySelector('script'), null);
  assert.equal(rows[2].querySelector('.token.function').textContent, 'run');
  assert.equal(rows[2].querySelector('.line-number').textContent, '3');
  assert.equal([...rows].map(row => row.querySelector('.line-code').textContent).join('\n'), 'const greeting = `hello\nworld`; // <script>\nfunction run() { return 42; }');

  const plain = new JSDOM(context.lines('a <b> c\n', 'readme.txt')).window.document;
  assert.equal(plain.querySelector('.line-code').textContent, 'a <b> c');
  assert.equal(plain.querySelector('.token'), null);
});

test('CSV tables and Jupyter notebooks render as previews, safely', async () => {
  const script = await fs.readFile(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const element = { addEventListener() {} };
  const { marked, markedHighlight, DOMPurify, syntaxHighlighter, createElement, createTextNode } = await markdownEnvironment();
  const context = {
    document: { querySelector: () => element, querySelectorAll: () => [], addEventListener() {}, createElement, createTextNode },
    window: { addEventListener() {} }, location: { pathname: '/' },
    fetch: () => new Promise(() => {}), setInterval() {}, URL, URLSearchParams, marked, markedHighlight, DOMPurify, syntaxHighlighter
  };
  vm.createContext(context);
  vm.runInContext(`${script}\nglobalThis.table = tablePreview; globalThis.notebook = notebookPreview; globalThis.parse = parseDelimited;`, context);

  const parsed = context.parse('name,note\r\n"Smith, J","said ""hi""\nthen left"\nDoe,<b>x</b>\n', ',', 100);
  assert.deepEqual(JSON.parse(JSON.stringify(parsed.rows)), [['name', 'note'], ['Smith, J', 'said "hi"\nthen left'], ['Doe', '<b>x</b>']]);
  const table = new JSDOM(context.table('a\tb\n1\t2\n', 'data.tsv')).window.document;
  assert.deepEqual([...table.querySelectorAll('thead th')].map(th => th.textContent), ['#', 'a', 'b']);
  assert.deepEqual([...table.querySelectorAll('tbody td')].map(td => td.textContent), ['1', '1', '2']);
  const escaped = new JSDOM(context.table('h\n<script>alert(1)</script>\n', 'x.csv')).window.document;
  assert.equal(escaped.querySelector('script'), null);
  const many = new JSDOM(context.table(Array.from({ length: 1500 }, (_, i) => `r${i}`).join('\n'), 'big.csv')).window.document;
  assert.equal(many.querySelectorAll('tbody tr').length, 1000);
  assert.match(many.querySelector('.panel-note').textContent, /first 1,000 rows/);

  const nb = JSON.stringify({
    metadata: { kernelspec: { language: 'python' } },
    cells: [
      { cell_type: 'markdown', source: ['# Title\n', '<img src=x onerror=alert(1)>'] },
      { cell_type: 'code', execution_count: 3, source: 'print("hi")', outputs: [
        { output_type: 'stream', name: 'stdout', text: ['hi\n'] },
        { output_type: 'display_data', data: { 'image/png': 'iVBORw0KGgo=\n', 'text/plain': ['<Figure>'] } },
        { output_type: 'execute_result', data: { 'text/html': ['<script>alert(1)</script>'] } },
        { output_type: 'error', ename: 'ValueError', evalue: 'bad', traceback: ['\u001b[31mValueError\u001b[0m: bad'] }
      ] }
    ]
  });
  const doc = new JSDOM(context.notebook(nb, { owner: 'o', repo: 'r' }, 'n.ipynb')).window.document;
  assert.equal(doc.querySelector('.nb-markdown h2').textContent, 'Title');
  assert.equal(doc.querySelector('[onerror]'), null);
  assert.equal(doc.querySelector('script'), null);
  assert.equal(doc.querySelector('.nb-prompt').textContent, 'In [3]:');
  assert.equal(doc.querySelector('.nb-input .token.string').textContent, '"hi"');
  assert.equal(doc.querySelector('.nb-output').textContent, 'hi\n');
  assert.equal(doc.querySelector('.nb-image img').getAttribute('src'), 'data:image/png;base64,iVBORw0KGgo=');
  assert.match(doc.querySelector('.nb-note').textContent, /HTML output is not shown/);
  assert.equal(doc.querySelector('.nb-stderr').textContent, 'ValueError: bad');
  assert.equal(context.notebook('not json', null, 'x.ipynb'), null);
});

test('saving a settings group sends only the edited inputs, not the "Use default" links', () => {
  const source = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const body = source.slice(source.indexOf('function changedSettings(form) {'), source.indexOf('function flash(form'));
  const settings = [{ key: 'MAX_REPOSITORIES', type: 'int', value: 222 }, { key: 'MAX_ASSETS', type: 'int', value: 30 }];
  const changedSettings = new Function('state', `${body}; return changedSettings;`)({ admin: { settings: { settings } } });
  const input = (key, value) => ({ dataset: { key }, value, type: 'number' });
  // The page selects only form fields; a reset link with its own data-reset attribute is never included.
  const fields = [input('MAX_REPOSITORIES', '150'), input('MAX_ASSETS', '30')];
  const form = { querySelectorAll: selector => (/^input\[data-key\]/.test(selector) ? fields : [...fields, { dataset: { key: 'MAX_REPOSITORIES' }, value: '', type: 'button' }]) };
  assert.deepEqual(changedSettings(form), { MAX_REPOSITORIES: '150' });
  assert.match(source, /class="link-button setting-reset" data-reset="\$\{setting\.key\}"/);
  assert.doesNotMatch(source, /setting-reset" data-key=/);
});
