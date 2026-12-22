# GitLab Sync Module (`gitlab-sync`)

Connect an Overleaf project to a gitlab.com project. Disabled by default.

The module uses the shared Git sync manager and account routes. OAuth uses a
session-bound, single-use state and PKCE verifier. The gitlab.com callback is
`/auth/gitlab/callback`.

## Setup

1. Create a gitlab.com OAuth application (Confidential, scope `api`) with the
   redirect URI `<OVERLEAF_SITE_URL>/auth/gitlab/callback`.
2. Set in `variable.env`:
   - `GITLAB_SYNC_ENABLED=true`
   - `GITLAB_CLIENT_ID`, `GITLAB_CLIENT_SECRET`
   - `GITLAB_TOKEN_ENCRYPTION_SECRET` is generated and persisted automatically
     when unset (`server-ce/init_scripts/100_generate_gitlab_secret.sh`).

Access is granted per user: the site flag must be on, and a site admin can turn
it off for one account (admin override `gitlabSync`).

## Provider notes

- OAuth: authorization code with PKCE S256 and `state`. Scope `api`, because
  project creation needs it; `read_api` is read-only and `write_repository` applies to Git over HTTP, not API writes. Access tokens last 2 hours; refresh tokens rotate and are single
  use, so the new pair is saved before the new access token is used.
- Git over HTTPS: username `oauth2`, password is the access token.
- Projects are addressed by URL-encoded full path. Owners may be nested
  namespaces (`group/subgroup`); each segment is validated, and `.`, `..` and
  `.git` suffixes are refused.
- Commit email comes from `/user` (`commit_email`, then `public_email`).
- 429 responses become `rate_limited` with `retryAt` from `Retry-After` or
  `RateLimit-Reset`.
