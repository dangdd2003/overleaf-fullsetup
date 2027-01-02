# Template Gallery Module (`template-gallery`)

The gallery combines a local mirror of overleaf.com with templates published
from projects on this server. The mirror keeps its files in a separate Docker
volume (`template-gallery`, mounted at `/var/lib/template-gallery`). Local
submissions use the main filestore and are never modified by mirror jobs.

## Upstream CE comparison

The upstream CE project/template flow does not include this local mirror of
the overleaf.com public gallery. This module adds the mirrored catalogue,
cached detail pages and files, and its own sync controls. The normal CE project
creation flow continues to work when the module is disabled.

## Activation

The feature gate is off by default.

```env
TEMPLATE_GALLERY_ENABLED=true
# Optional: requests a minute to overleaf.com per web process (1-120)
TEMPLATE_GALLERY_FETCH_RPM=30
```

`TEMPLATE_GALLERY_FETCH_RPM` is shared by all routes in one web process. The
sync leader uses at most three detail workers, independent of proxy count.
At the default 30 RPM, requests to www.overleaf.com are spaced two seconds
apart. A 403, 429, 503, browser verification challenge or `Retry-After` pauses
all Overleaf routes for at least five minutes or the longer specified delay.
This is not a cluster-wide limit. Algolia and S3 have separate handling.

The gallery needs a login, like the rest of the site. Set
`OVERLEAF_ALLOW_PUBLIC_ACCESS=true` to open it to everyone; that setting turns
off the login check for the whole site, not only for the gallery.

Everything else is fixed in `app/src/TemplateGalleryDefaults.mjs`. Admins set
the rest through the admin API under `/admin/templates/api`:

- **Sync settings** (`settings`): `autoSync` (off by default; when on, a sync
  runs every `refetchDays` days) and `refetchDays` (default 7, range 1-365).
  Manual mode serves public pages, previews and opens from local data only.
  Admins can start a run or explicitly refetch a single item. Switching back
  to manual stops automatic runs, not a manually requested run. When enabled,
  automatic sync waits the configured interval after a run finishes; public
  requests can also fill missing content on demand.
- **Egress proxies** (`egress`): optional HTTP, HTTPS, SOCKS5 or SOCKS5H proxies
  for requests to overleaf.com, Algolia and S3. With none configured, requests
  go direct. Only the gallery uses them; the rest of Overleaf is unaffected.
  Proxy logins are sealed with the session key and never returned.
- **Session cookie** (`credentials/session`): the overleaf.com session cookie,
  which lets "Open as template" fetch complete projects.

## Publishing templates

With the gallery enabled, admins can publish directly from **File → Manage
Template**. To allow project owners to submit for review, turn on submissions
in the gallery admin settings. The setting is off by default and other web
workers may cache it for 30 seconds. Enable `ENABLE_CONVERSIONS=true` for
PDF thumbnails and previews.

Submitting runs a fresh compile with the project's normal limits. The ZIP is
built from the documents and file hashes sent to that compile. A failed compile
or missing source file prevents publication. An update to a public template
stays in `draft` while the previous version remains visible. Review the PDF
and ZIP for the same revision before approving. Approving a draft of a hidden
template lists it again. Rejecting a draft keeps the previous version.

Editor and review writes send `expectedVersion` (the draft version if present,
otherwise the current version, or `0` for a new submission). A stale write
returns HTTP 409 `submission_changed`: refresh and review again. File versions
are reserved atomically and can have gaps after failed uploads. Local media
URLs include the version and clients must revalidate before reuse.

### Template management

Users manage their templates at `/user/templates` (**Account → Template
management**, shown while user submissions are on). Admins have the same list
as the **My templates** tab of `/admin/templates`, next to **Submissions**,
where they approve what users submit.

A template comes from one of two sources:

- **A project the user owns.** It has a "From project" badge. While the project
  exists, the template can be unpublished but not deleted, by its owner or by an
  admin. A project has at most one template.
- **An uploaded ZIP.** It is imported and compiled in a temporary project that
  is removed afterwards, so it never appears in the user's projects. It starts
  as `uploaded` ("Not submitted"), which only its owner sees, and can be
  published, unpublished and deleted. To change its files, upload a new ZIP.

An owner who unpublishes or withdraws keeps the template as `unpublished` with
`review.state: withdrawn`. An admin cannot list it again; publishing it again is
a new submission with a new file version, which an admin has to approve. An
admin's own templates are published directly.

Uploaded templates (ZIP and PDF) have no storage limit by default. An admin can
set a limit in MB for one user, or switch publishing off for them, on the
Features tab of user management. Templates from projects do not count. Deleting an account
removes its uploads that are not in the gallery.

## Typst templates

A project whose main file is `.typ` publishes and uploads like a LaTeX one.
The server keeps its Typst version with the template and adds the `Typst` tag,
so visitors find these templates by search and at `/gallery/tagged/typst`.
Templates published before this get the tag when they are published again.

"Open as template" makes a Typst project on that version, or on the newest one
if the server no longer has it. A user without Typst gets an error instead of a
project that LaTeX cannot compile.

`starter-templates/typst` has five templates of our own (article, report,
letter, CV, slides). They need Typst 0.11 or later and only the fonts that come
with Typst. To add them to the gallery, owned by an admin, run in the web
container, from `services/web`:

```bash
node modules/template-gallery/scripts/add-starter-templates.mjs --email=admin@example.com
```

It needs the gallery, Typst and a working compile. It never runs by itself, and
running it again skips the templates that are there, including ones an admin
unpublished. A deleted one is added again.

## What the mirror does

- **Sync runs:** started by an admin ("Sync now") or by auto sync. Only the
  leader process runs them. A run walks five phases in order:
  1. `catalogue`: template list from Algolia.
  2. `new`: featured blocks and the first 3 gallery recent pages.
  3. `rescan`: full gallery listing walk, only when asked for.
  4. `details`: detail pages and PDFs of missing or outdated templates, in
     parallel within the request budget above.
  5. `tags`: tag pages.

  The run and its phase are stored in Mongo, so a restart or a new leader
  resumes it. A stop request halts work at the next step. Per-host request
  pacing lives in `transport/RateGate.mjs`.

- **Open as template:** locally published projects use filestore. Mirrored
  templates use cached ZIPs or local synthesis from cached main source. Fetching
  the full source via the stored session requires auto sync or an explicit admin
  source refetch. If no local source exists, refetch it before opening.
- **Garbage collection and integrity:** unreferenced blobs are swept after a
  grace period. Corrupt blobs are dereferenced so they are fetched or acquired again.
- **Admin templates page:** sync status and settings, sync now or stop, refetch
  one item's details or source, running jobs, host limiter, egress proxies,
  storage and the session cookie.

### Detail refresh failures

Refresh classifies upstream browser verification, sign-in redirects and error
pages before parsing template details. Browser verification uses the existing
route backoff and tries another configured route when one is available.
The parser accepts template headings or page title metadata, validated official
template links or GET forms, and definition-list metadata as well as the original
gallery markup. It does not turn cached catalogue metadata into a successful
refresh when the upstream template cannot be parsed.

A failed parse keeps the last successful details and files, records the missing
required fields, and returns the next eligible retry time. Admin notices explain
the failure and whether cached details remain available. The retry time makes
the item eligible for a later sync; it does not start a sync on its own. Manual
refresh bypasses the item's retry delay, while outbound route limits still apply.

## Developer design

The web module registers the gallery and admin routes when enabled. Controllers
use catalogue services for user requests; the sync runner updates MongoDB
metadata and the content-addressed blob store. Only the cluster leader runs a
sync, while snapshots let an empty MongoDB restore the catalogue offline.

```mermaid
flowchart LR
  UI[Gallery and admin pages] --> Router[TemplateGalleryRouter]
  Router --> Controllers[Gallery / admin controllers]
  Controllers --> Catalog[Catalogue services]
  Catalog --> Mongo[(MongoDB catalogue)]
  Catalog --> Blobs[(Blob store)]
  Leader[Leader process] --> Sync[SyncRun / crawler]
  Sync --> Upstream[Overleaf.com, Algolia, S3]
  Sync --> Mongo
  Sync --> Blobs
  Admin[Existing site admin] --> AdminAPI[Admin routes]
  AdminAPI --> Controllers
```

The **Admin Templates** routes require the existing site-admin role. The
module adds no user or project role; regular users browse and open published
templates. Users manage only their own templates; site admins review all of them.

### MongoDB collections

| Collection                    | Purpose                                                                                                                                              |
| :---------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------- |
| `templateGalleryItems`        | Template metadata and mirror state, keyed by upstream template token. `published` means present in the mirror; `unpublished` means removed upstream. |
| `templateGalleryTags`         | Tag names and their mirrored template associations.                                                                                                  |
| `templateGalleryListings`     | Cached catalogue, featured, recent, and tag listing membership/order.                                                                                |
| `templateGalleryCrawlerState` | Crawl phase and resume cursors.                                                                                                                      |
| `templateGalleryJobs`         | Sync and per-item job status/results.                                                                                                                |
| `templateGalleryLocks`        | Cluster coordination and snapshot leases.                                                                                                            |
| `templateGalleryConfig`       | Sync settings, `publishSettings`, encrypted credentials, and usage counters.                                                                        |
| `templateGalleryUploads`      | One local template per project, its draft, moderation state, version counter and file metadata. |

Indexes are created at boot by `persistence/Indexes.mjs`; there are no
migrations. Metadata and job state live in MongoDB. Blobs and catalogue
snapshots live under `storageDir` in the `template-gallery` volume, as described
below.

## Storage, backup and restore

Back up MongoDB (including `templateGalleryUploads` and `templateGalleryConfig`)
**together with** the `template_files` store. This is `/var/lib/overleaf/data/template_files`
in the main Overleaf volume, or `OVERLEAF_FILESTORE_TEMPLATE_FILES_BUCKET_NAME`
for S3. The mirror snapshot cannot restore local submissions or their files.

The mirror keeps its files under `storageDir` (default
`/var/lib/template-gallery`). That path is its own Docker named volume,
`template-gallery`, not part of the main `/var/lib/overleaf` volume. It is the
backup unit for the mirror, so back it up separately from `/var/lib/overleaf`.

**Migrating from `/var/lib/overleaf/data/template-gallery`.** Earlier versions
stored the gallery inside the main Overleaf volume. The layout is unchanged.
Skip this if you never enabled `TEMPLATE_GALLERY_ENABLED`. Run these from the
compose directory, with the new image already pulled:

```bash
docker compose stop overleaf
docker compose run --rm --no-deps --entrypoint sh \
  -v ./data/overleaf/data/template-gallery:/from:ro \
  overleaf -c 'cp -a /from/. /var/lib/template-gallery/'
docker compose up -d overleaf
# after checking the Templates admin page shows storage healthy and items intact:
rm -rf ./data/overleaf/data/template-gallery
```

`cp -a` keeps file ownership and permissions. The old folder is only removed
after you have checked that the Templates admin page shows storage healthy and
the items intact.

### Files in S3

With `OVERLEAF_FILESTORE_PREFETCH_TEMPLATE_FILES_BUCKET_NAME` set (it needs
`OVERLEAF_FILESTORE_BACKEND=s3` and uses its account), the same layout is in that
bucket. `storageDir` is then a folder in the temporary directory that a restart
may lose, so no volume is needed and the bucket is the backup unit. Existing
files of a volume are not copied to the bucket.

### Layout

```
template-gallery/
  store.json                       store identity (uuid, created once)
  blobs/sha256/<2hex>/<64hex>      content-addressed blobs (media, source packages)
  catalog/current.json             pointer to the newest complete snapshot
  catalog/gen-<generation>/        manifest.json + one <collection>.jsonl.gz per collection
  tmp/ scratch/ quarantine/        working areas
```

### What is snapshotted

The rebuildable collections: `templateGalleryItems`, `templateGalleryTags`,
`templateGalleryListings`, `templateGalleryCrawlerState`. Each document is one
canonical EJSON line, gzipped.

Not snapshotted: jobs, locks, `templateGalleryUploads` and `templateGalleryConfig`. The config holds an
encrypted cookie bound to `SESSION_SECRET` and usage counters, so it is not portable.

### When exports happen

- 30 seconds after the last write to a snapshotted collection, at most 10 minutes after the first unsaved write.
- Every 6 hours while there are unsaved writes.
- Once at boot when Items exist but no snapshot does.
- On shutdown, bounded to 20 seconds.

An export writes a new generation, fsyncs it, then swaps `current.json`
atomically. Only one process per cluster exports at a time (Mongo lease `snapshot`).

### Boot restore

Local publishing initializes its own indexes before mirror recovery. If the
mirror cannot restore, mirror jobs stay paused, but owners can still submit
projects as long as the required upload indexes are available.

On boot, after storage is probed and before mirror indexes are ensured:

| Items in Mongo | Snapshot on volume | Action                                                  |
| -------------- | ------------------ | ------------------------------------------------------- |
| empty          | present            | restore from the snapshot, offline, no upstream traffic |
| present        | absent             | backfill: export right away                             |
| present        | present            | nothing                                                 |
| empty          | absent             | nothing (fresh install)                                 |

Restore verifies every file before inserting anything. A corrupt snapshot is
logged and ignored. A transient error keeps the module not ready
(`readinessState.error = 'snapshot_restore_failed'`) until the next restart.

### Command line

Run inside the web container from `services/web`:

```bash
node modules/template-gallery/scripts/snapshot.mjs status   # show the current snapshot (no database access)
node modules/template-gallery/scripts/snapshot.mjs export   # write a new generation now
node modules/template-gallery/scripts/snapshot.mjs import   # load the snapshot; refuses unless Items is empty
```

### Restoring after a database loss

1. Restore the `template-gallery` volume from backup (or keep it, if it survived).
2. Start Overleaf with the module enabled and an empty database.
3. Boot restores the catalogue from `catalog/current.json`. No overleaf.com traffic is needed.

### Duplicate templates and storage cleanup

The dedup collector (`app/src/storage/DedupCollector.mjs`, job kind `dedup`)
removes duplicate templates and the files only they used. It runs after every
sync run that finished, and at least once a day. Admins preview or clean from
the Monitor tab ("Duplicates and storage"). Nothing is migrated: every field it
adds is optional, and items without them behave as before.

**Detection.** Published, not removed items are grouped when they share:
(a) the same PDF (`media.pdfSha`); (b) the same PDF after volatile metadata is
removed (creation and modification dates, trailer `/ID`, XMP dates and document
ids), stored as `dedup.pdfNormSha`; or (c) the same preview and the same
normalized title. Links are joined transitively (union-find). The canonical item
of a group is the first of: featured or curated, has a source package, more tags,
more opens, the oldest, the lowest token. Normalization does not decode
compressed object streams, so a PDF whose metadata sits in one matches only on
exact bytes. A missed match is the safe side.

**What a run changes.** Each duplicate becomes a tombstone: `duplicateOf` and
`duplicateAt` are set, the document is kept (so the catalogue sync cannot bring
it back), and the blob references only it used are unset. The canonical gets
the duplicate tokens in `dedup.duplicates` and the tags it lacked. Tombstones
are excluded from the sync pool, the listings, search, counts and tag pages. A
tombstone's detail, media and open-as-template URLs serve the canonical item.
Regular GC sweeps the unset blobs after `blobGraceMs`. A purge deletes them at once,
after re-checking the items and the current snapshot right before each unlink.

**Volume.** Each run also removes stray files under `blobs/`, probe markers,
empty prefix directories and old scratch trees; re-hashes blobs in budgeted,
resumable slices (a mismatch is quarantined, as in the integrity job); and prunes
catalog generations beyond the current one and one previous, under the snapshot
lease. The hourly GC does the cheap part (strays, probes, empty directories).

**Fingerprints.** Cached on each item as `dedup.{pdfSha, pdfNormSha, status,
checkedAt}`, recomputed only when `media.pdfSha` changes. A PDF over 32 MB is
not fingerprinted.

**Dry run.** A preview changes no item and no file. It only caches
fingerprints. The report is stored in `configCol` under `_id: 'dedup'`.

**Admin API** (under `/admin/templates/api/storage/dedup`):
- `GET` the last report, live counts, storage areas and any running job.
- `POST runs` with `{ dryRun, purge }`. `dryRun` defaults to `true`; `purge` applies only to a clean run.
- `GET duplicates?limit=n` lists tombstones.
- `POST duplicates/:token/restore` clears the tombstone. The item is marked
  `dedup.keep` so the next run leaves it alone, and the sync refetches what it lost.

**Caveats.** The canonical's tags and featured slots are rewritten by the
next catalogue or featured scan, so merged tags can be overwritten. If a
canonical is later removed upstream, its duplicates stay hidden. A restore
brings a duplicate back with its files refetched.

