import type { TFunction } from 'i18next'
import { deleteJSON, getJSON, postJSON } from '@/infrastructure/fetch-json'
import type { SubmissionState } from '../../api/types'

export const TEMPLATE_MANAGEMENT_PATH = '/user/templates'

export type TemplateState = SubmissionState
export type PublishMode = 'direct' | 'review' | null
export type License = 'cc_by_4.0' | 'lppl_1.3c' | 'other'

export type TemplateContent = {
  version: number
  title: string
  author: string
  description: string
  license: License
  category: string
}

export type ProjectTemplate = TemplateContent & {
  token: string
  state: TemplateState
  href: string
  draft: (TemplateContent & { submittedAt: string }) | null
  review: { state: string; reason: string; at: string } | null
}

export type ProjectTemplateResponse = {
  mode: PublishMode
  template: ProjectTemplate | null
}

export type PublishFields = {
  title: string
  author: string
  description: string
  license: License
  category: string
}

// The gallery's categories (tag names), as on the gallery home page, and reports
export const CATEGORIES: ReadonlyArray<{ slug: string; titleKey: string }> = [
  { slug: 'academic-journal', titleKey: 'journal_articles' },
  { slug: 'bibliography', titleKey: 'bibliographies' },
  { slug: 'book', titleKey: 'books' },
  { slug: 'calendar', titleKey: 'calendars' },
  { slug: 'cv', titleKey: 'cvs_and_resumes' },
  { slug: 'formal-letter', titleKey: 'formal_letters' },
  { slug: 'homework', titleKey: 'assignments' },
  { slug: 'newsletter', titleKey: 'newsletters' },
  { slug: 'poster', titleKey: 'posters' },
  { slug: 'presentation', titleKey: 'presentations' },
  { slug: 'report', titleKey: 'reports' },
  { slug: 'thesis', titleKey: 'theses' },
]

// License names are proper names; only "Other" is translated
export const LICENSES: ReadonlyArray<{ value: License; label: string | null }> =
  [
    { value: 'cc_by_4.0', label: 'Creative Commons CC BY 4.0' },
    { value: 'lppl_1.3c', label: 'LaTeX Project Public License 1.3c' },
    { value: 'other', label: null },
  ]

export const LIMITS = { title: 150, author: 150, description: 5000 }

function templatePath(projectId: string) {
  return `/gallery/api/projects/${projectId}/template`
}

export function getProjectTemplate(projectId: string) {
  return getJSON<ProjectTemplateResponse>(templatePath(projectId))
}

export function publishProjectTemplate(
  projectId: string,
  body: PublishFields & { expectedVersion: number }
) {
  return postJSON<ProjectTemplateResponse>(templatePath(projectId), { body })
}

export function publishUploadedTemplate(
  token: string,
  body: PublishFields & { expectedVersion: number }
) {
  return postJSON<ProjectTemplateResponse>(
    `/user/templates/api/templates/${token}/publication`,
    { body }
  )
}

export function withdrawProjectTemplate(projectId: string, expectedVersion: number) {
  return deleteJSON<{ template: ProjectTemplate | null }>(
    templatePath(projectId), { body: { expectedVersion } }
  )
}

// Translated text for a failed request; the server only sends a code
export function publishErrorMessage(t: TFunction, err: unknown): string {
  const generic = t('generic_something_went_wrong')
  const code = (err as { data?: { error?: unknown } })?.data?.error
  if (typeof code !== 'string') return generic
  if (code === 'submission_changed') return t('template_gallery_submission_changed')
  if (code === 'gallery_unavailable') return t('template_gallery_unavailable_message')
  return t(`template_gallery_publish_error_${code}`, { defaultValue: generic })
}
