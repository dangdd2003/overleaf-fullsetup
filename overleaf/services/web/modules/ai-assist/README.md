# AI Assist Module (`ai-assist`)

AI Assist adds an in-editor assistant and writing tools for Overleaf projects. It is off by default. An administrator configures the model provider once for the installation. **Account Settings → AI Features** lets a user turn AI on or off for all their projects.

## Upstream CE comparison

Upstream Overleaf CE provides the LaTeX editor and project collaboration, but does not include this AI Assist module. This module adds model-powered chat, project tools, PDF analysis, writing aids, and optional web research to self-hosted CE. See the [upstream Overleaf repository](https://github.com/overleaf/overleaf).

## How it works

```text
User request → relevant project/PDF context → configured model → tools or answer → approval when needed → saved chat and checkpoint
```

The assistant uses the current selection, cursor, open file, compile state, PDF view, and project structure when relevant. It reads additional files through tools instead of sending the whole project by default. Tool results become context for the next model response. Changes are applied to the project according to the selected mode.

### Modes

| Mode             | What happens                                                                                                                          |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------ |
| **Manual**       | Ask before each file edit, file creation, or settings change. Read-only actions run directly.                                         |
| **Accept Edits** | Apply exact file edits, file creation, and project compiler settings directly. Fuzzy or cross-file edit matches, `AGENTS.md` edits, and account-level preferences still ask first. |
| **Plan**         | Research and present a plan. Editing and settings tools are unavailable until the user approves a plan and continues in another mode. |

## Features

### Chat, project context, and authoring

The assistant can inspect a project outline and included files, packages, labels and citations; list, read, search, edit, and create project files; compile and inspect compile output; and review or change compiler, editor, and appearance settings. Project-specific instructions can be placed in a root-level `AGENTS.md`; these are read at the start of each run. They set tone and typesetting preferences but cannot relax the rules on citations, data, tool use, or approvals, and the assistant always asks before editing `AGENTS.md`.

Slash commands provide focused prompts: `/fix`, `/layout`, `/preamble`, `/rewrite`, `/proofread`, `/translate`, `/cite`, `/bib`, `/table`, `/figure`, `/equation`, `/explain`, `/summarize`, `/review`, and `/check`.

### Comments, tracked changes, and version history

The assistant can list, add, answer, and resolve comments, list tracked changes, save an edit as a tracked change, and report who changed a file and what changed between two versions. Writes are made under the user's name and appear live in open editors. In Manual mode the user approves each comment action; a tracked change needs no approval, because people accept or reject it in the review panel. The assistant cannot delete comments, accept or reject tracked changes, or restore files. Rewinding a chat undoes the assistant's tracked changes, but not the comments it posted.

Comment and tracked-change tools are offered only when the `collaboration` module is on. The Reviewer role can use the chat too: the assistant can then comment and suggest, but not edit files, change project settings, or compile. A site administrator can turn the whole group off for one user.

### Compiled PDF tools

The assistant can view a PDF page or overview, search rendered text, map a page element back to source, compare the latest two builds, inspect typography and layout, and move the user's PDF viewer to highlighted source. PDF tools are read-only and available in every mode. The current PDF view and selected text or region can also provide context to a chat turn.

### Inline writing tools

- **Completion and ghost text:** suggest LaTeX at the cursor, manually or after a typing pause; accept suggestions with Tab.
- **Language suggestions and writing tools:** review grammar, rephrase, shorten, lengthen, change style, split or join text, translate, or suggest synonyms. Preview and apply edits while preserving LaTeX structure.
- **TeXGPT:** generate titles, abstracts, or keywords in document environments.
- **Equation, table, and figure generators:** create LaTeX from descriptions or supported image inputs.
- **Empty-line prompt:** type a natural-language request on an empty line to generate at the cursor.
- **Suggest Fix:** investigate compile errors or warnings and propose a fix for approval.
- **Quick actions and starters:** offer prompts based on selected content, project structure, and compile state.
- **Edit glow:** highlight and scroll to recently applied AI changes.

These features use the server-managed models; they do not require a personal provider account.

### Web research and external tools

Configure web search and page readers in **Manage AI → Web Tools**. **Web search** turns web tools on or off for everyone. **Use your own providers** replaces the server's environment settings with the providers saved there. Turning either switch off keeps the saved providers and keys.

When web tools are enabled, `web_search` returns cited results and `web_fetch` reads pages, PDFs, and text. `web_fetch` runs without asking only for URLs the user typed (or their host), URLs a search returned, links on pages it read, URLs the user approved, and sites the user always allows. These are saved per user in the web cache database (`webCachePath`), work in all of that user's chats and expire after seven days; any other URL asks first, so text planted in a project or web page cannot send project content to an address made up for it. An optional browser sidecar can render JavaScript-heavy pages.

#### Academic discovery and paper reading

In **Manage AI → Web Tools**, enable **Enable academic search** to offer the following public indexes. This is off by default and works without configuring a general search provider. For example, `web_search({"source":"datacite","query":"stellar photometry"})` searches for datasets, not web pages. Each query goes to the selected index only; a failure does not send it elsewhere. With both kinds of search enabled, omit `source` for the existing general search. The existing AI and web-tool checks still apply.

| Source | What you can search | What to open next |
| --- | --- | --- |
| [`arxiv`](https://info.arxiv.org/help/api/user-manual.html) | Preprint titles, authors and abstracts | The arXiv abstract link; the existing reader can retrieve HTML or PDF. |
| [`openalex`](https://developers.openalex.org/) | Scholarly works across disciplines | The DOI if present, otherwise the public OpenAlex work record. |
| [`pubmed`](https://www.ncbi.nlm.nih.gov/books/NBK25500/) | PubMed via NCBI ESearch, with one ESummary batch for the matched PMIDs | The PubMed article link, handled by the existing biomedical reader. |
| [`crossref`](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) | Publications by topic, author or title | The DOI record; a DOI is not a full-text entitlement. |
| [`europepmc`](https://europepmc.org/RestfulWebService) | Biomedical literature, including available abstract text | The Europe PMC record; PubMed and PMCID article links use the same reader. |
| [`datacite`](https://support.datacite.org/docs/api-queries) | Findable research **datasets** | The DOI record. The DOI reader also understands DataCite software and other resource types. A landing URL is not an OA copy. |

With web fetch enabled, recognized PubMed, PMC and Europe PMC article URLs use the Europe PMC API. The reader retrieves JATS full text only when the matching record is marked open access and the designated XML service supplies an article body. Otherwise it labels the abstract/metadata and does not try a generic reader on the article. [PMC access policy](https://pmc.ncbi.nlm.nih.gov/tools/developers/): availability and reuse rights are distinct; check the article license. [bioRxiv and medRxiv](https://api.biorxiv.org/) supply metadata and abstracts from the details API; `v1`, `v2`, etc. select that version rather than silently reading the latest. ResearchGate is not a supported automated paper source; use a DOI or an authorized repository instead.

### Chats, background work, and recovery

Chats are saved and can be reopened from chat history. Runs continue if the user switches chats or closes the tab. Each assistant turn that changes project files creates a checkpoint. Users can rewind code, rewind the conversation, reset the conversation while keeping code, or fork a chat; the rewind view shows the proposed file differences.

Before the first file change of a user message, and before a rewind that restores files, the project's current version gets a label ("Before AI edits", "Before AI rewind") in History > Labels. A project keeps its newest 20 such labels. A site admin can switch this off per user, and the Git bridge leaves these labels out.

## Developer architecture

Main chat and **Suggest Fix** use the same server-side agent runner, approval endpoint, and resumable event stream. A fix starts with the selected diagnostic, a restricted toolset, and mandatory manual approval. Inline writing features make short, text-only model requests. All provider traffic is relayed by Overleaf, so the browser does not call model endpoints directly.

### Agent workflows: chat and Suggest Fix

```mermaid
flowchart TD
  subgraph ChatFlow[Main chat: resumable server run]
    Chat[Chat panel] -->|POST /ai-assist/projects/:id/runs| RunAPI[Run API]
    RunAPI --> Manager[Background run manager]
    Manager --> ModelA[Configured model]
    ModelA -->|tool calls| ProjectTools[Project, PDF, web, and MCP tools]
    ProjectTools -->|tool results| Manager
    Manager -->|GET /ai-assist/projects/:id/runs/:runId/stream| Events[Resumable event stream]
    Events --> Chat
    Chat -->|POST .../:runId/approve or /compile| ControlAPI[Run control API]
    ControlAPI --> Manager
  end

  subgraph FixFlow[Suggest Fix]
    Log[Compile log: Suggest Fix] --> Context[Focused log, source, and preamble]
    Context -->|source: suggest-fix| RunAPI
    Events --> Log
    Log -->|accept, reject, or request a revision| ControlAPI
  end
```

### Inline editor workflows

```mermaid
flowchart TD
  subgraph LanguageFlow[Language suggestions]
    Language[Editor scanner] --> Batch[Mask LaTeX and batch prose]
    Batch --> Lookup[POST /ai-assist/projects/:id/language-checks/lookup]
    Lookup --> Cache{Cached result?}
    Cache -->|yes| LangView[Show suggestion diff]
    Cache -->|no| LangRequest[Send focused text request]
    LangRequest --> LangParse[Parse edits and restore masked text]
    LangParse --> Save[POST /ai-assist/projects/:id/language-checks]
    Save --> LangView
    LangView --> LangAction[Accept or dismiss]
  end

  subgraph CompletionFlow[Inline completion and ghost text]
    Trigger[Typing pause or Shift+Space] --> Eligible[Check consent, cursor, and LaTeX context]
    Eligible --> Context[Build short prefix/suffix context]
    Context --> CompletionRequest[Send focused text request]
    CompletionRequest --> Clean[Clean and place streamed suggestion]
    Clean -->|Tab| Editor[Editor document]
  end

  subgraph WritingFlow[Writing tools and generators]
    Action[Rewrite, TeXGPT, equation, table, or figure] --> Prompt[Build focused prompt and attachments]
    Prompt --> WritingRequest[Send focused text request]
    WritingRequest --> Validate[Parse and validate result]
    Validate --> Preview[Show preview or diff]
    Preview -->|user applies| Editor
  end

  LangRequest --> TextAPI[POST /ai-assist/providers/editor]
  CompletionRequest --> TextAPI
  WritingRequest --> TextAPI
  TextAPI --> Provider[Configured main or fast model]
  Provider -->|streamed text| LangParse
  Provider -->|streamed text| Clean
  Provider -->|streamed text| Validate
```

### What each request path does

| Path                     | API and owner                                                                                                                                                                        | Response and next step                                                                                                                                                                   |
| :----------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Main chat**            | `POST /ai-assist/projects/:Project_id/runs`; the run manager calls the configured provider. The editor follows `GET .../runs/:runId/stream`.                                         | Streams assistant text, tool activity, approval requests, and compile requests. The editor performs compile requests and reports results; the user approves edits according to the mode. |
| **Suggest Fix**          | The editor builds a focused transcript from the selected log entry, nearby source, preamble, and other compile diagnostics. It submits that transcript to the same run endpoint with `source: "suggest-fix"`. | Read-only project tools investigate the cause; `edit_file` presents the same review card as chat. Feedback requests another proposal; only Accept authorizes the edit.                            |
| **Inline text**          | `POST /ai-assist/providers/editor`, used by completion, language checks, writing tools, and generators. This relay accepts text-only model requests without agent tools.             | Streams text to feature-specific parsers. Each feature validates, cleans, or masks the result before showing ghost text, a diff, or a generator preview.                                 |
| **Language-check cache** | `POST /ai-assist/projects/:Project_id/language-checks/lookup` and `POST .../language-checks`.                                                                                        | Reuses checked sentence edits across project collaborators; cache misses call the inline text path. Dismissals remain local to each author.                                              |

The editor applies model output only through the feature's UI: chat mode gates agent tools, Suggest Fix presents a diff, and inline tools present a suggestion or preview. The provider relay handles credentials, streaming, retry behavior, and provider-specific request formats; feature code owns context selection and result parsing.

### Code map

- `frontend/js/features/ai-assist/agent/`: chat context, tool loop, modes, approvals, background-run client, and fix workflow.
- `frontend/js/features/ai-assist/providers/`: provider types, settings, and streaming clients for the chat and text-only APIs.
- `frontend/js/features/ai-assist/{completion,language-suggestions,writing-tools,texgpt,equation,table,generator}/`: editor feature workflows and result handling.
- `app/src/AiAssistRunRouter.mjs`: API routes; `AiAssistRunManager.mjs` owns chat and compile-log runs; `AiAssistProviderController.mjs` relays individual provider calls.
- `app/src/AiAssistTools.mjs` and `app/src/connectors/`: agent tool behavior and external MCP connectors.
- `app/src/AiAssistCollaboratorTools.mjs` and `AiAssistHistory.mjs`: comment, tracked-change, and version-history tools. The comment and review logic is in the `collaboration` module, shared with the MCP server.
- `app/src/AiAssistChatHistoryStore.mjs`, `AiAssistCheckpointStore.mjs`, and `AiAssistLanguageCheckStore.mjs`: local-file persistence for chats, rewind snapshots, and shared language-check results.

## Configuration

Set these in `variable.env` (or the environment for the `overleaf` service). Restart the service after changing them.

| Environment variable                       | Default | Purpose                                                                                                                                            |
| :----------------------------------------- | :------ | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_ASSIST_ENABLED`                        | `false` | Enables the module and its editor features.                                                                                                        |
| `AI_ASSIST_TOKEN_ENCRYPTION_SECRET`        | Generated | Encrypts saved provider keys, web search keys and connector credentials. Generated and persisted under `/var/lib/overleaf/secret/` by `server-ce/init_scripts/100_generate_ai_assist_secret.sh` when unset. At least 16 characters. |
| `AI_ASSIST_REQUEST_TIMEOUT_SECONDS`        | `180`   | Maximum wait for a model's first response.                                                                                                         |
| `DOCKER_HOST_GATEWAY`                      | auto    | Docker host address for reaching a model at `localhost` from the Overleaf container; set it for host networking or Podman if auto-detection fails. |
| `AI_ASSIST_WEB_TOOLS_ENABLED`              | AI Assist setting | Enables web search and fetch; set to `false` to disable. Search requires a configured provider.                                          |
| `AI_ASSIST_SEARXNG_URLS`                   | —       | Comma-separated SearXNG instance URLs.                                                                                                             |
| `AI_ASSIST_TAVILY_API_KEYS`                | —       | Tavily search keys.                                                                                                                                |
| `AI_ASSIST_EXA_API_KEYS`                   | —       | Exa search keys.                                                                                                                                   |
| `AI_ASSIST_JINA_API_KEYS`                  | —       | Jina search keys.                                                                                                                                  |
| `AI_ASSIST_FIRECRAWL_API_KEYS`             | —       | Firecrawl cloud keys.                                                                                                                              |
| `AI_ASSIST_FIRECRAWL_SELFHOSTED_URLS`      | —       | Self-hosted Firecrawl URLs.                                                                                                                        |
| `AI_ASSIST_LANGSEARCH_API_KEYS`            | —       | LangSearch keys.                                                                                                                                   |
| `AI_ASSIST_OLLAMA_API_KEYS`                | —       | Ollama web-search keys.                                                                                                                            |
| `AI_ASSIST_WEBSEARCHAPI_API_KEYS`          | —       | WebSearchAPI keys.                                                                                                                                 |
| `AI_ASSIST_TINYFISH_API_KEYS`              | —       | TinyFish keys.                                                                                                                                     |
| `AI_ASSIST_PARALLEL_API_KEYS`              | —       | Parallel keys.                                                                                                                                     |
| `AI_ASSIST_MCP_URLS`                       | —       | Custom web-search endpoints using `POST {"q":"…"}` and returning `{"results":[…]}`.                                                                |
| `AI_ASSIST_MCP_HEADERS`                    | —       | Headers for custom web-search endpoints. Accepts a JSON object/array or `Key: Value` lines.                                                        |
| `AI_ASSIST_MCP_BEARER_TOKEN`               | —       | Bearer token for custom web-search endpoints; used unless an Authorization header is supplied.                                                     |
| `AI_ASSIST_WEB_SEARCH_CACHE_HOURS`         | `24`    | Cache lifetime for searches and fetched pages; `0` disables caching.                                                                               |
| `AI_ASSIST_WEB_SEARCH_MAX_CACHED_SEARCHES` | `256`   | Maximum cached search results.                                                                                                                     |
| `AI_ASSIST_WEB_SEARCH_MAX_CACHED_PAGES`    | `64`    | Maximum cached pages.                                                                                                                              |
| `AI_ASSIST_BROWSER_URL`                    | —       | URL of the optional `browser` service, e.g. `http://browser:3000`.                                                               |
| `AI_ASSIST_BROWSER_TOKEN`                  | —       | Shared token for `overleaf` and `browser`; set the same value as `BROWSER_TOKEN`.                                                         |

Search keys and URLs can be comma-separated.

For the optional `browser` service, configure its container environment:

| Environment variable | Default | Purpose                                                       |
| :------------------- | :------ | :------------------------------------------------------------ |
| `BROWSER_TOKEN`      | —       | Required shared authentication token (32 or more characters). |
| `BROWSER_CAPACITY`   | `2`     | Number of pages rendered at once.                             |
| `BROWSER_LANG`       | `en-US` | Browser language.                                             |
| `UPSTREAM_PROXY`     | —       | Optional outbound proxy URL.                                  |

The `browser` service is commented out by default in `docker-compose.yaml`. Uncomment it before using the profile; its profile data lives in the named volume `browser-profile`, not in `./data/browser-profile`. Then start the sidecar with `docker compose --profile browser up -d` after configuring the same token on both services.

## Providers and user settings

Configure the Advanced (main) and Fast models at `/admin/ai` using a dedicated provider credential. Users pick Fast or Advanced per chat from the model picker in the composer, and the choice is remembered for that chat. The default is Advanced. If Advanced is not configured, chat and Suggest Fix use the configured Fast model. Language suggestions default to Fast, with Advanced selectable. Other editor tools prefer Advanced, except completion. Users opt in under **Account Settings → AI Features**. To allow a private provider endpoint, add its exact `host:port` to `aiAssist.trustedProviderHosts`.

**Context budgets are per model.** Set the context window and maximum output for each model, even when Fast uses the same endpoint and credentials as Advanced. Select a model from the provider list to use its reported limits, or enter the deployment limits manually. For example, configure Advanced with `1000000` and Fast with `128000` if those are their actual windows. The backend checks capacity for the selected model at its configured endpoint and uses the lower of the reported and configured limits. Successful window lookups are cached for five minutes per endpoint, credential and model. When the provider cannot report capacity, a saved cap still applies; verify it against the deployment.

When metadata is unavailable the assistant uses a working budget of 32,768 context tokens and up to 4,096 output tokens, not an assumed provider maximum. Configure smaller models explicitly. The context meter and compaction use the selected model; switching models invalidates measurements from the previous model, not the conversation itself. Prompt token counts come from the provider's own count endpoint where it has one (Anthropic `/v1/messages/count_tokens`, OpenAI `/v1/responses/input_tokens`, Gemini `:countTokens`): the whole request is counted once before a step with no reported usage to go on (the first step of a run, and after a compaction or trim), and later steps build on the usage each response reports. Ollama has no count endpoint and is always counted locally. A count is a single request with no retry: if it fails, that request uses the local count, and later counts follow the cause: an endpoint without a count API or a rejected API key is counted locally for 24 hours (changing the key counts again at once), a rate limit for its `Retry-After` (at most 10 minutes), timeouts and server errors for 1, 2, 4… minutes up to 15, and a request the provider refused for its content only for that request. Local estimates are counted 10% high, so compaction starts early rather than late.

**Reading the breakdown:** The counts come from Overleaf’s own request, not from the size of every feature installed on the server. Deferred tool schemas are shown separately because they have not been sent. **Other** groups smaller segments in the bar only; the individual counts remain in the list. **Compact buffer** replaces **Autocompact buffer** if automatic compaction has been disabled for the run. Custom agents and deferred system tools have no usage row unless there are actual definitions to count; restricted tools and ordinary agent-mode messages do not qualify.

## AI credits

Every AI call uses the administrator's provider and is charged to the user who makes it. **1 credit is $0.001 of provider cost**, worked out from the prices per million tokens saved for each model. By default there is **no monthly limit**: usage is still recorded, but no request is refused. An administrator can set a monthly allowance for the site or for one user. Credits are not money and nothing is sold.

> **Enter the prices first.** A model without input and output prices cannot be charged, so its requests are refused with `AI provider pricing is not configured`. After an upgrade, open **Manage AI → Providers & Models** and enter the prices of the Advanced and Fast models.

**The month.** A user's credit month starts on the monthly anniversary of the signup date (UTC); in shorter months it moves to the last day. Unused monthly credits do not roll over. A user without credit data has the site's allowance and nothing used, so no migration is needed.

**Confirmed email.** On a site with public registration, outgoing email and a monthly allowance, the monthly credits wait until the user has confirmed the email address of the account, so that throwaway accounts cannot use the AI provider. The AI features then offer **Send confirmation code** in place. Monthly credits that an administrator set for that user, and wallet credits, can be used without it.

**What is charged**

| Use                                                             | Charge                                                                              |
| :-------------------------------------------------------------- | :---------------------------------------------------------------------------------- |
| Chat, Suggest Fix, compaction, writing tools, TeXGPT, generators, completion, language check | Once per request to the model, by its reported tokens, cache reads and cache writes |
| `web_search`                                                    | 1 credit per successful provider attempt, 0.1 for a cached result                   |
| Chat titles, `web_fetch`, project tools, compiles, admin connection tests | Nothing                                                                   |

A request first reserves an estimate, then settles on the reported usage, so two requests at the same time cannot spend the same credits. Monthly credits are spent first, then wallet credits by earliest expiry. If the real cost is higher than the estimate, the difference comes from what was available when the request started, never from the next month. A request that fails before any reply costs nothing. One stopped after it was sent costs its prompt and the text received. Every 60 seconds the server settles what a crash left open: a request that was never sent is released after five minutes, and one with unknown usage after 24 hours is not charged. A search repeated with the same request ID is answered from its receipt and not charged again.

**Out of credits.** New AI requests are refused with HTTP `402` and the code `aiCreditsExhausted`, and the AI features show **Request more credits**. The user writes a reason (up to 500 characters) and sees in **Usage** whether the request is pending, approved, or declined. A user can have one pending request and send 5 an hour. No email is sent.

**For administrators**, in **Manage AI → Credits**:

- Set the monthly credits for every user (0 to 1,000,000; 0 leaves only granted credits; empty for no limit) and how many days wallet credits last (empty for no expiry).
- Answer requests: approve with an amount, or decline. Approved credits go to the user's wallet, with a ledger entry and an entry in the user's audit log. A request can be answered only once.
- For one user: set other monthly credits, grant or deduct credits, reset the month's usage, and read the history. The same actions are in **Manage Users → a user → AI**.

| Route                                                                 | Who            | Purpose                                                   |
| :-------------------------------------------------------------------- | :------------- | :-------------------------------------------------------- |
| `GET /ai-assist/credits`                                              | User           | Balance, usage by feature, and the newest request         |
| `GET /ai-assist/credits/history`                                      | User           | Wallet credits and ledger entries                         |
| `POST /ai-assist/credits/requests`                                    | User           | Ask for more credits: `{ reason }`                        |
| `GET /admin/ai/api/credits`                                           | Site admin     | Balances of all users, with search and pages              |
| `GET /admin/ai/api/credits/:userId/history`                           | Site admin     | History of one user                                       |
| `POST /admin/ai/api/credits/:userId/adjust`                           | Site admin     | `{ action, amount }`: `grant`, `deduct`, `reset`, `allowance` |
| `GET /admin/ai/api/credit-requests`                                   | Site admin     | Requests, with the number of pending ones                 |
| `POST /admin/ai/api/credit-requests/:requestId/approve` or `/decline` | Site admin     | Answer a request; approve takes `{ credits }`             |

Credits use MongoDB transactions, so MongoDB must run as a replica set, as Overleaf already requires.

## Data and persistence

### MongoDB collections

| Collection                     | One record represents         | Purpose                                                                                 |
| :----------------------------- | :---------------------------- | :-------------------------------------------------------------------------------------- |
| `aiAssistGlobalProvider`       | One installation              | Administrator-selected provider and models; encrypted API key.                          |
| `aiAssistUserSettings`         | One legacy user record        | Old settings; not a source of hosted model credentials.                                |
| `aiAssistConnectors`           | One user's MCP connector      | Endpoint, discovered tools, enabled-tool permissions, and connector status.             |
| `aiAssistConnectorCredentials` | One connector's secret bundle | Encrypted API-key headers and OAuth credentials, kept separate from connector metadata. |
| `aiAssistOAuthClients`         | One issuer and callback pair  | OAuth client registration reused for connector authorization.                           |
| `aiAssistOAuthStates`          | One in-flight OAuth sign-in   | Short-lived state and encrypted verifier; expired records are removed by a TTL index.   |
| `aiAssistCreditsConfig`        | One installation              | Monthly credits for every user and wallet credit expiry.                                |
| `aiAssistCredits`              | One user and credit month     | Used and bonus credits, usage by feature; `<userId>:current` holds the current month and a monthly value set for that user. |
| `aiAssistCreditWallets`        | One user                      | Granted credits with their remaining amounts and expiry dates.                          |
| `aiAssistCreditLedger`         | One credit operation          | Grants, deductions, resets, and reservations that become settlements.                   |
| `aiAssistCreditRequests`       | One request for credits       | Reason, status, granted amount, and who answered it.                                    |
| `aiAssistSearchReceipts`       | One web search                | Result of a search request ID, so a retry is not charged again; removed after 24 hours. |

AI Assist creates no Overleaf project role. Existing account and project permissions authorize access, and they are re-checked on every agent read, write, compile, and settings change (`AgentProjectGateway.mjs`), so removing a collaborator stops their running chat; **Manual**, **Accept Edits**, and **Plan** are per-run tool policies, not roles. Indexes are ensured when the enabled module starts; there are no AI Assist data migrations.

### Files and run state

| Data                              | Stored where                                        | What it contains                                                                 |
| :-------------------------------- | :-------------------------------------------------- | :------------------------------------------------------------------------------- |
| Chats and per-user AI preferences | `/var/lib/overleaf/data/ai-assist`                  | Chat transcripts, titles, composer and feature preferences.                      |
| Checkpoints                       | `/var/lib/overleaf/data/ai-assist/checkpoints`      | Per-turn project file snapshots used for rewind and fork.                        |
| Language-check results            | `/var/lib/overleaf/data/ai-assist/language-checks`  | Project-shared suggestion cache; individual dismissals remain local.             |
| Web cache                         | `/var/lib/overleaf/data/ai-assist/web-cache.sqlite` | Cached search results and fetched pages; rebuildable.                            |
| Active run status and events      | Redis                                               | Reconnectable run state; expires after up to 7 days and is not the chat archive. |

With `OVERLEAF_HISTORY_AI_CONVERSATION_BUCKET` set (it needs `OVERLEAF_HISTORY_BACKEND=s3` and uses its account), chat transcripts (`chats/`) and the file texts of checkpoints (`checkpoints/`) are in that bucket. Their metadata, the preferences and the language-check results are then in MongoDB. Existing files are not moved. Back up the bucket together with MongoDB.

Back up the Overleaf data volume and MongoDB to retain chat history, checkpoints, user configuration, and connectors. The data volume also holds the secret that encrypts saved credentials (see below), so keep it with the database backup. The model provider receives the prompt, selected context, and tool results needed for the request; configure the hosted provider according to your data policies.

### Saved credentials

Provider keys, web search keys, connector headers, OAuth tokens and OAuth client secrets are encrypted with `@overleaf/access-token-encryptor` under `AI_ASSIST_TOKEN_ENCRYPTION_SECRET`. Each value also carries an HMAC of its content and of the record it belongs to, so a changed value, or one copied into another record, is refused. Older versions of this module cannot read these values.

Values saved before this secret existed were encrypted with the session secret. They still open while that secret is unchanged, and are rewritten under the new one the first time they are used.

> **Before upgrading an instance without `OVERLEAF_SESSION_SECRET`:** its session secret is random and is lost with the old container. To keep the saved credentials, read it from the running container with `docker exec <container> cat /etc/container_environment/CRYPTO_RANDOM` and set it as `OVERLEAF_SESSION_SECRET` before you start the new one. Keep it set: values that have not been used yet still depend on it.

A value that can no longer be opened has to be entered again. `/admin/ai` says so for provider and web search keys, and connectors ask for a new sign-in.
