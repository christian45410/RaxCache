'use strict';

// Checking repositories, saving snapshots, background jobs, the scheduler and event notifications.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { publicError, readJsonFile, renameSnapshot, writeJsonFile } = require('./util');
const { ADMIN_FILES, CACHE, CHECK_INTERVAL, MAX_ACTIVE_JOBS, RETRY_INTERVAL, config, fileSizeError, live, releaseSizeError } = require('./config');
const { checkIntegrity, dedupeSnapshot, diskUsage, effectiveContents, listRepos, metadata, normalizeOptions, pruneSnapshots, readStatus, repoDir, resetUsageCache, savedContents, snapshotDir, validSnapshotId, versions, visibilityOf, writeStatus } = require('./storage');
const { api, clone, cloneWiki, download, fetchIssues, fingerprint, head, issuesFingerprint, matchesLegacy, refsFingerprint, remoteInfo, remoteRefs, wikiHead } = require('./github');
const { commitInfo } = require('./gitread');

const jobs = new Map();
const running = new Set();
const pendingNew = new Set();
async function enforceDiskLimit(includeStaging = false) {
  const limit = config.MAX_TOTAL_DISK_GB;
  if (!limit) return;
  const used = await diskUsage([CACHE]);
  const bytes = limit * 1024 * 1024 * 1024;
  if (used >= bytes || (includeStaging && used > bytes)) {
    throw new Error(`The archive has reached its disk limit (${limit} GB). Raise the total disk limit in Settings or free space by deleting snapshots.`);
  }
}

// Events feed the admin activity list, the public RSS feed and the webhook.
async function recordEvent(type, data) {
  const event = { id: randomUUID(), type, at: new Date().toISOString(), ...data };
  try {
    const file = path.join(ADMIN_FILES(), 'events.json');
    const list = await readJsonFile(file, []);
    list.unshift(event);
    await writeJsonFile(file, list.slice(0, 300));
  } catch (error) { console.warn('Could not record event:', error.message); }
  if (config.WEBHOOK_URL && (type !== 'snapshot' || config.NOTIFY_SNAPSHOTS)) sendWebhook(event).catch(error => console.warn('Webhook failed:', error.message));
  return event;
}

function eventText(event) {
  const name = event.repo || '';
  const link = live.PUBLIC_URL && event.repo ? ` ${live.PUBLIC_URL}/repo/${event.repo}` : '';
  switch (event.type) {
    case 'removed': return `🚫 ${name} disappeared from GitHub: ${event.message || ''} The archive keeps its snapshots.${link}`;
    case 'restored': return `✅ ${name} is back on GitHub.${link}`;
    case 'renamed': return `↪️ ${name} moved on GitHub to ${event.renamedTo}.${link}`;
    case 'snapshot': return `${event.isNew ? '📦 New repository archived' : '🔄 New snapshot saved'}: ${name}.${link}`;
    case 'takedown_request': return `📨 Removal request received for ${event.repository}. Review it in the admin panel.`;
    case 'test': return '👋 Test message from your Raxcache archive.';
    default: return `${event.type}: ${name}`;
  }
}

async function sendWebhook(event, url = config.WEBHOOK_URL) {
  const host = new URL(url).hostname.toLowerCase();
  const text = eventText(event);
  const body = /(^|\.)discord(app)?\.com$/.test(host) ? { content: text, username: 'Raxcache' }
    : host === 'hooks.slack.com' ? { text }
      : { event: event.type, text, ...event };
  const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': 'raxcache' }, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error(`The webhook answered ${response.status}.`);
}

async function cacheRepo({ owner, repo }, job, dependencies = {}) {
  const getApi = dependencies.api || api;
  const cloneRepo = dependencies.clone || clone;
  const downloadFile = dependencies.download || download;
  const getHead = dependencies.head || head;
  const rename = dependencies.rename || fs.rename;
  const wait = dependencies.wait;
  const dir = repoDir(owner, repo);
  const parent = path.dirname(dir);
  await fs.mkdir(parent, { recursive: true });
  const temp = path.join(parent, `.staging-${randomUUID()}`);
  const history = path.join(parent, '.history', repo);
  const options = normalizeOptions(dependencies.options);
  let current = null;
  try { current = JSON.parse(await fs.readFile(path.join(dir, 'snapshot.json'), 'utf8')); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const currentId = current && validSnapshotId(current.id) ? current.id : randomUUID();
  const backup = path.join(history, currentId);
  let backedUp = false;
  let committed = false;
  try {
    await fs.mkdir(temp);
    job.message = 'Fetching repository details and releases…';
    const contents = effectiveContents(options);
    await enforceDiskLimit();
    const remote = dependencies.remote || await remoteInfo(owner, repo, getApi, contents.releases);
    const { info, releases } = remote;
    job.message = `Cloning ${owner}/${repo} (branch ${info.default_branch})…`;
    if (options.fullHistory || options.allRefs) job.message = `Cloning ${owner}/${repo} (branch ${info.default_branch}${options.fullHistory ? ', full history' : ''}${options.allRefs ? ', branches and tags' : ''})…`;
    await cloneRepo(`https://github.com/${owner}/${repo}.git`, path.join(temp, 'files'), { ...options, branch: info.default_branch, refs: remote.refs });
    const sha = await getHead(path.join(temp, 'files'));
    const lastCommit = await commitInfo(path.join(temp, 'files')).catch(() => null);
    await fs.mkdir(path.join(temp, 'downloads'));
    const savedReleases = [];
    let releaseBytes = 0;
    let downloadNumber = 0;
    const keptReleases = releases.slice(0, contents.releases);
    const downloadCount = keptReleases.reduce((count, release) => count + 1 + (release.assets || []).length, 0);
    for (const [index, release] of keptReleases.entries()) {
      job.message = `Caching release ${index + 1} of ${keptReleases.length} (${release.tag_name})…`;
      const saved = {
        name: release.name || release.tag_name, tag: release.tag_name, body: release.body || '',
        publishedAt: release.published_at, prerelease: release.prerelease, downloads: [],
        ...(release.omittedAssets ? { omittedAssets: release.omittedAssets } : {})
      };
      const entries = [{ name: `${release.tag_name}-source.zip`, url: release.zipball_url }, ...(release.assets || []).map(asset => ({ name: asset.name, url: asset.browser_download_url }))];
      for (const [number, entry] of entries.entries()) {
        if (!entry.url) throw new Error(`Release ${saved.tag} has a missing download URL.`);
        const id = `${index}-${number}`;
        const totalRemaining = live.MAX_RELEASE_DOWNLOADS - releaseBytes;
        if (totalRemaining < 0) throw new Error(releaseSizeError());
        const remaining = Math.min(live.MAX_DOWNLOAD, totalRemaining);
        const progress = job.progress = {
          fileName: entry.name, fileNumber: ++downloadNumber, fileCount: downloadCount,
          bytesDownloaded: 0, totalBytes: null, completedBytes: releaseBytes
        };
        const size = await downloadFile(entry.url, path.join(temp, 'downloads', id), remaining,
          totalRemaining < live.MAX_DOWNLOAD ? releaseSizeError() : fileSizeError(),
          (bytesDownloaded, totalBytes) => { progress.bytesDownloaded = bytesDownloaded; progress.totalBytes = totalBytes; });
        releaseBytes += size;
        saved.downloads.push({ id, name: entry.name, size });
      }
      savedReleases.push(saved);
    }
    delete job.progress;
    let wikiInfo = null;
    if (contents.wiki) {
      const wikiCommit = remote.wiki !== undefined ? remote.wiki : await (dependencies.wikiHead || wikiHead)(owner, repo);
      if (wikiCommit) {
        job.message = `Caching the wiki for ${owner}/${repo}…`;
        // A broken wiki should not cost the whole snapshot: save the rest and explain what happened.
        try {
          await (dependencies.cloneWiki || cloneWiki)(`https://github.com/${owner}/${repo}.wiki.git`, path.join(temp, 'wiki'), options.fullHistory);
          wikiInfo = { commit: wikiCommit };
        } catch (error) {
          await fs.rm(path.join(temp, 'wiki'), { recursive: true, force: true });
          wikiInfo = { commit: wikiCommit, error: 'The wiki could not be saved. It may contain page names this server\'s file system cannot store; see the server log.' };
        }
      }
    }
    let issuesInfo = null;
    if (contents.issues) {
      job.message = `Caching issues and pull requests for ${owner}/${repo}…`;
      // Like the wiki, issues are extra: if GitHub refuses them (rate limit, timeout), save the code anyway and say why.
      try {
        const issues = await fetchIssues(owner, repo, getApi, job);
        await fs.mkdir(path.join(temp, 'extras'), { recursive: true });
        await fs.writeFile(path.join(temp, 'extras', 'issues.json'), JSON.stringify(issues));
        issuesInfo = {
          ...(remote.issues || await issuesFingerprint(owner, repo, getApi).catch(() => ({ latestUpdate: null, latestId: null }))),
          count: issues.length, comments: issues.reduce((sum, item) => sum + item.comments.length, 0),
          ...(issues.warning ? { warning: issues.warning } : {})
        };
        if (issues.warning) console.warn(`Issues for ${owner}/${repo}: ${issues.warning}`);
      } catch (error) {
        console.warn(`Could not cache issues for ${owner}/${repo}:`, error.message);
        // No fingerprint, so the next check tries again.
        issuesInfo = { latestUpdate: null, latestId: null, count: 0, comments: 0, error: `Issues and pull requests could not be saved: ${error.message}` };
      }
    }
    job.message = 'Checking cached files with SHA-256…';
    const integrity = await checkIntegrity(temp, false);
    if (integrity.state !== 'verified') throw new Error('Cached files changed during the SHA-256 check.');
    const metadata = {
      owner, repo, fullName: info.full_name, description: info.description, url: info.html_url,
      branch: info.default_branch, language: info.language, stars: info.stargazers_count,
      forks: info.forks_count, license: info.license?.spdx_id || null, githubUpdatedAt: info.updated_at || null,
      cachedAt: new Date().toISOString(), commit: sha, fingerprint: fingerprint(sha, releases, info), releases: savedReleases,
      id: randomUUID(), options, contents, wiki: wikiInfo, issues: issuesInfo, ...(lastCommit ? { commitInfo: lastCommit } : {}),
      ...(remote.refs ? { refsFingerprint: refsFingerprint(remote.refs) } : {})
    };
    await fs.writeFile(path.join(temp, 'snapshot.json'), JSON.stringify(metadata, null, 2));
    if (live.DEDUPE_SNAPSHOTS && current && !dependencies.skipDedupe) {
      job.message = 'Sharing unchanged files with the previous snapshot…';
      await dedupeSnapshot(dir, temp, integrity).catch(error => console.warn('Snapshot deduplication skipped:', error.message));
    }
    await enforceDiskLimit(true);
    job.message = 'Saving the snapshot…';
    await fs.mkdir(history, { recursive: true });
    try { await renameSnapshot(dir, backup, rename, wait); backedUp = true; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    try {
      await renameSnapshot(temp, dir, rename, wait);
      committed = true;
    } catch (error) {
      if (backedUp) { await renameSnapshot(backup, dir, rename, wait); backedUp = false; }
      throw error;
    }
    await pruneSnapshots(owner, repo, options.maxSnapshots ?? live.MAX_SNAPSHOTS).catch(error => console.warn('Snapshot retention failed:', error.message));
    resetUsageCache();
    return metadata;
  } finally {
    delete job.progress;
    if (!committed) await fs.rm(temp, { recursive: true, force: true });
  }
}

function removalFromError(error) {
  if (error.removedReason === 'private') return { reason: 'private', message: 'The repository is now private on GitHub.' };
  if (error.status === 404) return { reason: 'not_found', message: 'GitHub returns 404: the repository was deleted, made private, or its owner was renamed.' };
  if (error.status === 451) return { reason: 'legal', message: 'GitHub blocks this repository for legal reasons (for example a DMCA takedown).' };
  return null;
}

async function checkRepo(target, job, dependencies = {}) {
  const { owner, repo } = target;
  let current;
  try { current = await metadata(owner, repo); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const previous = await readStatus(owner, repo);
  const options = normalizeOptions(dependencies.options || previous.options);
  try {
    job.message = `Checking GitHub for ${owner}/${repo}…`;
    const contents = effectiveContents(options);
    const remote = await remoteInfo(owner, repo, dependencies.api || api, contents.releases);
    if (contents.wiki) remote.wiki = await (dependencies.wikiHead || wikiHead)(owner, repo);
    if (contents.issues) {
      remote.issues = await issuesFingerprint(owner, repo, dependencies.api || api)
        .catch(error => { console.warn(`Could not check issues for ${owner}/${repo}:`, error.message); return null; });
    }
    if (options.allRefs) {
      job.message = `Listing branches and tags for ${owner}/${repo}…`;
      remote.refs = await (dependencies.remoteRefs || remoteRefs)(`https://github.com/${owner}/${repo}.git`, remote.info.default_branch);
    }
    const remoteFingerprint = fingerprint(remote.sha, remote.releases, remote.info);
    let unchanged = false;
    if (current) {
      const savedFingerprint = current.fingerprint || (previous.snapshotCachedAt === current.cachedAt && previous.fingerprint);
      if (savedFingerprint) unchanged = savedFingerprint === remoteFingerprint && current.branch === remote.info.default_branch;
      else {
        const sha = current.commit || await (dependencies.head || head)(path.join(repoDir(owner, repo), 'files'));
        unchanged = matchesLegacy(current, remote, sha);
      }
      const saved = savedContents(current);
      if (['fullHistory', 'allRefs', 'releases', 'wiki', 'issues'].some(key => saved[key] !== contents[key])) unchanged = false;
      if (contents.wiki && (current.wiki?.commit || '') !== (remote.wiki || '')) unchanged = false;
      if (contents.issues && remote.issues && (current.issues?.error || current.issues?.latestUpdate !== remote.issues.latestUpdate || current.issues?.latestId !== remote.issues.latestId)) unchanged = false;
      if (options.allRefs && current.refsFingerprint !== refsFingerprint(remote.refs)) unchanged = false;
    }
    if (current) {
      job.message = 'Checking cached files with SHA-256…';
      await checkIntegrity(repoDir(owner, repo), true);
    }
    const snapshot = unchanged ? current : await cacheRepo(target, job, { ...dependencies, remote, options });
    const github = {
      githubUpdatedAt: typeof remote.info.updated_at === 'string' && Number.isFinite(Date.parse(remote.info.updated_at)) ? remote.info.updated_at : null,
      stars: Number.isSafeInteger(remote.info.stargazers_count) && remote.info.stargazers_count >= 0 ? remote.info.stargazers_count : null
    };
    const result = { ...snapshot, ...github };
    const checkedAt = new Date().toISOString();
    const fullName = typeof remote.info.full_name === 'string' ? remote.info.full_name : '';
    const renamedTo = fullName && fullName.toLowerCase() !== `${owner}/${repo}` ? fullName : null;
    const { removed, ...kept } = previous;
    await writeStatus(owner, repo, {
      ...kept, options,
      lastAttempt: checkedAt, lastSuccess: checkedAt, error: null, renamedTo,
      snapshotCachedAt: result.cachedAt, fingerprint: unchanged ? remoteFingerprint : result.fingerprint, github
    });
    const name = `${owner}/${repo}`;
    if (!unchanged) await recordEvent('snapshot', { repo: name, isNew: !current, cachedAt: result.cachedAt });
    if (previous.removed) await recordEvent('restored', { repo: name });
    if (renamedTo && renamedTo !== previous.renamedTo) await recordEvent('renamed', { repo: name, renamedTo });
    return { result, changed: !unchanged };
  } catch (error) {
    const removal = current ? removalFromError(error) : null;
    const next = { ...previous, lastAttempt: new Date().toISOString(), error: publicError(error) };
    if (removal) next.removed = { ...removal, detectedAt: previous.removed?.reason === removal.reason ? previous.removed.detectedAt : new Date().toISOString() };
    await writeStatus(owner, repo, next);
    if (removal && previous.removed?.reason !== removal.reason) await recordEvent('removed', { repo: `${owner}/${repo}`, reason: removal.reason, message: removal.message });
    throw error;
  }
}

function startJob(target, dependencies = {}, isNew = false) {
  const key = `${target.owner}/${target.repo}`;
  if (running.has(key) || running.size >= MAX_ACTIVE_JOBS) return null;
  for (const [id, old] of jobs) if (old.finishedAt && Date.now() - old.finishedAt > 60 * 60 * 1000) jobs.delete(id);
  const id = randomUUID();
  const job = { id, repo: key, status: 'running', message: 'Preparing cache…', startedAt: new Date().toISOString(), trigger: dependencies.trigger || 'manual' };
  jobs.set(id, job);
  running.add(key);
  if (isNew) pendingNew.add(key);
  checkRepo(target, job, dependencies).then(({ result, changed }) => {
    job.status = 'complete'; job.result = result; job.changed = changed;
    job.message = changed ? 'New snapshot saved.' : 'Already up to date.';
  }).catch(error => {
    job.status = 'error'; job.message = publicError(error);
    console.error('Cache check failed:', error);
  }).finally(() => { job.finishedAt = Date.now(); running.delete(key); pendingNew.delete(key); });
  return job;
}

async function runScheduledChecks(dependencies = {}) {
  for (const item of await listRepos({ includeAll: true })) {
    const status = await readStatus(item.owner, item.repo);
    const last = status.lastAttempt || item.cachedAt;
    if (status.locked || visibilityOf(status) === 'takedown') continue;
    const interval = status.error && !status.removed ? RETRY_INTERVAL : CHECK_INTERVAL;
    if (Date.now() - new Date(last).getTime() >= interval) startJob(item, { ...dependencies, trigger: 'scheduled' });
  }
}

function startScheduler() {
  const run = () => runScheduledChecks().catch(error => console.error('Scheduled checks failed:', error));
  run();
  const timer = setInterval(run, 5 * 60 * 1000);
  timer.unref();
}

async function recoverSnapshots() {
  await fs.mkdir(CACHE, { recursive: true });
  const owners = await fs.readdir(CACHE, { withFileTypes: true });
  for (const owner of owners.filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))) {
    const history = path.join(CACHE, owner.name, '.history');
    let repos;
    try { repos = await fs.readdir(history, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    for (const repo of repos.filter(entry => entry.isDirectory())) {
      try { await fs.access(repoDir(owner.name, repo.name)); continue; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      const saved = await versions(owner.name, repo.name);
      if (saved.length) {
        await renameSnapshot(snapshotDir(owner.name, repo.name, saved[0].version), repoDir(owner.name, repo.name));
        console.warn(`Recovered interrupted snapshot for ${owner.name}/${repo.name}.`);
      }
    }
  }
  // Give older latest snapshots a stable ID so permalinks keep working after the next update.
  for (const owner of owners.filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))) {
    for (const repo of (await fs.readdir(path.join(CACHE, owner.name), { withFileTypes: true })).filter(entry => entry.isDirectory() && !entry.name.startsWith('.'))) {
      const file = path.join(CACHE, owner.name, repo.name, 'snapshot.json');
      let data;
      try { data = JSON.parse(await fs.readFile(file, 'utf8')); } catch { continue; }
      if (validSnapshotId(data.id)) continue;
      data.id = randomUUID();
      const temp = `${file}.${randomUUID()}.tmp`;
      try { await fs.writeFile(temp, JSON.stringify(data, null, 2), { flag: 'wx' }); await fs.rename(temp, file); }
      finally { await fs.rm(temp, { force: true }); }
    }
  }
}

module.exports = { cacheRepo, checkRepo, enforceDiskLimit, eventText, jobs, pendingNew, recordEvent, recoverSnapshots, removalFromError, runScheduledChecks, running, sendWebhook, startJob, startScheduler };
