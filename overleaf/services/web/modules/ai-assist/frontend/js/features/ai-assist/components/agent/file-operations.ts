import type { TranslateFn } from './pdf-tool-shared'

/** The tools that rename, move or delete, and the status each ends with. */
export const FILE_OPERATION_TOOLS = new Map([
  ['rename_symbol', 'renamed'],
  ['move_file', 'moved'],
  ['delete_file', 'deleted'],
])

/** Stored move and delete failures carry the model's message, not a code. */
export function filePathError(error: string, t: TranslateFn) {
  switch (error) {
    case 'A file with that name already exists there.':
      return t('file_already_exists')
    case 'That is not a valid name for a file or folder.':
      return t('ai_assist_file_invalid_name')
    case "Parameter 'newPath' must be the whole new path, with the file name.":
      return t('ai_assist_file_path_required')
    case 'newPath has invisible characters. Type the name again without them.':
      return t('ai_assist_file_path_invisible')
  }

  const missing = /^File not found: (.+)\. Use the path as list_files gives it\.$/.exec(error)
  if (missing) return t('ai_assist_file_missing', { path: missing[1] })
  const atDestination = /^The file is already at (.+)\.$/.exec(error)
  if (atDestination) {
    return t('ai_assist_file_at_destination', { path: atDestination[1] })
  }
  const similar = /^(.+) exists and differs from (.+) only in its spelling\. Choose another path\.$/.exec(error)
  if (similar) {
    return t('ai_assist_file_similar_path', {
      existing: similar[1],
      path: similar[2],
    })
  }

  const mainDelete = /^(.+) is the main document of the project, which cannot be deleted\.$/.exec(error)
  if (mainDelete) return t('ai_assist_file_main_delete', { path: mainDelete[1] })
  const mainExtension = /^(.+) is the main document of the project, so it must keep its extension\.$/.exec(error)
  if (mainExtension) {
    return t('ai_assist_file_main_extension', { path: mainExtension[1] })
  }
  const unrestorable = /^(.+) could not be brought back, so it was not deleted\.$/.exec(error)
  if (unrestorable) {
    return t('ai_assist_file_not_recoverable', { path: unrestorable[1] })
  }
  const partial = /^(.+) was only moved in part\. Look up where it is with list_files and tell the user\.$/.exec(error)
  if (partial) return t('ai_assist_file_partial_move', { path: partial[1] })
  const folder = /^(.+) is a folder\. Only single files can be changed\.$/.exec(error)
  if (folder) return t('ai_assist_file_is_folder', { path: folder[1] })
  const notFolder = /^(.+) is a file, not a folder\.$/.exec(error)
  if (notFolder) return t('ai_assist_file_not_folder', { path: notFolder[1] })
  const destination = /^(.+) is a folder\. Give the whole new path, with the file name\.$/.exec(error)
  if (destination) return t('ai_assist_file_path_folder', { path: destination[1] })
  const exists = /^(.+) already exists, and nothing is overwritten\. Choose another path\.$/.exec(error)
  if (exists) return t('ai_assist_file_path_exists', { path: exists[1] })
  return error
}

/** "old → new" for a rename, once both names are known. */
export function renameTarget(args: { from?: unknown; to?: unknown }) {
  return typeof args.from === 'string' && typeof args.to === 'string'
    ? `${args.from} → ${args.to}`
    : undefined
}

/** The records of a list that may be missing or malformed. */
export function recordsOf<T>(value: unknown): Partial<T>[] {
  return Array.isArray(value)
    ? value.filter(item => item && typeof item === 'object')
    : []
}

export function textOf(value: unknown): string {
  return typeof value === 'string' || typeof value === 'number'
    ? String(value)
    : ''
}
