# Contact Page Module (`contact`)

Adds a public contact form at `/contact`, a "Contact us" entry in the Help menus, and the same form as a dialog in the editor and on the project list. Messages are emailed to the instance administrator, and a reply goes straight to the sender.

## Upstream CE comparison

Standard Overleaf CE includes links to `/contact` but does not serve that page. This module provides it.

## Activation

Always on; there is nothing to enable.

Sending needs outbound email (SMTP) and an address that receives the messages: `OVERLEAF_ADMIN_EMAIL`, or `OVERLEAF_SUPPORT_EMAIL` when that is not set. Without them, the sender sees an error and nothing is sent.

The page shows the site name and address, and, if set, the public contact address (`OVERLEAF_SUPPORT_EMAIL`), the status page (`OVERLEAF_STATUS_PAGE_URL`) and the login page's support title and text (`OVERLEAF_LOGIN_SUPPORT_TITLE`, `OVERLEAF_LOGIN_SUPPORT_TEXT`).

The **About developer** card on the page links to the developer of this project.

## Developer design

`ContactPageRouter` adds `GET /contact` and `POST /support` to the login allowlist, so people who cannot sign in can still write. Sending is limited to 5 messages per hour for each IP address, and a hidden field catches simple bots. The module also adds the Help menu entry. The `support` feature is always on, which shows "Contact us" in the editor.

Messages are not stored. There are no new MongoDB collections or roles. The topics are listed in both `ContactPageController.mjs` and `contact-us-modal.tsx`; keep them in sync.
