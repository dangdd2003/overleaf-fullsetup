import type { ApprovalDecision } from '../agent/agent-events'
import type { EditChange } from '../agent/project-handle'

export type ChangeDecision = 'accepted' | 'rejected'
/** Sends the decision for the whole edit; false when it did not reach the run. */
export type SubmitDecision = (decision: ApprovalDecision) => Promise<boolean>
export type PendingEdit = {
  /** The tool call waiting for approval. */
  id: string
  docId: string
  path: string
  changes: EditChange[]
  decisions: Record<string, ChangeDecision>
  /** One per card showing the edit; any of them can send the decision. */
  submits: SubmitDecision[]
}

const noDecisions: Record<string, ChangeDecision> = {}
let pending: PendingEdit[] = []
const listeners = new Set<() => void>()
/** Decisions survive a card unmounting, so they are read back on register. */
const keptDecisions = new Map<string, Record<string, ChangeDecision>>()

function notify() {
  for (const listener of listeners) listener()
}

export function subscribePendingEdits(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getPendingEdits(): PendingEdit[] {
  return pending
}

export function getChangeDecisions(id: string): Record<string, ChangeDecision> {
  return pending.find(edit => edit.id === id)?.decisions ?? noDecisions
}

export function registerPendingEdit(
  edit: Pick<PendingEdit, 'id' | 'docId' | 'path' | 'changes'>,
  submit: SubmitDecision
): () => void {
  if (pending.some(item => item.id === edit.id)) {
    pending = pending.map(item =>
      item.id === edit.id ? { ...item, submits: [...item.submits, submit] } : item
    )
  } else {
    pending = [
      ...pending,
      {
        ...edit,
        decisions: { ...keptDecisions.get(edit.id) },
        submits: [submit],
      },
    ]
  }
  notify()

  return () => {
    const current = pending.find(item => item.id === edit.id)
    if (!current) return
    const submits = current.submits.filter(item => item !== submit)
    pending = submits.length
      ? pending.map(item => (item.id === edit.id ? { ...item, submits } : item))
      : pending.filter(item => item.id !== edit.id)
    notify()
  }
}

export async function decideChange(
  editId: string,
  changeId: string,
  decision: ChangeDecision
): Promise<void> {
  const edit = pending.find(item => item.id === editId)
  if (!edit) return
  if (!edit.changes.some(change => change.id === changeId)) return
  if (edit.decisions[changeId]) return

  const before = edit.decisions
  const decisions = { ...before, [changeId]: decision }
  pending = pending.map(item => (item.id === editId ? { ...item, decisions } : item))
  keptDecisions.set(editId, decisions)
  notify()

  if (!edit.changes.every(change => decisions[change.id])) return

  const accepted = [...edit.changes]
    .sort((a, b) => a.startLine - b.startLine)
    .filter(change => decisions[change.id] === 'accepted')
    .map(change => change.id)
  const submit = edit.submits[edit.submits.length - 1]
  const sent = await submit(
    accepted.length
      ? { accepted: true, acceptedChanges: accepted }
      : { accepted: false }
  ).catch(() => false)

  if (sent) {
    keptDecisions.delete(editId)
    pending = pending.filter(item => item.id !== editId)
  } else {
    keptDecisions.set(editId, before)
    if (pending.some(item => item.id === editId)) {
      pending = pending.map(item =>
        item.id === editId ? { ...item, decisions: before } : item
      )
    }
  }
  notify()
}
