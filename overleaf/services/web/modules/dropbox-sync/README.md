# Dropbox sync

Links a user's Dropbox account and keeps projects in folders of the Dropbox app
folder in sync. Off unless `DROPBOX_ENABLED=true`. The root README has the
variable table and the user-facing behaviour.

## Configuration

| Variable | Default | Where read | Purpose |
| --- | --- | --- | --- |
| `DROPBOX_ENABLED` | `false` | `app/src/ModuleSettings.mjs:4` | Turns the module on. |
| `DROPBOX_CLIENT_ID` | empty | `ModuleSettings.mjs:11` | App key from the Dropbox App Console. |
| `DROPBOX_CLIENT_SECRET` | empty | `ModuleSettings.mjs:12` | App secret. Also the HMAC key for webhook signatures (`DropboxWebhookController.mjs:41`). |
| `DROPBOX_APP_NAME` | empty | `ModuleSettings.mjs:15` | Name of the Dropbox app, which is also its folder in `Apps/`. Dropbox does not tell the app its name; without it the project window has no link to the folder. |
| `DROPBOX_TOKEN_ENCRYPTION_SECRET` | generated | `ModuleSettings.mjs:17` | Encrypts stored tokens. Generated on first start by `server-ce/init_scripts/100_generate_dropbox_secret.sh`. |

Redirect URI: `<OVERLEAF_SITE_URL>/oauth/dropbox/callback` (`ModuleSettings.mjs:18`).
Webhook URL: `<OVERLEAF_SITE_URL>/dropbox/webhook`.

In the App Console: create an app with App folder access. Enable the scopes
`files.content.read`, `files.content.write`, `files.metadata.read` and
`account_info.read` (`ModuleSettings.mjs:22-27`). Add the redirect URI and the
webhook URL above.

## Access

`DropboxCredentialsManager.mjs`: the site flag, then the admin override
`dropboxSync` (true grants, false denies). Only the project owner can link or
sync a project.

## Behaviour

- A newly linked account syncs nothing until the user confirms it in Account
  settings. Then every project the user owns is synced, except projects that
  were unlinked, and a project created later gets its folder link at creation.
  Without the confirmation, the owner can still start the sync of one project
  from its sync window. Reconnecting the same account does not ask again.
- Each project syncs with `Apps/<Dropbox app name>/<project name>/`. Renaming
  the project renames the folder.
- A folder renamed in Dropbox is followed: the project keeps syncing with the
  folder under its new name, recognised by the Dropbox folder id, and its files
  are not downloaded again. A folder that the user deletes or moves out stops
  the sync with `folder_missing`; "Create folder again" in the sync window creates it.
- New top-level folders in the app folder become projects after the account's
  next check. The first check after linking only stores a cursor
  (`DropboxAccount.mjs:44`), so folders that existed before linking are added
  only through the import panel.
- An unlinked project keeps its link record (its folder and folder id), so a
  new project is not created for the same folder. The import panel lists that
  folder as not linked, and importing it links the same project again
  (`CloudFolders.mjs:99-103`, then `CloudProjects.mjs:162` syncs it as a manual run, which links it again).

## Timing

- Account check every 5 minutes (`CloudAccounts.mjs:9`). After a webhook
  arrived within the last 24 hours, the check runs every 30 minutes
  (`DropboxAccount.mjs:5-6,20`), and each webhook starts a check.
- A webhook starts the check after a 2-second debounce (`DropboxPollScheduler.mjs:6`).
- The account is read with one recursive cursor over the app folder. An idle
  check costs one `list_folder/continue` request.

## Limits

- Files over 50 MB are skipped. Single upload up to 150 MiB; larger files use upload sessions in 8 MiB chunks,
  with up to 3 resumes (`DropboxClient.mjs:14-16`).
- Up to 4 uploads per project at a time (`DropboxAdapter.mjs:154`).
- A 429 is retried up to 4 times, waiting at most 60 s (`DropboxClient.mjs:18-19`).
  Other server errors are retried twice (`:21`).
- Request timeout 30 s; content transfers 10 min (`:22-23`).
- OAuth state expires after 15 minutes (`DropboxController.mjs:11`).
- An access token is refreshed 5 minutes before it expires (`DropboxCredentialsManager.mjs:11`).

## Reconnect

`reconnectRequired` is set only on `invalid_grant` (`DropboxCredentialsManager.mjs:179-183`).
Rate limits and outages do not ask the user to reconnect.

## Routes

- `GET /auth/dropbox/status` returns `linked`, `username`, `linkedAt`, `turnedOff`, `reconnectRequired`.
- `GET /auth/dropbox/oauth` starts the code flow with PKCE (S256) and `token_access_type=offline`.
- `GET /oauth/dropbox/callback` finishes the flow, starts the first account check, and redirects to `/user/settings?dropbox=<result>` (`DropboxController.mjs:29,126`).
- `POST /auth/dropbox/start-sync` starts the sync of the owned projects after the user confirmed it (`modules/file-sync/app/src/CloudProjects.mjs`).
- `POST /auth/dropbox/unlink` revokes the grant, stops the account's jobs and deletes stored tokens (`DropboxCredentialsManager.mjs:266-272`).
- `GET /dropbox/webhook` echoes the challenge as `text/plain` with `nosniff` (`DropboxRouter.mjs:10`).
- `POST /dropbox/webhook` checks `X-Dropbox-Signature` over the raw body, answers 200, then schedules a debounced check per account. The check records the time of the webhook on the credentials and checks every linked user of the account (`DropboxRouter.mjs:11`, `DropboxWebhookController.mjs`).

## Code layout

- `app/src/DropboxClient.mjs`: API client. List folder with cursors, download and upload with content-hash checks, upload sessions above 150 MiB in 8 MiB chunks, delete, move and create folder. Retries 429 with `Retry-After` and refreshes once on an expired token.
- `app/src/DropboxContentHash.mjs`: streaming Dropbox content hash.
- `app/src/DropboxCredentialsManager.mjs`: token storage encrypted with `@overleaf/access-token-encryptor`, early refresh with one refresh per user at a time, and the access gate.
- `app/src/DropboxOAuthManager.mjs`, `app/src/DropboxPkce.mjs`: OAuth code exchange, refresh, revoke.
- `app/src/DropboxAccount.mjs`: account check. One recursive cursor covers the whole app folder.
- `app/src/DropboxAdapter.mjs`: project adapter for one project folder, with a listing kept in the checkpoint and folder moves recognised by id.
- `app/src/DropboxProjects.mjs`: the provider's settings for the shared sync core in `modules/file-sync`.
- `app/src/DropboxPollScheduler.mjs`: debounced per-account checks. The handler is set in `index.mjs`.
- `frontend/js/features/dropbox-sync/components/`: settings widget and project panel.

## Provider notes

- Dropbox does not accept a client-supplied hash on upload. The client checks
  the `content_hash` Dropbox returns against the local bytes.
- Path keys use `path_lower`. Names differing only in case are flagged with a
  per-file warning (`findCaseCollisions`).
- Dropbox never removes a folder in the cloud. An emptied folder stays there
  (`keepsRemoteFolders`, `DropboxAdapter.mjs:148`).
