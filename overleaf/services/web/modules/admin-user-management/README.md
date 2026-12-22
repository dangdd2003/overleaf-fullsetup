# Admin User Management Module (`admin-user-management`)

Adds a site-admin workspace for user accounts at `/admin/users`. It is disabled by default.

## What admins can do

- Search and inspect active or deleted users by name, email, or ID.
- Create accounts in bulk, as site admins or SSO-only accounts, optionally emailing a 7-day activation link; edit profile and email details; change site-admin status; and generate password-reset links.
- Filter the list by status (active, suspended, never logged in, inactive for a year, deleted), login method and role, with counts; sort by last login or last activity; show 10 to 200 users a page.
- Disable and re-enable accounts (one or in bulk): disabling uses core's suspension, closes the user's open editors and unlinks Google Drive.
- Set a password directly (site password rules and the HaveIBeenPwned check; signs out all sessions and expires reset tokens), or email an activation link (7 days) or a password reset link (1 hour). For pending local accounts, admins can copy a valid, unused link explicitly issued for admin activation. The audit log records access without the URL. Older unmarked links and password resets are not retrievable; send a new activation email instead.
- Override features per user: collaborator limit, compile timeout, track changes, history, symbol palette, Git bridge, Google Drive, GitHub Sync, document conversion, bulk project import, the Python runner (with its code completion, linting and formatting), each References feature and AI. Integration, document conversion, bulk import, Python runner and References switches only show when the feature is enabled site-wide. Switching GitHub Sync does not change the linked account. Overrides live in one `featuresOverrides` entry (note `admin-panel`) and outlast feature refreshes.
- Integrations tab: Git access tokens and linked accounts; unlink Google Drive.
- Name and admin role are locked when an SSO login keeps them up to date. Admins cannot disable, change the features of, or give away the projects of their own account.
- Overview tab (`/admin/users/overview`, next to the User administration tab): user counts by status.
- Projects tab: search owned projects by name or exact ID, with counts for active, archived, trashed and deleted projects. Change a project's TeX Live version from its actions menu (logged as `admin-change-tex-live`; shown only when TeX Live images are configured). When gallery administration is available, browse the user’s template submissions, preview the current draft and open the review queue filtered by owner.
- Search and page through account audit logs (filterable by action; with `OPEN_IN_APP_API_ENABLED=true`, projects a user imported from another website through `/docs` show as `open-in-overleaf-import`) and view (IP address and start time) or revoke sessions individually or in batches.
- Soft-delete (optionally emailing the user and transferring the projects first), restore (with the projects deleted alongside; refused while another account uses one of its emails), or permanently purge accounts, one by one or in bulk. Transfer one user's projects or all of them to another owner; the new owner finds them under a `transferred-from-<email>` tag.

The module also provides signed-in users with secondary-email add, verification, resend, and removal actions where those routes are not supplied by another feature.

## Activation

Enable site-admin privileges and the module in `variable.env`:

```env
ADMIN_PRIVILEGE_AVAILABLE=true
ADMIN_USER_MANAGEMENT_ENABLED=true
```

Only users with site-admin privileges can open the admin pages or call the admin APIs. User mutations are rate-limited. The module prevents an admin from deleting themself or removing the final active site admin.

## Developer design

- **App flow:** A feature-gated router exposes server-rendered admin pages and JSON APIs. The admin UI calls those APIs; controllers delegate account, project-transfer, audit, email, and session work to existing Overleaf services. Signed-in users' secondary-email routes use a separate login guard.
- **MongoDB:** The module reads and updates `users` (account details, email addresses, `isAdmin`, `suspended` and the `admin-panel` entry of `featuresOverrides`), `projects` (project ownership), `deletedUsers` and `deletedProjects` (recoverable deletion archives), `userAuditLogEntries` (account audit history), and `tokens` (core one-time password-reset tokens).
- **Concurrent changes:** Role, suspension and deletion operations reserve the target account in `adminUserManagementLocks`. The last-admin check excludes reserved accounts. Reservations are released when operations finish and do not expire during long transfers. After a crash, verify the operation has stopped and check the account state before clearing only its stale reservation.
- **Session and recovery data:** Session revocation uses the existing session store through `UserSessionsManager`; it does not add a sessions collection. Deleted accounts remain archived until restored or purged.
- **Roles and guards:** Uses the existing site-admin flag; it adds no role. Admin pages and APIs require `ADMIN_PRIVILEGE_AVAILABLE=true`, `isAdmin: true`, and the module flag. Secondary-email self-service requires login and acts on the signed-in user's own account. Guards prevent self-deletion and removal of the final active site admin.

## Upstream CE comparison

Upstream Overleaf CE has limited user administration. This module adds the searchable directory, account governance, bulk actions, audit views, and project transfers described above. Overleaf's [Server Pro vs. Community Edition comparison](https://docs.overleaf.com/on-premises/welcome/server-pro-vs.-community-edition) describes the distinction between CE and the expanded Server Pro admin panel. This module is a CE extension and does not require Server Pro.
