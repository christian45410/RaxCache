'use strict';

// Talking to GitHub: API requests, release downloads, cloning, wikis and issues.
const { createReadStream, createWriteStream } = require('node:fs');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { pipeline } = require('node:stream/promises');
const { Readable, Transform } = require('node:stream');
const { randomUUID, createHash } = require('node:crypto');
const { MAX_EXTRA_BRANCHES, MAX_EXTRA_TAGS, MAX_REPO_KIB, MIB, config, fileSizeError, live, releaseSizeError } = require('./config');

const execFileAsync = promisify(execFile);
function parseRepo(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('Enter a full GitHub repository URL.'); }
  if (url.protocol !== 'https:' || url.hostname.toLowerCase() !== 'github.com' || url.port || url.username || url.password || url.search || url.hash) {
    throw new Error('Use an https://github.com/owner/repository URL.');
  }
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts.length !== 2 || !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38})$/.test(parts[0]) ||
      !/^[a-zA-Z0-9_.-]{1,100}$/.test(parts[1])) {
    throw new Error('Use a repository URL without extra path segments.');
  }
  const repo = parts[1].replace(/\.git$/i, '');
  if (!repo || repo === '.' || repo === '..') throw new Error('Invalid repository name.');
  return { owner: parts[0].toLowerCase(), repo: repo.toLowerCase() };
}

function allowedDownload(url) {
  const host = url.hostname.toLowerCase();
  return url.protocol === 'https:' && !url.port && !url.username && !url.password &&
    (host === 'api.github.com' || host === 'github.com' || host === 'codeload.github.com' ||
     host === 'githubusercontent.com' || host.endsWith('.githubusercontent.com'));
}

async function githubFetch(input, headers, signal) {
  let url = new URL(input);
  for (let redirects = 0; redirects < 8; redirects++) {
    if (!allowedDownload(url)) throw new Error('GitHub returned an unsafe download URL.');
    const requestHeaders = { 'User-Agent': 'raxcache', ...headers };
    if (live.GITHUB_TOKEN && url.hostname.toLowerCase() === 'api.github.com') requestHeaders.Authorization = `Bearer ${live.GITHUB_TOKEN}`;
    const response = await fetch(url, { headers: requestHeaders, redirect: 'manual', signal });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      if (!location) throw new Error('GitHub returned a redirect without a location.');
      url = new URL(location, url);
      continue;
    }
    if (!response.ok) {
      const reason = response.status === 403 || response.status === 429
        ? ' GitHub may have rate-limited this request.'
        : '';
      throw Object.assign(new Error(`GitHub request failed (${response.status}).${reason}`), { status: response.status });
    }
    return response;
  }
  throw new Error('Too many GitHub redirects.');
}

async function api(url) {
  const signal = AbortSignal.timeout(live.GITHUB_API_TIMEOUT);
  try {
    const response = await githubFetch(url, { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }, signal);
    return await response.json();
  } catch (error) {
    if (signal.aborted && (error === signal.reason || error.name === 'AbortError' || error.cause === signal.reason)) {
      throw new Error(`GitHub API request timed out after ${live.GITHUB_API_TIMEOUT / 1000} seconds. Increase GITHUB_API_TIMEOUT_SECONDS or try again.`, { cause: error });
    }
    throw error;
  }
}

async function download(url, destination, maxBytes = live.MAX_DOWNLOAD, limitMessage = fileSizeError(), onProgress = () => {}) {
  const signal = AbortSignal.timeout(live.GITHUB_DOWNLOAD_TIMEOUT);
  try {
    const response = await githubFetch(url, { Accept: 'application/vnd.github+json' }, signal);
    const length = Number(response.headers.get('content-length'));
    if (length > maxBytes) throw new Error(limitMessage);
    const rawLength = response.headers.get('content-length');
    const encoding = response.headers.get('content-encoding');
    const totalBytes = rawLength !== null && Number.isSafeInteger(length) && length >= 0 && (!encoding || encoding === 'identity') ? length : null;
    let total = 0;
    onProgress(total, totalBytes);
    const limiter = new Transform({
      transform(chunk, encoding, callback) {
        total += chunk.length;
        if (total > maxBytes) return callback(new Error(limitMessage));
        onProgress(total, totalBytes);
        callback(null, chunk);
      }
    });
    if (!response.body) throw new Error('GitHub returned an empty download response.');
    await pipeline(Readable.fromWeb(response.body), limiter, createWriteStream(destination, { flags: 'wx' }), { signal });
    return total;
  } catch (error) {
    if (signal.aborted && (error === signal.reason || error.name === 'AbortError' || error.cause === signal.reason)) {
      throw new Error(`GitHub release download timed out after ${live.GITHUB_DOWNLOAD_TIMEOUT / 1000} seconds. Increase GITHUB_DOWNLOAD_TIMEOUT_SECONDS or try again.`, { cause: error });
    }
    throw error;
  }
}

const CLONE_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_LFS_SKIP_SMUDGE: '1' };

function runGitNetwork(args, label, { quiet = false } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...CLONE_ENV };
    const child = spawn('git', ['-c', 'core.hooksPath=', '-c', 'core.longpaths=true', '-c', 'safe.directory=*', ...args], { env, windowsHide: true });
    let error = '';
    let output = '';
    let timedOut = false;
    const timeout = setTimeout(() => { timedOut = true; child.kill(); }, 15 * 60 * 1000);
    child.stdout.on('data', chunk => { if (output.length < 8 * MIB) output += chunk.toString(); });
    child.stderr.on('data', chunk => { error = (error + chunk.toString()).slice(-4000); });
    child.on('error', err => { clearTimeout(timeout); reject(err); });
    child.on('close', code => {
      clearTimeout(timeout);
      if (code === 0 && !timedOut) return resolve(output);
      if (!quiet) console.error(`Git ${label} failed: ${error.trim() || `exit ${code}`}`);
      reject(new Error(timedOut ? `Git ${label} timed out.` : `Git ${label} failed. See server logs.`));
    });
  });
}

// Lists remote branches and tags, newest-looking tags first, capped to keep snapshots bounded.
async function remoteRefs(url, defaultBranch) {
  const output = await runGitNetwork(['ls-remote', '--heads', '--tags', '--sort=-v:refname', '--', url], 'ls-remote');
  const branches = [];
  const tags = [];
  for (const line of output.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!sha || !ref || ref.endsWith('^{}') || !/^[a-f0-9]{40,64}$/.test(sha)) continue;
    if (!/^refs\/(heads|tags)\/[^\s\\:~^?*[]+$/.test(ref) || ref.includes('..') || ref.includes('@{')) continue;
    if (ref.startsWith('refs/heads/')) { if (ref !== `refs/heads/${defaultBranch}`) branches.push({ ref, sha }); }
    else tags.push({ ref, sha });
  }
  branches.sort((a, b) => a.ref.localeCompare(b.ref));
  return { branches: branches.slice(0, MAX_EXTRA_BRANCHES), tags: tags.slice(0, MAX_EXTRA_TAGS) };
}

function refsFingerprint(refs) {
  return createHash('sha256').update(JSON.stringify(refs)).digest('hex');
}

async function clone(url, destination, options = {}) {
  const depth = options.fullHistory ? [] : ['--depth', '1'];
  await runGitNetwork(['clone', ...depth, ...(options.branch ? ['--branch', options.branch] : []), '--no-tags', '--', url, destination], 'clone');
  if (!options.allRefs) return;
  const refs = options.refs || await remoteRefs(url, options.branch || '');
  const specs = [...refs.branches, ...refs.tags].map(item => `+${item.ref}:${item.ref}`);
  for (let i = 0; i < specs.length; i += 40) {
    await runGitNetwork(['-C', destination, 'fetch', ...depth, '--no-tags', 'origin', ...specs.slice(i, i + 40)], 'fetch');
  }
}

async function head(dir) {
  const result = await execFileAsync('git', ['-C', dir, 'rev-parse', 'HEAD'], { windowsHide: true });
  return result.stdout.trim();
}

async function remoteInfo(owner, repo, getApi = api, releaseCount = 3) {
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const [info, releases] = await Promise.all([getApi(base), getApi(`${base}/releases?per_page=${releaseCount}`)]);
  if (info.private) throw Object.assign(new Error('Only public repositories are supported.'), { removedReason: 'private' });
  if (!Array.isArray(releases)) throw new Error('GitHub returned an invalid release list.');
  if (Number.isFinite(info.size) && info.size > MAX_REPO_KIB) throw new Error('Repository exceeds the 1 GiB GitHub size estimate limit.');
  const recent = releases.slice(0, releaseCount);
  const indexed = recent.flatMap((release, releaseIndex) => (release.assets || []).map((asset, assetIndex) => ({
    asset, releaseIndex, assetIndex
  })));
  const selected = indexed.length > live.MAX_ASSETS
    ? new Set(indexed.slice().sort((a, b) => {
      const aTime = Date.parse(a.asset.created_at);
      const bTime = Date.parse(b.asset.created_at);
      return (Number.isFinite(bTime) ? bTime : 0) - (Number.isFinite(aTime) ? aTime : 0) ||
        a.releaseIndex - b.releaseIndex || b.assetIndex - a.assetIndex;
    }).slice(0, live.MAX_ASSETS))
    : new Set(indexed);
  const filtered = recent.map((release, releaseIndex) => {
    const assets = indexed.filter(item => item.releaseIndex === releaseIndex && selected.has(item)).map(item => item.asset);
    const omittedAssets = (release.assets || []).length - assets.length;
    return { ...release, assets, ...(omittedAssets ? { omittedAssets } : {}) };
  });
  const assets = filtered.flatMap(release => release.assets);
  if (assets.some(asset => Number.isFinite(asset.size) && asset.size > live.MAX_DOWNLOAD)) throw new Error(fileSizeError());
  if (assets.reduce((sum, asset) => sum + (Number.isFinite(asset.size) ? asset.size : 0), 0) > live.MAX_RELEASE_DOWNLOADS) throw new Error(releaseSizeError());
  const commit = await getApi(`${base}/commits/${encodeURIComponent(info.default_branch)}`);
  if (!/^[a-f0-9]{40,64}$/i.test(commit.sha || '')) throw new Error('GitHub returned an invalid branch commit.');
  return { info, releases: filtered, sha: commit.sha };
}

function fingerprint(sha, releases, info) {
  const value = releases.map(release => ({
    id: release.id, name: release.name, tag: release.tag_name, body: release.body,
    published: release.published_at, updated: release.updated_at, prerelease: release.prerelease,
    ...(release.omittedAssets ? { omittedAssets: release.omittedAssets } : {}),
    assets: (release.assets || []).map(asset => ({
      id: asset.id, name: asset.name, size: asset.size, updated: asset.updated_at
    }))
  }));
  const details = {
    fullName: info.full_name, description: info.description, url: info.html_url,
    branch: info.default_branch, language: info.language, license: info.license?.spdx_id || null
  };
  return createHash('sha256').update(JSON.stringify({ sha, details, releases: value })).digest('hex');
}

function matchesLegacy(snapshot, remote, sha) {
  if (sha !== remote.sha || snapshot.branch !== remote.info.default_branch ||
      snapshot.fullName !== remote.info.full_name || snapshot.description !== remote.info.description ||
      snapshot.url !== remote.info.html_url || snapshot.language !== remote.info.language ||
      snapshot.license !== (remote.info.license?.spdx_id || null) ||
      snapshot.releases.length !== remote.releases.length) return false;
  return snapshot.releases.every((old, i) => {
    const release = remote.releases[i];
    const assets = release.assets || [];
    return old.tag === release.tag_name && old.name === (release.name || release.tag_name) &&
      old.body === (release.body || '') && old.publishedAt === release.published_at &&
      old.prerelease === release.prerelease && (old.omittedAssets || 0) === (release.omittedAssets || 0) && old.downloads.length === assets.length + 1 &&
      assets.every((asset, j) => old.downloads[j + 1].name === asset.name && old.downloads[j + 1].size === asset.size);
  });
}

// Returns the wiki's HEAD commit, or '' when the repository has no wiki.
async function wikiHead(owner, repo) {
  try {
    const out = await runGitNetwork(['ls-remote', '--', `https://github.com/${owner}/${repo}.wiki.git`, 'HEAD'], 'wiki check', { quiet: true });
    return (out.match(/^([a-f0-9]{40,64})\s+HEAD/m) || [])[1] || '';
  } catch { return ''; }
}

async function cloneWiki(url, destination, fullHistory) {
  await runGitNetwork(['clone', ...(fullHistory ? [] : ['--depth', '1']), '--no-tags', '--', url, destination], 'wiki clone');
}

// GitHub answers 410 when a repository has issues turned off; treat that as "no issues", not as a failure.
const issuesDisabled = error => error?.status === 410;

async function issuesFingerprint(owner, repo, getApi) {
  let latest;
  try { [latest] = await getApi(`https://api.github.com/repos/${owner}/${repo}/issues?state=all&sort=updated&direction=desc&per_page=1`); }
  catch (error) { if (!issuesDisabled(error)) throw error; }
  return { latestUpdate: latest?.updated_at || null, latestId: latest?.id || null };
}

async function fetchIssues(owner, repo, getApi, job = {}) {
  const base = `https://api.github.com/repos/${owner}/${repo}`;
  const issues = [];
  issues.warning = null;
  for (let page = 1; issues.length < config.MAX_ISSUES; page++) {
    let batch;
    try { batch = await getApi(`${base}/issues?state=all&sort=updated&direction=desc&per_page=100&page=${page}`); }
    catch (error) {
      if (issuesDisabled(error)) return issues;
      // Keep what was already fetched (the most recently updated issues) rather than losing everything.
      if (!issues.length) throw error;
      issues.warning = `Only the ${issues.length} most recently updated issues and pull requests were saved: ${error.message}`;
      break;
    }
    if (!Array.isArray(batch)) throw new Error('GitHub returned an invalid issue list.');
    for (const item of batch) {
      if (issues.length >= config.MAX_ISSUES) break;
      issues.push({
        number: item.number, title: String(item.title || ''), state: item.state, isPullRequest: Boolean(item.pull_request),
        merged: Boolean(item.pull_request?.merged_at), user: item.user?.login || 'ghost', labels: (item.labels || []).map(label => ({ name: label.name, color: /^[0-9a-f]{6}$/i.test(label.color || '') ? label.color : '8b949e' })),
        createdAt: item.created_at, updatedAt: item.updated_at, closedAt: item.closed_at || null, body: String(item.body || ''), commentCount: item.comments || 0, comments: []
      });
    }
    job.message = `Caching issues and pull requests for ${owner}/${repo} (${issues.length})…`;
    if (batch.length < 100) break;
  }
  const byNumber = new Map(issues.map(item => [item.number, item]));
  // Newest comments first, so they belong to the recently updated issues kept above. Comments on older issues are
  // skipped, so the number of pages is capped: busy repositories have far more comments than any snapshot keeps.
  const wanted = Math.min(config.MAX_ISSUE_COMMENTS, issues.reduce((sum, item) => sum + item.commentCount, 0));
  const maxPages = Math.ceil(config.MAX_ISSUE_COMMENTS / 100) + 10;
  let saved = 0;
  for (let page = 1; saved < wanted && page <= maxPages; page++) {
    let batch;
    try { batch = await getApi(`${base}/issues/comments?sort=updated&direction=desc&per_page=100&page=${page}`); }
    catch (error) {
      issues.warning = `Some comments were not saved: ${error.message}`;
      break;
    }
    if (!Array.isArray(batch)) break;
    for (const comment of batch) {
      const number = Number(String(comment.issue_url || '').split('/').pop());
      const issue = byNumber.get(number);
      if (!issue || saved >= wanted || issue.comments.length >= issue.commentCount) continue;
      issue.comments.push({ user: comment.user?.login || 'ghost', createdAt: comment.created_at, body: String(comment.body || '') });
      saved++;
    }
    job.message = `Caching issue comments for ${owner}/${repo} (${saved})…`;
    if (batch.length < 100) break;
  }
  for (const issue of issues) issue.comments.sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  return issues;
}

module.exports = { CLONE_ENV, allowedDownload, api, clone, cloneWiki, download, execFileAsync, fetchIssues, fingerprint, githubFetch, head, issuesFingerprint, matchesLegacy, parseRepo, refsFingerprint, remoteInfo, remoteRefs, runGitNetwork, wikiHead };
