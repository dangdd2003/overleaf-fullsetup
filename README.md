# Overleaf CE Extend

Overleaf CE Extend brings missing enterprise and developer features to self-hosted Overleaf Community Edition: an in-editor AI assistant, comments and track changes, Git and cloud-storage sync, an MCP server, sandboxed multi-year TeX Live compilation, Typst, and a template gallery mirror. Every extension is open to every user of the instance; there are no plans, limits or payment flows.

It stays backward-compatible with upstream Overleaf CE. Every extension is modular and off by default: with no configuration, the instance runs as plain, untouched Overleaf CE, under the plain Overleaf CE name unless `OVERLEAF_APP_NAME` overrides it. Source repository: [github.com/dangdd2003/overleaf-fullsetup](https://github.com/dangdd2003/overleaf-fullsetup).

For base Overleaf CE features, see the [official Overleaf documentation](https://docs.overleaf.com).

## Contents

- [Repository layout](#repository-layout)
- [Deployment](#deployment)
- [Feature reference](#feature-reference) — numbered as in [variable.env.example](variable.env.example)
- [AI credits](#ai-credits)
- [Features without a toggle](#features-without-a-toggle)
- [Supporting documents](#supporting-documents)

## Repository layout

```
overleaf/            application monorepo (services, libraries, tools)
  services/web       web application; extensions live in modules/<name>/
  services/clsi     compile service (sandboxed sibling-container runner)
  services/browser  sandboxed headless-Chrome rendering for AI web_fetch
  services/mcp      standalone MCP entrypoint
  services/git-bridge  Git HTTP server (Java)
  server-ce         production image: Dockerfiles, init scripts, texlive/, typst/
dev-server/          hot-reload development stack (see dev-server/DESIGN.md)
data/                legacy bind-mount data from earlier releases (see upgrades)
docker-compose.yaml  single-host deployment (Docker Compose)
docker-stack.yaml    multi-node deployment (Docker Swarm / stack deploy)
nginx.conf           HTTPS reverse-proxy example terminating TLS in front of the app
variable.env.example environment template; copy to variable.env
.github/workflows    CI: app and service images, TeX Live images, Typst image
```

## Deployment

### Prerequisites

- Docker Engine 20.10.0 or later, with Compose V2 (`docker compose`).
- Minimum 2 CPU cores and 4 GB RAM; 4+ cores and 8+ GB RAM once TeX Live compiles, the browser service and AI features are in use.
- Images are published as `dangdoan2003/sharelatex-slim:latest` (no TeX Live inside; compiles in sibling containers) and `dangdoan2003/sharelatex:latest` (full TeX Live 2026 inside the container). The compose files deploy the slim image with sandboxed compiles on.

### Quick start

```bash
git clone https://github.com/dangdd2003/overleaf-fullsetup.git overleaf-extend
cd overleaf-extend
cp variable.env.example variable.env   # then edit: site URL, email, feature toggles
docker compose up -d
docker compose ps
```

The web app is published on all interfaces (`0.0.0.0:80:80`), so it is reachable at `http://localhost:80` and from other machines. For internet-facing use, put an HTTPS reverse proxy in front of it — see `nginx.conf` and the commented `nginx` service in `docker-compose.yaml`; then set `OVERLEAF_BEHIND_PROXY=true` and `OVERLEAF_TRUSTED_PROXY_IPS=loopback,uniquelocal` so rate limits count each visitor's own address. To keep the port on the host only, change the binding to `127.0.0.1:80:80`.

For a multi-node cluster, adapt `docker-stack.yaml` (site URL and footer text, placement constraints, host paths for data, Redis password) and deploy it with `docker stack deploy`. The stack file runs the same slim image with sandboxed compiles and an nginx service for TLS.

### Creating the administrator

```bash
docker compose exec overleaf /bin/bash -c \
  "cd /overleaf/services/web && node modules/server-ce-scripts/scripts/create-user.mjs --admin --email=admin@example.com"
```

This prints a URL for setting the admin password. Alternatively, an admin can create and activate accounts directly from `/admin/register` (see [user management](#7-admin-user--project-management)).

On the dev server, `./dev-server/dev up` bootstraps the admin automatically: it creates the account with a random password (or `ADMIN_EMAIL`/`ADMIN_PASSWORD` if set) and records the initial credentials in the owner-only file `dev-server/.admin-credentials`. Later starts preserve existing passwords. See [the dev server guide](dev-server/DESIGN.md).

### Persistent volumes

| Volume                | Container path            | Contents                                                |
| :-------------------- | :------------------------ | :------------------------------------------------------ |
| `overleaf-data`       | `/var/lib/overleaf`       | projects, uploads, caches, secrets, AI chat transcripts |
| `template-gallery`    | `/var/lib/template-gallery` | template gallery mirror (own volume, own backups)    |
| `overleaf-logs`       | `/var/log/overleaf`       | application and access logs                             |
| `mongo-data`          | `/data/db`                | MongoDB replica-set storage                             |
| `redis-data`          | `/data`                   | Redis persistence                                        |
| `browser-profile`     | `/data/profile`           | ephemeral browser-service profile (service is opt-in)   |
| `git-bridge-data`     | `/data`                   | Git Bridge bare repositories (service is opt-in)         |

Nothing stateful is written to the host filesystem; all data lives in Docker volumes, per deployment policy.

### Upgrading from earlier bind-mount releases

### S3 storage

Files can be kept in S3 instead of the data volumes, as in the [Overleaf documentation](https://docs.overleaf.com/on-premises/configuration/overleaf-toolkit/s3). The variables are in [variable.env.example](variable.env.example). Create a separate, private bucket for each:

| Bucket | Files | Account |
| :----- | :---- | :------ |
| `OVERLEAF_FILESTORE_TEMPLATE_FILES_BUCKET_NAME` | templates submitted by users | `OVERLEAF_FILESTORE_S3_*` |
| `OVERLEAF_FILESTORE_PREFETCH_TEMPLATE_FILES_BUCKET_NAME` | template gallery mirror | `OVERLEAF_FILESTORE_S3_*` |
| `OVERLEAF_HISTORY_PROJECT_BLOBS_BUCKET` | project files and their versions | `OVERLEAF_HISTORY_S3_*`; `OVERLEAF_FILESTORE_S3_*` reads it |
| `OVERLEAF_HISTORY_CHUNKS_BUCKET` | project changes | `OVERLEAF_HISTORY_S3_*` |
| `OVERLEAF_HISTORY_AI_CONVERSATION_BUCKET` | AI chats, and file texts to undo AI edits | `OVERLEAF_HISTORY_S3_*` |

The gallery mirror and the AI chats stay in their volumes while their bucket is not set. Setting a bucket does not move existing files.

Earlier releases stored data under `./data`. Volumes start empty, so copy the old data across before the first start with the new image pulled, or the instance comes up without users and projects:

```bash
docker compose down
docker compose run --rm --no-deps --entrypoint sh \
  -v ./data/overleaf:/from:ro \
  overleaf -c 'cp -a /from/. /var/lib/overleaf/ && cp -a /from/log/. /var/log/overleaf/'
docker compose run --rm --no-deps --entrypoint sh \
  -v ./data/mongo:/from:ro mongo -c 'cp -a /from/. /data/db/'
docker compose run --rm --no-deps --entrypoint sh \
  -v ./data/redis:/from:ro redis -c 'cp -a /from/. /data/'
docker compose up -d
```

If you use the Git bridge, copy `./data/git-bridge-data` into the `git-bridge-data` volume the same way. Keep `./data` until projects open and compile normally.

If you previously enabled the template gallery when it stored its mirror at `./data/overleaf/data/template-gallery`, move it into the new dedicated volume:

```bash
docker compose stop overleaf
docker compose run --rm --no-deps --entrypoint sh \
  -v ./data/overleaf/data/template-gallery:/from:ro \
  overleaf -c 'cp -a /from/. /var/lib/template-gallery/'
docker compose up -d overleaf
# only after the Templates admin page shows storage healthy and items intact:
rm -rf ./data/overleaf/data/template-gallery
```

### Sandboxed compilers

`docker-compose.yaml` and `docker-stack.yaml` mount the Docker socket and run the slim image with `SANDBOXED_COMPILES=true`: each project compiles in its own sibling Docker container (stopped after 30 idle minutes, removed after one hour) with `CapDrop: ALL`, `no-new-privileges` and a custom seccomp profile. The socket gives the app container control of the Docker host, so do not share that host with other workloads.

The full image can instead compile natively inside the container (`SANDBOXED_COMPILES=false`) without isolation between users; that suits a private single-tenant instance only.

Mandatory variables for sandboxed compiles (see [section 8](#8-tex-live-compiles--sandbox)):

```env
SANDBOXED_COMPILES=true
TEX_LIVE_DOCKER_IMAGE='dangdoan2003/texlive-full:2026'
ALL_TEX_LIVE_DOCKER_IMAGES='dangdoan2003/texlive-full:2026,dangdoan2003/texlive-full:2025,dangdoan2003/texlive-full:2024,dangdoan2003/texlive-full:2023,dangdoan2003/texlive-full:2022,dangdoan2003/texlive-full:2021,dangdoan2003/texlive-full:2020,dangdoan2003/texlive-full:2019'
ALL_TEX_LIVE_DOCKER_IMAGE_NAMES='2026 (Latest),2025,2024,2023,2022,2021,2020,2019'
```

Pull the images you offer, or set `TEX_LIVE_AUTO_PULL_ENABLED=true`:

```bash
docker pull dangdoan2003/texlive-full:2026
docker compose up -d
```

### Public registration safety

Public signup requires email confirmation and an isolated compiler. Web verifies the runner of the configured CLSI on every registration request and returns HTTP 503 when it cannot confirm the Docker runner. Supported deployments use the trusted co-located CLSI (`http://127.0.0.1:3013`) or a dedicated CLSI at an HTTPS origin with a valid trusted certificate; set `CLSI_HOST` to that full origin for the dedicated case. Remote plain HTTP, alternate backends and backend pools are rejected, and nothing should proxy or load-balance the loopback address. This check relies on those deployment trust boundaries and does not by itself prove sandbox strength — configure the compiler sandbox as described above.

### Building images yourself

`.github/workflows/` builds and publishes the repository's images (`sharelatex-base`, `sharelatex`, `sharelatex-slim`, `ai-browser`, `git-bridge`, `pandoc`, the TeX Live years and Typst); a push builds only the images whose own files changed. `overleaf/server-ce/cloudbuild.public.yaml` and `overleaf/server-ce/Makefile` document the same steps for local or manual runs (use them as reference, not through `make`). A TeX Live year builds with:

```bash
cd overleaf/server-ce/texlive
docker buildx bake full-2021 --load
```

Optional conversion and Typst images:

```bash
docker build -t pandoc:3.14 - < overleaf/server-ce/Dockerfile.pandoc
docker build -t dangdoan2003/typst -f overleaf/server-ce/typst/Dockerfile overleaf/server-ce
```

## Feature reference

Each section number matches the numbered block in [variable.env.example](variable.env.example), which lists the required settings; this page documents required and optional ones. `*` marks a required variable; `—` an unset default. Keys and URL lists accept one value or a comma-separated list.

### 1. AI Assist

In-editor LLM assistant for LaTeX authoring, compile diagnostics, contextual writing tools and web research. Module guide: [AI Assist](overleaf/services/web/modules/ai-assist/README.md) — it covers the full tool list, provider setup, credits and data layout.

- **Chat agent** with Manual / Accept Edits / Plan execution modes enforced server-side on every tool call, and 33 tools: 15 project tools (outline, packages, references, read/search/edit/create files, compile, settings), 7 read-only compiled-PDF tools (page view, overview thumbnails, text search, block-to-source mapping, build-to-build diff, style inspection, viewer highlighting), 8 collaborator tools (comments and tracked changes under the user's name), and `web_search` / `web_fetch`.
- **Slash commands** (`/fix`, `/layout`, `/preamble`, `/rewrite`, `/proofread`, `/translate`, `/cite`, `/bib`, `/table`, `/figure`, `/equation`, `/explain`, `/summarize`, `/review`, `/check`) that freeze instructions, parsed parameters and pre-gathered project context into a turn without touching the system prompt, preserving provider prompt caching.
- **Inline editor features**: ghost-text completion, grammar and language suggestions with diff preview, writing tools on the selection, TeXGPT title/abstract/keyword generation, equation and table generators (text or image input), an empty-line prompt bar, and an edit-glow animation that scrolls to applied AI changes.
- **Chat infrastructure**: persistent transcripts saved under `/var/lib/overleaf/data/ai-assist`, auto-generated chat titles, background runs that survive tab switches, checkpoint rewind (code, conversation, or both) and chat forking with live diff preview.
- **Compile panel**: one-click **Suggest Fix** that diagnoses errors and proposes a diff; project-derived starter prompts; selection-aware quick actions; PDF viewer context (visible pages, selected text and boxed regions handed to the agent as source lines).
- **Per-project instructions**: an `AGENTS.md` in the project root is read once per run and injected as a second system block. Case-insensitive filename, root only, no size limit, read failures ignored.
- **Providers**: OpenAI-compatible endpoints, Anthropic, Google Gemini and local Ollama, with Fast and Advanced model slots, configurable reasoning effort, vision input (2 images, 4 MB each), and live settings sync with approval diffs. Admins configure models at `/admin/ai`; users opt in under Account Settings → AI Features.

Core variables:

| Variable                              | Default   | Description                                                        |
| :------------------------------------ | :-------- | :----------------------------------------------------------------- |
| `AI_ASSIST_ENABLED`\*                 | `false`   | Turn on AI Assist.                                                 |
| `AI_ASSIST_REQUEST_TIMEOUT_SECONDS`   | `180`     | Seconds to wait for a model's first reply; raise for slow local models. |
| `AI_ASSIST_TOKEN_ENCRYPTION_SECRET`   | generated | Encrypts saved provider keys and connector sign-ins; kept in the data volume. |
| `DOCKER_HOST_GATEWAY`                 | auto      | Docker host IP for `localhost` model URLs (host networking, Podman). |

Optional web research (`web_search`/`web_fetch`; enabled with AI Assist unless `AI_ASSIST_WEB_TOOLS_ENABLED=false`). Server-side keys or URLs turn search on for all users; users can also configure their own keys under **Manage AI → Web Tools**. Search and fetch do not consume AI credits. Results are cached (`AI_ASSIST_WEB_SEARCH_CACHE_HOURS`, `AI_ASSIST_WEB_SEARCH_MAX_CACHED_SEARCHES`, `AI_ASSIST_WEB_SEARCH_MAX_CACHED_PAGES`) and support key rotation:

| Variable                                    | Description                              |
| :------------------------------------------ | :--------------------------------------- |
| `AI_ASSIST_SEARXNG_URLS`                    | SearXNG instance URLs.                   |
| `AI_ASSIST_TAVILY_API_KEYS`                 | Tavily keys.                             |
| `AI_ASSIST_EXA_API_KEYS`                    | Exa keys.                                |
| `AI_ASSIST_JINA_API_KEYS`                   | Jina keys.                               |
| `AI_ASSIST_FIRECRAWL_API_KEYS`              | Firecrawl cloud keys.                    |
| `AI_ASSIST_FIRECRAWL_SELFHOSTED_URLS`       | Self-hosted Firecrawl URLs.              |
| `AI_ASSIST_LANGSEARCH_API_KEYS`             | LangSearch keys.                         |
| `AI_ASSIST_OLLAMA_API_KEYS`                 | Ollama web-search keys.                  |
| `AI_ASSIST_WEBSEARCHAPI_API_KEYS`           | WebSearchAPI keys.                       |
| `AI_ASSIST_TINYFISH_API_KEYS`               | TinyFish keys.                           |
| `AI_ASSIST_PARALLEL_API_KEYS`              | Parallel keys.                           |
| `AI_ASSIST_MCP_URLS`                        | Custom search endpoints: `POST {"q"}` returning `{"results":[...]}`. |
| `AI_ASSIST_MCP_BEARER_TOKEN`, `AI_ASSIST_MCP_HEADERS` | Auth for the custom endpoints. |

Optional browser service for JavaScript-heavy pages: the `overleaf` container sends authenticated render requests to a separate `browser` container running sandboxed headless Chrome (Patchright) behind an SSRF-filtering proxy that blocks private, loopback and metadata addresses. Uncomment the `browser` service, start with `docker compose --profile browser up -d`, generate a token (`openssl rand -hex 32`), set it as `BROWSER_TOKEN` on the browser container, and point the app at it:

| Variable                      | Default | Description                                             |
| :---------------------------- | :------ | :------------------------------------------------------ |
| `AI_ASSIST_BROWSER_URL`       | —       | Browser service URL, e.g. `http://browser:3000`.        |
| `AI_ASSIST_BROWSER_TOKEN`     | —       | Browser service token; same value as `BROWSER_TOKEN`.  |
| `BROWSER_CAPACITY` (browser)  | `2`     | Pages rendered concurrently.                            |
| `BROWSER_LANG` (browser)      | `en-US` | Browser locale, e.g. `vi-VN`.                           |
| `UPSTREAM_PROXY` (browser)    | —       | Outbound proxy: `http://user:pass@host:port` or `socks5://…`. |

External MCP connectors for the agent support OAuth, API-key headers and per-chat tool selection.

### 2. Collaboration & Review

Inline comment threads with resolution, user @mentions, track changes with per-user suggestions and accept/reject workflows, a dedicated Reviewer role, and batched email digests (ready five minutes after the last new comment, or fifteen after the first pending one; batches survive web restarts in Redis and retry with backoff). Module guide: [Collaboration & Review](overleaf/services/web/modules/collaboration/README.md).

| Variable                 | Default | Description                                                              |
| :----------------------- | :------ | :---------------------------------------------------------------------- |
| `COLLABORATION_ENABLED`\* | `false` | Turn on comments, track changes, the Reviewer role, @mentions and digests. |

### 3. Cloud sync: Google Drive, Dropbox, Nextcloud

Two-way sync between a project and a folder in the owner's cloud storage, with conflict copies, deletion and rename propagation, and an account-wide sync manager at `/user/sync`. Module guides: [Google Drive](overleaf/services/web/modules/google-drive-sync/README.md) · [Dropbox](overleaf/services/web/modules/dropbox-sync/README.md); the shared core lives in `modules/file-sync` and `modules/nextcloud-sync`.

| Variable                            | Default | Description                                        |
| :---------------------------------- | :------ | :------------------------------------------------- |
| `GOOGLE_DRIVE_ENABLED`\*            | `false` | Turn on Google Drive sync.                         |
| `GOOGLE_DRIVE_CLIENT_ID`\*          | —       | Google OAuth client ID.                            |
| `GOOGLE_DRIVE_CLIENT_SECRET`\*       | —       | Google OAuth client secret.                       |
| `GOOGLE_DRIVE_MAX_RPS`              | `8`     | Drive requests/second per web process.             |
| `DROPBOX_ENABLED`\*                 | `false` | Turn on Dropbox sync.                              |
| `DROPBOX_CLIENT_ID`\*               | —       | Dropbox App Folder app key.                        |
| `DROPBOX_CLIENT_SECRET`\*           | —       | Dropbox app secret; also verifies webhooks.        |
| `DROPBOX_APP_NAME`                  | —       | Dropbox app name, for the Apps/ folder link.       |
| `NEXTCLOUD_ENABLED`\*               | `false` | Turn on Nextcloud sync; no app registration needed. |
| `OVERLEAF_SITE_URL`                 | `http://localhost` | Public site address; base of redirect and webhook URLs. |

Provider registration: Google Drive needs a Web OAuth client with redirect `<OVERLEAF_SITE_URL>/oauth/google-drive/callback` and the restricted `auth/drive` scope (public apps need Google verification); Dropbox needs an App Folder app with redirect `<OVERLEAF_SITE_URL>/oauth/dropbox/callback` and webhook `<OVERLEAF_SITE_URL>/dropbox/webhook`; Nextcloud needs nothing — each user enters their server's public HTTPS address and authorizes with Login Flow v2.

Behaviour worth knowing: projects sync to `Overleaf/<project name>` (Dropbox: `Apps/<app name>/<project name>`); edits upload ~15 seconds after the last change; pushes arrive within seconds where supported and otherwise within 5 minutes; conflicts are kept as `<name> (<Provider> Conflict …)` copies; deletions propagate unless the other side changed the file; files over 50 MB, Google Docs, OS files, `.git` and build output are skipped and listed with a reason. Linking syncs owned projects; a new cloud folder becomes a project after the next account check; older folders are imported through **Import**. Every user may link and sync; an administrator can still switch each provider on or off per user. Test with disposable projects before rollout. Token encryption secrets are generated on first start and live in the data volume; changing one forces users to reconnect.

### 4. Repository sync: GitHub, GitLab, Gitea

Bi-directional sync between projects and Git repositories, driven from the editor's **Sync** button (nothing syncs on its own; diverging changes are pushed to an `overleaf-sync-*` branch). Module guides: [GitHub](overleaf/services/web/modules/github-sync/README.md) · [GitLab](overleaf/services/web/modules/gitlab-sync/README.md) · [Gitea](overleaf/services/web/modules/gitea-sync/README.md).

| Variable                | Default | Description                                        |
| :---------------------- | :------ | :------------------------------------------------- |
| `GITHUB_SYNC_ENABLED`\* | `false` | Turn on GitHub sync. Needs the client ID and secret. |
| `GITHUB_CLIENT_ID`\*    | —       | GitHub OAuth app client ID.                        |
| `GITHUB_CLIENT_SECRET`\*| —       | GitHub OAuth app client secret.                   |
| `GITLAB_SYNC_ENABLED`\* | `false` | Turn on sync with users' own GitLab servers; users enter the address and a token with scope `api`. |
| `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET` | — | Add gitlab.com through its OAuth app (confidential, callback `<OVERLEAF_SITE_URL>/auth/gitlab/callback`, scope `api`). |
| `GITEA_SYNC_ENABLED`\*  | `false` | Turn on sync with users' own Gitea servers; users enter the address and a token with scopes `write:user`, `write:organization` and `write:repository`. |
| `GITEA_CLIENT_ID`, `GITEA_CLIENT_SECRET` | — | Add gitea.com through its OAuth app (confidential client, callback `<OVERLEAF_SITE_URL>/auth/gitea/callback`). |

GitHub callback URL: `<OVERLEAF_SITE_URL>/auth/github/callback`. Existing GitHub grants may need reconnecting for `read:org`. gitlab.com and gitea.com are supported only when their client ID and secret are set. Addresses of self-managed Gitea or GitLab servers must be public HTTPS on port 443 with a trusted certificate (Nextcloud also allows port 8443); redirects are not followed. A project syncs only with accounts of its owner; ownership transfer or unlinking removes its links (cloud files stay).

### 5. Git Bridge & Personal Access Tokens

Standard Git clone/pull/push over HTTPS using scoped personal access tokens (`olp_…`). Tokens also serve the REST API and turn on together with Git Bridge or MCP. Two containers: `overleaf` manages token generation, authentication and proxying; `git-bridge` is the Java Git HTTP server with local bare repositories and optional S3 cold-storage offload. Module guides: [Git Bridge](overleaf/services/web/modules/git-bridge/README.md) · [Personal Access Tokens](overleaf/services/web/modules/personal-access-token/README.md).

| Variable (`variable.env`) | Default      | Description                                  |
| :------------------------ | :----------- | :------------------------------------------- |
| `GIT_BRIDGE_ENABLED`\*    | `false`      | Turn on Git Bridge and access tokens.        |
| `GIT_BRIDGE_HOST`         | `git-bridge` | Git Bridge service name.                     |
| `GIT_BRIDGE_PORT`         | `8000`       | Git Bridge port.                             |

| Variable (`git-bridge` container) | Default | Description |
| :--- | :--- | :--- |
| `GIT_BRIDGE_API_BASE_URL` / `GIT_BRIDGE_POSTBACK_BASE_URL` | `http://overleaf:3000/api/v0` / `http://git-bridge:8000` | Overleaf API URL and this container's URL; set when service names differ. |
| `GIT_BRIDGE_ROOT_DIR` | `/data` | Directory for local bare repositories. |
| `GIT_BRIDGE_BIND_IP`, `GIT_BRIDGE_PORT`, `GIT_BRIDGE_IDLE_TIMEOUT` | `0.0.0.0`, `8000`, `30000` | Bind address, listen port, idle timeout (ms). |
| `GIT_BRIDGE_SERVICE_NAME` | `Overleaf` | Name in HTTP headers and Git error messages. |
| `GIT_BRIDGE_USER_PASSWORD_ENABLED` | `false` | Allow Git login with the account password instead of a token. |
| `GIT_BRIDGE_REPOSTORE_MAX_FILE_NUM`, `GIT_BRIDGE_REPOSTORE_MAX_FILE_SIZE` | `2000`, `52428800` | Per-repository file count and single-file size limits. |
| `GIT_BRIDGE_JVM_ARGS` | container-aware defaults | JVM arguments for the Git Bridge process. |
| `GIT_BRIDGE_SWAPSTORE_TYPE` | `noop` | `s3` enables offloading inactive repos to S3-compatible storage (`GIT_BRIDGE_SWAPSTORE_AWS_*`, `GIT_BRIDGE_SWAPSTORE_S3_BUCKET_NAME`, `GIT_BRIDGE_SWAPSTORE_AWS_ENDPOINT`, watermarks `GIT_BRIDGE_SWAPJOB_LOW_GIB`/`HIGH_GIB`, interval and compression settings). |

Uncomment the `git-bridge` service in `docker-compose.yaml` to run it.

### 6. MCP server

A Model Context Protocol server at `<OVERLEAF_SITE_URL>/mcp` for external agents and IDEs (ChatGPT, Claude Desktop, Cursor, …) to work with projects, files, compile runs, comments and tracked changes, over Streamable HTTP or stdio, with OAuth 2.1 refresh tokens and ChatGPT account identification. Module guide: [MCP](overleaf/services/web/modules/mcp/README.md).

| Variable               | Default | Description                                            |
| :--------------------- | :------ | :----------------------------------------------------- |
| `MCP_ENABLED`\*        | `false` | Turn on the MCP server at `/mcp`.                      |
| `MCP_TOKEN_ENCRYPTION_SECRET` | generated | Encrypts the OAuth signing key in MongoDB; kept in the data volume. |
| `MCP_TOKEN`            | —       | Access token for local stdio use (`node app.js --stdio`). |
| `MCP_ALLOWED_HOSTS`    | —       | Extra hostnames serving `/mcp`.                        |
| `MCP_ALLOWED_ORIGINS`  | —       | Extra browser origins allowed to call `/mcp`; no `*`.  |

### 7. Admin user & project management

- **User directory** (`/admin/users`): search by name, email or ID; bulk-create accounts from CSV/JSON; batch-manage active sessions.
- **User governance** (`/admin/users/:userId`): edit profiles, grant site admin, generate password resets, soft-delete or purge accounts.
- **Admin registration** (`/admin/register`): create and activate accounts directly, without email flows.
- **Ownership transfer** (`/admin/project`): look up projects by ID or URL and reassign ownership.
- **Audit logs** with initiator identity and IP address.

Module guides: [Admin User Management](overleaf/services/web/modules/admin-user-management/README.md) · [Admin Project Management](overleaf/services/web/modules/admin-project-management/README.md).

| Variable                           | Default | Description                             |
| :--------------------------------- | :------ | :-------------------------------------- |
| `ADMIN_USER_MANAGEMENT_ENABLED`\*  | `false` | Turn on user admin at `/admin/users`.   |
| `ADMIN_PROJECT_MANAGEMENT_ENABLED`\*| `false` | Turn on project admin at `/admin/project`. |

### 8. TeX Live compiles & sandbox

Executes compilation jobs in isolated sibling containers with dropped capabilities, `no-new-privileges` and custom seccomp profiles. The pre-built images cover TeX Live 2019–2026 and carry the full scheme of their year, the Microsoft core fonts, Google Fonts, R with knitr (`.Rtex`), prebuilt font caches and PhiTeX; each builds on amd64 and arm64 from its own folder `overleaf/server-ce/texlive/<year>` (`tlnet.txt` snapshot, `apt.txt`, `r-packages.txt`, `Dockerfile`s ending in a test compile).

| Variable                                | Default | Description                                              |
| :-------------------------------------- | :------ | :------------------------------------------------------- |
| `SANDBOXED_COMPILES`\*                  | `false` | Compile in sibling Docker containers.                    |
| `TEX_LIVE_DOCKER_IMAGE`\*               | —       | Default TeX Live image.                                  |
| `ALL_TEX_LIVE_DOCKER_IMAGES`\*          | —       | Images users can pick.                                  |
| `ALL_TEX_LIVE_DOCKER_IMAGE_NAMES`\*     | —       | Display names for those images, same order.              |
| `TEX_LIVE_AUTO_PULL_ENABLED`            | `false` | Pull new TeX Live images at startup and every hour, and remove the replaced ones. |
| `SKIP_TEX_LIVE_CHECK`                   | `false` | Skip the startup image consistency check.                |
| `APPARMOR_PROFILE`                      | —       | AppArmor profile for compiles, loaded on the host.       |
| `DOCKER_RUNTIME`                        | —       | Container runtime for compiles, e.g. `runsc` (gVisor).   |
| `SANDBOXED_COMPILES_HOST_DIR_COMPILES`  | auto    | Host path of the compiles dir, if detection fails.       |
| `SANDBOXED_COMPILES_HOST_DIR_OUTPUT`    | auto    | Host path of the output dir, if detection fails.         |

All images in `ALL_TEX_LIVE_DOCKER_IMAGES` must share the registry and namespace of `TEX_LIVE_DOCKER_IMAGE` (for example all under `dangdoan2003/`); projects store the prefixed image name, so an image from another registry cannot be compiled. On every start with sandboxed compiles on, the app verifies that the default image is listed, all images share one registry, and every project's image is still offered; on failure the container refuses to start and the log names the fixing script (`scripts/backfill_project_image_name.mjs` or `scripts/update_project_image_name.mjs` — run it with `SKIP_TEX_LIVE_CHECK=true`). Without `TEX_LIVE_AUTO_PULL_ENABLED`, pull the year images again after upgrading the app: older or foreign images compile without "Current page" mode. See the [CLSI sandboxed compile guide](overleaf/services/clsi/README.md#extended-ce-sandboxed-tex-live-compiles).

### 9. Editor, document and compiler extensions

**API docs** — interactive OpenAPI 3.0 docs at `/api-docs` (spec at `/api/v0/openapi.json`), tailored to enabled extensions; requires a logged-in session. Guide: [API Docs](overleaf/services/web/modules/api-docs/README.md). `API_DOCS_ENABLED`\* (`false`) turns it on.

**Open in Overleaf** — lets other websites open LaTeX snippets, files or zipped projects as a new project through links or forms to `/docs`, accepting the same parameters as overleaf.com's API so existing buttons work after changing the host; the usage guide is at `/devs`. Guide: [Open in Overleaf](overleaf/services/web/modules/open-in-overleaf/README.md). `OPEN_IN_APP_API_ENABLED`\* (`false`) turns it on.

**Document conversions** — import Word and Markdown; export Word, Markdown, HTML, responsive HTML5 and EPUB with formulas as MathML. Pandoc converts everything except the HTML5/EPUB export of LaTeX projects, which TeX4ht builds with LaTeX itself in the project's TeX Live image, so packages, bibliographies and TikZ work as in a compile. Typst documents render with their own packages first. Guide: [Pandoc Conversions](overleaf/services/web/modules/pandoc-conversions/README.md).

| Variable                      | Default | Description                                                                 |
| :---------------------------- | :------ | :-------------------------------------------------------------------------- |
| `PANDOC_CONVERSIONS_ENABLED`\*| `false` | Turn on conversions (legacy `ENABLE_PANDOC_CONVERSIONS=true` also works).   |
| `PANDOC_IMAGE`                | published image | Pandoc image for sandboxed compiles; build locally or name a published one. |
| `CLSI_CONVERSION_TIMEOUT_SECONDS` | `60` | Time limit of one Pandoc or Typst run; TeX4ht uses the project's compile timeout (9 min max). |

With `SANDBOXED_COMPILES=false` the standard image runs its own Pandoc without the container limits below — fine for a private instance. With sandboxed compiles, each conversion container gets at most 1 GB memory (or half the host's), one CPU and 256 processes; adjust via the `conversions` group of `COMPILE_GROUP_DOCKER_CONFIGS`.

**Bulk project import** — upload several project ZIPs at once (e.g. Overleaf exports), each with compiler and main-document detection plus a test compile. Guide: [Bulk Import](overleaf/services/web/modules/bulk-import/README.md). `BULK_IMPORT_ENABLED`\* (`false`) turns it on.

**Python runner** — open a `.py` file and press **Run**: the script executes in the user's browser (Pyodide), using no server resources, and writes figures and tables into the project; also adds completion, linting and formatting for `.py` files. Guide: [Python Runner](overleaf/services/web/modules/python-runner/README.md). `PYTHON_RUNNER_ENABLED`\* (`false`) turns it on; both images always include the runtime.

**Current page compile** — compile only the pages on screen, for pdfLaTeX/XeLaTeX/LuaLaTeX on TeX Live 2022+. Pages stay in memory 3 minutes after the last compile, sharing a server-wide budget adjustable under Admin → Site Compilers. `CURRENT_PAGE_COMPILE_ENABLED` (`false`) turns it on; needs `SANDBOXED_COMPILES=true`.

**PhiTeX** — a fifth compiler next to pdfLaTeX, LaTeX, XeLaTeX and LuaLaTeX that keeps the document in memory and typesets only what an edit changes, so with Auto Compile on the PDF follows the typing; it picks pdfLaTeX or XeLaTeX itself and falls back to latexmk for documents that need more (LuaLaTeX, nomenclatures, SVG figures). `PHITEX_ENABLED` (`false`) shows it in the compiler menu; TeX Live images and the full app image must be pulled again so they contain it, and it has its own rate limit of 100 compiles per 20 seconds per user. A resident PhiTeX document holds 0.4–1.2 GB of memory (dense slides up to 2.5 GB) out of a 2 GB server-wide default — raise it under Admin → Site Compilers before heavy use. Details: [PhiTeX](overleaf/server-ce/texlive/phitex/README.md).

**Typst** — a sixth compiler for `.typ` files, with editor highlighting, outline headings and inline error display. Choosing a `.typ` root document switches the project to Typst and back again for LaTeX files.

| Variable                | Default | Description                                                          |
| :---------------------- | :------ | :-------------------------------------------------------------------- |
| `TYPST_ENABLED`         | `false` | Show Typst in the compiler menu and edit `.typ` files as text.        |
| `ALL_TYPST_VERSIONS`    | all in image | Typst versions to offer, newest first, e.g. `0.15.1,0.14.2`; projects on other versions compile with the first listed. |
| `TYPST_PACKAGES_VOLUME` | `typst-packages-cache` | Docker volume with the shared package cache (sandboxed compiles). |

Typst runs in its own image (`typst:latest` in the TeX Live image's registry/namespace) holding every stable release from 0.8.0 to 0.15.1; the slim app image has none. Packages from Typst Universe are downloaded on demand — sandboxed compiles reach only `packages.typst.org` through the app container, so set `HTTPS_PROXY` on the app container when the server needs a proxy. The shared package cache holds the packages unused longest out at 2 GB (last-2-hour packages always stay); it needs no backup and `docker compose down -v` keeps it, but `docker volume rm` deletes it, and two installations on one host need a volume each. Code/PDF jumps go by line and need Typst 0.9+; **Fast [draft]** replaces images with empty frames; current-page and stop-on-first-error are LaTeX-only, and Typst makes no PDF when there is an error.

**Add files from another project or a URL** — `ENABLED_LINKED_FILE_TYPES` (default `project_file,project_output_file`) controls the editor's Add files / Insert figure sources: another project's files and its compiled output, plus `url` to let the server download external URLs itself (public addresses only, 30 seconds and 50 MB at most). An empty value turns all sources off.

**R Markdown** — `.Rmd` files are root documents under sandboxed compiles and open in code mode (the LaTeX visual mode does not fit Markdown), compiled by the TeX Live image's knitr. See the module note: [R Markdown](overleaf/services/web/modules/r-markdown/README.md).

**Cross-references** — hover a `\ref` or `\cite` to preview its target (also across files), **Go to target** and **Find usages** for labels, citation keys and macros, warnings for undefined and duplicated names with Code check on, and rename-across-files with a previewed diff (Shift+F2). On by default; an admin can switch it off per account. Guide: [Cross-References](overleaf/services/web/modules/cross-references/README.md).

### 10. Template gallery

A local mirror of the overleaf.com gallery served at `/latex/templates` (old `/templates` URLs redirect), syncing on demand or on a schedule managed from the Templates admin page, including outbound proxy settings. Stored on its own `template-gallery` volume so the large mirror is backed up separately. Guide: [Template Gallery](overleaf/services/web/modules/template-gallery/README.md).

| Variable                    | Default | Description                                                          |
| :-------------------------- | :------ | :-------------------------------------------------------------------- |
| `TEMPLATE_GALLERY_ENABLED`\* | `false` | Turn on the gallery at `/latex/templates`.                            |
| `TEMPLATE_GALLERY_FETCH_RPM` | `30`    | Requests per minute to overleaf.com per web process, shared by all routes (1–120). |

### 11. References

My Library, citation search in the editor, a visual `.bib` editor, and Zotero/Mendeley integration (import and refresh `.bib` files, sync collections to the Library). Guide: [References](overleaf/services/web/modules/references/README.md).

| Variable                              | Default | Description                                       |
| :------------------------------------ | :------ | :------------------------------------------------ |
| `REFERENCES_ENABLED`\*                | `false` | Turn on the References features.                  |
| `ZOTERO_CLIENT_KEY`, `ZOTERO_CLIENT_SECRET` | — | Zotero app (callback `<OVERLEAF_SITE_URL>/oauth/zotero/callback`); hidden without them. |
| `MENDELEY_CLIENT_ID`, `MENDELEY_CLIENT_SECRET` | — | Mendeley app (redirect `<OVERLEAF_SITE_URL>/oauth/mendeley/callback`); hidden without them. |
| `REFERENCES_LIBRARY_SIZE_LIMIT_MB`   | unset | Storage limit of My Library per user, in MB; no limit when unset. |

### 12. Public site & signup

| Variable                        | Default | Description                                             |
| :------------------------------ | :------ | :------------------------------------------------------ |
| `PUBLIC_REGISTRATION_ENABLED`\* | `false` | Self-service signup at `/register`; otherwise visitors are told to contact the admin. |
| `RECAPTCHA_SITE_KEY`, `RECAPTCHA_SECRET_KEY` | — | Google reCAPTCHA v2 (invisible) on login, signup, password reset and adding an email. Set both; a wrong or missing secret key blocks all logins. Browsers that logged in before skip it for 90 days. |
| `RECAPTCHA_ENDPOINT`            | `https://www.google.com/recaptcha/api/siteverify` | Override when the server cannot reach google.com. |
| `CAPTCHA_TRUSTED_USERS`         | —       | Comma-separated emails never challenged.                |
| `LEGAL_PAGE_ENABLED`\*          | `false` | Privacy & Terms page at `/legal`, linked from the footer. |

Public registration needs outbound email with `EMAIL_CONFIRMATION_DISABLED` unset or `false`, and stays off with LDAP or SAML: new users confirm their address with a 6-digit code before logging in. Users can also add further emails from `/user/settings`, confirmed the same way. Public signup additionally passes the compiler trust check described under [public registration safety](#public-registration-safety).

### 13. Support details

| Variable                          | Default | Description                                           |
| :-------------------------------- | :------ | :---------------------------------------------------- |
| `OVERLEAF_SUPPORT_EMAIL`          | —       | Public contact address on `/contact`; unset hides it. Also receives contact-form messages when `OVERLEAF_ADMIN_EMAIL` is not set. |
| `OVERLEAF_STATUS_PAGE_URL`         | —       | Status page linked from maintenance and error pages.  |
| `OVERLEAF_LOGIN_SUPPORT_TITLE`    | —       | Support title shown on the login page.                 |
| `OVERLEAF_LOGIN_SUPPORT_TEXT`     | —       | Support text shown on the login page.                 |

## AI credits

AI usage is accounted in credits — 1 credit is $0.001 of provider cost, worked out from each model's saved prices per million tokens — but nothing is sold and there are no plans. By default there is no monthly limit: usage is recorded, no request is refused. An administrator can set a monthly allowance for the site or per user under `/admin/ai`, grant or deduct wallet credits, reset a month's usage and read the history; the same actions are available per user under Manage Users → a user → AI. Requests reserve an estimate and settle on reported usage, so two simultaneous requests cannot spend the same credits; a request that fails before any reply costs nothing. Out-of-credit requests are refused with HTTP `402` (`aiCreditsExhausted`) only when an allowance is in force, and the user can send a **Request more credits** message that an administrator approves or declines. On sites with public registration, outgoing email and a monthly allowance, monthly credits wait until the user has confirmed their email address, so throwaway accounts cannot use the provider. Full rules, including month boundaries, wallet expiry and crash settlement, are in the [AI Assist module guide](overleaf/services/web/modules/ai-assist/README.md).

## Features without a toggle

These ship enabled and need no environment variable:

- **Symbol palette** — LaTeX symbol insertion with search, pins and recents, offering the full catalog for every user.
- **Full-project search** — searching across all of a project's files, not only the open document.
- **Multiple emails and admin registration** — see sections 7 and 12.
- **Contact page** — public support details at `/contact`, driven by the variables in section 13.
- **History restore, word count, themed modals** — upstream CE split tests pinned enabled for every instance.

## Supporting documents

- [dev-server/DESIGN.md](dev-server/DESIGN.md) — hot-reload development stack: layout, components, verification.
- Module guides — every extension documents itself in `overleaf/services/web/modules/<name>/README.md`.
