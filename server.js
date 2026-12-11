'use strict';

// HTTP routes. Starts the app when run directly.
const http = require('node:http');
const fs = require('node:fs/promises');
const { createReadStream, createWriteStream } = require('node:fs');
const path = require('node:path');
const { Readable, Transform } = require('node:stream');
const { randomUUID, createHash } = require('node:crypto');
const zlib = require('node:zlib');
const { attachmentName, bodyJson, httpError, parseCookies, publicError, rateLimit, readJsonFile, sendJson, writeJsonFile, xmlEscape } = require('./lib/util');
const { ADMIN_FILES, IMAGE_TYPES, MAX_ACTIVE_JOBS, MAX_PREVIEW, MAX_REQUESTS_PER_HOUR, MIB, ROOT, config, configView, ensureAdminAccount, live, loginFilePath, previewLimit, saveConfig, savePassword } = require('./lib/config');
const { ADMIN_DIR, checkRelative, dedupeSnapshot, deleteRepo, diskUsage, listRepos, metadata, normalizeOptions, pruneSnapshots, readIntegrity, readSettings, readStatus, repoDir, resetUsageCache, resolveFile, snapshotDir, snapshotLimit, usageSummary, versions, visibilityOf, writeStatus } = require('./lib/storage');
const { allowedDownload, clone, download, fingerprint, parseRepo } = require('./lib/github');
const { compareSnapshots, fileDiff, gitEntry, gitRun, gitServe, hasGit, issueList, lfsPointer, listRefs, normalizeVersion, parseLsTree, pktLine, resolveRef, snapshotGitDir, streamGitSearch, submodules, walkFiles, wikiPage } = require('./lib/gitread');
const { cacheRepo, checkRepo, eventText, jobs, pendingNew, recordEvent, recoverSnapshots, runScheduledChecks, running, sendWebhook, startJob, startScheduler } = require('./lib/archiver');
const { adminSessions, isAdmin, passwordMatches, startSession } = require('./lib/auth');
const { renderIndex, siteBase } = require('./lib/pages');

let highlightBundle;

function allowSubmission(address, requestLimits) {
  const now = Date.now();
  for (const [key, record] of requestLimits) if (now >= record.reset) requestLimits.delete(key);
  let record = requestLimits.get(address);
  if (!record) {
    if (requestLimits.size >= 10000) return false;
    record = { count: 0, reset: now + 60 * 60 * 1000 };
    requestLimits.set(address, record);
  }
  if (record.count >= MAX_REQUESTS_PER_HOUR) return false;
  record.count++;
  return true;
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

function sameOrigin(req) {
  const host = (req.headers.host || '').toLowerCase();
  const requestOrigin = req.headers.origin;
  if (!requestOrigin) return true;
  let parsed;
  try { parsed = new URL(requestOrigin); } catch { return false; }
  return ['http:', 'https:'].includes(parsed.protocol) && parsed.host.toLowerCase() === host;
}

function isJson(req) {
  return /^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '');
}

async function repoAccess(owner, repo, admin) {
  const status = await readStatus(owner, repo);
  const visibility = visibilityOf(status);
  if (visibility === 'public' || admin) return status;
  if (visibility === 'hidden') throw Object.assign(new Error('Not found.'), { code: 'ENOENT' });
  throw httpError(451, 'This repository was removed from the archive following a takedown request.', {
    body: { takedown: { at: status.takedown?.at || null, reason: status.takedown?.reason || '' } }
  });
}

const STATIC_FILES = ['/app.js', '/styles.css', '/logo.png', '/vendor/marked.js', '/vendor/marked-highlight.js', '/vendor/purify.js', '/vendor/highlight.js', '/vendor/highlight.css'];
const PAGE_CSP = "default-src 'self'; style-src 'self' https:; script-src 'self'; img-src 'self' https: data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

// Archive events that visitors may see: snapshots, removals, returns and moves of public repositories.
async function publicEvents(limit) {
  const visible = new Map();
  const events = [];
  for (const event of await readJsonFile(path.join(ADMIN_FILES(), 'events.json'), [])) {
    if (!['snapshot', 'removed', 'restored', 'renamed'].includes(event.type) || !/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(event.repo || '')) continue;
    if (!visible.has(event.repo)) {
      const [owner, repo] = event.repo.split('/');
      visible.set(event.repo, visibilityOf(await readStatus(owner, repo).catch(() => ({}))) === 'public');
    }
    if (visible.get(event.repo)) events.push(event);
    if (events.length >= limit) break;
  }
  return events;
}
let homeCache = null;

function createServer(options = {}) {
  const maxRepositories = () => options.maxRepositories ?? live.MAX_REPOSITORIES;
  const requestLimits = new Map();
  const loginLimits = new Map();
  const searchLimits = new Map();
  const takedownLimits = new Map();
  return http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const admin = isAdmin(req);
      const client = req.socket.remoteAddress || 'unknown';

      if (req.method === 'GET' && url.pathname === '/api/repos') return sendJson(res, 200, await listRepos({ includeAll: admin }));
      if (req.method === 'GET' && url.pathname === '/api/search') {
        const query = (url.searchParams.get('q') || '').trim();
        if (query.length < 2 || query.length > 200) return sendJson(res, 400, { error: 'Search for 2 to 200 characters.' });
        if (!rateLimit(searchLimits, client, 20, 60 * 1000)) return sendJson(res, 429, { error: 'Too many searches. Please wait a minute.' });
        const deadline = Date.now() + 20 * 1000;
        const groups = [];
        let total = 0;
        let truncated = false;
        for (const item of await listRepos({ includeAll: admin })) {
          if (Date.now() > deadline || total >= 300) { truncated = true; break; }
          const dir = path.join(repoDir(item.owner, item.repo), 'files');
          if (!await hasGit(dir)) continue;
          const found = await streamGitSearch(dir, 'HEAD', query, Math.min(30, 300 - total)).catch(() => ({ results: [] }));
          if (!found.results.length) continue;
          total += found.results.length;
          if (found.truncated) truncated = true;
          groups.push({ owner: item.owner, repo: item.repo, fullName: item.fullName || `${item.owner}/${item.repo}`, results: found.results });
        }
        return sendJson(res, 200, { groups, total, truncated });
      }
      if (req.method === 'GET' && url.pathname === '/api/home') {
        if (!homeCache || Date.now() - homeCache.at > 30 * 1000) {
          const repos = await listRepos();
          let snapshots = 0;
          for (const item of repos) snapshots += 1 + (await versions(item.owner, item.repo).catch(() => [])).length;
          const archived = new Set(repos.map(item => `${item.owner}/${item.repo}`.toLowerCase()));
          const activity = (await publicEvents(40)).filter(event => archived.has(event.repo.toLowerCase())).slice(0, 8).map(({ type, repo, at, isNew, renamedTo }) => ({ type, repo, at, isNew: Boolean(isNew), ...(renamedTo ? { renamedTo } : {}) }));
          homeCache = { at: Date.now(), value: { stats: { repositories: repos.length, snapshots, removed: repos.filter(item => item.removed).length, bytes: usageSummary().total }, activity } };
        }
        return sendJson(res, 200, homeCache.value);
      }
      if (req.method === 'GET' && url.pathname === '/api/site') {
        const settings = await readSettings();
        return sendJson(res, 200, { admin, submissionsOpen: settings.submissionsOpen, maxSnapshots: live.MAX_SNAPSHOTS });
      }

      if (req.method === 'POST' && url.pathname === '/api/cache') {
        if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Invalid request origin.' });
        if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json.' });
        if (!admin && !allowSubmission(client, requestLimits)) return sendJson(res, 429, { error: 'Too many requests. Please try again later.' });
        const input = await bodyJson(req);
        const target = parseRepo(input.url);
        const key = `${target.owner}/${target.repo}`;
        if (running.has(key)) return sendJson(res, 409, { error: 'This repository is already being checked.' });
        if (running.size >= MAX_ACTIVE_JOBS) return sendJson(res, 503, { error: 'The archive is busy. Please try again later.' });
        let isNew = false;
        try { await fs.access(path.join(repoDir(target.owner, target.repo), 'snapshot.json')); }
        catch (error) { if (error.code !== 'ENOENT') throw error; isNew = true; }
        const status = await readStatus(target.owner, target.repo);
        if (!admin) {
          const visibility = visibilityOf(status);
          if (visibility === 'takedown') return sendJson(res, 451, { error: 'This repository was removed from the archive following a takedown request.' });
          if (visibility === 'hidden') return sendJson(res, 403, { error: 'This repository is not accepting checks.' });
          if (status.locked) return sendJson(res, 423, { error: 'Checks for this repository are locked by the administrator.' });
          if (isNew && !(await readSettings()).submissionsOpen) return sendJson(res, 403, { error: 'The archive is not accepting new repositories right now.' });
        }
        if (isNew && (await listRepos({ includeAll: true })).length + pendingNew.size >= maxRepositories()) {
          return sendJson(res, 503, { error: 'The archive has reached its repository limit.' });
        }
        const dependencies = { ...(options.dependencies || {}) };
        const allowed = admin ? ['fullHistory', 'allRefs', 'releases', 'wiki', 'issues'] : isNew ? ['fullHistory', 'allRefs'] : [];
        const given = Object.fromEntries(allowed.filter(key => input[key] !== undefined).map(key => [key, input[key]]));
        if (isNew || Object.keys(given).length) dependencies.options = normalizeOptions({ ...(status.options || {}), ...given });
        const job = startJob(target, dependencies, isNew);
        if (!job) return sendJson(res, running.has(key) ? 409 : 503, { error: running.has(key) ? 'This repository is already being checked.' : 'The archive is busy. Please try again later.' });
        return sendJson(res, 202, job);
      }

      const jobMatch = url.pathname.match(/^\/api\/jobs\/([a-f0-9-]+)$/);
      if (req.method === 'GET' && jobMatch) {
        const job = jobs.get(jobMatch[1]);
        return sendJson(res, job ? 200 : 404, job || { error: 'Job not found.' });
      }

      // ---- Admin ----
      if (live.ADMIN_PATH && url.pathname.startsWith(`${live.ADMIN_PATH}/api/`)) {
        const route = `/api/admin/${url.pathname.slice(live.ADMIN_PATH.length + 5)}`;
        if (req.method !== 'GET' && (!sameOrigin(req) || !isJson(req))) return sendJson(res, 403, { error: 'Invalid admin request.' });
        if (req.method === 'POST' && route === '/api/admin/login') {
          if (!rateLimit(loginLimits, client, 10, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'Too many login attempts. Try again later.' });
          const input = await bodyJson(req);
          if (typeof input.password !== 'string' || !passwordMatches(input.password)) return sendJson(res, 401, { error: 'Incorrect password.' });
          startSession(res);
          return sendJson(res, 200, { admin: true });
        }
        if (req.method === 'POST' && route === '/api/admin/logout') {
          const token = parseCookies(req.headers.cookie).raxcache_admin;
          if (token) adminSessions.delete(token);
          res.setHeader('Set-Cookie', 'raxcache_admin=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
          return sendJson(res, 200, { admin: false });
        }
        if (!admin) return sendJson(res, 401, { error: 'Sign in as admin first.' });
        if (req.method === 'GET' && route === '/api/admin/overview') {
          const repos = await listRepos({ includeAll: true });
          const statuses = {};
          for (const item of repos) {
            const status = await readStatus(item.owner, item.repo);
            statuses[`${item.owner}/${item.repo}`] = { lastSuccess: status.lastSuccess || null, error: status.error || null, running: running.has(`${item.owner}/${item.repo}`) };
          }
          return sendJson(res, 200, {
            repos, statuses, usage: usageSummary(), settings: await readSettings(),
            requests: await readJsonFile(path.join(ADMIN_DIR(), 'takedown-requests.json'), []),
            config: { maxSnapshots: live.MAX_SNAPSHOTS, dedupe: live.DEDUPE_SNAPSHOTS, githubToken: Boolean(live.GITHUB_TOKEN), maxRepositories: maxRepositories() }
          });
        }
        if (req.method === 'GET' && route === '/api/admin/config') return sendJson(res, 200, configView());
        if (req.method === 'GET' && route === '/api/admin/activity') {
          const list = [...jobs.values()].sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt))).slice(0, 30)
            .map(({ result, ...job }) => ({ ...job, cachedAt: result?.cachedAt || null }));
          return sendJson(res, 200, { jobs: list, events: (await readJsonFile(path.join(ADMIN_FILES(), 'events.json'), [])).slice(0, 50) });
        }
        if (req.method === 'POST' && route === '/api/admin/webhook-test') {
          if (!config.WEBHOOK_URL) return sendJson(res, 400, { error: 'Save a webhook address first.' });
          try { await sendWebhook({ type: 'test', at: new Date().toISOString() }); }
          catch (error) { return sendJson(res, 502, { error: `The test message failed: ${error.message}` }); }
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'POST' && route === '/api/admin/config') {
          const input = await bodyJson(req);
          if (!input.values || typeof input.values !== 'object') return sendJson(res, 400, { error: 'Send the settings to change.' });
          await saveConfig(input.values);
          return sendJson(res, 200, configView());
        }
        if (req.method === 'POST' && route === '/api/admin/password') {
          if (!rateLimit(loginLimits, client, 10, 15 * 60 * 1000)) return sendJson(res, 429, { error: 'Too many attempts. Try again later.' });
          const input = await bodyJson(req);
          if (typeof input.current !== 'string' || !passwordMatches(input.current)) return sendJson(res, 401, { error: 'The current password is incorrect.' });
          // Keep the admin address stable when it was derived from the old password.
          if (!config.ADMIN_PATH) await saveConfig({ ADMIN_PATH: live.ADMIN_PATH });
          await savePassword(input.password);
          adminSessions.clear();
          startSession(res);
          return sendJson(res, 200, configView());
        }
        if (req.method === 'POST' && route === '/api/admin/settings') {
          const input = await bodyJson(req);
          const settings = await readSettings();
          if (typeof input.submissionsOpen === 'boolean') settings.submissionsOpen = input.submissionsOpen;
          await writeJsonFile(path.join(ADMIN_DIR(), 'settings.json'), settings);
          return sendJson(res, 200, settings);
        }
        const requestMatch = route.match(/^\/api\/admin\/requests\/([a-f0-9-]{36})$/);
        if (requestMatch && (req.method === 'POST' || req.method === 'DELETE')) {
          const file = path.join(ADMIN_DIR(), 'takedown-requests.json');
          let list = await readJsonFile(file, []);
          if (req.method === 'DELETE') list = list.filter(item => item.id !== requestMatch[1]);
          else {
            const input = await bodyJson(req);
            list = list.map(item => item.id === requestMatch[1] ? { ...item, resolved: input.resolved === true } : item);
          }
          await writeJsonFile(file, list);
          return sendJson(res, 200, { ok: true });
        }
        if (route === '/api/admin/cleanup' && (req.method === 'GET' || req.method === 'POST')) {
          // GET previews what "Clean up now" would delete; POST deletes it.
          const plan = [];
          for (const item of await listRepos({ includeAll: true })) {
            if (running.has(`${item.owner}/${item.repo}`)) continue;
            const keep = snapshotLimit((await readStatus(item.owner, item.repo)).options);
            if (!(keep > 0)) continue;
            const saved = await versions(item.owner, item.repo);
            if (saved.length > keep) plan.push({ owner: item.owner, repo: item.repo, keep, extra: saved.length - keep });
          }
          const snapshots = plan.reduce((sum, item) => sum + item.extra, 0);
          if (req.method === 'GET') return sendJson(res, 200, { repositories: plan.length, snapshots });
          let removed = 0;
          let freedBytes = 0;
          for (const item of plan) {
            const dirs = [repoDir(item.owner, item.repo), path.join(path.dirname(repoDir(item.owner, item.repo)), '.history', item.repo)];
            const before = await diskUsage(dirs);
            removed += (await pruneSnapshots(item.owner, item.repo, item.keep)).length;
            freedBytes += Math.max(0, before - await diskUsage(dirs));
          }
          resetUsageCache();
          homeCache = null;
          return sendJson(res, 200, { repositories: plan.length, snapshots: removed, freedBytes });
        }
        const adminRepo = route.match(/^\/api\/admin\/repos\/([a-z0-9-]+)\/([a-z0-9_.-]+)(?:\/snapshots(?:\/([a-f0-9-]{36}))?)?$/);
        if (adminRepo && req.method !== 'GET') homeCache = null; // the home page must not show a repository that was just hidden or deleted
        if (adminRepo) {
          const [, owner, repo, version] = adminRepo;
          const current = await metadata(owner, repo);
          if (req.method === 'GET' && route.endsWith('/snapshots')) {
            const describe = (item, isCurrent) => ({ version: item.version || null, current: isCurrent, cachedAt: item.cachedAt, commit: item.commit || null, branch: item.branch || null, releases: (item.releases || []).length });
            const saved = await versions(owner, repo);
            return sendJson(res, 200, { limit: snapshotLimit((await readStatus(owner, repo)).options), snapshots: [describe(current, true), ...saved.map(item => describe(item, false))] });
          }
          if (running.has(`${owner}/${repo}`) && req.method === 'DELETE') return sendJson(res, 409, { error: 'Wait for the running check to finish.' });
          if (req.method === 'DELETE' && version) {
            if (!(await versions(owner, repo)).some(item => item.version === version)) return sendJson(res, 404, { error: 'Snapshot not found.' });
            await fs.rm(snapshotDir(owner, repo, version), { recursive: true, force: true });
            resetUsageCache();
            return sendJson(res, 200, { ok: true });
          }
          if (req.method === 'DELETE') { await deleteRepo(owner, repo); return sendJson(res, 200, { ok: true }); }
          if (req.method === 'POST' && !version) {
            const input = await bodyJson(req);
            const status = await readStatus(owner, repo);
            if (['public', 'hidden', 'takedown'].includes(input.visibility)) {
              status.visibility = input.visibility;
              if (input.visibility === 'takedown') status.takedown = { at: status.takedown?.at || new Date().toISOString(), reason: String(input.takedownReason || status.takedown?.reason || '').slice(0, 500) };
              else delete status.takedown;
            }
            if (typeof input.locked === 'boolean') status.locked = input.locked;
            if (input.options && typeof input.options === 'object') status.options = normalizeOptions(input.options);
            await writeStatus(owner, repo, status);
            return sendJson(res, 200, status);
          }
        }
        return sendJson(res, 404, { error: 'Not found.' });
      }

      if (req.method === 'POST' && url.pathname === '/api/takedown-requests') {
        if (!sameOrigin(req)) return sendJson(res, 403, { error: 'Invalid request origin.' });
        if (!isJson(req)) return sendJson(res, 415, { error: 'Content-Type must be application/json.' });
        if (!rateLimit(takedownLimits, client, 5, 60 * 60 * 1000)) return sendJson(res, 429, { error: 'Too many requests. Please try again later.' });
        const input = await bodyJson(req);
        const repository = String(input.repository || '').trim().slice(0, 300);
        const reason = String(input.reason || '').trim().slice(0, 4000);
        const contact = String(input.contact || '').trim().slice(0, 300);
        if (!repository || !reason) return sendJson(res, 400, { error: 'Enter the repository and the reason for removal.' });
        const file = path.join(ADMIN_DIR(), 'takedown-requests.json');
        const list = await readJsonFile(file, []);
        if (list.length >= 1000) return sendJson(res, 503, { error: 'The request queue is full. Please use the contact address instead.' });
        list.unshift({ id: randomUUID(), repository, reason, contact, receivedAt: new Date().toISOString(), resolved: false });
        await writeJsonFile(file, list);
        await recordEvent('takedown_request', { repository });
        return sendJson(res, 201, { ok: true });
      }

      // ---- Git smart HTTP (clone/fetch only) ----
      const gitMatch = url.pathname.match(/^\/git\/([a-z0-9-]+)\/([a-z0-9_.-]+?)(?:\/([a-f0-9-]{36}))?(?:\.git)?\/(info\/refs|git-upload-pack)$/i);
      if (gitMatch) {
        const [, owner, repo, rawVersion, endpoint] = gitMatch.map(part => part && part.toLowerCase());
        await repoAccess(owner, repo, admin);
        const version = await normalizeVersion(owner, repo, rawVersion);
        await metadata(owner, repo, version);
        const dir = await snapshotGitDir(owner, repo, version);
        const protocol = /^[a-z0-9=:.,-]{1,100}$/i.test(req.headers['git-protocol'] || '') ? req.headers['git-protocol'] : undefined;
        const noCache = { 'Cache-Control': 'no-cache, max-age=0, must-revalidate', 'Pragma': 'no-cache', 'X-Content-Type-Options': 'nosniff' };
        if (endpoint === 'info/refs' && req.method === 'GET') {
          if (url.searchParams.get('service') !== 'git-upload-pack') return sendJson(res, 403, { error: 'Only cloning and fetching are supported.' });
          return gitServe(['upload-pack', '--stateless-rpc', '--advertise-refs', '.'], dir, res,
            { 'Content-Type': 'application/x-git-upload-pack-advertisement', ...noCache },
            { protocol, prefix: protocol?.includes('version=2') ? '' : `${pktLine('# service=git-upload-pack\n')}0000` });
        }
        if (endpoint === 'git-upload-pack' && req.method === 'POST') {
          if (req.headers['content-type'] !== 'application/x-git-upload-pack-request') return sendJson(res, 415, { error: 'Invalid Git request.' });
          let received = 0;
          const limit = new Transform({
            transform(chunk, encoding, callback) {
              received += chunk.length;
              callback(received > 50 * 1024 * 1024 ? new Error('Git request is too large.') : null, chunk);
            }
          });
          const encoding = (req.headers['content-encoding'] || '').toLowerCase();
          const body = encoding === 'gzip' || encoding === 'x-gzip' ? req.pipe(zlib.createGunzip()).pipe(limit) : req.pipe(limit);
          return gitServe(['upload-pack', '--stateless-rpc', '.'], dir, res,
            { 'Content-Type': 'application/x-git-upload-pack-result', ...noCache }, { input: body, protocol });
        }
        return sendJson(res, 405, { error: 'This archive only supports cloning and fetching.' });
      }

      // ---- Raw files ----
      const rawMatch = url.pathname.match(/^\/raw\/([a-z0-9-]+)\/([a-z0-9_.-]+)\/(.+)$/i);
      if (req.method === 'GET' && rawMatch) {
        const owner = rawMatch[1].toLowerCase();
        const repo = rawMatch[2].toLowerCase();
        let relative;
        try { relative = rawMatch[3].split('/').map(decodeURIComponent).join('/'); } catch { throw new Error('Invalid file path.'); }
        checkRelative(relative);
        await repoAccess(owner, repo, admin);
        const version = await normalizeVersion(owner, repo, url.searchParams.get('version'));
        const data = await metadata(owner, repo, version);
        const filesDir = path.join(snapshotDir(owner, repo, version), 'files');
        const ref = await resolveRef(filesDir, url.searchParams.get('ref'), data.branch);
        const imageType = IMAGE_TYPES[path.extname(relative).toLowerCase()];
        const headers = { 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'no-store', 'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(path.posix.basename(relative))}` };
        if (ref) {
          const entry = await gitEntry(filesDir, ref, relative);
          if (entry.type !== 'blob' || entry.mode === '120000') throw new Error('Only files can be opened raw.');
          let type = imageType || 'application/octet-stream';
          if (!imageType && entry.size <= MAX_PREVIEW) {
            const buffer = await gitRun(filesDir, ['cat-file', 'blob', `${ref}:${relative}`], { encoding: 'buffer' });
            if (!buffer.includes(0)) type = 'text/plain; charset=utf-8';
            res.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': buffer.length });
            return res.end(buffer);
          }
          return gitServe(['cat-file', 'blob', `${ref}:${relative}`], filesDir, res, { ...headers, 'Content-Type': type, 'Content-Length': entry.size });
        }
        const file = await resolveFile(owner, repo, relative, version);
        const stat = await fs.stat(file);
        if (!stat.isFile()) throw new Error('Only files can be opened raw.');
        let type = imageType || 'application/octet-stream';
        if (!imageType && stat.size <= MAX_PREVIEW) {
          const buffer = await fs.readFile(file);
          if (!buffer.includes(0)) type = 'text/plain; charset=utf-8';
          res.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': buffer.length });
          return res.end(buffer);
        }
        res.writeHead(200, { ...headers, 'Content-Type': type, 'Content-Length': stat.size });
        createReadStream(file).on('error', error => res.destroy(error)).pipe(res);
        return;
      }

      // ---- Repository API ----
      const match = url.pathname.match(/^\/api\/repos\/([a-z0-9-]+)\/([a-z0-9_.-]+)(?:\/(files|download|versions|integrity|archive|refs|tree|search|commits|compare|compare-file|wiki|issues))?$/);
      if (req.method === 'GET' && match) {
        const [, owner, repo, action] = match;
        const status = await repoAccess(owner, repo, admin);
        const version = await normalizeVersion(owner, repo, url.searchParams.get('version') || undefined);
        if (!action) return sendJson(res, 200, await metadata(owner, repo, version));
        if (action === 'integrity') {
          await metadata(owner, repo, version);
          const integrity = await readIntegrity(snapshotDir(owner, repo, version));
          if (!integrity) return sendJson(res, 200, { state: 'not_checked' });
          const { state, checkedAt, baselineAt, baselineAfterCache, fileCount, mismatches } = integrity;
          return sendJson(res, 200, { state, checkedAt, baselineAt, baselineAfterCache, fileCount, mismatches });
        }
        if (action === 'versions') {
          const { fingerprint: _f, snapshotCachedAt: _s, takedown: _t, ...publicStatus } = status;
          return sendJson(res, 200, {
            versions: await versions(owner, repo),
            status: { ...publicStatus, options: normalizeOptions(status.options), running: running.has(`${owner}/${repo}`) }
          });
        }
        if (action === 'compare') {
          const from = await normalizeVersion(owner, repo, url.searchParams.get('from'));
          const to = await normalizeVersion(owner, repo, url.searchParams.get('to'));
          return sendJson(res, 200, await compareSnapshots(owner, repo, from, to));
        }
        if (action === 'compare-file') {
          const from = await normalizeVersion(owner, repo, url.searchParams.get('from'));
          const to = await normalizeVersion(owner, repo, url.searchParams.get('to'));
          return sendJson(res, 200, await fileDiff(owner, repo, from, to, url.searchParams.get('path') || ''));
        }
        if (action === 'download') {
          const id = url.searchParams.get('id');
          const data = await metadata(owner, repo, version);
          const item = data.releases.flatMap(release => release.downloads).find(download => download.id === id);
          if (!item || !/^\d+-\d+$/.test(id)) return sendJson(res, 404, { error: 'Download not found.' });
          const file = path.join(snapshotDir(owner, repo, version), 'downloads', id);
          const stat = await fs.stat(file);
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size, 'Content-Disposition': attachmentName(item.name), 'X-Content-Type-Options': 'nosniff' });
          createReadStream(file).on('error', error => res.destroy(error)).pipe(res);
          return;
        }
        if (action === 'wiki') return sendJson(res, 200, await wikiPage(snapshotDir(owner, repo, version), url.searchParams.get('page') || ''));
        if (action === 'issues') return sendJson(res, 200, await issueList(snapshotDir(owner, repo, version), url.searchParams));
        const data = await metadata(owner, repo, version);
        const filesDir = path.join(snapshotDir(owner, repo, version), 'files');
        if (action === 'refs') {
          const refs = await listRefs(filesDir);
          return sendJson(res, 200, { default: data.branch, ...refs });
        }
        const ref = await resolveRef(filesDir, url.searchParams.get('ref'), data.branch);
        const treeish = ref || 'HEAD';
        if (action === 'archive') {
          const dir = await snapshotGitDir(owner, repo, version);
          const shortRef = ref ? (/^[a-f0-9]{40}$/.test(ref) ? ref.slice(0, 7) : ref.replace(/^refs\/(heads|tags)\//, '')) : null;
          const label = shortRef || (version ? (data.commit || '').slice(0, 7) : data.branch) || 'snapshot';
          const name = `${repo}-${label}`.replace(/[^a-zA-Z0-9_.-]+/g, '-');
          return gitServe(['archive', '--format=zip', `--prefix=${name}/`, treeish], dir, res, {
            'Content-Type': 'application/zip', 'Content-Disposition': attachmentName(`${name}.zip`), 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store'
          });
        }
        if (action === 'tree') {
          if (await hasGit(filesDir)) {
            const entries = parseLsTree(await gitRun(filesDir, ['ls-tree', '-r', '-z', treeish], { maxBuffer: 64 * MIB }));
            const paths = entries.filter(entry => entry.type === 'blob').map(entry => entry.path);
            return sendJson(res, 200, { paths: paths.slice(0, 100000), truncated: paths.length > 100000 });
          }
          if (ref) throw httpError(404, 'Branches and tags are unavailable for this snapshot.');
          return sendJson(res, 200, await walkFiles(filesDir, 100000));
        }
        if (action === 'search') {
          const query = (url.searchParams.get('q') || '').trim();
          if (query.length < 2 || query.length > 200) return sendJson(res, 400, { error: 'Search for 2 to 200 characters.' });
          if (!rateLimit(searchLimits, client, 60, 60 * 1000)) return sendJson(res, 429, { error: 'Too many searches. Please wait a minute.' });
          if (!await hasGit(filesDir)) return sendJson(res, 404, { error: 'Code search is unavailable for this snapshot.' });
          return sendJson(res, 200, await streamGitSearch(filesDir, treeish, query, 200));
        }
        if (action === 'commits') {
          if (!await hasGit(filesDir)) return sendJson(res, 200, { commits: [], total: 0, shallow: true });
          const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 30, 1), 100);
          const skip = Math.max(Number(url.searchParams.get('skip')) || 0, 0);
          const out = await gitRun(filesDir, ['log', `--skip=${skip}`, `-n${limit}`, '--format=%H%x00%an%x00%aI%x00%s%x1e', treeish, '--']);
          const commits = out.split('\x1e').map(item => item.replace(/^\n/, '')).filter(Boolean).map(item => {
            const [sha, author, date, message] = item.split('\0');
            return { sha, author, date, message };
          });
          const total = Number((await gitRun(filesDir, ['rev-list', '--count', treeish, '--'])).trim());
          const shallow = (await gitRun(filesDir, ['rev-parse', '--is-shallow-repository'])).trim() === 'true';
          return sendJson(res, 200, { commits, total, shallow });
        }
        // action === 'files'
        const relative = url.searchParams.get('path') || '';
        checkRelative(relative);
        if (ref) {
          const entry = await gitEntry(filesDir, ref, relative);
          if (entry.type === 'tree') {
            const listing = parseLsTree(await gitRun(filesDir, ['ls-tree', '-z', ref, '--', relative ? `${relative}/` : '.']));
            const links = await submodules(filesDir, ref, relative, owner, repo);
            const entries = listing.filter(item => item.mode !== '120000' && path.posix.basename(item.path).toLowerCase() !== '.git').map(item => {
              const name = path.posix.basename(item.path);
              return item.type === 'commit' ? { name, type: 'submodule', ...(links.get(name) || { commit: item.object }) } : { name, type: item.type === 'tree' ? 'directory' : 'file' };
            });
            entries.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : b.type === 'directory' ? 1 : a.name.localeCompare(b.name)));
            return sendJson(res, 200, { type: 'directory', path: relative, entries });
          }
          if (entry.type !== 'blob' || entry.mode === '120000') throw new Error('Unsupported file type.');
          const spec = `${ref}:${relative}`;
          if (url.searchParams.get('download') === '1') {
            return gitServe(['cat-file', 'blob', spec], filesDir, res, { 'Content-Type': 'application/octet-stream', 'Content-Length': entry.size, 'Content-Disposition': attachmentName(path.posix.basename(relative)), 'X-Content-Type-Options': 'nosniff' });
          }
          if (url.searchParams.get('image') === '1') {
            const type = IMAGE_TYPES[path.extname(relative).toLowerCase()];
            if (!type) return sendJson(res, 400, { error: 'Unsupported image format.' });
            return gitServe(['cat-file', 'blob', spec], filesDir, res, { 'Content-Type': type, 'Content-Length': entry.size, 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'no-store' });
          }
          if (entry.size > previewLimit(relative)) return sendJson(res, 200, { type: 'large', size: entry.size });
          const buffer = await gitRun(filesDir, ['cat-file', 'blob', spec], { encoding: 'buffer' });
          const lfs = lfsPointer(buffer);
          if (lfs) return sendJson(res, 200, { type: 'lfs', path: relative, size: buffer.length, lfs });
          if (buffer.includes(0)) return sendJson(res, 200, { type: 'binary', size: entry.size });
          return sendJson(res, 200, { type: 'file', path: relative, content: buffer.toString('utf8'), size: entry.size });
        }
        const file = await resolveFile(owner, repo, relative, version);
        const stat = await fs.stat(file);
        if (stat.isDirectory()) {
          const dirents = await fs.readdir(file, { withFileTypes: true });
          const links = await submodules(filesDir, 'HEAD', relative, owner, repo);
          const entries = dirents.filter(e => e.name.toLowerCase() !== '.git' && (e.isFile() || e.isDirectory())).map(e => {
            if (e.isDirectory() && links.has(e.name)) return { name: e.name, type: 'submodule', ...links.get(e.name) };
            return { name: e.name, type: e.isDirectory() ? 'directory' : 'file' };
          }).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'directory' ? -1 : b.type === 'directory' ? 1 : a.name.localeCompare(b.name)));
          return sendJson(res, 200, { type: 'directory', path: relative, entries });
        }
        if (!stat.isFile()) throw new Error('Unsupported file type.');
        if (url.searchParams.get('download') === '1') {
          res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': stat.size, 'Content-Disposition': attachmentName(path.basename(file)), 'X-Content-Type-Options': 'nosniff' });
          createReadStream(file).on('error', error => res.destroy(error)).pipe(res);
          return;
        }
        if (url.searchParams.get('image') === '1') {
          const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
          if (!type) return sendJson(res, 400, { error: 'Unsupported image format.' });
          res.writeHead(200, {
            'Content-Type': type, 'Content-Length': stat.size, 'X-Content-Type-Options': 'nosniff',
            'Content-Security-Policy': "default-src 'none'; sandbox", 'Cache-Control': 'no-store'
          });
          createReadStream(file).on('error', error => res.destroy(error)).pipe(res);
          return;
        }
        if (stat.size > previewLimit(relative)) return sendJson(res, 200, { type: 'large', size: stat.size });
        const buffer = await fs.readFile(file);
        const lfs = lfsPointer(buffer);
        if (lfs) return sendJson(res, 200, { type: 'lfs', path: relative, size: stat.size, lfs });
        if (buffer.includes(0)) return sendJson(res, 200, { type: 'binary', size: stat.size });
        return sendJson(res, 200, { type: 'file', path: relative, content: buffer.toString('utf8'), size: stat.size });
      }

      // ---- Search engines ----
      if (req.method === 'GET' && url.pathname === '/robots.txt') {
        const base = siteBase(req);
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        return res.end(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /git/\nDisallow: /raw/\n${base ? `Sitemap: ${base}/sitemap.xml\n` : ''}`);
      }
      if (req.method === 'GET' && url.pathname === '/feed.xml') {
        const base = siteBase(req);
        const events = await publicEvents(50);
        const entries = events.map(event => `<entry><id>urn:uuid:${xmlEscape(event.id)}</id><title>${xmlEscape(eventText(event).replace(/\s+https?:\/\/\S+$/, ''))}</title><updated>${xmlEscape(event.at)}</updated><link href="${xmlEscape(`${base}/repo/${event.repo}`)}"/><category term="${xmlEscape(event.type)}"/></entry>`).join('\n');
        res.writeHead(200, { 'Content-Type': 'application/atom+xml; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-cache' });
        return res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom"><title>Raxcache archive updates</title><id>${xmlEscape(`${base}/feed.xml`)}</id><updated>${xmlEscape(events[0]?.at || new Date(0).toISOString())}</updated><link rel="self" href="${xmlEscape(`${base}/feed.xml`)}"/><link href="${xmlEscape(`${base}/`)}"/>\n${entries}\n</feed>\n`);
      }
      if (req.method === 'GET' && url.pathname === '/sitemap.xml') {
        const base = siteBase(req);
        const repos = await listRepos();
        const urls = [`<url><loc>${xmlEscape(`${base}/`)}</loc></url>`, `<url><loc>${xmlEscape(`${base}/explore`)}</loc></url>`,
          ...repos.map(item => `<url><loc>${xmlEscape(`${base}/repo/${item.owner}/${item.repo}`)}</loc><lastmod>${xmlEscape(item.cachedAt)}</lastmod></url>`)];
        res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'X-Content-Type-Options': 'nosniff' });
        return res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join('\n')}\n</urlset>\n`);
      }

      // ---- Pages and static assets ----
      if (req.method === 'GET' && (['/', '/explore', '/legal'].includes(url.pathname) || (live.ADMIN_PATH && url.pathname === live.ADMIN_PATH) || /^\/repo\/[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(url.pathname))) {
        const { html, status } = await renderIndex(req, url);
        res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Security-Policy': PAGE_CSP });
        return res.end(html);
      }
      if (req.method === 'GET' && STATIC_FILES.includes(url.pathname)) {
        const file = url.pathname.slice(1);
        const vendors = { 'vendor/marked.js': ['marked', 'lib', 'marked.umd.js'], 'vendor/marked-highlight.js': ['marked-highlight', 'lib', 'index.umd.js'], 'vendor/purify.js': ['dompurify', 'dist', 'purify.min.js'], 'vendor/highlight.css': ['prism-themes', 'themes', 'prism-material-dark.min.css'] };
        const types = { 'app.js': 'text/javascript; charset=utf-8', 'styles.css': 'text/css; charset=utf-8', 'logo.png': 'image/png', 'vendor/marked.js': 'text/javascript; charset=utf-8', 'vendor/marked-highlight.js': 'text/javascript; charset=utf-8', 'vendor/purify.js': 'text/javascript; charset=utf-8', 'vendor/highlight.js': 'text/javascript; charset=utf-8', 'vendor/highlight.css': 'text/css; charset=utf-8' };
        if (file === 'vendor/highlight.js' && !highlightBundle) {
          highlightBundle = require('esbuild').build({
            stdin: {
              contents: "import { refractor } from 'refractor/all'; import { toHtml } from 'hast-util-to-html'; refractor.alias({ csharp: ['c#'], cpp: ['c++'], powershell: ['ps1'], batch: ['cmd', 'bat'] }); export { refractor, toHtml };",
              resolveDir: ROOT
            },
            bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'syntaxHighlighter', minify: true
          }).catch(error => {
            highlightBundle = undefined;
            throw error;
          });
        }
        const data = file === 'vendor/highlight.js'
          ? (await highlightBundle).outputFiles[0].contents
          : await fs.readFile(vendors[file] ? path.join(ROOT, 'node_modules', ...vendors[file]) : path.join(ROOT, 'public', file));
        res.writeHead(200, { 'Content-Type': types[file], 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store', 'Content-Security-Policy': PAGE_CSP });
        res.end(data);
        return;
      }
      sendJson(res, 404, { error: 'Not found.' });
    } catch (error) {
      if (res.headersSent) { res.destroy(error); return; }
      if (error.httpStatus) return sendJson(res, error.httpStatus, { error: error.message, ...(error.body || {}) });
      if (error.gitError) { console.error('Git command failed:', error.cause?.message || error); return sendJson(res, 404, { error: 'Not found in this snapshot.' }); }
      console.error('Request failed:', error);
      sendJson(res, error.code === 'ENOENT' ? 404 : error.code ? 500 : 400, { error: error.code === 'ENOENT' ? 'Not found.' : publicError(error) });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  recoverSnapshots().then(async () => {
    const created = await ensureAdminAccount();
    const server = createServer();
    server.listen(port, host, () => {
      console.log(`raxcache is listening on ${host}:${server.address().port}`);
      console.log(`Admin page: ${live.ADMIN_PATH} (keep this address private)`);
      console.log(created
        ? `Admin account created. The admin page address and a temporary password are in ${loginFilePath()}`
        : `The admin page address is also saved in ${loginFilePath()}`);
      startScheduler();
    });
  }).catch(error => { console.error('Could not start:', error); process.exitCode = 1; });
}

module.exports = { createServer, parseRepo, resolveFile, allowedDownload, cacheRepo, clone, download, checkRepo, runScheduledChecks, recoverSnapshots, dedupeSnapshot, compareSnapshots, listRepos };
