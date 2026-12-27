# Google Drive sync

Google Drive is a provider of `modules/file-sync`. This module keeps only what
is specific to Drive. Off unless `GOOGLE_DRIVE_ENABLED=true`. The root README
has the variable table and the user-facing behaviour.

## Configuration

| Variable | Default | Where read | Purpose |
| --- | --- | --- | --- |
| `GOOGLE_DRIVE_ENABLED` | `false` | `app/src/ModuleSettings.mjs:4` | Turns the module on. |
| `GOOGLE_DRIVE_CLIENT_ID` | empty | `ModuleSettings.mjs:17` | OAuth client ID. Empty: linking returns `not_configured`. |
| `GOOGLE_DRIVE_CLIENT_SECRET` | empty | `ModuleSettings.mjs:18` | OAuth client secret. |
| `GOOGLE_DRIVE_TOKEN_ENCRYPTION_SECRET` | generated | `ModuleSettings.mjs:20` | Encrypts stored tokens. Generated on first start by `server-ce/init_scripts/100_generate_google_drive_secret.sh`. |
| `GOOGLE_DRIVE_MAX_RPS` | `8` | `ModuleSettings.mjs:27` | Drive API requests per second, shared by all workers of one process. |

Redirect URI: `<OVERLEAF_SITE_URL>/oauth/google-drive/callback`
(`ModuleSettings.mjs:21`). Webhook: `<OVERLEAF_SITE_URL>/google-drive/webhook`,
set only when the site URL starts with `https://` (`ModuleSettings.mjs:23-25`).

In Google Cloud: enable the Drive API, set the OAuth consent screen with the
scopes `https://www.googleapis.com/auth/drive` and
`https://www.googleapis.com/auth/userinfo.email` (`GoogleDriveOAuthManager.mjs:17-18,170`),
and create a Web OAuth client with the redirect URI above. The Drive scope is
restricted, so a public app needs Google's verification. The authorization
request uses `access_type=offline` and `prompt=consent` (`:171-172`).

## Access

`GoogleDriveAccess.mjs`: the site flag, then the admin override `googleDrive`
(true grants, false denies). Every user may link unless an administrator turns
it off. Only the project owner can link or sync a project.

## Behaviour specific to Drive

- Each project is the folder `Overleaf/<project>` in the user's Drive.
- A check reads the `changes.list` feed. A feed longer than 3 pages makes the
  adapter do a full listing (`GoogleDriveAdapter.mjs:15,242`). A page token that
  Google no longer accepts marks every project as changed (`GoogleDriveAccount.mjs:40-60`).
- Checks run every 5 minutes (`CloudAccounts.mjs:9`). While the push channel
  works, they run every 30 minutes (`GoogleDriveAccount.mjs:7,13`).
- A push channel is kept per user while the site is https. It lasts 7 days and
  is renewed when less than 1 day is left (`GoogleDriveWatchManager.mjs:8-9,41`).
- A push starts the account check 20 ms later (`GoogleDriveWebhookController.mjs:6`).
  The channel token is an HMAC of the user ID (`GoogleDriveWatchManager.mjs`).
- Files over 50 MiB are skipped on download (`GoogleDriveAdapter.mjs:19,510`).
  Native Google files (Docs, Sheets, Slides) are not synced
  (`GoogleDriveAdapter.mjs:131,359`).
- Two Drive files with the same name in one folder: the one already synced (or
  else the oldest) is used, and the others are reported as `name_collision`
  (`GoogleDriveAdapter.mjs:359-375`).
- A folder removed in Overleaf is removed in Drive only when it is empty on both
  sides (`modules/file-sync/app/src/FileSyncCore.mjs`, `reconcileFolders`).
- Retries: 5 attempts, back-off up to 32 s, `Retry-After` honoured up to 5 min
  (`GoogleDriveClient.mjs:23-25`). Requests time out after 60 s, downloads after 10 min (`:21-22`).

## Routes

- `GET /auth/google-drive/status`: `linked`, `username`, `linkedAt`, `turnedOff`, `reconnectRequired`.
- `GET /auth/google-drive/oauth`: starts the flow (`GoogleDriveRouter.mjs:22`).
- `GET /oauth/google-drive/callback`: finishes the flow, starts the first account check, and redirects to `/user/settings?google-drive=<result>` (`GoogleDriveController.mjs:20,83`). Results: `connected`, `denied`, `invalid_state`, `not_configured`, `error`.
- `POST /auth/google-drive/start-sync`: starts the sync of the owned projects. A newly linked account syncs nothing until the user confirms it in Account settings (`modules/file-sync/app/src/CloudProjects.mjs`).
- `POST /auth/google-drive/unlink`: revokes the grant, stops the channel and deletes the stored credentials (`GoogleDriveOAuthManager.mjs:318-332`).
- `POST /google-drive/webhook`: push endpoint on the public router (`GoogleDriveRouter.mjs:14-16`).

## Code layout

- `app/src/GoogleDriveOAuthManager.mjs`: linking, token refresh (one refresh at
  a time), revocation. Tokens are encrypted with `@overleaf/access-token-encryptor`.
  A token that Google rejects or that cannot be decrypted sets
  `reconnectRequired` on the credentials.
- `app/src/GoogleDriveClient.mjs`: the Drive API calls used by the module,
  with retries and rate limiting (`GOOGLE_DRIVE_MAX_RPS`).
- `app/src/GoogleDriveRateLimiter.mjs`: the per-process token bucket.
- `app/src/GoogleDriveAdapter.mjs`: the remote half of a project.
- `app/src/GoogleDriveAccount.mjs`: the account check, mapped to projects.
- `app/src/GoogleDriveWatchManager.mjs`: push channel creation, renewal and stop.
- `app/src/GoogleDriveWebhookController.mjs`: verifies the channel token and
  schedules a check of the account.
- `app/src/GoogleDriveProjects.mjs`: wiring into the file-sync core
  (`createCloudProjects`), and the user-deletion hooks.
- `app/src/GoogleDriveController.mjs`, `app/src/GoogleDriveRouter.mjs`: HTTP routes.
- `frontend/js/features/google-drive-sync/components/`: settings widget and project panel.

Polling and flush intervals belong to the file-sync core
(`modules/file-sync/app/src/CloudProjects.mjs`, `CloudRun.mjs`).

## Tests

`test/unit/src`. The adapter and account tests run against an in-memory fake of
the client (`FakeDrive.mjs`), which counts requests.
