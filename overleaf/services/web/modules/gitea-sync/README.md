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
2. Each user enters their server address and an access token with scopes
   `write:user`, `write:organization` and `write:repository` (write includes
   read). Gitea needs `write:user` to create a personal repository and
   `write:organization` to create one in an organisation.

gitea.com and self-managed servers both work. The address must be public https
on port 443 with a trusted certificate; a subpath is allowed.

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
- Lists are read up to 50 per page, fewer if the server caps pages. The `Link`
  or `X-Total-Count` header says whether more follow. Search and the
  organisation list scan up to 10 pages; a search response includes `nextPage`
  and `scanTruncated` when more pages may remain.
- Owners and repository names are single path segments, validated before use.
