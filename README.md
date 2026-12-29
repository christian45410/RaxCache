[![Downloads](https://img.shields.io/github/downloads/christian45410/RaxCache/total)](https://github.com/christian45410/RaxCache/releases)
[![Latest release](https://img.shields.io/github/v/release/christian45410/RaxCache)](https://github.com/christian45410/RaxCache/releases/latest)

# raxcache

![The raxcache home page: recently archived repositories, activity, and repositories saved from deletion](docs/screenshot.png)

A shared archive for public GitHub repositories. Visitors can search, browse, and add repositories they have permission to archive and share. Each snapshot includes repository details, default-branch files, the three most recent GitHub releases, their release notes, source ZIPs, and up to 30 uploaded assets by default.

## Run locally

Install Node.js 20 or newer and Git, then run:

```powershell
npm ci
npm start
```

Open http://127.0.0.1:3000 and paste a public repository URL. Local snapshots persist in the `cache` folder next to the app.

On Windows, `EPERM`, `EACCES`, or `EBUSY` during a cache check can indicate a permission problem or a temporary lock from sync software or antivirus. The app retries locked snapshot moves briefly; if errors continue, check permissions or use a writable local folder outside OneDrive via `REPO_CACHE_DIR`. To retain existing archives, stop the app and copy the **entire** cache folder, including its hidden history and status directories, to the new location before starting the app with that variable set. Keep the original as a backup until the copy is verified.

Use the search bar or **Explore** to browse the archive. Results can be sorted by repository name, stars, or GitHub's repository update time (not the snapshot save time). Star counts and GitHub update times reflect the last successful check; older archives may have unknown update times until checked. Historical snapshots are not modified when these details change.

While a cache job runs, the status shows its current stage and, during release downloads, the filename, file count and downloaded bytes. A file's total size is shown when the server provides it. Refreshing the page does not stop the job, but the page does not reconnect to its progress display. Stopping the server interrupts the job.

Markdown code fences support syntax highlighting through Prism, including Bash, JavaScript, C#, C++, PowerShell, batch, HTML, and CSS. Specify a language after the opening fence; unknown languages render as plain text. Highlighting assets are served locally.

## Docker

Install Docker with the Compose plugin. If you do not already have a `.env` file, create one from the example:

```powershell
Copy-Item .env.example .env
docker compose up --build -d
```

Open `http://127.0.0.1:3000`, or use the port configured in `.env`. The container starts automatically after a Docker restart. Stop it with `docker compose stop`; the archive remains in the host directory configured by `CACHE_LOCATION`.

Docker Compose only needs two values, read from `.env` or the environment:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port inside the container and on the host. Published on `127.0.0.1` only. |
| `CACHE_LOCATION` | `./cache-docker` | Host directory mounted at `/data`; use an absolute path or a path relative to `compose.yaml`. Snapshots and admin settings are stored here. |

Everything else is configured in the admin panel (see **Settings** below), so the container needs no other environment variables.

**First start:** with no admin password set, the app creates the admin account itself: a random private address and a random temporary password. Both are saved in `.admin/admin-login.txt` inside the data folder (`/data/.admin/admin-login.txt` in the container, `<CACHE_LOCATION>/.admin/admin-login.txt` on the host). The log says where the file is but never prints the password. Open the address, sign in with the temporary password, and choose your own under **Account & security**; the password line is then removed from the file. The file always shows the current admin address, and the log repeats it at each start.

**Lost password:** stop the app, delete `.admin/credentials.json`, and start it again. A new temporary password is written to `admin-login.txt`; the admin address and everything else stay the same.

The image runs as the unprivileged `node` user (UID 1000). Ensure the host cache directory exists and is writable by that user; on Linux, create it and adjust its ownership or permissions before starting. On Docker Desktop, make sure the chosen location is shared with Docker.

To build and push to Docker Hub, use the helper script. Replace the repository with your Docker Hub username or organization and the image name:

```powershell
.\push-docker.ps1 -Repo your-dockerhub-user/raxcache -Tag 1.0
```

The script runs `docker login`, builds the image, tags it, and pushes it. Use `-SkipLogin` if Docker is already authenticated. It requires Docker Desktop to be running.

For example, the pushed image can be run with a persistent named volume:

```powershell
docker run -d --name raxcache --restart unless-stopped -p 127.0.0.1:3000:3000 -v raxcache-data:/data your-dockerhub-user/raxcache:1.0
```

For a different container port, set `PORT` and publish that same port; mount persistent storage at `/data`, or set `REPO_CACHE_DIR` and mount storage at that path. The image listens on `0.0.0.0` inside the container, so **always publish its port to loopback and use an HTTPS reverse proxy for public access**. Do not remove the `127.0.0.1` binding unless the network is otherwise securely isolated.

Before making a Docker instance public, select a separate cache directory in `CACHE_LOCATION` or review the existing archive and redistribution rights.

## Public deployment

Run one instance behind an HTTPS reverse proxy and keep the app bound to localhost on the host. For a native deployment, the default `HOST=127.0.0.1` does this. For Docker, use the provided Compose port binding.

Configure the proxy to terminate TLS, preserve the original `Host` header, and forward requests to `http://127.0.0.1:3000` (or the configured port). Do not expose the app port directly to untrusted clients. Configure request and connection limits at the proxy, especially per-client limits on `POST /api/cache`. The app's own submission limit uses the connecting peer's IP; behind a reverse proxy that will usually be the proxy, so its limit is shared across visitors.

For example, the following Nginx configuration belongs inside its `http` block. Replace the hostname and certificate paths, and configure DNS and certificates separately:

```nginx
limit_req_zone $binary_remote_addr zone=archive_add:10m rate=5r/m;
limit_req_zone $binary_remote_addr zone=archive_read:10m rate=20r/s;
limit_conn_zone $binary_remote_addr zone=archive_conn:10m;

server {
    listen 443 ssl;
    server_name archive.example.com;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;
    client_max_body_size 8k;
    limit_conn archive_conn 20;
    limit_req zone=archive_read burst=40 nodelay;
    proxy_set_header Host $host;
    location = /api/cache {
        limit_req zone=archive_add burst=5 nodelay;
        proxy_pass http://127.0.0.1:3000;
    }
    location /git/ {
        client_max_body_size 50m;
        proxy_buffering off;
        proxy_request_buffering off;
        proxy_read_timeout 900s;
        proxy_pass http://127.0.0.1:3000;
    }
    location / {
        proxy_pass http://127.0.0.1:3000;
    }
}
```

If another proxy sits in front of Nginx, configure trusted client IP handling at Nginx; do not rely on client-supplied forwarding headers.

Run the app as a dedicated unprivileged user, put the archive on a filesystem with an enforced disk quota, monitor storage and bandwidth, and keep independent backups. Public submissions and retained snapshots can consume substantial disk space; the application limits below are not a substitute for a filesystem quota or proxy-level abuse protection. Establish a moderation and takedown process and ensure you have permission to redistribute archived material before making it available publicly.

Visitors cannot delete repositories or snapshots. The **Admin** page lives at the private address created on first start (saved in `.admin/admin-login.txt` and shown in the log at each start). It is not linked from the site, `robots.txt` or the sitemap, and the admin API sits under that same address. Bookmark it; `/admin` returns "not found". The address only hides the page; the password is what protects it. The admin panel is organized into **Overview**, **Repositories**, **Removal requests**, **Settings** and **Account & security**. Admins can:

- hide a repository (visitors get "not found"), take it down (visitors see a removal notice and Git, raw and ZIP access stop), or make it public again;
- lock a repository so it is not checked automatically and visitors cannot start checks;
- turn on full Git history or other branches and tags per repository (applied from the next snapshot);
- delete a repository and all of its snapshots;
- close or reopen public submissions of new repositories;
- see disk use per repository and in total, and review removal requests sent from the legal page.

Admin sign-in uses an HttpOnly, SameSite=Strict cookie that lasts 12 hours, and login attempts are rate limited. Serve the site over HTTPS and set **Public address** (`PUBLIC_URL`) in Settings so the cookie is also marked `Secure`. Changing the password signs out every other session. Without admin, remove an archive by stopping the app and deleting `<owner>/<repo>`, `<owner>/.history/<repo>`, and `<owner>/.status/<repo>.json` inside the cache directory.

While the app is running, it checks each cached repository approximately once every 24 hours, including overdue checks at startup. Failed checks are shown in the app and retried after about an hour. It does not check while the app or computer is off. Use **Check now** to check immediately. Unchanged repositories are not downloaded again.

When files or releases change, a new snapshot becomes the latest only after it has fully downloaded; earlier snapshots are retained. Select a saved snapshot from the **Snapshot** menu to browse and download its files and releases, including items subsequently removed from GitHub. If a repository or download is unavailable, the existing snapshots remain intact. Historical snapshots are kept until an admin deletes them (each repository's **Options** in the admin panel lists its snapshots with a delete button), or automatically beyond `MAX_SNAPSHOTS` or the repository's own limit. Files that did not change are shared between snapshots with hard links, so unchanged content uses disk space once (set `DEDUPE_SNAPSHOTS=0` to turn this off). They only contain content successfully cached while it was available; they are not a substitute for an independent backup of the `cache` folder.

New snapshots receive a local SHA-256 manifest for cached repository files and release downloads, and are checked against it before being saved. Checks also run on the current snapshot during GitHub update checks; the selected snapshot displays the last result and time. Changes, missing entries, or additions are reported as mismatches. Git metadata is excluded, and symbolic links are recorded without following their targets. A match is against the host's local manifest, not a comparison with GitHub or a maintainer signature, and does not prove authenticity or completeness.

Snapshots created before this feature show **not yet checked** until the current snapshot's next successful GitHub check establishes a baseline from the files already present. The display identifies these later baselines; they cannot reveal changes made before the baseline was created. Historical snapshots without a manifest remain unchecked.

## Settings

Open the admin page and choose **Settings**. Changes apply immediately and are saved in `.admin/config.json` inside the cache directory, so they survive restarts and container rebuilds.

| Setting | Default | Purpose |
| --- | --- | --- |
| `MAX_REPOSITORIES` | `100` | Maximum repositories accepted into the archive. Existing archives remain readable if it is lowered. |
| `MAX_ASSETS` | `30` | Uploaded assets cached across the kept releases, newest first. Source ZIPs do not count. |
| `MAX_RELEASES` | `3` | Newest releases kept per snapshot (1–100). Admins can override it per repository. |
| `CACHE_WIKIS` | on | Save each repository's GitHub wiki. Per-repository override in the admin panel. |
| `CACHE_ISSUES` | on | Save issues, pull requests and their comments. Uses many GitHub API requests, so set a GitHub token first. Per-repository override in the admin panel. |
| `MAX_ISSUES` | `1000` | Most recently updated issues and pull requests kept per snapshot. |
| `MAX_ISSUE_COMMENTS` | `5000` | Issue comments kept per snapshot, oldest first. |
| `MAX_TOTAL_DISK_GB` | `0` | New snapshots are refused once the whole archive would exceed this many GB. `0` means no limit. |
| `WEBHOOK_URL` | empty | Discord or Slack webhook, or any address that accepts JSON. Gets a message when a repository disappears from GitHub, comes back, moves, gets a new snapshot, or a removal request arrives. **Send test message** checks it. |
| `NOTIFY_SNAPSHOTS` | on | Also send a webhook message for every new snapshot, not only removals and requests. |
| `MAX_FILE_SIZE_MB` | `250` | Maximum size in MiB of each release asset or source ZIP. |
| `MAX_RELEASE_SIZE_MB` | `2048` | Maximum combined release download size in MiB per snapshot, including source ZIPs. |
| `GITHUB_TOKEN` | empty | Optional token sent only to `api.github.com`; raises the API limit from 60 to 5,000 requests per hour. A fine-grained token with no permissions is enough. It is never shown again after saving. |
| `GITHUB_API_TIMEOUT_SECONDS` | `120` | Deadline for each GitHub API request. |
| `GITHUB_DOWNLOAD_TIMEOUT_SECONDS` | `3600` | Deadline for each release download. Raise it for large downloads on slow connections. |
| `MAX_SNAPSHOTS` | `0` | Saved (older) snapshots kept per repository; `0` keeps all. Older ones are deleted when a repository gets a new snapshot, or straight away with **Clean up now**. A repository's **Options** can set its own number (`0` keeps all for that repository). |
| `DEDUPE_SNAPSHOTS` | on | Shares identical files between snapshots with hard links. Turn off on filesystems without hard-link support. |
| `PUBLIC_URL` | empty | The site's public address, such as `https://archive.example.com`. Used for the sitemap, link previews and canonical links, and marks the admin cookie `Secure` when it starts with `https`. |
| `ADMIN_PATH` | random, created on first start | Private address of the admin page (one path segment). Changed under **Account & security**; `admin-login.txt` follows the change. |

The admin password is changed under **Account & security** and is stored as a salted scrypt hash in `.admin/credentials.json`.

Each setting can also be given as an environment variable of the same name, which is useful for scripted installs. The admin panel shows where each value comes from (saved in admin, environment variable, or default), and a value saved in the admin panel wins. `ADMIN_PASSWORD` works the same way: if it is set and no password has been saved, it is used and the admin address is derived from it unless `ADMIN_PATH` is set.

`PORT`, `HOST` and `REPO_CACHE_DIR` are read only when the app starts, so they stay environment variables (the Docker image already sets them). `HOST` defaults to `127.0.0.1`; set it to `0.0.0.0` inside a container and keep the published port bound to loopback unless it is protected by a trusted network and HTTPS proxy. `REPO_CACHE_DIR` defaults to the `cache` folder next to the app.

If a GitHub download times out, raise **Download timeout** (`GITHUB_DOWNLOAD_TIMEOUT_SECONDS`) in Settings. An API timeout instead names `GITHUB_API_TIMEOUT_SECONDS`.

## What is saved

By default the app clones the latest default branch without Git history. When adding a repository you can ask for **full Git history** and **other branches and tags** (up to 50 extra branches and the 100 newest tags); admins can change these later. Submodules are not cloned: the file browser shows them as links to their source, or to their archived copy when that repository is also in the archive. Files stored with Git LFS show a notice instead of the pointer text. It enables Git's long-path support for checkout on Windows. Git LFS files are stored as pointers rather than downloaded objects. It downloads the three latest releases returned by GitHub's releases API, including prereleases when returned, their source ZIPs, and up to `MAX_ASSETS` uploaded assets. When the limit is exceeded, assets are selected by newest upload time across all three releases. Draft releases are not included.

The app allows two concurrent cache jobs and 30 submissions per client IP per hour. It rejects repositories whose GitHub-reported size exceeds 1 GiB. Release downloads are subject to `MAX_FILE_SIZE_MB` and `MAX_RELEASE_SIZE_MB`, including source ZIPs. GitHub's repository size is only an estimate and does not limit actual checkout size. A failure or oversized selected download stops the operation and leaves any previous snapshot intact.

Files over 1 MiB and binary files are downloadable but not previewed in the file browser. Markdown files render as formatted previews; other text files show their original text. Markdown previews can display cached local PNG, JPEG, GIF, WebP, and AVIF images. HTTPS images and badges load directly from their original hosts, which can see the visitor's IP address; those images require internet access and may disappear. Relative Markdown links open cached files in the selected snapshot. Links to Markdown headings scroll to the heading when supported. Symbolic links are not followed. README, Markdown files, and release notes support common GitHub-flavored Markdown and sanitized HTML, including collapsible details and GitHub-style `[!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, and `[!CAUTION]` alerts. Scripts, unsafe HTML, and GitHub-specific extensions such as diagrams are not rendered. The original repository files remain available to download.

## Browsing features

- **Wiki, Issues and Pull requests tabs:** when a snapshot includes them, the repository page shows the wiki (with its sidebar and `[[Page]]` links), and separate GitHub-style **Issues** and **Pull requests** tabs with open counts, an Open / Closed switch, search, and each conversation with its comments. Issues and pull requests are cached by default; if GitHub refuses them (for example a rate limit), the code is still saved and the tab says why. A wiki that cannot be saved (for example a page name the server's file system does not allow) does not stop the snapshot; the Wiki tab explains what happened.
- **Previews:** images show as images, CSV and TSV files as tables (first 1,000 rows), and Jupyter notebooks with their cells, text output and plots. **Preview / Code** switches between the preview and the highlighted source. SVG files are shown as code on purpose, because they can contain scripts.
- **Explore filters and code search:** filter the archive by language or status (removed from GitHub, has releases, wiki or issues), or switch to **Code** to search the latest snapshot of every archived repository at once.
- **Feed:** `/feed.xml` is an Atom feed of new snapshots and repositories that disappear, come back or move. Hidden and taken-down repositories are left out.

- **Removed from GitHub:** when a check gets a 404, 451 (legal block) or finds the repository is private, the archive keeps its snapshots and shows a "Removed from GitHub" banner and badge. Renamed repositories show where they moved.
- **Code button:** clone any snapshot with `git clone <site>/git/<owner>/<repo>.git` (read-only) or download it as a ZIP.
- **Go to file and code search:** press `T` or use **Go to file** to jump to any file, and search file contents with the code search box.
- **Branches, tags and commits:** switch branch or tag from the branch menu, list commits on the **Commits** tab, and browse files at any cached commit.
- **Permalinks:** click line numbers (Shift-click for a range) to link to lines; **Copy permalink** pins the link to the current snapshot so it keeps working after updates. **Raw** opens a file at `/raw/<owner>/<repo>/<path>`.
- **Compare:** the **Compare** tab lists files added, changed and removed between two snapshots, with line diffs.
- **Search engines:** the site serves `robots.txt`, `sitemap.xml`, and server-rendered titles, descriptions, link-preview tags and README text for repository pages.

## Admin activity

The admin panel's **Activity** section lists checks that are running or finished in the last hour, with live progress for downloads, and recent events (new snapshots, removals, requests). Starting **Check now** from **Repositories** opens it automatically. Per repository, **Repositories** also sets how many releases to keep and whether to cache the wiki and issues (**Default** follows Settings).

## Code layout

`server.js` holds the HTTP routes and starts the app. The rest is in `lib/`:

| File | Purpose |
| --- | --- |
| `config.js` | Settings (admin panel, environment variables, defaults) and admin password storage |
| `storage.js` | Snapshots on disk: status files, SHA-256 manifests, sharing, retention, disk usage |
| `github.js` | GitHub API, release downloads, cloning, wikis and issues |
| `gitread.js` | Reading snapshots with Git: branches, files, search, compare, wiki and issue views, clone/ZIP serving |
| `archiver.js` | Checks, snapshots, background jobs, the scheduler and notifications |
| `auth.js`, `pages.js`, `util.js` | Admin sessions, server-rendered pages, shared helpers |

## License

raxcache is released under the [MIT License](LICENSE).

That license covers raxcache's own code only. Every archived repository keeps its original license, which applies to its files, releases, wiki and issues as served here.
