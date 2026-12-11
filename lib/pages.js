'use strict';

// Server-rendered page titles, link previews and README text for search engines.
const fs = require('node:fs/promises');
const path = require('node:path');
const { escapeHtmlServer } = require('./util');
const { MAX_PREVIEW, ROOT, live } = require('./config');
const { listRepos, metadata, readStatus, repoDir, visibilityOf } = require('./storage');
const { head } = require('./github');
const { isAdmin } = require('./auth');

// ---------------------------------------------------------------------------
// Search engine friendliness: robots.txt, sitemap.xml and server-rendered meta tags
// ---------------------------------------------------------------------------

function siteBase(req) {
  if (live.PUBLIC_URL) return live.PUBLIC_URL;
  const host = String(req.headers.host || '');
  return /^[a-z0-9.-]+(?::\d{1,5})?$/i.test(host) ? `http://${host}` : '';
}

async function readmeText(owner, repo) {
  try {
    const root = path.join(repoDir(owner, repo), 'files');
    const name = (await fs.readdir(root)).find(n => /^readme(?:\.(?:md|markdown|txt))?$/i.test(n));
    if (!name) return '';
    const stat = await fs.lstat(path.join(root, name));
    if (!stat.isFile() || stat.size > MAX_PREVIEW) return '';
    return (await fs.readFile(path.join(root, name), 'utf8')).slice(0, 8000);
  } catch { return ''; }
}

async function renderIndex(req, url) {
  let html = await fs.readFile(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const base = siteBase(req);
  let title = 'Raxcache — PUBLIC REPO ARCHIVE';
  let description = 'Explore archived public GitHub repositories, or add one to the shared collection.';
  let body = '';
  let status = 200;
  const match = url.pathname.match(/^\/repo\/([a-z0-9-]+)\/([a-z0-9_.-]+)$/i);
  if (match) {
    const [owner, repo] = [match[1].toLowerCase(), match[2].toLowerCase()];
    let data = null;
    try {
      if (visibilityOf(await readStatus(owner, repo)) === 'public' || isAdmin(req)) data = await metadata(owner, repo);
    } catch { data = null; }
    if (data) {
      title = `${data.fullName || `${owner}/${repo}`} — Raxcache archive`;
      description = data.description || `Archived snapshot of ${data.fullName || `${owner}/${repo}`}.`;
      body = `<article class="ssr-summary"><h1>${escapeHtmlServer(data.fullName || `${owner}/${repo}`)}</h1><p>${escapeHtmlServer(description)}</p>` +
        `<p>Archived ${escapeHtmlServer(new Date(data.cachedAt).toUTCString())} from <a href="${escapeHtmlServer(data.url)}">${escapeHtmlServer(data.url)}</a>.</p>` +
        `<pre>${escapeHtmlServer(await readmeText(owner, repo))}</pre></article>`;
    } else status = 404;
  } else if (url.pathname === '/explore') {
    title = 'Explore repositories — Raxcache';
    const repos = await listRepos();
    body = `<nav class="ssr-summary"><h1>Archived repositories</h1><ul>${repos.map(item => `<li><a href="/repo/${item.owner}/${item.repo}">${escapeHtmlServer(item.fullName || `${item.owner}/${item.repo}`)}</a> — ${escapeHtmlServer(item.description || '')}</li>`).join('')}</ul></nav>`;
  } else if (url.pathname === '/legal') {
    title = 'Legal notice and removal requests — Raxcache';
  } else if (live.ADMIN_PATH && url.pathname === live.ADMIN_PATH) {
    title = 'Admin — Raxcache';
  }
  const canonical = base ? `${base}${url.pathname === '/' ? '/' : url.pathname}` : '';
  const head = [
    `<meta name="description" content="${escapeHtmlServer(description.slice(0, 300))}">`,
    `<meta property="og:site_name" content="Raxcache">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${escapeHtmlServer(title)}">`,
    `<meta property="og:description" content="${escapeHtmlServer(description.slice(0, 300))}">`,
    base ? `<meta property="og:image" content="${escapeHtmlServer(`${base}/logo.png`)}">` : '',
    canonical ? `<meta property="og:url" content="${escapeHtmlServer(canonical)}">` : '',
    canonical ? `<link rel="canonical" href="${escapeHtmlServer(canonical)}">` : '',
    `<meta name="twitter:card" content="summary">`,
    `<link rel="alternate" type="application/atom+xml" title="Raxcache archive updates" href="/feed.xml">`,
    live.ADMIN_PATH && url.pathname === live.ADMIN_PATH ? '<meta name="robots" content="noindex, nofollow">\n  <meta name="referrer" content="no-referrer">\n  <meta name="raxcache-page" content="admin">' : status === 404 ? '<meta name="robots" content="noindex">' : ''
  ].filter(Boolean).join('\n  ');
  html = html.replace(/<title>[^<]*<\/title>/, `<title>${escapeHtmlServer(title)}</title>`)
    .replace('<!--ssr-head-->', head)
    .replace('<!--ssr-body-->', body ? `<div id="ssr-content">${body}</div>` : '');
  return { html, status };
}

module.exports = { readmeText, renderIndex, siteBase };
