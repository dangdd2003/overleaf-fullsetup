# Overleaf CE Extend

**Overleaf CE Extend** brings missing enterprise and developer features to self-hosted Overleaf Community Edition (CE)—including an integrated AI writing assistant, track changes and comments, direct Git access, cloud syncing, and sandboxed TeX Live compilation.

It remains 100% backward-compatible with upstream Overleaf CE. Every extension is modular, isolated, and disabled by default; without configuration, the instance runs as standard, untouched Overleaf CE.

### Key Features at a Glance

- **AI Assist**: In-editor LLM assistant (OpenAI, Anthropic, Gemini, Ollama) with ghost-text inline completion, error fix suggestions, multimodal vision, 22 document & PDF tools, web research, checkpoint rewind & forking, and manual, plan, or auto-apply execution modes.
- **Collaboration & Review**: Track changes with accept/reject workflows, inline commenting threads, user @mentions, and a dedicated Reviewer role.
- **Git Bridge & Personal Access Tokens (PAT)**: Clone, pull, and push projects over HTTPS with standard Git CLI/GUI tools using scoped access tokens (`olp_...`).
- **GitHub & Cloud Sync**: Bi-directional synchronization with GitHub repositories, and two-way sync with Google Drive, Dropbox and Nextcloud folders.
- **Overleaf MCP Server**: Built-in Model Context Protocol server exposing projects, documents, and compile diagnostics to external AI agents and IDEs.
- **Sandboxed TeX Live Compilation**: Spawns compilation runs in isolated sibling Docker containers with dropped capabilities (`CapDrop: ALL`) and multi-year TeX Live image support.
- **Admin Control Panel**: Web dashboard to manage users, reassign project ownership, revoke active sessions, and review audit logs.
- **Interactive API Docs**: Embedded OpenAPI 3.0 documentation and viewer at `/api-docs`.

---

## Deployment Guide

The editor includes the symbol palette out of the box. Automatic package imports remain opt-in per user.

### Prerequisites

- **Docker Engine**: Version 20.10.0 or later.
- **Docker Compose**: Compose V2 (`docker compose` CLI plugin).
- **Hardware Requirements**:
  - Minimum: 2 CPU cores, 4 GB RAM.
  - Recommended (with TeX Live compilations & Browser service): 4+ CPU cores, 8+ GB RAM.

### Quick Start

1. **Clone the repository and prepare configuration**:

   ```bash
   git clone <repository-url> overleaf-extend
   cd overleaf-extend
   ```

2. **Configure environment variables**:
   Inspect and edit `variable.env` to customize your instance settings (site URL, email settings, database credentials, and extension toggles):

   ```bash
   cp variable.env.example variable.env # if starting from a template, or edit variable.env directly
   ```

3. **Start the core services**:

   ```bash
   docker compose up -d
   ```

4. **Verify running services**:
   ```bash
   docker compose ps
   ```

### Persistent Data Volumes

Stateful data across all services is kept in Docker volumes:

| Volume                           | Target Container Path       | Purpose                                                                                      |
| :------------------------------- | :-------------------------- | :------------------------------------------------------------------------------------------- |
| Docker volume `overleaf-data`    | `/var/lib/overleaf`         | Overleaf uploaded assets, project files, SQLite caches, and AI transcripts                   |
| Docker volume `template-gallery` | `/var/lib/template-gallery` | Template Gallery blobs and catalogue snapshots                                               |
| Docker volume `overleaf-logs`    | `/var/log/overleaf`         | Service application and access logs                                                          |
| Docker volume `mongo-data`       | `/data/db`                  | MongoDB replica set database storage                                                         |
| Docker volume `redis-data`       | `/data`                     | Redis in-memory datastore persistence files                                                  |
| Docker volume `browser-profile`  | `/data/profile`             | Ephemeral user profile storage for the `browser` service (commented out by default)          |

**Upgrading from an earlier version** that stored its data in `./data`. The volumes start empty, so copy the data before the first start, or the instance comes up without users and projects. Run these from the compose directory, with the new `docker-compose.yaml` in place and the images pulled:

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

If you use the Git bridge, copy `./data/git-bridge-data` to the `git-bridge-data` volume in the same way. Keep `./data` until you have checked that your projects open and compile.

### Running the Browser Service (Optional for AI Web Fetch)

Renders dynamic JavaScript pages for the AI Assist `web_fetch` tool using two services:

- **`overleaf`**: Main Overleaf application container (formerly `sharelatex`) that makes outbound HTTP rendering requests.
- **`browser`**: Sandboxed headless Chrome (Patchright) behind an SSRF-filtering proxy. Disabled by default; only runs when passing `--profile browser`.

To start the deployment with the browser service enabled:

1. **Generate an authentication token** (minimum 32 characters):
   ```bash
   openssl rand -hex 32
   ```
2. **Set the token for service `browser`** in your root `.env` file or compose environment:
   ```env
   BROWSER_TOKEN=<your_generated_token>
   ```
3. **Configure service `overleaf`** in `variable.env` to connect to the browser service:
   ```env
   AI_ASSIST_BROWSER_URL=http://browser:3000
   AI_ASSIST_BROWSER_TOKEN=<your_generated_token>
   ```
4. **Uncomment the `browser` service** in `docker-compose.yaml` (it is commented out by default; its profile volume is the named Docker volume `browser-profile`).
5. **Start the containers** with the browser profile:
   ```bash
   docker compose --profile browser up -d
   ```

### Public registration safety

Self-service signup at `/register` is off by default; when disabled, `/register` shows the upstream "contact the admin" page. Enabling `PUBLIC_REGISTRATION_ENABLED=true` requires outbound email, `EMAIL_CONFIRMATION_DISABLED=false`, and an isolated compiler (`SANDBOXED_COMPILES=true`), and stays off when LDAP or SAML is configured. New users confirm their email address with a 6-digit code at `/register/confirm-email` before logging in.

| Environment Variable          | Default | Description                                                                |
| :---------------------------- | :------ | :------------------------------------------------------------------------- |
| `PUBLIC_REGISTRATION_ENABLED` | `false` | Turn on self-service signup at `/register` (requires prerequisites above). |
| `RECAPTCHA_SITE_KEY`          | —       | Optional Google reCAPTCHA v2 (invisible) site key. Used on signup, login, password reset and when a user adds an email. |
| `RECAPTCHA_SECRET_KEY`        | —       | The matching secret key. Set both keys: with a wrong or missing secret key nobody can log in. |
| `CAPTCHA_TRUSTED_USERS`       | —       | Comma-separated emails that are never checked.                             |

Web checks the runner selected by the configured CLSI on every registration and confirmation request; if it cannot verify the Docker runner, it returns HTTP 503. Supported deployments use either the trusted co-located CLSI at `http://127.0.0.1:3013` or a dedicated CLSI at an HTTPS origin with a valid, trusted server certificate matching its hostname. For a dedicated remote service, set `CLSI_HOST` to its full HTTPS origin (for example, `https://compiler.example:3013`). Remote HTTP, alternate compiler backends and backend groups are rejected. TLS must terminate at the single CLSI or its dedicated gateway, without pooling or routing health and compile requests to different backends; similarly, do not put a proxy or load balancer at the loopback address. This check relies on those deployment trust boundaries and does not independently prove sandbox strength. Configure the compiler sandbox as described below; a web-side setting alone is insufficient. Existing users and administrative invitations are unaffected.

### Sandboxed Compilers (Sibling Container Sandbox)

`docker-compose.yaml` and `docker-stack.yaml` run the slim image (`dangdoan2003/sharelatex-slim:latest`) with **Sandboxed Compilers** on and the Docker socket mounted. The socket gives the app container control of the Docker host, so do not share that host with other workloads.

The full image (`dangdoan2003/sharelatex:latest`) can also compile LaTeX natively inside the container (`SANDBOXED_COMPILES=false`), without isolation between users. With sandboxed compilers, each project compiles in its own sibling Docker container (stopped after 30 minutes without use, removed after one hour) with dropped capabilities (`CapDrop: ALL`), `no-new-privileges`, and custom seccomp profiles.

To set up sandboxed compilation:

1. **Mount the Docker socket** (already done in `docker-compose.yaml`):

   ```yaml
   services:
     overleaf:
       volumes:
         - "/var/run/docker.sock:/var/run/docker.sock"
   ```

2. **Configure production sandboxed compiler variables in `variable.env`**:
   Compile and output directories are automatically recognized from the mounted data volume. Configure the mandatory compiler variables marked with `*`:

   ```env
   # Enable sibling container compilation sandbox
   SANDBOXED_COMPILES=true

   # Production TeX Live full images (required)
   TEX_LIVE_DOCKER_IMAGE='dangdoan2003/texlive-full:2026'
   ALL_TEX_LIVE_DOCKER_IMAGES='dangdoan2003/texlive-full:2026,dangdoan2003/texlive-full:2025,dangdoan2003/texlive-full:2024,dangdoan2003/texlive-full:2023,dangdoan2003/texlive-full:2022,dangdoan2003/texlive-full:2021,dangdoan2003/texlive-full:2020,dangdoan2003/texlive-full:2019'
   ALL_TEX_LIVE_DOCKER_IMAGE_NAMES='2026 (Latest),2025,2024,2023,2022,2021,2020,2019'
   ```

3. **Pull the default TeX Live image and restart the containers**. Pull the other years you offer too, or set `TEX_LIVE_AUTO_PULL_ENABLED=true`:
   ```bash
   docker pull dangdoan2003/texlive-full:2026
   docker compose up -d
   ```

### Ports and Access

- **Web Application**: Published on all interfaces by default (`0.0.0.0:80:80`), so it is reachable at `http://localhost:80` and from other machines. For access over the internet, put an HTTPS reverse proxy in front of it. To keep it on the host only, change the binding to `127.0.0.1:80:80`.
- **Default Admin Account Setup**:
  To create the primary administrator user, run:
  ```bash
  docker compose exec overleaf /bin/bash -c "cd /overleaf/services/web && node modules/server-ce-scripts/scripts/create-user.mjs --admin --email=admin@example.com"
  ```
  It prints a URL to set the admin's password.

For the hot-reload dev server, run `./dev-server/dev up` after building a local
slim image. It creates the initial admin with a random password and saves its
credentials in `dev-server/.admin-credentials` with owner-only permissions.
Set `ADMIN_EMAIL` and optionally `ADMIN_PASSWORD` before the first start to
supply initial credentials. Later starts preserve existing admin passwords;
the private file records the initial credential and does not track password
changes made through the app. Older credentials migrate from the dev `.env`
without changing their values; rotate any old shared password through the app.
See [the dev server guide](dev-server/DESIGN.md) for details.

---

## New Features Reference

> For base Overleaf Community Edition features, visit the [official Overleaf documentation](https://docs.overleaf.com).
>
> _`_`= required for the feature.`—` = unset. Keys and URLs take one value or a comma-separated list.\*

---

### 1. AI Assist

In-editor LLM agent for LaTeX authoring, compile error diagnostics, contextual writing tools, and web research.

Module guide: [AI Assist](overleaf/services/web/modules/ai-assist/README.md).

- **In-Editor Assistant**: Context-aware chat sidebar with diff inspection, compiler log parsing, and persistent transcripts.
- **Compiled PDF Tools**: The agent looks at the compiled PDF (page images, layout overview, text search, visual diff between builds, typographic style) and points the user's viewer at a place. Built into AI Assist and enabled with it; no extra environment variables.
- **Checkpoint Rewind & Forking**: Every turn snapshots modified project files. Roll back code, conversation, or both to any previous turn, or fork a chat into an independent branch.
- **Optional Web Tools (`web_search` & `web_fetch`)**: Live web research across 10+ providers (SearXNG, Tavily, Exa, Jina, Firecrawl, etc.) and custom MCP WebSearch endpoints, featuring result caching, key rotation, and cited markdown summaries.
- **Optional Browser Service (`browser`)**: Dedicated sandboxed headless Chrome for JavaScript-heavy web pages, protected by egress SSRF filtering and dropped capabilities.

#### Core AI Assist Configuration

| Environment Variable                | Default | Description                                                                         |
| :---------------------------------- | :------ | :---------------------------------------------------------------------------------- |
| `AI_ASSIST_ENABLED`\*               | `false` | Turn on AI Assist.                                                                  |
| `AI_ASSIST_REQUEST_TIMEOUT_SECONDS` | `180`   | Seconds to wait for a model's first reply. Raise for slow local models.             |
| `AI_ASSIST_TOKEN_ENCRYPTION_SECRET` | Generated | Encrypts saved AI keys and connector sign-ins. Kept in the data volume. |
| `DOCKER_HOST_GATEWAY`               | auto    | Docker host IP, used for `localhost` model URLs. Set for host networking or Podman. |

#### Optional Web Research & Search Providers

| Environment Variable                       | Default | Description                                                         |
| :----------------------------------------- | :------ | :------------------------------------------------------------------ |
| `AI_ASSIST_WEB_TOOLS_ENABLED`             | Follows `AI_ASSIST_ENABLED` | Set to `false` to disable web search and fetch. |
| `AI_ASSIST_SEARXNG_URLS`                   | —       | SearXNG URLs.                                                       |
| `AI_ASSIST_TAVILY_API_KEYS`                | —       | Tavily keys.                                                        |
| `AI_ASSIST_EXA_API_KEYS`                   | —       | Exa keys.                                                           |
| `AI_ASSIST_JINA_API_KEYS`                  | —       | Jina keys.                                                          |
| `AI_ASSIST_FIRECRAWL_API_KEYS`             | —       | Firecrawl cloud keys.                                               |
| `AI_ASSIST_FIRECRAWL_SELFHOSTED_URLS`      | —       | Self-hosted Firecrawl URLs.                                         |
| `AI_ASSIST_LANGSEARCH_API_KEYS`            | —       | LangSearch keys.                                                    |
| `AI_ASSIST_OLLAMA_API_KEYS`                | —       | Ollama web search keys.                                             |
| `AI_ASSIST_WEBSEARCHAPI_API_KEYS`          | —       | WebSearchAPI keys.                                                  |
| `AI_ASSIST_TINYFISH_API_KEYS`              | —       | TinyFish keys.                                                      |
| `AI_ASSIST_PARALLEL_API_KEYS`              | —       | Parallel keys.                                                      |
| `AI_ASSIST_MCP_HEADERS`                    | —       | Extra headers for custom search URLs (JSON or `Key: Value` lines).  |
| `AI_ASSIST_MCP_BEARER_TOKEN`               | —       | Bearer token for custom search URLs.                                |
| `AI_ASSIST_MCP_URLS`                       | —       | Custom search URLs: take `POST {"q"}`, return `{"results": [...]}`. |
| `AI_ASSIST_WEB_SEARCH_CACHE_HOURS`         | `24`    | Hours to reuse search results and pages. `0` = no cache.            |
| `AI_ASSIST_WEB_SEARCH_MAX_CACHED_SEARCHES` | `256`   | Max cached searches.                                                |
| `AI_ASSIST_WEB_SEARCH_MAX_CACHED_PAGES`    | `64`    | Max cached pages.                                                   |

Configure web tools in **Manage AI → Web Tools**. Environment variables supply the defaults.

#### Optional Browser Integration (Service `overleaf` & Service `browser`)

The browser capability is divided between two separate services running in independent containers:

- **Service `overleaf`**: The main application server. When an AI agent executes a `web_fetch` tool call on a dynamic JavaScript page, `overleaf` dispatches an authenticated HTTP rendering request to `browser`.
- **Service `browser`**: A dedicated sandboxed container running headless Google Chrome (Patchright). To protect the host and internal network, all Chrome outbound traffic is forced through an internal guarded proxy (`127.0.0.1:8080`) that strictly blocks requests to internal/private IP ranges (RFC-1918, link-local, loopback, and cloud metadata endpoints).

##### Environment Variables for Service `overleaf` (in `variable.env`)

| Environment Variable        | Default | Description                                               |
| :-------------------------- | :------ | :-------------------------------------------------------- |
| `AI_ASSIST_BROWSER_URL`\*   | —       | Browser service URL, e.g. `http://browser:3000`. |
| `AI_ASSIST_BROWSER_TOKEN`\* | —       | Browser service token. Same as `BROWSER_TOKEN`.           |

##### Environment Variables for Service `browser` (in `docker-compose.yaml` / `.env`)

| Environment Variable | Default | Description                                                     |
| :------------------- | :------ | :-------------------------------------------------------------- |
| `BROWSER_TOKEN`\*    | —       | API token, 32+ characters.                                      |
| `BROWSER_CAPACITY`   | `2`     | Pages rendered at once.                                         |
| `BROWSER_LANG`       | `en-US` | Browser language, e.g. `vi-VN`.                                 |
| `UPSTREAM_PROXY`     | —       | Outbound proxy: `http://user:pass@host:port` or `socks5://...`. |

#### Agent Modes

The AI agent operates in three execution modes that control how tool calls are handled. The mode is chosen in the chat composer and enforced server-side on every tool invocation. Tool definitions stay identical across modes to preserve provider prompt caching.

| Mode             | Behaviour                                                                                                                                                                                                              |
| :--------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Manual**       | Every file edit, file creation, and settings change asks the user for approval before executing. Read-only tools (outline, search, compile, etc.) run automatically.                                                   |
| **Accept Edits** | File edits, file creations, and project compiler settings apply automatically without asking. Account-level settings (appearance, editor preferences) still require confirmation because they persist across projects. |
| **Plan**         | The agent researches and presents a plan for user approval. All file-editing and settings tools are denied; only read-only tools and `present_plan` are available.                                                     |

#### Agent Tools

The agent has access to 33 tools (15 project tools, 7 PDF tools, 8 collaborator tools, 2 web research tools, and 1 mode tool). Read-only tools execute automatically in all modes; editing and settings tools are gated by the active mode.

**Project tools** (15):

| Tool                            | Description                                                                                                                                                                  |
| :------------------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_outline`                   | Section tree with file and line ranges, plus the `\input` graph.                                                                                                             |
| `get_packages`                  | Document class and every `\usepackage` with file and line.                                                                                                                   |
| `get_references`                | Every `\label`, `\ref`, and `\cite` with resolution status and duplicate labels.                                                                                             |
| `list_files`                    | Project files with type and line count (glob filter).                                                                                                                        |
| `read_file`                     | Read a text file or line range as numbered lines (first 500 by default).                                                                                                     |
| `search_text`                   | Find a string or regex across project text files with context lines.                                                                                                         |
| `edit_file`                     | Replace text by match or line range, append, or delete in a project file.                                                                                                    |
| `create_file`                   | Create a new project file with initial content.                                                                                                                              |
| `compile_project`               | Compile the project and return errors and warnings. Supports clean rebuild.                                                                                                  |
| `get_compile_result`            | Errors and warnings of the last compile without rebuilding.                                                                                                                  |
| `get_project_settings`          | Read current compiler, appearance, editor, and spelling settings.                                                                                                            |
| `configure_appearance_settings` | Set theme, syntax themes, font, line height, dark-mode PDF (account preferences; always asks).                                                                               |
| `configure_compiler_settings`   | Set engine, TeX Live image, root document, draft mode, stop-on-first-error (project state; auto-applied in Accept Edits).                                                    |
| `configure_editor_settings`     | Set keybinding mode, auto-complete, bracket pairing, syntax validation, PDF viewer, math preview, breadcrumbs, tabs, spellcheck language (account preferences; always asks). |
| `list_available_settings`       | List allowed values for every setting (compilers, TeX Live versions, themes, fonts, sizes, viewers, languages).                                                              |

**PDF tools** (7), part of AI Assist and offered whenever it is enabled; read-only, so they run automatically in every mode:

| Tool                         | Description                                                                                                                                                                                                                                                                                                                                                                                                                      |
| :--------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `view_compiled_pdf_page`     | See one page of the last compiled PDF as an image (150 dpi, or a third of the page zoomed in), or zoom on where a block of source lines is typeset (`path`, `line`, `endLine`: a table, figure, TikZ picture or equation). Returns a SyncTeX map from page height to source line and the page's overfull/underfull boxes; text-only models get the page's text instead of the image. Opens the page of the last edit by default. |
| `view_compiled_pdf_overview` | Up to 12 pages as labelled thumbnails in one image, with paper size, problem fonts (not embedded, Type 3) and per-page measurements: source lines typeset on the page, blank pages, content ending early, large empty bands, ink past the margins, bad boxes and `??`/`[?]` markers. Used to judge the layout across pages and choose a page to open.                                                                            |
| `search_compiled_pdf`        | Find text as the PDF shows it (after macros, numbering, references and citations resolve), ignoring case, line breaks and hyphenation. Returns each match's page, height and the source line that typeset it.                                                                                                                                                                                                                    |
| `resolve_pdf_block`          | Map a block label (`B3`) drawn on a page view with `labels: true` to the source file and lines that typeset it.                                                                                                                                                                                                                                                                                                                  |
| `diff_compiled_pdf`          | Compare the new build with the one before it, page by page: changed regions and one annotated image. The user's PDF viewer highlights the same regions.                                                                                                                                                                                                                                                                          |
| `inspect_compiled_style`     | Text area, margins, columns, fonts and sizes per role, line spacing, rules and colours read from the PDF, each linked to the preamble setting that controls it.                                                                                                                                                                                                                                                                  |
| `highlight_in_pdf`           | Scroll the user's PDF viewer to a source line or region and highlight it.                                                                                                                                                                                                                                                                                                                                                        |

**Collaborator tools** (8), for comments, tracked changes, and version history. Writes are made under the user's name. Manual mode asks before a comment is posted or resolved, Accept Edits posts it directly, and Plan mode allows only the reading tools. `add_review` never asks, because a tracked change is itself a proposal. Comment and tracked-change tools need `COLLABORATION_ENABLED=true`. No tool deletes a comment, accepts or rejects a tracked change, or restores a file:

| Tool               | Description |
| :----------------- | :---------- |
| `list_comments`    | Open comment threads with file, lines, quoted text, messages, and authors. |
| `add_comment`      | Start a comment thread on existing text. The document text does not change. |
| `reply_comment`    | Reply in an open thread. |
| `resolve_comment`  | Resolve a thread, or reopen a resolved one. |
| `list_reviews`     | Tracked changes still waiting: file, lines, added or deleted text, author, and time. |
| `add_review`       | Save an edit as a tracked change for people to accept or reject in the review panel. |
| `list_history`     | Who changed which files, and when, for a period; or the editing sessions of one file. |
| `get_history_diff` | Text added and deleted in a file between two versions, with authors. |

**Web tools** (2):

| Tool         | Description                                                                                                                                                  |
| :----------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `web_search` | Search the web for current information. Returns numbered cited sources with title, URL, date, and snippet.                                                   |
| `web_fetch`  | Read a web page, PDF, or text file as Markdown. Long documents are paginated; supports `find` for full-document passage search and `page` for section jumps. |

**External MCP Connectors**:

External MCP connectors support OAuth, API-key headers, and per-chat tool selection.

**Mode tool** (1):

| Tool           | Description                                                                                |
| :------------- | :----------------------------------------------------------------------------------------- |
| `present_plan` | Plan mode only. Present a finished plan for user approval. Call once research is complete. |

#### Slash Commands

Typing `/` in the chat composer opens commands tailored for LaTeX authoring. Each command freezes structured instructions (`<instructions>`), parsed parameters (`<params>`), and pre-gathered project context (`<gathered>`) into that turn without changing the system prompt or tool specs, preserving LLM prompt caching.

| Command                                            | Scope | Gathers                         | Description                                                                           |
| :------------------------------------------------- | :---- | :------------------------------ | :------------------------------------------------------------------------------------ |
| `/fix [all] [file.tex:line] [notes]`               | Edit  | Compile errors, preamble        | Fix compile errors, diagnosing root cause before editing.                             |
| `/layout [page N] [boxes/floats/breaks] [notes]`   | Edit  | Layout warnings, packages       | Fix overfull boxes, misplaced floats, and bad page breaks.                            |
| `/preamble [add/remove/explain/audit] [package]`   | Edit  | Preamble, packages              | Add, remove, explain, or audit packages without breaking the build.                   |
| `/rewrite [style] [length] [notes]`                | Edit  | Section lines                   | Rewrite prose (clearer, formal, concise, active voice, flow); keeps all LaTeX intact. |
| `/proofread [us/uk] [section/file] [focus]`        | Edit  | Section lines, packages         | Fix spelling, grammar, and punctuation without altering style or math.                |
| `/translate <language> [notes]`                    | Edit  | Section lines, packages         | Translate text; preserves all macros, math, environments, and cite keys.              |
| `/cite [web] [claim]`                              | Edit  | Cursor window, bib keys         | Find citation for a claim in project `.bib` files (or web if requested).              |
| `/bib [duplicates/fields/casing/unused]`           | Edit  | Bib keys                        | Tidy `.bib` entries: remove duplicates, report missing fields, fix title casing.      |
| `/table [what it should show]`                     | Edit  | Cursor window, packages, labels | Build or fix a table from values stated in the document.                              |
| `/figure [image path] [what to draw]`              | Edit  | Cursor window, packages, labels | Insert a project graphic or draw a clean TikZ diagram.                                |
| `/equation [inline/display/align] [math in words]` | Edit  | Cursor window, macros, packages | Write equations reusing the document's existing math macros and notation.             |
| `/explain [what to explain]`                       | Read  | Cursor window, macros           | Explain a passage, equation, LaTeX command, package, or error.                        |
| `/summarize [length] [section or file]`            | Read  | Document outline                | Summarize selection, section, or whole paper strictly from text content.              |
| `/review [focus] [section]`                        | Read  | Document outline                | Peer-review paper or section: logic, methods, writing clarity, and structure.         |
| `/check [refs/cites/notation/terms]`               | Read  | Labels, bib keys, macros        | Audit broken references, uncited keys, and notation/terminology drift.                |

#### Inline AI Editor Features

Beyond the chat agent, AI Assist provides editor-integrated features that run their own lightweight provider calls. All inline features are gated by `AI_ASSIST_ENABLED` and the user's AI preference toggle; they require no additional environment variables.

| Feature                            | Description                                                                                                                                                                                                                 |
| :--------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Inline Auto-Completion**         | Context-aware LaTeX completion at the cursor (Shift+Space or automatic on typing pause). Adapts to prose, math, tables, figures, and preambles while suppressing suggestions inside comments, command names, and arguments. |
| **Inline Ghost-Text Suggestions**  | Streaming ghost-text suggestions accepted with Tab, triggered by Shift+Space, prompt bar, or typing pauses.                                                                                                                 |
| **Language & Grammar Suggestions** | Grammar and language checks across the open document with diff preview, automatically preserving LaTeX math and macros.                                                                                                     |
| **Writing Tools**                  | Contextual rewrite actions on selected text (Rephrase, Shorten, Make scientific, Split/Join, Translate, Synonyms) with LaTeX validation.                                                                                    |
| **TeXGPT**                         | Generates titles, abstracts, and keywords directly into document environments using natural language prompts.                                                                                                               |
| **Equation Generator**             | Converts images of math expressions or text descriptions into LaTeX via vision models, supporting clipboard paste and upload.                                                                                               |
| **Table Generator**                | Generates formatted LaTeX tables from natural language prompts or images via the Insert Table menu.                                                                                                                         |
| **Figure Generator**               | Creates complete LaTeX figure environments with optional image uploads (PNG, JPEG, WebP, GIF).                                                                                                                              |
| **Empty Line Prompt**              | Pressing Space on an empty line opens an inline prompt bar for natural-language generation directly at the cursor.                                                                                                          |
| **AI Edit Glow**                   | Editor highlight animation that smoothly scrolls to and highlights newly applied AI changes.                                                                                                                                |

#### Chat History & Background Runs

| Feature                         | Description                                                                                                                                                                                                                         |
| :------------------------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Persistent Chat History**     | Saves chat transcripts to disk (`/var/lib/overleaf/data/ai-assist`), easily reopened from the history menu.                                                                                                                         |
| **Auto-Generated Titles**       | Automatically names chats based on context instead of timestamp labels.                                                                                                                                                             |
| **Background Agent Runs**       | Runs continue on the server if you switch chats or close the tab, picking up where they left off when reopened.                                                                                                                     |
| **Checkpoint Rewind & Forking** | Every turn snapshots modified project files. From the rewind dialog on any message, roll back code and conversation, reset conversation only, rewind code only, or fork the chat into an independent branch with live diff preview. |

#### Suggest Fix & Project Starters

| Feature                           | Description                                                                                                                                                                                                                                                                                                   |
| :-------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Suggest Fix**                   | One-click compile error/warning fix in the log panel that autonomously inspects errors and proposes a diff for approval. Uses the project read tools and `edit_file` (no PDF tools); when web tools are enabled it can also look up package documentation and command syntax with `web_search` / `web_fetch`. |
| **Project-Derived Starters**      | Instant contextual prompt suggestions in empty chats derived from project structure and compile status.                                                                                                                                                                                                       |
| **Selection-Aware Quick Actions** | Selecting text in the editor shows dynamic action chips tailored to the selection type (equations, tables, TikZ, citations) for one-click prompts.                                                                                                                                                            |
| **PDF Viewer Context**            | Each message carries the visible PDF pages and zoom; text selected in the PDF, a double-click on the PDF, or a box dragged on it is handed to the agent as the matching source lines.                                                                                                                         |

#### AGENTS.md — Per-Project Instructions

Place an `AGENTS.md` file in the **project root** to give the agent project-specific instructions (style rules, conventions, terminology). Always active when `AI_ASSIST_ENABLED=true` — no extra env var needed.

| Behaviour           | Detail                                                                                                                                         |
| :------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| **Matching**        | Case-insensitive (`agents.md`, `AGENTS.md`, `Agents.MD`). Root only — subfolders ignored.                                                      |
| **Timing**          | Read once per run at startup. Mid-run edits take effect on the next run.                                                                       |
| **Size**            | No limit. Blank/whitespace-only file is treated as absent.                                                                                     |
| **Errors**          | Failure to read is silently ignored; the run continues without instructions.                                                                   |
| **Prompt position** | Injected as a second system block after the base prompt. Overrides general style guidance but not tool contract, modes, or the user's request. |

#### Managed Model Provider & Vision

Admins configure models at `/admin/ai`. Users opt in under **Account Settings → AI Features**.

AI use is counted in credits (1 credit is $0.001 of provider cost). There is no monthly limit by default. Admins can set one for everyone or for one user, grant credits, and answer requests for more. With public registration on, a user without a confirmed email has no monthly credits. Enter the model prices at `/admin/ai` first: a model without prices cannot be used. See [AI credits](overleaf/services/web/modules/ai-assist/README.md#ai-credits).

| Feature                            | Description                                                                                                                                                       |
| :--------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Multi-Provider Support**         | Connect OpenAI-compatible endpoints, Anthropic Claude, Google Gemini, or local Ollama instances. Provider URLs include SSRF validation against internal networks. |
| **Dual Model Slots (Main & Fast)** | Independent slots for a main reasoning model (chat assistant, writing tools) and a fast model (inline code completion) to optimize latency and cost.              |
| **Reasoning Effort**               | Configurable thinking token budget for supported reasoning models (e.g., Claude thinking, OpenAI o-series).                                                       |
| **Vision / Multimodal**            | Attach images directly to chat messages (PNG, JPEG, WebP, GIF; up to 2 images, 4 MB each) for equation conversion or visual review.                               |
| **Live Settings Sync**             | When the agent modifies appearance, editor, or compiler settings, changes apply in real time with an approval diff.                                               |

---

### 2. Collaboration & Review

Adds inline commenting, comment resolution threads, user @mentions, track changes with per-user suggestions and accept/reject workflows, a dedicated Reviewer role, and batched email digest notifications.

Module guide: [Collaboration & Review](overleaf/services/web/modules/collaboration/README.md).

| Environment Variable      | Default | Description                                                                  |
| :------------------------ | :------ | :--------------------------------------------------------------------------- |
| `COLLABORATION_ENABLED`\* | `false` | Turn on comments, track changes, Reviewer role, @mentions and email digests. |

Comment email digests become ready after five minutes without new comments,
or fifteen minutes after the first pending comment, whichever comes first.
Batches are stored in the instance's existing Redis and survive web worker
restarts; failed deliveries retain their batch and retry with exponential
backoff. Delivery can take longer while email service is unavailable, and a
crash after SMTP acceptance can cause duplicate mail. The worker reuses native
Redis connection settings; no additional configuration variables are required.

---

### 3. Cloud Sync: Google Drive, Dropbox and Nextcloud

Two-way sync between an Overleaf project and a folder in the owner's cloud storage. Off by default. Each provider turns on only when its variable is `true`. Module guides: [Google Drive](overleaf/services/web/modules/google-drive-sync/README.md), [Dropbox](overleaf/services/web/modules/dropbox-sync/README.md). Nextcloud and the shared sync core (`modules/nextcloud-sync`, `modules/file-sync`) have no separate guide.

| Environment Variable             | Default | Description                                                                                       |
| :------------------------------- | :------ | :------------------------------------------------------------------------------------------------ |
| `GOOGLE_DRIVE_ENABLED`\*         | `false` | Turn on Google Drive sync.                                                                        |
| `GOOGLE_DRIVE_CLIENT_ID`\*       | —       | Google OAuth client ID.                                                                           |
| `GOOGLE_DRIVE_CLIENT_SECRET`\*   | —       | Google OAuth client secret.                                                                       |
| `GOOGLE_DRIVE_MAX_RPS`           | `8`     | Drive API requests per second, per web process. Divide by the number of web containers.          |
| `DROPBOX_ENABLED`\*              | `false` | Turn on Dropbox sync.                                                                             |
| `DROPBOX_CLIENT_ID`\*            | —       | Dropbox app key of an App Folder app.                                                             |
| `DROPBOX_CLIENT_SECRET`\*        | —       | Dropbox app secret. Also verifies webhook signatures.                                             |
| `DROPBOX_APP_NAME`               | —       | Name of the Dropbox app, for the link to the folder in Apps/.                                     |
| `NEXTCLOUD_ENABLED`\*            | `false` | Turn on Nextcloud sync. No app registration or site-wide URL is needed.                           |
| `OVERLEAF_SITE_URL`              | `http://localhost` | Public address of the site. Base of the redirect and webhook URLs.                      |

The token encryption secrets (`GOOGLE_DRIVE_TOKEN_ENCRYPTION_SECRET`, `DROPBOX_TOKEN_ENCRYPTION_SECRET`, `NEXTCLOUD_TOKEN_ENCRYPTION_SECRET`) are created on first start by the CE image, in the data volume, unless set. Changing one makes its stored tokens unreadable, so users must reconnect. Restart the container after changing any of these variables.

**Setup.**

- **Google Drive:** enable the Google Drive API and create a Web OAuth client with the redirect URI `<OVERLEAF_SITE_URL>/oauth/google-drive/callback`. The app requests `auth/drive` and `auth/userinfo.email`. The Drive scope is restricted, so a public app needs Google's verification. With an `https://` site, Overleaf creates the push channel itself, so there is no console step for pushes.
- **Dropbox:** create an App Folder app. Enable `account_info.read`, `files.metadata.read`, `files.content.read` and `files.content.write`. Redirect URI `<OVERLEAF_SITE_URL>/oauth/dropbox/callback`. Webhook URL `<OVERLEAF_SITE_URL>/dropbox/webhook`.
- **Nextcloud:** nothing to register. Each user enters the `https://` address of their server (port 443 or 8443, publicly reachable; private and loopback addresses are refused) and authorizes with Login Flow v2.

**Access.** Every user may link an account. An administrator can switch each provider off per user. Suspended users are not synced in the background.

**Limits.** Google Drive skips files over 50 MB, and Google Docs files are never synced. Nextcloud transfers use Overleaf's 50 MB file limit, and Nextcloud listings stop at 10,000 entries. Dropbox uses the same 50 MB file limit.

**Folders.** Google Drive and Nextcloud keep each project in `Overleaf/<project name>`. Dropbox keeps it in `Apps/<app name>/<project name>`. Characters that Windows does not allow become spaces. A number is added when another project of the same cloud account uses the name. A folder that already has the name is adopted.

**Use.**

- Linking the account syncs every project you own, except projects you unlinked. A new project is linked to a cloud folder when it is created, and the first sync creates the folder.
- A new folder created in the cloud folder (directly under `Overleaf`, or at the top of the Dropbox app folder) becomes a project after the next account check. Folders that existed before linking are added only through **Import**, which lists them so you pick the ones to bring in.
- Edits you make are sent about 15 seconds after the last change, and at the latest 60 seconds into a long edit. Cloud changes arrive within seconds when push works (Google Drive, Dropbox), and otherwise within 5 minutes. Nextcloud has no push, so it is always checked every 5 minutes. While push works, Google Drive and Dropbox check every 30 minutes as a safety net.
- **Conflicts:** when both sides changed a file since the last sync, the cloud copy is kept in the project as `<name> (<Provider> Conflict YYYY-MM-DD-HHmm).<ext>` (UTC), and the Overleaf version is written to the cloud. **Dismiss conflicts** clears the list. The copies stay.
- **Deletions:** a deletion on one side is applied to the other side, unless the other side changed the file since the last sync; then the changed copy is kept. A folder is removed only when it is empty on both sides. Dropbox and Nextcloud never remove folders in the cloud.
- **Renames and moves** are applied on the other side. A file renamed differently on both sides is skipped.
- **Renaming a project** renames its folder. A folder renamed in the cloud keeps its link. A folder deleted or moved out of the cloud pauses syncing until **Create folder again** in the sync window.
- **Not synced:** OS files, `.git` entries and LaTeX build output, names Overleaf refuses, files over the limit and Google Docs files. Skipped files are listed with a reason in the sync window.
- **Import from <provider>** in account settings lists the cloud folders, so you choose which ones become projects. Folders of projects you stopped syncing are not selected for you.
- **Sync management** (account menu, `/user/sync`) lists every project you sync, also with GitHub, GitLab and Gitea, with its state, folder and last sync. Sync a cloud project now, dismiss conflicts or stop syncing there. It exists while at least one sync service is on.
- **Stop syncing this project** in the sync window stops the sync and keeps the cloud folder and files. **Unlink** on the account revokes the grant and stops the account's jobs. Its projects stay linked but idle until the account is linked again. **Reconnect** appears when the provider rejects the grant.

**Upgrading.** Google Drive links of earlier versions are moved to the new sync by a database migration at the first start. Their first sync compares both sides and deletes nothing: where a file differs, both copies are kept. Back up the database first, and test with disposable projects before rollout.

---

### 4. GitHub Sync

Bi-directional sync between Overleaf projects and GitHub repositories via OAuth 2.0 and Git operations.

Module guide: [GitHub Sync](overleaf/services/web/modules/github-sync/README.md).

| Environment Variable     | Default                  | Description                                   |
| :----------------------- | :----------------------- | :-------------------------------------------- |
| `GITHUB_SYNC_ENABLED`\*  | `false`                  | Turn on GitHub sync.                          |
| `GITHUB_CLIENT_ID`\*     | —                        | GitHub OAuth app client ID.                   |
| `GITHUB_CLIENT_SECRET`\* | —                        | GitHub OAuth app client secret.               |
| `GITHUB_API_BASE`        | `https://api.github.com` | GitHub API URL. Change for GitHub Enterprise. |
| `GITHUB_GIT_BASE`        | `https://github.com`     | GitHub URL. Change for GitHub Enterprise.     |

Callback URL to register: `<OVERLEAF_SITE_URL>/auth/github/callback`. The token encryption secret is generated automatically.

**Sync** in the editor brings new commits into the project and pushes the project's changes to the linked branch, with an optional commit message. Nothing syncs on its own. When both sides changed the same lines, the project's version is pushed to a new `overleaf-sync-*` branch, and on GitLab and Gitea a merge or pull request is opened from it. Merge that branch into the linked branch, then click **I have manually merged. Continue**. Existing GitHub grants may need reconnecting for `read:org`.

#### Optional sync providers

These extensions are disabled by default. An administrator can switch a provider off for a user, which blocks sync. Keep the generated encryption secrets on the persistent secret volume and back them up with the database. Never put real credentials in the example file.

| Provider | Enable | Registration and account setup |
| --- | --- | --- |
| GitLab | `GITLAB_SYNC_ENABLED=true` | For the GitLab.com sign-in, set `GITLAB_CLIENT_ID` and `GITLAB_CLIENT_SECRET`, and register `<OVERLEAF_SITE_URL>/auth/gitlab/callback` with scope `api`. Users can also link their own GitLab with its public HTTPS address and a personal access token with scope `api`; this needs no setup. |
| Gitea | `GITEA_SYNC_ENABLED=true` | Users provide a public HTTPS server and a personal token with user and organization read access and repository write access. Git must support `http.curloptResolve` (2.37+). |

Dropbox, Nextcloud and Google Drive are described in section 3. Gitea, Nextcloud and a user's own GitLab require public addresses, trusted TLS certificates and port 443 or 8443; redirects are not followed.

A project syncs only with accounts of its owner. When a project changes owner, its links to Git providers and cloud storage are removed; the files already there stay, and the new owner links their own account. Unlinking an account also revokes its token at the provider, except for Gitea and a user's own GitLab, where users delete the personal token themselves.


---

### 5. Git Bridge & Personal Access Tokens (PAT)

Enables standard Git operations (clone, commit, push) over HTTPS using scoped Personal Access Tokens (`olp_...`).

Module guides: [Git Bridge](overleaf/services/web/modules/git-bridge/README.md) · [Personal Access Tokens](overleaf/services/web/modules/personal-access-token/README.md).

Personal Access Tokens turn on with Git Bridge or MCP.

The feature runs across two containers:

- **`overleaf`**: Manages PAT generation, authentication, and Nginx proxying.
- **`git-bridge`**: Java daemon running the Git HTTP server with local bare repos and optional S3 cold storage offload.

#### Environment Variables for Service `overleaf` (in `variable.env`)

| Environment Variable   | Default      | Description                           |
| :--------------------- | :----------- | :------------------------------------ |
| `GIT_BRIDGE_ENABLED`\* | `false`      | Turn on Git Bridge and access tokens. |
| `GIT_BRIDGE_HOST`      | `git-bridge` | Git Bridge service name.              |
| `GIT_BRIDGE_PORT`      | `8000`       | Git Bridge port.                      |

#### Environment Variables for Service `git-bridge` (in `docker-compose.yaml`)

| Environment Variable                 | Default                                                                          | Description                                                                         |
| :----------------------------------- | :------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------- |
| `GIT_BRIDGE_API_BASE_URL`            | `http://overleaf:3000/api/v0`                                                    | Overleaf API URL. Set if the service isn't named `overleaf`.                        |
| `GIT_BRIDGE_POSTBACK_BASE_URL`       | `http://git-bridge:8000`                                                         | This container's URL. Set if the service isn't named `git-bridge`.                  |
| `GIT_BRIDGE_PORT`                    | `8000`                                                                           | Listen port. Must match Overleaf's `GIT_BRIDGE_PORT`.                               |
| `GIT_BRIDGE_ROOT_DIR`                | `/data`                                                                          | Directory storing local bare Git repos. Set if not using `/data`.                   |
| `GIT_BRIDGE_OAUTH2_SERVER`           | auto                                                                             | Overleaf OAuth2 URL for token verification. Derived from `GIT_BRIDGE_API_BASE_URL`. |
| `GIT_BRIDGE_BIND_IP`                 | `0.0.0.0`                                                                        | IP address to bind the Git Bridge server to.                                        |
| `GIT_BRIDGE_IDLE_TIMEOUT`            | `30000`                                                                          | HTTP connection idle timeout in milliseconds.                                       |
| `GIT_BRIDGE_SERVICE_NAME`            | `Overleaf`                                                                       | Service name shown in HTTP headers and Git error messages.                          |
| `GIT_BRIDGE_USER_PASSWORD_ENABLED`   | `false`                                                                          | Allow Git login with account password instead of Personal Access Tokens.            |
| `GIT_BRIDGE_REPOSTORE_MAX_FILE_NUM`  | `2000`                                                                           | Maximum number of files permitted in a repository.                                  |
| `GIT_BRIDGE_REPOSTORE_MAX_FILE_SIZE` | `52428800`                                                                       | Maximum single file size allowed in bytes (50 MB).                                  |
| `GIT_BRIDGE_JVM_ARGS`                | `-XX:+UseContainerSupport -XX:MaxRAMPercentage=50.0 -XX:+ExitOnOutOfMemoryError` | JVM runtime arguments for the Git Bridge process.                                   |

##### Optional S3 Cold Storage Swap Offload

| Environment Variable                    | Default     | Description                                                          |
| :-------------------------------------- | :---------- | :------------------------------------------------------------------- |
| `GIT_BRIDGE_SWAPSTORE_TYPE`             | `noop`      | Storage swap backend (`noop` or `s3`) for offloading inactive repos. |
| `GIT_BRIDGE_SWAPSTORE_AWS_ACCESS_KEY`   | —           | AWS access key for S3 swap store.                                    |
| `GIT_BRIDGE_SWAPSTORE_AWS_SECRET`       | —           | AWS secret key for S3 swap store.                                    |
| `GIT_BRIDGE_SWAPSTORE_S3_BUCKET_NAME`   | —           | S3 bucket name for offloading inactive Git repositories.             |
| `GIT_BRIDGE_SWAPSTORE_AWS_REGION`       | `us-east-1` | AWS region for S3 swap store.                                        |
| `GIT_BRIDGE_SWAPSTORE_AWS_ENDPOINT`     | —           | Custom S3 endpoint URL (for MinIO, Ceph, or S3-compatible storage).  |
| `GIT_BRIDGE_SWAPJOB_LOW_GIB`            | `128`       | Low disk watermark in GiB to stop swapping out repos.                |
| `GIT_BRIDGE_SWAPJOB_HIGH_GIB`           | `256`       | High disk watermark in GiB to start swapping out inactive repos.     |
| `GIT_BRIDGE_SWAPJOB_INTERVAL_MILLIS`    | `3600000`   | Milliseconds between swap sweeps (1 hour).                           |
| `GIT_BRIDGE_SWAPJOB_MIN_PROJECTS`       | `50`        | Minimum number of projects to keep locally before swapping.          |
| `GIT_BRIDGE_SWAPJOB_COMPRESSION_METHOD` | `gzip`      | Compression format for swapped repos (`gzip` or `none`).             |

---

### 6. Overleaf Model Context Protocol (MCP) Server

Exposes an MCP server for Overleaf, allowing external AI agents and IDEs (ChatGPT, Claude Desktop, Cursor, etc.) to interact with projects, files, compilation runs, comments, and tracked changes via Streamable HTTP or stdio. The HTTP server supports OAuth 2.1 refresh tokens, ChatGPT account identification, and Company Knowledge `search`/`fetch` tools.

Module guide: [Overleaf MCP Server](overleaf/services/web/modules/mcp/README.md).

| Environment Variable  | Default | Description                                               |
| :-------------------- | :------ | :-------------------------------------------------------- |
| `MCP_ENABLED`\*       | `false` | Turn on the MCP server at `<OVERLEAF_SITE_URL>/mcp`.      |
| `MCP_TOKEN`           | —       | Access token for local stdio use (`node app.js --stdio`). |
| `MCP_ALLOWED_HOSTS`   | —       | Extra hostnames for `/mcp`, e.g. a second domain.         |
| `MCP_ALLOWED_ORIGINS` | —       | Extra browser origins allowed to call `/mcp`. No `*`.     |

---

### 7. Admin User & Project Management

Administrative web tools for managing users and projects:

- **User Directory (`/admin/users`)**: Search users by name, email, or ID; bulk-create accounts via CSV/JSON; and batch-manage active sessions.
- **User Governance (`/admin/users/:userId`)**: Edit profiles, assign site admin privileges, generate password reset links, soft-delete, or purge accounts.
- **Project Ownership Transfer (`/admin/project`)**: Look up projects by ID/URL and reassign ownership to any registered user.
- **Multiple Emails (`/user/settings`)**: Users add emails confirmed with a 6-digit code and choose the primary one. Needs outbound email and `EMAIL_CONFIRMATION_DISABLED` not set to `true`.
- **Audit Logs**: Track administrative mutations with initiator identities and IP addresses.

| Environment Variable                 | Default | Description                                |
| :----------------------------------- | :------ | :----------------------------------------- |
| `ADMIN_USER_MANAGEMENT_ENABLED`\*    | `false` | Turn on user admin at `/admin/users`.      |
| `ADMIN_PROJECT_MANAGEMENT_ENABLED`\* | `false` | Turn on project admin at `/admin/project`. |

Module guides: [Admin User Management](overleaf/services/web/modules/admin-user-management/README.md) · [Admin Project Management](overleaf/services/web/modules/admin-project-management/README.md).

---

### 8. TeX Live Compiles & Sandbox

Executes LaTeX compilation jobs in isolated sibling Docker containers with dropped capabilities (`CapDrop: ALL`), `no-new-privileges`, and custom seccomp profiles for secure multi-tenant execution. In production environments, all variables marked with `*` must be configured.

#### Available Pre-built TeX Live Full Sandbox Images

| TeX Live Version | Docker Image Tag                 | Display Name    | Status           |
| :--------------- | :------------------------------- | :-------------- | :--------------- |
| **2026**         | `dangdoan2003/texlive-full:2026` | `2026 (Latest)` | Active / Default |
| **2025**         | `dangdoan2003/texlive-full:2025` | `2025`          | Supported        |
| **2024**         | `dangdoan2003/texlive-full:2024` | `2024`          | Supported        |
| **2023**         | `dangdoan2003/texlive-full:2023` | `2023`          | Supported        |
| **2022**         | `dangdoan2003/texlive-full:2022` | `2022`          | Supported        |
| **2021**         | `dangdoan2003/texlive-full:2021` | `2021`          | Supported        |
| **2020**         | `dangdoan2003/texlive-full:2020` | `2020`          | Supported        |
| **2019**         | `dangdoan2003/texlive-full:2019` | `2019`          | Supported        |

Each image holds the full TeX Live scheme of its year, the Microsoft core fonts, Google Fonts, R with knitr (`.Rtex`), and prebuilt font caches. It runs on amd64 and arm64.

When you upgrade from an earlier version, pull these images again (`docker pull dangdoan2003/texlive-full:2026`): `TEX_LIVE_AUTO_PULL_ENABLED` only fetches images that are missing. Older images and images from elsewhere still compile, but without "Current page" mode and with separate containers for their jobs.

Each year has its own folder, `overleaf/server-ce/texlive/<year>`:

- `tlnet.txt`: the dated TeX Live snapshot it installs, so a rebuild installs the same packages. Every package is verified (GPG and SHA-512).
- `apt.txt` and `r-packages.txt`: its Ubuntu packages, and its R packages with their versions.
- `base.Dockerfile`: Ubuntu, fonts and R. `Dockerfile`: TeX Live on top, ending with a test compile.

To build a year yourself:

```bash
cd overleaf/server-ce/texlive
docker buildx bake full-2021 --load
```

The full app image (`overleaf/server-ce/Dockerfile`) also has TeX Live 2026, with the same R packages and settings, for `SANDBOXED_COMPILES=false`.

#### Configuration Variables

| Environment Variable                   | Default | Description                                            |
| :------------------------------------- | :------ | :----------------------------------------------------- |
| `SANDBOXED_COMPILES`\*                 | `false` | Compile in separate Docker containers.                 |
| `TEX_LIVE_DOCKER_IMAGE`\*              | —       | Default TeX Live image. Must be in the list below.     |
| `ALL_TEX_LIVE_DOCKER_IMAGES`\*         | —       | TeX Live images users can pick.                        |
| `ALL_TEX_LIVE_DOCKER_IMAGE_NAMES`\*    | —       | Display names for those images, same order.            |
| `SKIP_TEX_LIVE_CHECK`                  | `false` | Skip the startup check of the images above.            |
| `TEX_LIVE_AUTO_PULL_ENABLED`           | `false` | Pull missing TeX Live images automatically.            |
| `APPARMOR_PROFILE`                     | —       | AppArmor profile for compiles, loaded on the host.     |
| `DOCKER_RUNTIME`                       | —       | Container runtime for compiles, e.g. `runsc`.          |
| `SANDBOXED_COMPILES_HOST_DIR_COMPILES` | auto    | Host path of the compiles dir. Set if detection fails. |
| `SANDBOXED_COMPILES_HOST_DIR_OUTPUT`   | auto    | Host path of the output dir. Set if detection fails.   |

All images in `ALL_TEX_LIVE_DOCKER_IMAGES` must share the registry and namespace of `TEX_LIVE_DOCKER_IMAGE` (for example all under `dangdoan2003/`). Projects store the image under that prefix, so an image from another registry cannot be compiled.

On every start with sandboxed compiles on, Overleaf checks the images: the default image is in the list, all images share one registry, and every project's image is still listed. If the check fails, the container stops starting and the log names the script that fixes it (`scripts/backfill_project_image_name.mjs` or `scripts/update_project_image_name.mjs`). Set `SKIP_TEX_LIVE_CHECK=true` while you run it.

See the [CLSI sandboxed compile guide](overleaf/services/clsi/README.md#extended-ce-sandboxed-tex-live-compiles).

---

### 9. Public API Documentation

Interactive Swagger UI and OpenAPI 3.0 specification viewer at `/api-docs` (and `/api/v0/openapi.json`), dynamically tailored to enabled extensions. Requires an authenticated user session.

| Environment Variable | Default | Description                      |
| :------------------- | :------ | :------------------------------- |
| `API_DOCS_ENABLED`\* | `false` | Turn on API docs at `/api-docs`. |

Module guide: [API Docs](overleaf/services/web/modules/api-docs/README.md).

#### Open in Overleaf import API

Lets other websites open LaTeX snippets, files or zipped projects as a new project in the visitor's account, through links or forms to `/docs`. Usage guide at `/devs`. Off by default.

| Environment Variable        | Default | Description                                    |
| :-------------------------- | :------ | :--------------------------------------------- |
| `OPEN_IN_APP_API_ENABLED`\* | `false` | Turn on the import API at `/docs` and `/devs`. |

Module guide: [Open in Overleaf](overleaf/services/web/modules/open-in-overleaf/README.md).

#### Word, Markdown, HTML and EPUB conversion

**New project** imports Word and Markdown files; the editor exports Word, Markdown, HTML, responsive HTML5 and EPUB, with formulas as MathML. Off by default.

Pandoc converts everything except the HTML5 and EPUB exports of LaTeX projects. TeX4ht makes those with LaTeX itself, in the TeX Live image of the project, so packages, bibliographies and TikZ work as in a compile. Full TeX Live images include it. Typst renders Typst projects first, with their packages, and Pandoc converts the result.

| Environment Variable                   | Default                           | Description                                                          |
| :------------------------------------- | :-------------------------------- | :------------------------------------------------------------------- |
| `PANDOC_CONVERSIONS_ENABLED`\*         | `false`                           | Turn on conversions. The legacy `ENABLE_PANDOC_CONVERSIONS=true` also enables them. |
| `PANDOC_IMAGE`                         | `pandoc:3.14`                       | Pandoc image for `SANDBOXED_COMPILES=true`. Build it locally or specify a published image. |
| `CLSI_CONVERSION_TIMEOUT_SECONDS`      | `60`                              | Time limit of one Pandoc or Typst run. TeX4ht gets the compile timeout of the project, 9 minutes at most. |

The standard image also works with `SANDBOXED_COMPILES=false`: it runs its own Pandoc inside the app container, with nothing to build, but without the limits and network block below. That suits a private instance; use sandboxed compiles when others can sign up.

With `SANDBOXED_COMPILES=true`, build the default image on the Docker host (amd64 or arm64):

```bash
docker build -t pandoc:3.14 - < overleaf/server-ce/Dockerfile.pandoc
```

Each conversion container gets at most 1 GB of memory (half the host's memory if that is less), one CPU and 256 processes; change this with the `conversions` group of `COMPILE_GROUP_DOCKER_CONFIGS`.

Module guide: [Pandoc Conversions](overleaf/services/web/modules/pandoc-conversions/README.md).

#### Bulk project import

Upload several project ZIPs at once, such as Overleaf exports. Each one gets its compiler and main document detected and a test compile. Off by default.

| Environment Variable      | Default | Description                  |
| :------------------------ | :------ | :--------------------------- |
| `BULK_IMPORT_ENABLED`\*   | `false` | Turn on bulk project import. |

Module guide: [Bulk Import](overleaf/services/web/modules/bulk-import/README.md).

#### Add files from another project or a URL

Sources offered by the editor's **Add files** and **Insert figure** menus besides a new file and upload. Project files and compiled output are on by default, as in upstream Overleaf CE; add `url` to allow external URLs. Set an empty value to turn them all off.

| Environment Variable        | Default | Description                                                                                                        |
| :-------------------------- | :------ | :----------------------------------------------------------------------------------------------------------------- |
| `ENABLED_LINKED_FILE_TYPES` | `project_file,project_output_file` | Comma-separated: `project_file` (source files), `project_output_file` (compiled output), `url` (external URL). |

The server downloads external URLs itself: public addresses only, 30 seconds and 50 MB at most.

#### Current page compile

Choose **Current page** in the Recompile menu, or as the compile mode in the editor settings, to compile only the pages on screen. Projects that use pdfLaTeX, XeLaTeX or LuaLaTeX on TeX Live 2022 or later have the option. Off by default.

| Environment Variable        | Default | Description                |
| :-------------------------- | :------ | :------------------------- |
| `CURRENT_PAGE_COMPILE_ENABLED`\* | `false` | Turn on "Current page" mode for signed-in users. Needs `SANDBOXED_COMPILES=true`. |

Pages stay in memory for 10 minutes after the last compile, 2 GB for the whole server at most. An admin can change the memory in **Admin → Site Compilers**.

#### PhiTeX

[PhiTeX](https://github.com/accl-kaust/PhiTeX) is a fifth compiler next to pdfLaTeX, LaTeX, XeLaTeX and LuaLaTeX. It runs on the server, keeps the document in memory and typesets only what an edit changes, so with Auto Compile on the PDF follows the typing. It chooses between pdfLaTeX and XeLaTeX itself. Documents that need more, such as LuaLaTeX, a nomenclature or SVG figures, are compiled with latexmk, at the usual speed.

| Environment Variable        | Default | Description                |
| :-------------------------- | :------ | :------------------------- |
| `PHITEX_ENABLED`\* | `false` | Show PhiTeX in the compiler menu. |

The TeX Live images of 2019 to 2026 and the full app image have PhiTeX; pull them again before turning this on. With an older image, these projects compile with pdfLaTeX. PhiTeX has a limit of its own, 100 compiles in 20 seconds for each user, in place of the limits for automatic compiles.

Until 10 minutes after the last compile, a document keeps 0.4 to 1.2 GB of memory, dense slides up to 2.5 GB, out of the memory for all projects together in **Admin → Site Compilers**: 2 GB by default, enough for 2 to 4 documents, so raise it before many users have PhiTeX. While a user types, it takes about 0.7 of a CPU core.

What it supports: [PhiTeX](overleaf/server-ce/texlive/phitex/README.md).

#### Typst

[Typst](https://typst.app) is a sixth compiler, for `.typ` files. The editor highlights them, shows their headings in the file outline and the errors of a compile in the logs and next to the line. An admin can turn it off for a user.

| Environment Variable | Default | Description                |
| :------------------- | :------ | :------------------------- |
| `TYPST_ENABLED` | `false` | Show Typst in the compiler menu, and edit `.typ` files as text. |
| `ALL_TYPST_VERSIONS` | every version of the image | The Typst versions to offer, comma-separated and newest first, such as `0.15.1,0.14.2`. All others are off: a project that has one of those compiles with the first of the list. Name only versions that the image has. |
| `TYPST_PACKAGES_VOLUME` | `typst-packages-cache` | With `SANDBOXED_COMPILES=true`: the Docker volume for the packages that all projects share. |

With `SANDBOXED_COMPILES=true`, Typst runs in an image of its own, so the TeX Live images stay as they are. It has the name `typst:latest` and the registry and namespace of `TEX_LIVE_DOCKER_IMAGE`. Build it:

```bash
docker build -t dangdoan2003/typst -f overleaf/server-ce/typst/Dockerfile overleaf/server-ce
```

The image has every stable Typst release from 0.8.0 on, patches too: 0.15.1, 0.15.0, 0.14.2, 0.14.1, 0.14.0, 0.13.1, 0.13.0, 0.12.0, 0.11.1, 0.11.0, 0.10.0, 0.9.0 and 0.8.0. Older ones cannot download packages through a proxy. A project starts with the newest and keeps it until someone picks another one in **Settings → Compiler → Typst version**.

Many packages need a newer Typst, and the compile then says which version: `package requires typst 0.13.0 or newer`. Choose the newest unless an old document needs an older one.

The compiler follows the main document: choosing a `.typ` file switches the project to Typst, and choosing a LaTeX file switches it back. The image has common fonts and Noto for all scripts, and a project can bring its own. The full app image has the same versions, for servers without `SANDBOXED_COMPILES`; the slim one has none.

Typst downloads the packages of [Typst Universe](https://typst.app/universe) (`@preview`) that a document imports, so a new package version works as soon as it is published. Sandboxed compiles still have no network: they reach only `packages.typst.org`, through the app container. When your server needs a proxy, set `HTTPS_PROXY=http://<host>:<port>` on the app container. It works with and without `SANDBOXED_COMPILES`.

Sandboxed compiles share one cache of packages, in the Docker volume `TYPST_PACKAGES_VOLUME`. The app creates it when it starts. The first compile with a package downloads it as before, and a container named `typst-downloader-…` then adds it to the cache in the background. Compiles only read the cache. At 2 GB, the packages that are unused for longest go first; packages of the last 2 hours always stay, and so do all packages for 2 hours after a restart of the app. An admin can change the limit and clear the cache in **Admin → Site Compilers**.

The volume needs no backup: packages can be downloaded again. `docker compose down -v` does not delete it, but `docker volume rm` does. Two installations on one machine need a volume each. Update the Typst image together with the app, as an older one cannot fill the cache.

Jumps between the code and the PDF go by line, not by word, and need Typst 0.9 or newer. The first one after a compile takes about as long as that compile. **Fast [draft]** replaces images with empty frames of the same size. Current page and stop on first error are for LaTeX only: Typst always lays out the whole document, and makes no PDF when there is an error.

#### Python runner

Open a `.py` file in the editor and press **Run**. The script runs in the user's browser, so it uses no server resources, and the figures and tables it writes are saved to the project. Off by default.

| Environment Variable        | Default | Description                |
| :-------------------------- | :------ | :------------------------- |
| `PYTHON_RUNNER_ENABLED`\*   | `false` | Turn on the Python runner, and code completion, linting and formatting for `.py` files. |

The full and slim images always include the runner; this runtime variable alone turns it on.

Module guide: [Python Runner](overleaf/services/web/modules/python-runner/README.md).

#### References

My Library, citation search in the editor, a visual `.bib` editor, and Zotero and Mendeley: import and refresh `.bib` files in projects, or sync collections to the Library.

| Environment variable                           | Default | Description                                                          |
| :--------------------------------------------- | :------ | :------------------------------------------------------------------- |
| `REFERENCES_ENABLED`\*                         | `false` | Turn on the References features.                                     |
| `ZOTERO_CLIENT_KEY`, `ZOTERO_CLIENT_SECRET`    | —       | Zotero app. Zotero is hidden without them.                           |
| `MENDELEY_CLIENT_ID`, `MENDELEY_CLIENT_SECRET` | —       | Mendeley app. Mendeley is hidden without them.                       |
| `REFERENCES_LIBRARY_SIZE_LIMIT_MB`             | —       | Storage limit of My Library for each user, in MB. No limit if unset. |

Module guide: [References](overleaf/services/web/modules/references/README.md).

#### Legal page

Serves a Privacy & Terms page at `/legal` and adds a "Privacy & Terms" link to the footer. Off by default.

| Environment Variable   | Default | Description                         |
| :--------------------- | :------ | :---------------------------------- |
| `LEGAL_PAGE_ENABLED`\* | `false` | Turn on the legal page at `/legal`. |

Module guide: [Legal Page](overleaf/services/web/modules/legal/README.md).

#### Contact page

Serves a contact form at `/contact` and adds "Contact us" to the Help menus. Messages go to `OVERLEAF_ADMIN_EMAIL`, so sending also needs outbound email (SMTP). Set `OVERLEAF_SUPPORT_EMAIL` to show a public contact address on the page. Always on.

Module guide: [Contact Page](overleaf/services/web/modules/contact/README.md).

---

### 10. Template Gallery

A local mirror of the overleaf.com template gallery, served at `/latex/templates` (the old `/templates` URLs redirect there). It syncs templates from overleaf.com and serves cached content from `/var/lib/template-gallery`. That path is its own Docker volume (`template-gallery`), separate from the main Overleaf volume, so the large mirror is backed up on its own. Sync is manual by default. Admins can enable scheduled sync and manage outbound proxies from the Templates page. Off by default. See the [module documentation](overleaf/services/web/modules/template-gallery/README.md).

**Upgrading from an earlier version** that stored the gallery at `./data/overleaf/data/template-gallery`. Skip this if you never enabled `TEMPLATE_GALLERY_ENABLED`. Run these from the compose directory, with the new image already pulled:

```bash
docker compose stop overleaf
docker compose run --rm --no-deps --entrypoint sh \
  -v ./data/overleaf/data/template-gallery:/from:ro \
  overleaf -c 'cp -a /from/. /var/lib/template-gallery/'
docker compose up -d overleaf
# after checking the Templates admin page shows storage healthy and items intact:
rm -rf ./data/overleaf/data/template-gallery
```

`cp -a` keeps file ownership and permissions. The old folder is only removed after you have checked that the Templates admin page shows storage healthy and the items intact.

| Environment Variable         | Default | Description                                                                                                                        |
| :--------------------------- | :------ | :--------------------------------------------------------------------------------------------------------------------------------- |
| `TEMPLATE_GALLERY_ENABLED`\* | `false` | Turn on the template gallery at `/latex/templates`.                                                                                |
| `TEMPLATE_GALLERY_FETCH_RPM` | `30`    | Requests a minute to overleaf.com per web process, shared by all routes, syncs and gallery pages. Whole number, 1-120. |
