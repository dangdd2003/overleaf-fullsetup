import type { EntryFormValue } from '../shared/entry-form'

/** Only the fields the user changed are written, so remote edits survive. */
export function changedValue(
  draft: EntryFormValue,
  base: EntryFormValue,
  current: EntryFormValue
): EntryFormValue {
  const next: EntryFormValue = {
    type: draft.type !== base.type ? draft.type : current.type,
    key: draft.key !== base.key ? draft.key : current.key,
    fields: { ...current.fields },
  }
  const names = new Set([
    ...Object.keys(draft.fields),
    ...Object.keys(base.fields),
  ])
  for (const name of names) {
    const before = base.fields[name] ?? ''
    const after = draft.fields[name] ?? ''
    if (before !== after) next.fields[name] = after
  }
  return next
}
