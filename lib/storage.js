'use strict';

// Snapshots on disk: paths, status files, SHA-256 manifests, deduplication, retention, listings and disk usage.
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { readJsonFile } = require('./util');
const { CACHE, config } = require('./config');

function repoDir(owner, repo) {
  if (!/^[a-z0-9][a-z0-9-]{0,38}$/.test(owner) ||
      !/^[a-z0-9_.-]{1,100}$/.test(repo) || repo === '.' || repo === '..') throw new Error('Invalid repository identifier.');
  return path.join(CACHE, owner, repo);
}

function snapshotDir(owner, repo, version) {
  const dir = repoDir(owner, repo);
  if (!version) return dir;
  if (!/^[a-f0-9-]{36}$/.test(version)) throw new Error('Invalid snapshot identifier.');
  return path.join(path.dirname(dir), '.history', repo, version);
}

function statusPath(owner, repo) {
  return path.join(path.dirname(repoDir(owner, repo)), '.status', `${repo}.json`);
}

async function readStatus(owner, repo) {
  try { return JSON.parse(await fs.readFile(statusPath(owner, repo), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
}

async function writeStatus(owner, repo, status) {
  const file = statusPath(owner, repo);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(status, null, 2), { flag: 'wx' });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function inventorySnapshot(dir) {
  const entries = [];
  async function visit(relative) {
    const full = path.join(dir, ...relative.split('/'));
    let stat;
    try { stat = await fs.lstat(full); }
    catch (error) {
      if (error.code === 'ENOENT' && ['files', 'downloads', 'wiki', 'extras'].includes(relative)) return;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      entries.push({ path: relative, type: 'symlink', target: await fs.readlink(full) });
    } else if (stat.isDirectory()) {
      entries.push({ path: relative, type: 'directory' });
      for (const name of (await fs.readdir(full)).sort()) {
        if (name.toLowerCase() !== '.git') await visit(`${relative}/${name}`);
      }
    } else if (stat.isFile()) {
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(full)) hash.update(chunk);
      entries.push({ path: relative, type: 'file', sha256: hash.digest('hex') });
    } else {
      throw new Error('Unsupported file type in snapshot integrity check.');
    }
  }
  await visit('files');
  await visit('downloads');
  await visit('wiki');
  await visit('extras');
  return entries;
}

async function readIntegrity(dir) {
  let data;
  try { data = JSON.parse(await fs.readFile(path.join(dir, 'integrity.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (data.format !== 1 || !Array.isArray(data.entries) || !['verified', 'mismatch', 'error'].includes(data.state)) {
    throw new Error('Invalid snapshot integrity manifest.');
  }
  return data;
}

async function writeIntegrity(dir, data) {
  const file = path.join(dir, 'integrity.json');
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(data), { flag: 'wx' });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true });
  }
}

async function checkIntegrity(dir, baselineAfterCache) {
  let manifest = await readIntegrity(dir);
  if (!manifest) {
    const entries = await inventorySnapshot(dir);
    if (!['files', 'downloads'].every(root => entries.some(entry => entry.path === root && entry.type === 'directory'))) {
      throw new Error('Cannot create an integrity baseline: snapshot directories are missing.');
    }
    manifest = {
      format: 1, baselineAt: new Date().toISOString(), baselineAfterCache,
      entries
    };
  }
  try {
    const actual = await inventorySnapshot(dir);
    const expected = new Map(manifest.entries.map(entry => [entry.path, JSON.stringify(entry)]));
    let mismatches = 0;
    for (const entry of actual) {
      if (expected.get(entry.path) !== JSON.stringify(entry)) mismatches++;
      expected.delete(entry.path);
    }
    mismatches += expected.size;
    const result = {
      ...manifest, state: mismatches ? 'mismatch' : 'verified',
      checkedAt: new Date().toISOString(), mismatches,
      fileCount: actual.filter(entry => entry.type === 'file').length
    };
    await writeIntegrity(dir, result);
    return result;
  } catch (error) {
    await writeIntegrity(dir, { ...manifest, state: 'error', checkedAt: new Date().toISOString() });
    throw error;
  }
}

function validSnapshotId(value) {
  return typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value);
}

function normalizeOptions(value = {}) {
  const releases = Number(value?.releases);
  const keep = Number(value?.maxSnapshots);
  return {
    // Older snapshots kept for this repository; null follows MAX_SNAPSHOTS, 0 keeps all of them.
    maxSnapshots: value?.maxSnapshots !== null && value?.maxSnapshots !== undefined && value?.maxSnapshots !== '' && Number.isSafeInteger(keep) && keep >= 0 && keep <= 1000 ? keep : null,
    fullHistory: value?.fullHistory === true, allRefs: value?.allRefs === true,
    releases: value?.releases !== null && value?.releases !== undefined && value?.releases !== '' && Number.isSafeInteger(releases) && releases >= 1 && releases <= 100 ? releases : null,
    wiki: typeof value?.wiki === 'boolean' ? value.wiki : null,
    issues: typeof value?.issues === 'boolean' ? value.issues : null
  };
}

// What a snapshot actually contains once per-repository choices fall back to the archive settings.
function effectiveContents(options) {
  return {
    fullHistory: options.fullHistory, allRefs: options.allRefs,
    releases: options.releases || config.MAX_RELEASES,
    wiki: options.wiki ?? config.CACHE_WIKIS,
    issues: options.issues ?? config.CACHE_ISSUES
  };
}

function savedContents(snapshot) {
  const options = normalizeOptions(snapshot.options);
  return snapshot.contents || { fullHistory: options.fullHistory, allRefs: options.allRefs, releases: 3, wiki: false, issues: false };
}

// Replaces files in a new snapshot with hard links to identical files in the current snapshot.
async function dedupeSnapshot(currentDir, newDir, newIntegrity) {
  const old = await readIntegrity(currentDir);
  if (!old || old.state !== 'verified') return 0;
  const bySha = new Map();
  for (const entry of old.entries) if (entry.type === 'file' && !bySha.has(entry.sha256)) bySha.set(entry.sha256, entry.path);
  let saved = 0;
  for (const entry of newIntegrity.entries) {
    if (entry.type !== 'file' || !bySha.has(entry.sha256)) continue;
    const source = path.join(currentDir, ...bySha.get(entry.sha256).split('/'));
    const target = path.join(newDir, ...entry.path.split('/'));
    try {
      const [sourceStat, targetStat] = await Promise.all([fs.lstat(source), fs.lstat(target)]);
      if (!sourceStat.isFile() || sourceStat.size !== targetStat.size || sourceStat.size === 0) continue;
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(source)) hash.update(chunk);
      if (hash.digest('hex') !== entry.sha256) continue;
      const temp = `${target}.${randomUUID()}.link`;
      await fs.link(source, temp);
      try { await fs.rename(temp, target); } catch (error) { await fs.rm(temp, { force: true }); throw error; }
      saved += sourceStat.size;
    } catch (error) {
      if (['EXDEV', 'EPERM', 'EACCES', 'ENOTSUP', 'EMLINK', 'ENOENT'].includes(error.code)) continue;
      throw error;
    }
  }
  return saved;
}

// Deletes the oldest saved snapshots beyond `keep` (0 keeps all). Returns the deleted snapshot ids.
async function pruneSnapshots(owner, repo, keep) {
  if (!(keep > 0)) return [];
  const saved = await versions(owner, repo);
  const removed = [];
  for (const old of saved.slice(keep)) {
    await fs.rm(snapshotDir(owner, repo, old.version), { recursive: true, force: true });
    removed.push(old.version);
  }
  return removed;
}

// The snapshot limit that applies to a repository: its own override, else the archive setting.
function snapshotLimit(options) {
  return normalizeOptions(options).maxSnapshots ?? config.MAX_SNAPSHOTS ?? 0;
}

async function metadata(owner, repo, version) {
  return JSON.parse(await fs.readFile(path.join(snapshotDir(owner, repo, version), 'snapshot.json'), 'utf8'));
}

async function versions(owner, repo) {
  const history = path.join(path.dirname(repoDir(owner, repo)), '.history', repo);
  let entries;
  try { entries = await fs.readdir(history, { withFileTypes: true }); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const result = [];
  for (const entry of entries.filter(item => item.isDirectory())) {
    result.push({ ...(await metadata(owner, repo, entry.name)), version: entry.name });
  }
  return result.sort((a, b) => b.cachedAt.localeCompare(a.cachedAt));
}

function visibilityOf(status) {
  return ['hidden', 'takedown'].includes(status.visibility) ? status.visibility : 'public';
}

async function listRepos({ includeAll = false } = {}) {
  await fs.mkdir(CACHE, { recursive: true });
  const owners = await fs.readdir(CACHE, { withFileTypes: true });
  const result = [];
  for (const owner of owners.filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))) {
    const repos = await fs.readdir(path.join(CACHE, owner.name), { withFileTypes: true });
    for (const repo of repos.filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))) {
      const snapshot = await metadata(owner.name, repo.name);
      const status = await readStatus(owner.name, repo.name);
      const visibility = visibilityOf(status);
      if (!includeAll && visibility !== 'public') continue;
      result.push({
        ...snapshot, ...(status.github || {}),
        ...(status.removed ? { removed: status.removed } : {}),
        ...(status.renamedTo ? { renamedTo: status.renamedTo } : {}),
        ...(includeAll ? { visibility, locked: Boolean(status.locked), statusOptions: normalizeOptions(status.options), takedown: status.takedown || null } : {})
      });
    }
  }
  return result.sort((a, b) => b.cachedAt.localeCompare(a.cachedAt));
}

async function resolveFile(owner, repo, relative = '', version) {
  const root = path.join(snapshotDir(owner, repo, version), 'files');
  const segments = relative ? relative.split('/') : [];
  if (segments.some(s => !s || s === '.' || s === '..' || s.toLowerCase() === '.git' || s.includes('\\') || s.includes(':') || s.includes('\0'))) {
    throw new Error('Invalid file path.');
  }
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    const info = await fs.lstat(current);
    if (info.isSymbolicLink()) throw new Error('Symbolic links cannot be opened.');
  }
  return current;
}

function checkRelative(relative) {
  const segments = relative ? relative.split('/') : [];
  if (segments.some(s => !s || s === '.' || s === '..' || s.toLowerCase() === '.git' || s.includes('\\') || s.includes(':') || s.includes('\0'))) {
    throw new Error('Invalid file path.');
  }
  return segments;
}

// ---------------------------------------------------------------------------
// Admin, settings, takedown requests
// ---------------------------------------------------------------------------

const ADMIN_DIR = () => path.join(CACHE, '.admin');
async function readSettings() {
  const value = await readJsonFile(path.join(ADMIN_DIR(), 'settings.json'), {});
  return { submissionsOpen: value.submissionsOpen !== false };
}

// Adds up file sizes under `dirs`, counting hard-linked files once. Directories are read in
// parallel (a bounded number of file system calls at a time), so large archives stay quick.
// `seen` may be shared between calls; `alsoSeen` additionally records every file it counts.
async function diskUsage(dirs, seen = new Set(), alsoSeen = null) {
  let bytes = 0;
  let active = 0;
  const waiting = [];
  const limited = async task => {
    while (active >= 32) await new Promise(resolve => waiting.push(resolve));
    active++;
    try { return await task(); }
    finally { active--; waiting.shift()?.(); }
  };
  async function visit(target) {
    let stat;
    try { stat = await limited(() => fs.lstat(target, { bigint: true })); }
    catch (error) { if (error.code === 'ENOENT') return; throw error; }
    if (stat.isDirectory()) {
      let names;
      try { names = await limited(() => fs.readdir(target)); }
      catch (error) { if (error.code === 'ENOENT') return; throw error; }
      await Promise.all(names.map(name => visit(path.join(target, name))));
      return;
    }
    const key = `${stat.dev}:${stat.ino}`;
    if (stat.ino !== 0n && seen.has(key)) return;
    seen.add(key);
    alsoSeen?.add(key);
    bytes += Number(stat.size);
  }
  await Promise.all(dirs.map(visit));
  return bytes;
}

// Disk usage for the admin overview. Walking a large archive can take a while, so the overview
// never waits for it: it gets the last result (if any) and a fresh count runs in the background.
let usageCache = null;
let usageStale = true;
let usageRun = null;

async function computeUsage() {
  const repos = await listRepos({ includeAll: true });
  const perRepo = {};
  const counted = new Set();
  for (const item of repos) {
    const dirs = [repoDir(item.owner, item.repo), path.join(path.dirname(repoDir(item.owner, item.repo)), '.history', item.repo)];
    perRepo[`${item.owner}/${item.repo}`] = { bytes: await diskUsage(dirs, new Set(), counted), snapshots: 1 + (await versions(item.owner, item.repo)).length };
  }
  // Everything else (status files, admin files, partial downloads) for the total.
  const total = Object.values(perRepo).reduce((sum, item) => sum + item.bytes, 0) + await diskUsage([CACHE], counted);
  return { total, perRepo };
}

function refreshUsage() {
  if (!usageRun) {
    usageStale = false;
    usageRun = computeUsage()
      .then(value => { usageCache = { at: Date.now(), value }; })
      .catch(error => { console.error('Could not measure disk usage:', error); usageStale = true; })
      .finally(() => { usageRun = null; });
  }
  return usageRun;
}

function usageSummary() {
  if (usageStale || !usageCache || Date.now() - usageCache.at > 10 * 60 * 1000) refreshUsage();
  return { ...(usageCache?.value || { total: null, perRepo: {} }), measuredAt: usageCache ? new Date(usageCache.at).toISOString() : null, calculating: Boolean(usageRun) };
}

async function archiveUsage() {
  if (usageStale || !usageCache || Date.now() - usageCache.at > 60 * 1000) await refreshUsage();
  if (!usageCache) throw new Error('Could not measure disk usage. See the server log.');
  return usageCache.value;
}

async function deleteRepo(owner, repo) {
  const dir = repoDir(owner, repo);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.rm(path.join(path.dirname(dir), '.history', repo), { recursive: true, force: true });
  await fs.rm(statusPath(owner, repo), { force: true });
  usageStale = true;
}


function resetUsageCache() {
  usageStale = true;
}

module.exports = { ADMIN_DIR, archiveUsage, usageSummary, snapshotLimit, checkIntegrity, checkRelative, dedupeSnapshot, deleteRepo, diskUsage, effectiveContents, inventorySnapshot, listRepos, metadata, normalizeOptions, pruneSnapshots, readIntegrity, readSettings, readStatus, repoDir, resetUsageCache, resolveFile, savedContents, snapshotDir, statusPath, validSnapshotId, versions, visibilityOf, writeIntegrity, writeStatus };
