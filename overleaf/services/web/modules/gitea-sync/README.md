# Gitea Sync Module (`gitea-sync`)

Connect an Overleaf project to a repository on a Gitea server. Disabled by
default.

The module uses the shared Git sync manager and account routes. API requests
use the guarded outbound client; Git remote configuration vets and pins the
server address for each remote operation.

## Setup

1. Set `GITEA_SYNC_ENABLED=true` in `variable.env`.
   `GITEA_TOKEN_ENCRYPTION_SECRET` is generated and persisted automatically
   when unset (`server-ce/init_scripts/100_generate_gitea_secret.sh`).
2. Each user enters their Gitea server address (https, optional subpath) and
   an access token with scopes `read:user`, `read:repository`,
   `write:repository` and `read:organization`.

Access is granted per user: the site flag must be on, and a site admin can turn
it off for one account (admin override `giteaSync`).

## Provider notes

- Token header: `Authorization: token <token>`. Git over HTTPS uses the
  username and the token as password.
- Every API call uses `<server>/api/v1`. The entered server address is the
  only base; `clone_url` and `html_url` in replies are never used.
- Changing the server address requires a new token.
- A conflict branch gets a pull request. Its address is built from the number in
  the reply. If it cannot be opened, the branch alone is enough to continue.
- A 401 response means reconnect; the stored token is not retried.
- Repository lists are capped at 50 per page. Search scans up to 10 pages at a time; the response includes `nextPage` and
  `scanTruncated` when more pages may remain.
- Owners and repository names are single path segments, validated before use.
