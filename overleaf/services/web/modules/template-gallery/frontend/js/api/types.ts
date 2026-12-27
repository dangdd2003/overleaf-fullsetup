import type {
  ProjectTemplate,
  PublishMode,
} from '../components/publish/publish-api'

export type SyncDetailStatus =
  | 'ok'
  | 'syncing'
  | 'queued'
  | 'failed'
  | 'removed'

export type SyncSourceStatus =
  | 'ok'
  | 'pending'
  | 'failed'
  | 'backoff'
  | 'unavailable'

export type SyncFilter = 'all' | SyncDetailStatus

// Derived on the server by CatalogueService.toSyncBlock. The same block is
// returned by the list, the item page and the refetch endpoints.
export type SyncSource = 'full' | 'git' | 'single-file' | 'none'

export interface SyncBlock {
  crawledAt: string | null
  hydratedAt: string | null
  detailStatus: SyncDetailStatus
  sourceStatus: SyncSourceStatus
  source: SyncSource
  acquisitionTier: number | null
  failures: number
  lastError: string | null
  nextAttemptAt: string | null
  removedAt: string | null
}

export interface ItemRow {
  id: string
  slug: string
  title: string
  upstreamUrl: string
  galleryUrl: string
  sync: SyncBlock
}

export interface ItemTag {
  name: string
  title: string
}

export interface ItemDetail {
  id: string
  slug: string
  title: string
  author: string | null
  tags: ItemTag[]
  upstreamUrl: string
  galleryUrl: string
  licenseLabel: string | null
  sync: SyncBlock
}

export interface ListItemsParams {
  q?: string
  sync?: SyncFilter
  page?: number
  pageSize?: number
}

export interface ListItemsResponse {
  items: ItemRow[]
  page: number
  pageSize: number
  total: number
  totalPages: number
}

export interface ItemDetailResponse {
  item: ItemDetail
}

// Hydrate (details) answers synchronously with the new sync block. On failure,
// reason says why; retryAt is when another sync attempt becomes eligible.
export interface DetailsRefetchResult {
  status: 'ok' | 'failed'
  reason?: string | null
  retryAt?: string | null
  sync: SyncBlock
}

// Source acquisition answers synchronously. 'backoff' means the item is
// waiting to retry, so nothing was fetched.
export interface SourceRefetchResult {
  status: 'ok' | 'failed' | 'backoff'
  reason?: string | null
  retryAt?: string | null
  sync: SyncBlock
}

export interface SyncSettings {
  autoSync: boolean
  refetchDays: number
}

export interface Credential {
  configured: boolean
  updatedAt: string | null
  invalid: boolean
}

export interface SyncOverview {
  autoSync: boolean
  refetchDays: number
  nextAutoRunAt: string | null
  listUpdatedAt: string | null
}

export interface StorageUsage {
  usedBytes: number
  files: number
  freeBytes: number | null
  totalBytes: number | null
}

export interface StatusFull {
  ready: boolean
  sync: SyncOverview
  storage: StorageUsage | null
}

export type SyncPhaseName = 'catalogue' | 'new' | 'rescan' | 'details' | 'tags'

export interface SyncPhase {
  name: SyncPhaseName
  state: 'pending' | 'running' | 'done' | 'failed' | 'skipped'
  done: number
  failed: number
  total: number | null
  error: string | null
  lastError: string | null
}

export interface SyncRun {
  id: string
  state: 'running' | 'done' | 'cancelled' | 'failed'
  trigger: 'manual' | 'auto'
  rescan: boolean
  stopping: boolean
  waitingUntil: string | null
  waitReason: 'throttled' | 'unavailable' | null
  waitError: string | null
  error: string | null
  startedAt: string | null
  finishedAt: string | null
  phases: SyncPhase[]
}

export interface StatusSummary {
  counts: {
    total: number
    synced: number
    syncing: number
    queued: number
    failed: number
    removed: number
  }
  run: SyncRun | null
}

// Templates published on this instance. `uploaded`: a ZIP its owner has not
// submitted yet.
export type SubmissionState =
  | 'uploaded'
  | 'pending'
  | 'published'
  | 'rejected'
  | 'unpublished'
export type SubmissionFilter =
  | 'review'
  | 'published'
  | 'rejected'
  | 'unpublished'
  | 'all'

export interface SubmissionContent {
  version: number
  title: string
  author: string
  description: string
  license: string
  category: string
}

// Where a template comes from. `project` is null for an upload, and once the
// project is deleted.
export interface TemplateSource {
  source: 'project' | 'upload'
  project: { id: string; name: string } | null
  // Size of an uploaded template
  size: number | null
  deletable: boolean
}

export interface SubmissionRow extends SubmissionContent, TemplateSource {
  id: string
  token: string
  state: SubmissionState
  href: string
  projectId: string | null
  approvable: boolean
  owner: { id: string | null; email: string | null; name: string }
  draft: (SubmissionContent & { submittedAt: string }) | null
  review: { state: string; reason: string; at: string } | null
  submittedAt: string | null
  updatedAt: string | null
  opens: number
}

export interface ListSubmissionsResponse {
  items: SubmissionRow[]
  total: number
  page: number
  totalPages: number
  filter: SubmissionFilter
  counts: { review: number; published: number }
  // Only when the list is of one owner
  storage?: TemplateStorage
}

export interface TemplateStorage {
  usedBytes: number
  limitBytes: number | null // null without a limit
}

// The user's own templates (template management page)
export interface OwnTemplate extends ProjectTemplate, TemplateSource {
  id: string
  updatedAt: string | null
}

export interface OwnTemplatesResponse {
  mode: PublishMode
  templates: OwnTemplate[]
  storage: TemplateStorage
  userName: string
}

export interface PublishSettings {
  allowUserSubmissions: boolean
}
