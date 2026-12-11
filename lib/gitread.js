'use strict';

// Reading cached snapshots with Git: branches, files, search, compare, wikis, issues, clone/ZIP serving.
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { httpError, sendJson } = require('./util');
const { MAX_PREVIEW, MIB, config } = require('./config');
const { checkRelative, inventorySnapshot, metadata, readIntegrity, readStatus, repoDir, resolveFile, snapshotDir, validSnapshotId, visibilityOf } = require('./storage');

// Runs a read-only git command against a cached snapshot. Resolves with stdout; `allowExit` lists
// non-zero exit codes that still count as success (git diff exits 1 when files differ).
function gitRun(dir, args, { encoding = 'utf8', maxBuffer = 16 * MIB, timeout = 60 * 1000, allowExit = [] } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', ['-c', 'safe.directory=*', '-c', 'core.hooksPath=', '-c', 'core.quotePath=false', ...(dir ? ['-C', dir] : []), ...args], {
      env: { ...process.env, ...GIT_SERVE_ENV }, windowsHide: true, encoding, maxBuffer, timeout
    }, (error, stdout) => {
      if (!error || allowExit.includes(error.code)) return resolve(stdout);
      reject(Object.assign(new Error(`git ${args[0]} failed.`), { gitError: true, cause: error }));
    });
  });
}

async function hasGit(dir) {
  try { return (await fs.lstat(path.join(dir, '.git'))).isDirectory(); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

async function commitInfo(dir, ref = 'HEAD') {
  const out = await gitRun(dir, ['log', '-1', '--format=%H%x00%an%x00%aI%x00%s', ref, '--']);
  const [sha, author, date, message] = out.replace(/\n$/, '').split('\0');
  return sha ? { sha, author, date, message } : null;
}

const GIT_SERVE_ENV = { GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' };
const MAX_GIT_SERVES = 4;
let activeGitServes = 0;

async function snapshotGitDir(owner, repo, version) {
  const dir = path.join(snapshotDir(owner, repo, version), 'files');
  try {
    if (!(await fs.lstat(path.join(dir, '.git'))).isDirectory()) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  } catch (error) {
    if (error.code === 'ENOENT') throw Object.assign(new Error('This snapshot has no Git data to serve.'), { code: 'ENOENT' });
    throw error;
  }
  return dir;
}

function gitServe(args, dir, res, headers, { input, protocol, prefix = '' } = {}) {
  if (activeGitServes >= MAX_GIT_SERVES) return sendJson(res, 503, { error: 'The archive is busy. Please try again later.' });
  activeGitServes++;
  const env = { ...process.env, ...GIT_SERVE_ENV, ...(protocol ? { GIT_PROTOCOL: protocol } : {}) };
  const child = spawn('git', ['-c', 'safe.directory=*', '-c', 'core.hooksPath=', '-C', dir, ...args], { env, windowsHide: true });
  let stderr = '';
  let started = false;
  const timeout = setTimeout(() => child.kill(), 15 * 60 * 1000);
  const stop = () => { if (child.exitCode === null) child.kill(); };
  res.on('close', stop);
  child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
  child.stdout.on('data', chunk => {
    if (!started) { started = true; res.writeHead(200, headers); if (prefix) res.write(prefix); }
    if (!res.write(chunk)) { child.stdout.pause(); res.once('drain', () => child.stdout.resume()); }
  });
  if (input) {
    input.on('error', () => stop());
    child.stdin.on('error', () => {});
    input.pipe(child.stdin);
  } else child.stdin.end();
  child.on('error', error => { console.error('Git serve failed:', error); });
  child.on('close', code => {
    clearTimeout(timeout);
    activeGitServes--;
    res.off('close', stop);
    if (code !== 0) console.error(`git ${args[0]} failed: ${stderr.trim() || `exit ${code}`}`);
    if (!started) return code === 0 ? (res.writeHead(200, headers), res.end(prefix)) : sendJson(res, 500, { error: 'Git could not read this snapshot. See server logs.' });
    if (code !== 0) return res.destroy(new Error('git failed'));
    res.end();
  });
}

function pktLine(text) {
  return `${(text.length + 4).toString(16).padStart(4, '0')}${text}`;
}

async function normalizeVersion(owner, repo, version) {
  if (!version || version === 'latest') return undefined;
  if (!validSnapshotId(version)) throw new Error('Invalid snapshot identifier.');
  try {
    const latest = await metadata(owner, repo);
    if (latest.id === version) return undefined;
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  return version;
}

async function listRefs(dir) {
  if (!await hasGit(dir)) return { branches: [], tags: [] };
  const out = await gitRun(dir, ['for-each-ref', '--format=%(refname)%00%(objectname)%00%(creatordate:iso-strict)', 'refs/heads', 'refs/tags']);
  const branches = [];
  const tags = [];
  for (const line of out.split('\n')) {
    const [ref, sha, date] = line.split('\0');
    if (!ref || !sha) continue;
    const item = { ref, name: ref.replace(/^refs\/(heads|tags)\//, ''), sha, date: date || null };
    (ref.startsWith('refs/heads/') ? branches : tags).push(item);
  }
  tags.sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.name.localeCompare(a.name));
  return { branches, tags };
}

// Returns null for the default branch (served from the verified working tree) or a validated ref/commit.
async function resolveRef(dir, ref, defaultBranch) {
  if (!ref) return null;
  if (/^[a-f0-9]{40}$/.test(ref)) {
    if (!await hasGit(dir)) throw httpError(404, 'Commit not found in this snapshot.');
    const type = await gitRun(dir, ['cat-file', '-t', ref]).catch(() => '');
    if (type.trim() !== 'commit') throw httpError(404, 'Commit not found in this snapshot.');
    const headSha = (await gitRun(dir, ['rev-parse', 'HEAD'])).trim();
    return headSha === ref ? null : ref;
  }
  if (!/^refs\/(heads|tags)\/[^\s\\:~^?*[]+$/.test(ref) || ref.includes('..') || ref.includes('@{')) throw new Error('Invalid branch or tag.');
  if (ref === `refs/heads/${defaultBranch}`) return null;
  const { branches, tags } = await listRefs(dir);
  if (![...branches, ...tags].some(item => item.ref === ref)) throw httpError(404, 'Branch or tag not found in this snapshot.');
  return ref;
}

function parseLsTree(out) {
  return out.split('\0').filter(Boolean).map(line => {
    const tab = line.indexOf('\t');
    const [mode, type, object, size] = line.slice(0, tab).split(/\s+/);
    return { mode, type, object, size: size === '-' ? null : Number(size), path: line.slice(tab + 1) };
  });
}

async function gitEntry(dir, ref, relative) {
  if (!relative) return { type: 'tree' };
  const [entry] = parseLsTree(await gitRun(dir, ['ls-tree', '-z', '-l', ref, '--', relative]));
  if (!entry || entry.path !== relative) throw Object.assign(new Error('Not found.'), { code: 'ENOENT' });
  return entry;
}

function sanitizeSubmoduleUrl(value, owner, repo) {
  let text = String(value || '').trim();
  const scp = text.match(/^git@([a-z0-9.-]+):(.+)$/i);
  if (scp) text = `https://${scp[1]}/${scp[2]}`;
  let url;
  try { url = new URL(text, `https://github.com/${owner}/${repo}/`); } catch { return null; }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
  return url.href.replace(/\.git$/, '');
}

async function submodules(dir, treeish, relative, owner, repo) {
  if (!await hasGit(dir)) return new Map();
  let entries;
  try { entries = parseLsTree(await gitRun(dir, ['ls-tree', '-z', treeish, '--', relative ? `${relative}/` : '.'])); }
  catch { return new Map(); }
  const links = entries.filter(entry => entry.type === 'commit');
  if (!links.length) return new Map();
  const urls = new Map();
  const config = await gitRun(dir, ['config', '-z', '--blob', `${treeish}:.gitmodules`, '--get-regexp', '^submodule\\..*\\.(path|url)$'], { allowExit: [1] }).catch(() => '');
  const byName = new Map();
  for (const item of config.split('\0').filter(Boolean)) {
    const newline = item.indexOf('\n');
    const key = item.slice(0, newline);
    const value = item.slice(newline + 1);
    const match = key.match(/^submodule\.(.+)\.(path|url)$/);
    if (!match) continue;
    const record = byName.get(match[1]) || {};
    record[match[2]] = value;
    byName.set(match[1], record);
  }
  for (const record of byName.values()) if (record.path) urls.set(record.path, record.url);
  const result = new Map();
  for (const link of links) {
    const url = sanitizeSubmoduleUrl(urls.get(link.path), owner, repo);
    let archived = null;
    const gh = url && url.match(/^https:\/\/github\.com\/([a-z0-9-]+)\/([a-z0-9_.-]+?)\/?$/i);
    if (gh) {
      try {
        const [o, r] = [gh[1].toLowerCase(), gh[2].toLowerCase()];
        await fs.access(path.join(repoDir(o, r), 'snapshot.json'));
        if (visibilityOf(await readStatus(o, r)) === 'public') archived = `/repo/${o}/${r}`;
      } catch { /* not archived */ }
    }
    result.set(path.posix.basename(link.path), { commit: link.object, url, archived });
  }
  return result;
}

function lfsPointer(buffer) {
  if (buffer.length > 1024) return null;
  const text = buffer.toString('utf8');
  if (!text.startsWith('version https://git-lfs.github.com/spec/v1')) return null;
  const oid = text.match(/^oid sha256:([a-f0-9]{64})$/m);
  const size = text.match(/^size (\d+)$/m);
  return oid && size ? { oid: oid[1], size: Number(size[1]) } : null;
}

async function walkFiles(root, limit) {
  const paths = [];
  let truncated = false;
  async function visit(relative) {
    if (truncated) return;
    const entries = await fs.readdir(path.join(root, ...relative.split('/').filter(Boolean)), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name.toLowerCase() === '.git') continue;
      const next = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) await visit(next);
      else if (entry.isFile()) { if (paths.length >= limit) { truncated = true; return; } paths.push(next); }
    }
  }
  await visit('');
  return { paths, truncated };
}

function streamGitSearch(dir, treeish, query, limit) {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-c', 'safe.directory=*', '-c', 'core.quotePath=false', '-C', dir, 'grep', '-z', '-n', '-I', '-i', '-F', '--no-color', '--max-count=10', '-e', query, treeish, '--'], {
      env: { ...process.env, ...GIT_SERVE_ENV }, windowsHide: true
    });
    const results = [];
    let buffer = '';
    let truncated = false;
    let done = false;
    const prefix = `${treeish}:`;
    const timer = setTimeout(() => { truncated = true; child.kill(); }, 20 * 1000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (done) return;
      buffer += chunk;
      let newline;
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        const [file, number, ...rest] = line.split('\0');
        if (!file || !number) continue;
        results.push({ path: file.startsWith(prefix) ? file.slice(prefix.length) : file, line: Number(number), text: rest.join('\0').slice(0, 300) });
        if (results.length >= limit) { truncated = true; done = true; child.kill(); break; }
      }
    });
    child.on('error', error => { clearTimeout(timer); reject(error); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code === 0 || code === 1 || done || truncated) return resolve({ results, truncated });
      reject(new Error('Search failed. See server logs.'));
    });
  });
}

async function manifestFiles(dir) {
  const integrity = await readIntegrity(dir);
  const entries = integrity?.entries || await inventorySnapshot(dir);
  const map = new Map();
  for (const entry of entries) {
    if (!entry.path.startsWith('files/') || entry.type === 'directory') continue;
    map.set(entry.path.slice(6), entry.type === 'symlink' ? `symlink:${entry.target}` : entry.sha256);
  }
  return map;
}

async function compareSnapshots(owner, repo, from, to) {
  const [left, right] = await Promise.all([manifestFiles(snapshotDir(owner, repo, from)), manifestFiles(snapshotDir(owner, repo, to))]);
  const changes = [];
  for (const [file, sha] of right) {
    if (!left.has(file)) changes.push({ path: file, status: 'added' });
    else if (left.get(file) !== sha) changes.push({ path: file, status: 'modified' });
  }
  for (const file of left.keys()) if (!right.has(file)) changes.push({ path: file, status: 'removed' });
  changes.sort((a, b) => a.path.localeCompare(b.path));
  const [fromMeta, toMeta] = await Promise.all([metadata(owner, repo, from), metadata(owner, repo, to)]);
  const fromTags = new Set(fromMeta.releases.map(r => r.tag));
  const toTags = new Set(toMeta.releases.map(r => r.tag));
  return {
    from: { cachedAt: fromMeta.cachedAt, commit: fromMeta.commit || null },
    to: { cachedAt: toMeta.cachedAt, commit: toMeta.commit || null },
    files: changes.slice(0, 5000), truncated: changes.length > 5000,
    summary: { added: changes.filter(c => c.status === 'added').length, removed: changes.filter(c => c.status === 'removed').length, modified: changes.filter(c => c.status === 'modified').length },
    releases: { added: [...toTags].filter(t => !fromTags.has(t)), removed: [...fromTags].filter(t => !toTags.has(t)) }
  };
}

async function fileDiff(owner, repo, from, to, relative) {
  checkRelative(relative);
  const sides = [];
  for (const version of [from, to]) {
    try {
      const file = await resolveFile(owner, repo, relative, version);
      const stat = await fs.stat(file);
      if (!stat.isFile()) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      if (stat.size > MAX_PREVIEW) return { tooLarge: true };
      sides.push(file);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      sides.push(null);
    }
  }
  if (!sides[0] && !sides[1]) throw Object.assign(new Error('Not found.'), { code: 'ENOENT' });
  const out = await gitRun(null, ['diff', '--no-index', '--no-color', '--no-ext-diff', '-U3', '--', sides[0] || '/dev/null', sides[1] || '/dev/null'], { allowExit: [1], maxBuffer: 8 * MIB });
  if (/^Binary files /m.test(out) && !out.includes('\n@@')) return { binary: true };
  const start = out.indexOf('\n@@');
  return { diff: start === -1 ? (out.startsWith('@@') ? out : '') : out.slice(start + 1) };
}

const WIKI_FORMATS = { md: 'markdown', markdown: 'markdown', mdown: 'markdown', mkdn: 'markdown', mediawiki: 'text', wiki: 'text', textile: 'text', rdoc: 'text', org: 'text', asciidoc: 'text', adoc: 'text', creole: 'text', pod: 'text', rst: 'text', txt: 'text' };

async function wikiPage(dir, name) {
  const root = path.join(dir, 'wiki');
  if (!await fs.stat(root).then(stat => stat.isDirectory(), () => false)) return { available: false, pages: [] };
  const { paths } = await walkFiles(root, 5000);
  const pages = paths.map(file => {
    const extension = file.includes('.') ? file.slice(file.lastIndexOf('.') + 1).toLowerCase() : '';
    return WIKI_FORMATS[extension] && !file.startsWith('_') && !file.includes('/_') ? { path: file, name: file.slice(0, file.length - extension.length - 1).split('/').pop().replace(/-/g, ' '), format: WIKI_FORMATS[extension] } : null;
  }).filter(Boolean).sort((a, b) => (a.name === 'Home' ? -1 : b.name === 'Home' ? 1 : a.name.localeCompare(b.name)));
  const wanted = name ? pages.find(page => page.path === name || page.name.toLowerCase() === name.toLowerCase().replace(/-/g, ' ')) : pages[0];
  if (name && !wanted) throw Object.assign(new Error('Not found.'), { code: 'ENOENT' });
  let page = null;
  if (wanted) {
    checkRelative(wanted.path);
    const file = path.join(root, ...wanted.path.split('/'));
    const stat = await fs.lstat(file);
    if (!stat.isFile()) throw new Error('Unsupported wiki page.');
    page = { ...wanted, content: stat.size > MAX_PREVIEW ? '' : await fs.readFile(file, 'utf8'), tooLarge: stat.size > MAX_PREVIEW };
  }
  let sidebar = '';
  const sidebarFile = paths.find(file => /^_Sidebar\.(md|markdown)$/i.test(file));
  if (sidebarFile) sidebar = (await fs.readFile(path.join(root, sidebarFile), 'utf8')).slice(0, 20000);
  return { available: true, pages: pages.map(({ path: file, name: title, format }) => ({ path: file, name: title, format })), page, sidebar };
}

async function issueList(dir, params) {
  let issues;
  try { issues = JSON.parse(await fs.readFile(path.join(dir, 'extras', 'issues.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return { available: false, issues: [], total: 0 }; throw error; }
  const number = Number(params.get('number'));
  if (params.has('number')) {
    const issue = issues.find(item => item.number === number);
    if (!issue) throw Object.assign(new Error('Not found.'), { code: 'ENOENT' });
    return { available: true, issue };
  }
  const state = ['open', 'closed'].includes(params.get('state')) ? params.get('state') : 'all';
  const type = ['issue', 'pr'].includes(params.get('type')) ? params.get('type') : 'all';
  const query = String(params.get('q') || '').trim().toLowerCase().slice(0, 200);
  const counts = { open: 0, closed: 0, issues: 0, pulls: 0, openIssues: 0, openPulls: 0 };
  for (const item of issues) {
    counts[item.state === 'open' ? 'open' : 'closed']++;
    counts[item.isPullRequest ? 'pulls' : 'issues']++;
    if (item.state === 'open') counts[item.isPullRequest ? 'openPulls' : 'openIssues']++;
  }
  // Open and closed totals for the current type and search, for the GitHub-style "Open / Closed" switch.
  const matching = issues.filter(item => (type === 'all' || (type === 'pr') === item.isPullRequest) &&
    (!query || item.title.toLowerCase().includes(query) || String(item.number) === query.replace(/^#/, '') || item.user.toLowerCase() === query));
  const shown = { open: matching.filter(item => item.state === 'open').length };
  shown.closed = matching.length - shown.open;
  const filtered = matching.filter(item => state === 'all' || item.state === state);
  const page = Math.max(Number(params.get('page')) || 1, 1);
  return {
    available: true, total: filtered.length, counts, shown, page, pageSize: 30,
    issues: filtered.slice((page - 1) * 30, page * 30).map(({ body, comments, ...item }) => ({ ...item, commentCount: comments.length }))
  };
}

module.exports = { GIT_SERVE_ENV, MAX_GIT_SERVES, WIKI_FORMATS, commitInfo, compareSnapshots, fileDiff, gitEntry, gitRun, gitServe, hasGit, issueList, lfsPointer, listRefs, manifestFiles, normalizeVersion, parseLsTree, pktLine, resolveRef, sanitizeSubmoduleUrl, snapshotGitDir, streamGitSearch, submodules, walkFiles, wikiPage };
