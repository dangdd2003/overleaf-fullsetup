# Dropbox sync

Links a user's Dropbox account and keeps projects in a folder of the Dropbox
app folder in sync. Off unless `DROPBOX_ENABLED=true`.

## Configuration

| Variable | Purpose |
| --- | --- |
| `DROPBOX_ENABLED` | `true` turns the module on. Default off. |
| `DROPBOX_CLIENT_ID` | App key from the Dropbox App Console. |
| `DROPBOX_CLIENT_SECRET` | App secret. Also the HMAC key for webhook signatures. |
| `DROPBOX_TOKEN_ENCRYPTION_SECRET` | Encrypts stored tokens. Generated and persisted by `server-ce/init_scripts/100_generate_dropbox_secret.sh` when unset. |

In the App Console: use an App folder app, add the redirect URI
`<site>/oauth/dropbox/callback`, and set the webhook URL to `<site>/dropbox/webhook`.
Scopes: `files.content.read`, `files.content.write`, `files.metadata.read`, `account_info.read`.

## Access

The site flag must be on, and a site admin can turn Dropbox off for one account
(admin override `dropboxSync`). The linked user and the project owner must both
have access.

## Routes

- `GET /auth/dropbox/status` returns `linked`, `username`, `turnedOff`, `reconnectRequired`.
- `GET /auth/dropbox/oauth` starts the code flow with PKCE (S256) and `token_access_type=offline`.
- `GET /oauth/dropbox/callback` finishes the flow and redirects to `/user/settings?dropbox=<result>`.
- `POST /auth/dropbox/unlink` revokes the grant and deletes stored tokens.
- `GET /dropbox/webhook` echoes the challenge as `text/plain` with `nosniff`.
- `POST /dropbox/webhook` checks `X-Dropbox-Signature` over the raw body, answers 200, then schedules a debounced poll per account.

## Code layout

- `app/src/DropboxClient.mjs`: API client. List folder with cursors, download and upload with content-hash checks, upload sessions above 150 MiB in 8 MiB chunks, delete, move and create folder. Retries 429 with `Retry-After` and refreshes once on an expired token.
- `app/src/DropboxContentHash.mjs`: streaming Dropbox content hash.
- `app/src/DropboxCredentialsManager.mjs`: token storage encrypted with `@overleaf/access-token-encryptor`, early refresh with one refresh per user at a time, `reconnectRequired` only on `invalid_grant`.
- `app/src/DropboxOAuthManager.mjs`, `app/src/DropboxPkce.mjs`: OAuth code exchange, refresh, revoke.
- `app/src/DropboxPollScheduler.mjs`: debounced per-account polls. The poll handler is set by the sync worker.
- `frontend/js/features/dropbox-sync/components/`: settings widget and project panel.

## Not done yet

The project-level routes (`/project/:id/dropbox/status`, `/sync`), the sync
engine, workers and the shared file-sync core are not wired. The panel expects
those routes.

## Provider notes

- Dropbox does not accept a client-supplied hash on upload. The client checks
  the `content_hash` Dropbox returns against the local bytes.
- Path keys use `path_lower`. Names differing only in case are flagged with a
  per-file warning (`findCaseCollisions`).
