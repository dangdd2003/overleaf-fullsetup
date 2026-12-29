import i18next from 'i18next'
import { FC, ReactNode, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AssistantBlock, ToolCallRecord } from '../../agent/agent-messages'
import { ApprovalContext, ApprovalDecision, ConnectorApproval, FileApproval } from '../../agent/agent-events'
import { EditRequest } from '../../agent/project-handle'
import { SETTINGS_WRITE_TOOLS, ToolCallCard } from './tool-call-card'
import { ThinkingBlock } from './thinking-block'
import { EditApprovalCard } from './edit-approval-card'
import { SettingsApprovalCard } from './settings-approval-card'
import { CommentApprovalCard } from './comment-approval-card'
import { FileApprovalCard } from './file-approval-card'
import { FILE_OPERATION_TOOLS, renameTarget } from './file-operations'
import { COMMENT_WRITE_TOOLS } from '../../agent/tools/collaborator-tools'
import { PlanApprovalCard } from './plan-approval-card'
import { ConnectorApprovalCard } from './connector-approval-card'
import { ConnectorAuthCard } from './connector-auth-card'
import { DiffStats, sumDiffStats } from './diff-stats'
import { DiffStatBadge } from './diff-stat-badge'
import {
  humanizeServer,
  isMcpToolName,
  mcpServerSegment,
  mcpToolLabel,
} from '../../agent/mcp-tool-output'
import {
  subresultExpansionStore,
  thinkingSignature,
  toolCallSignature,
} from './subresult-expansion-store'

export { subresultExpansionStore }

type ToolArgs = Record<string, unknown>

function isRecord(value: unknown): value is ToolArgs {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Tool args are model-supplied JSON, so read them as a record or as nothing. */
function toArgs(value: unknown): ToolArgs {
  return isRecord(value) ? value : {}
}

/** The first of several keys that is set (not null or undefined), as text. */
function firstText(...values: unknown[]): string {
  const value = values.find(v => v !== undefined && v !== null)
  return typeof value === 'string' ? value : ''
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value !== ''
}

type DecisionHandler = (decision: ApprovalDecision) => void | Promise<void>

export function ApprovalSubmission({
  onDecision,
  children,
}: {
  onDecision: DecisionHandler
  children: (decide: DecisionHandler) => ReactNode
}) {
  const { t } = useTranslation()
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState(false)
  const submittingRef = useRef(false)
  const decide: DecisionHandler = async decision => {
    if (submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    setError(false)
    try {
      await onDecision(decision)
    } catch {
      submittingRef.current = false
      setSubmitting(false)
      setError(true)
    }
  }
  return (
    <>
      {error && (
        <div role="alert" className="text-danger">
          {t('ai_assist_connector_approve_error', 'Could not submit your decision. Please try again.')}
        </div>
      )}
      <fieldset disabled={submitting}>{children(decide)}</fieldset>
    </>
  )
}

function renderApprovalCard(
  pendingCall: ToolCallRecord | null | undefined,
  context: ApprovalContext | null | undefined,
  onDecision: DecisionHandler
) {
  if (!pendingCall) return null
  const args = toArgs(pendingCall.args)
  const decide = (decision: ApprovalDecision) =>
    onDecision({ ...decision, id: pendingCall.id })
  // A context left from an earlier call never describes this one.
  const approvalContext =
    context?.callId && context.callId !== pendingCall.id ? null : context
  if (pendingCall.name === 'present_plan') {
    return (
      <ApprovalSubmission key={pendingCall.id} onDecision={decide}>
        {submit => <PlanApprovalCard plan={firstText(args.plan)} onDecision={submit} />}
      </ApprovalSubmission>
    )
  }
  if (COMMENT_WRITE_TOOLS.has(pendingCall.name)) {
    const comment = approvalContext?.comment ?? {
      path: firstText(args.path),
      text: firstText(args.oldText),
      comment: firstText(args.comment),
      reopen: args.reopen === true,
      toolName: pendingCall.name,
    }
    return (
      <ApprovalSubmission key={pendingCall.id} onDecision={decide}>
        {submit => <CommentApprovalCard comment={comment} onDecision={submit} />}
      </ApprovalSubmission>
    )
  }
  if (FILE_OPERATION_TOOLS.has(pendingCall.name)) {
    const file =
      approvalContext?.file ??
      ({ ...args, toolName: pendingCall.name } as unknown as FileApproval)
    return (
      <ApprovalSubmission key={pendingCall.id} onDecision={decide}>
        {submit => <FileApprovalCard file={file} onDecision={submit} />}
      </ApprovalSubmission>
    )
  }
  if (pendingCall.name && pendingCall.name.startsWith('configure_')) {
    return (
      <ApprovalSubmission key={pendingCall.id} onDecision={decide}>
        {submit => (
          <SettingsApprovalCard args={args} onDecision={submit} />
        )}
      </ApprovalSubmission>
    )
  }
  // A page at an address nobody and nothing gave the model
  if (
    pendingCall.name === 'web_fetch' ||
    (approvalContext?.kind === 'connector' &&
      approvalContext.connector?.connectorId === 'web')
  ) {
    return (
      <ApprovalSubmission key={pendingCall.id} onDecision={decide}>
        {submit => (
          <ConnectorApprovalCard
            connectorName={i18next.t('ai_assist_ws_opt_web', 'Web')}
            toolName={pendingCall.name || 'web_fetch'}
            args={args}
            allowAlways
            onDecision={submit}
          />
        )}
      </ApprovalSubmission>
    )
  }
  if (pendingCall.name && pendingCall.name.startsWith('mcp__')) {
    const connector: Partial<ConnectorApproval> = approvalContext?.connector ?? {}
    if (approvalContext?.kind === 'connectorAuth') {
      return (
        <ApprovalSubmission key={pendingCall.id} onDecision={decide}>
          {submit => (
            <ConnectorAuthCard
              connectorId={connector.connectorId ?? ''}
              connectorName={connector.connectorName || i18next.t('ai_assist_connector_generic_name', 'MCP Connector')}
              toolName={pendingCall.name}
              onDecision={submit}
            />
          )}
        </ApprovalSubmission>
      )
    }
    return (
      <ApprovalSubmission key={pendingCall.id} onDecision={decide}>
        {submit => (
          <ConnectorApprovalCard
            connectorName={connector.connectorName || i18next.t('ai_assist_connector_generic_name', 'MCP Connector')}
            toolName={pendingCall.name}
            toolTitle={connector.toolTitle}
            args={args}
            allowAlways={connector.allowAlways === true}
            onDecision={submit}
          />
        )}
      </ApprovalSubmission>
    )
  }
  const startLine =
    approvalContext?.startLine ??
    (typeof args.startLine === 'number' ? args.startLine : 1)
  return (
    <ApprovalSubmission key={pendingCall.id} onDecision={decide}>
      {submit => (
        <EditApprovalCard
          edit={approvalContext?.edit ?? getSafeEdit(pendingCall)}
          startLine={startLine}
          onDecision={submit}
        />
      )}
    </ApprovalSubmission>
  )
}

export type SubresultItem =
  | Extract<AssistantBlock, { type: 'thinking' }>
  | Extract<AssistantBlock, { type: 'tool_call' }>

/** Calls whose result has come back; the rest are still in flight. */
const settledCalls = (calls: ToolCallRecord[]) =>
  calls.filter(call => call.result !== undefined)

/**
 * A short natural-language recap of what a batch of tool calls did — "Read 2
 * files, searched project" rather than a bare "5 tools" — so the collapsed
 * summary reads like Claude Code's activity line. Falls back to a plain count
 * once more than two distinct kinds of action are mixed together, since
 * spelling out every kind at that point stops being readable.
 */
export function summariseToolCallActions(
  toolCalls: Array<{
    name: string
    args?: unknown
    result?: unknown
    isError?: boolean
  }>
): string {
  if (!Array.isArray(toolCalls) || toolCalls.length === 0) return ''

  const counts: Record<string, number> = {}
  // A file read or edited twice is one file
  const seenPaths = new Set<string>()
  const writes = {
    edit_file: { rejected: 0, cancelled: 0 },
    create_file: { rejected: 0, cancelled: 0 },
  }
  let feedbackSent = false
  let cancelledTools = 0
  let failedFetches = 0
  let validCount = 0
  for (const call of toolCalls) {
    if (!call || !call.name) continue
    validCount++
    const status = isRecord(call.result) ? call.result.status : undefined
    const isRejected = status === 'rejected'
    if (isRejected && isRecord(call.result) && call.result.revise === true) {
      feedbackSent = true
      continue
    }
    const isCancelled = status === 'stopped'
    if (call.name === 'edit_file' || call.name === 'create_file') {
      const tally = writes[call.name]
      if (isRejected) {
        tally.rejected++
        continue
      }
      if (isCancelled || !call.result || (status && status !== 'applied')) {
        tally.cancelled++
        continue
      }
    }
    if (isCancelled) {
      cancelledTools++
      continue
    }
    // Not posted or not saved: leave it to the count of tools
    if (
      (COMMENT_WRITE_TOOLS.has(call.name) || call.name === 'add_review') &&
      (isRejected || status === 'denied' || status === 'error')
    ) {
      continue
    }
    if (
      SETTINGS_WRITE_TOOLS.has(call.name) &&
      isRecord(call.result) &&
      call.result.error
    ) {
      continue
    }
    if (
      call.name === 'web_fetch' &&
      (call.isError || (isRecord(call.result) && call.result.error))
    ) {
      failedFetches++
      continue
    }
    // Not renamed, moved or deleted: leave it to the count of tools
    const done = FILE_OPERATION_TOOLS.get(call.name)
    if (done && status !== done) continue
    const path = toArgs(call.args).path
    if (
      ['read_file', 'edit_file', 'create_file'].includes(call.name) &&
      typeof path === 'string'
    ) {
      const seen = `${call.name} ${path.replace(/^\//, '')}`
      if (seenPaths.has(seen)) continue
      seenPaths.add(seen)
    }
    counts[call.name] = (counts[call.name] ?? 0) + 1
  }

  if (validCount === 0) return ''

  const parts: string[] = []
  if (counts['read_file']) {
    const n = counts['read_file']
    parts.push(n === 1
      ? i18next.t('ai_assist_recap_read_one', 'Read __n__ file', { n })
      : i18next.t('ai_assist_recap_read_many', 'Read __n__ files', { n }))
  }
  if (counts['get_references'] || counts['list_references']) {
    parts.push(i18next.t('ai_assist_recap_references', 'checked references'))
  }
  if (counts['get_outline'] || counts['project_map'] || counts['outline_project']) {
    parts.push(i18next.t('ai_assist_recap_outline', 'outlined project'))
  }
  if (counts['list_files']) {
    parts.push(i18next.t('ai_assist_recap_list_files', 'listed files'))
  }
  if (counts['get_packages']) {
    parts.push(i18next.t('ai_assist_recap_packages', 'checked packages'))
  }
  const searchCount = (counts['search_text'] ?? 0) + (counts['search_project'] ?? 0)
  if (searchCount > 0) {
    parts.push(i18next.t('ai_assist_recap_search_project', 'searched project__suffix__', { suffix: searchCount > 1 ? ` (${searchCount})` : '' }))
  }
  if (counts['web_search']) {
    const n = counts['web_search']
    parts.push(i18next.t('ai_assist_recap_search_web', 'searched the web__suffix__', { suffix: n > 1 ? ` (${n})` : '' }))
  }
  if (counts['web_fetch']) {
    const n = counts['web_fetch']
    parts.push(n === 1
      ? i18next.t('ai_assist_recap_fetch_one', 'fetched __n__ page', { n })
      : i18next.t('ai_assist_recap_fetch_many', 'fetched __n__ pages', { n }))
  }
  if (failedFetches > 0) {
    parts.push(failedFetches === 1
      ? i18next.t('ai_assist_recap_fetch_failed_one', 'couldn’t fetch __n__ page', { n: failedFetches })
      : i18next.t('ai_assist_recap_fetch_failed_many', 'couldn’t fetch __n__ pages', { n: failedFetches }))
  }
  const compileCount =
    (counts['compile_project'] ?? 0) +
    (counts['get_compile_result'] ?? 0) +
    (counts['get_compile_log'] ?? 0)
  if (compileCount > 0) {
    parts.push(i18next.t('ai_assist_recap_compile', 'compiled project__suffix__', { suffix: compileCount > 1 ? ` (${compileCount})` : '' }))
  }
  if (counts['edit_file']) {
    const n = counts['edit_file']
    parts.push(n === 1
      ? i18next.t('ai_assist_recap_edit_one', 'edited __n__ file', { n })
      : i18next.t('ai_assist_recap_edit_many', 'edited __n__ files', { n }))
  }
  if (counts['create_file']) {
    const n = counts['create_file']
    parts.push(n === 1
      ? i18next.t('ai_assist_recap_create_one', 'created __n__ file', { n })
      : i18next.t('ai_assist_recap_create_many', 'created __n__ files', { n }))
  }
  if (counts['rename_symbol']) {
    const n = counts['rename_symbol']
    parts.push(i18next.t('ai_assist_recap_renamed', 'renamed symbols__suffix__', { suffix: n > 1 ? ` (${n})` : '' }))
  }
  if (counts['move_file']) {
    const n = counts['move_file']
    parts.push(n === 1
      ? i18next.t('ai_assist_recap_move_one', 'moved __n__ file', { n })
      : i18next.t('ai_assist_recap_move_many', 'moved __n__ files', { n }))
  }
  if (counts['delete_file']) {
    const n = counts['delete_file']
    parts.push(n === 1
      ? i18next.t('ai_assist_recap_delete_one', 'deleted __n__ file', { n })
      : i18next.t('ai_assist_recap_delete_many', 'deleted __n__ files', { n }))
  }
  if (counts['search_library']) {
    const n = counts['search_library']
    parts.push(i18next.t('ai_assist_recap_search_library', 'searched library__suffix__', { suffix: n > 1 ? ` (${n})` : '' }))
  }
  if (counts['list_comments']) {
    parts.push(i18next.t('ai_assist_recap_read_comments', 'read comments'))
  }
  const suffix = (n: number) => (n > 1 ? ` (${n})` : '')
  const commentWrites = [...COMMENT_WRITE_TOOLS].reduce(
    (sum, name) => sum + (counts[name] ?? 0),
    0
  )
  if (commentWrites > 0) {
    parts.push(i18next.t('ai_assist_recap_updated_comments', 'updated comments__suffix__', { suffix: suffix(commentWrites) }))
  }
  if (counts['list_reviews']) {
    parts.push(i18next.t('ai_assist_recap_read_reviews', 'read tracked changes'))
  }
  if (counts['add_review']) {
    parts.push(i18next.t('ai_assist_recap_suggested_changes', 'suggested changes__suffix__', { suffix: suffix(counts['add_review']) }))
  }
  if (counts['list_history'] || counts['get_history_diff']) {
    parts.push(i18next.t('ai_assist_recap_history', 'checked history'))
  }
  if (counts['present_plan']) {
    parts.push(i18next.t('ai_assist_recap_plan', 'presented plan'))
  }
  // Connector calls, by connector: "used Github (3)"
  const connectorCounts = new Map<string, number>()
  for (const [name, n] of Object.entries(counts)) {
    if (!isMcpToolName(name)) continue
    const server = humanizeServer(mcpServerSegment(name)) || i18next.t('ai_assist_recap_connector', 'connector')
    connectorCounts.set(server, (connectorCounts.get(server) ?? 0) + n)
  }
  for (const [server, n] of connectorCounts) {
    parts.push(i18next.t('ai_assist_recap_use_connector', 'used __server____suffix__', { server, suffix: n > 1 ? ` (${n})` : '' }))
  }
  const connectorReads =
    (counts['read_connector_result'] ?? 0) + (counts['search_connector_tools'] ?? 0)
  if (connectorReads > 0 && connectorCounts.size === 0) {
    parts.push(i18next.t('ai_assist_recap_connectors', 'used connectors'))
  }
  if (feedbackSent) parts.push(i18next.t('ai_assist_plan_decision_feedback', 'Feedback sent'))
  const editRejected = writes.edit_file.rejected
  if (editRejected) {
    parts.push(editRejected === 1
      ? i18next.t('ai_assist_recap_edit_rejected_one', '__n__ edit rejected', { n: editRejected })
      : i18next.t('ai_assist_recap_edit_rejected_many', '__n__ edits rejected', { n: editRejected }))
  }
  const editCancelled = writes.edit_file.cancelled
  if (editCancelled) {
    parts.push(editCancelled === 1
      ? i18next.t('ai_assist_recap_edit_cancelled_one', '__n__ edit cancelled', { n: editCancelled })
      : i18next.t('ai_assist_recap_edit_cancelled_many', '__n__ edits cancelled', { n: editCancelled }))
  }
  const creationRejected = writes.create_file.rejected
  if (creationRejected) {
    parts.push(creationRejected === 1
      ? i18next.t('ai_assist_recap_creation_rejected_one', '__n__ file creation rejected', { n: creationRejected })
      : i18next.t('ai_assist_recap_creation_rejected_many', '__n__ file creations rejected', { n: creationRejected }))
  }
  const creationCancelled = writes.create_file.cancelled
  if (creationCancelled) {
    parts.push(creationCancelled === 1
      ? i18next.t('ai_assist_recap_creation_cancelled_one', '__n__ file creation cancelled', { n: creationCancelled })
      : i18next.t('ai_assist_recap_creation_cancelled_many', '__n__ file creations cancelled', { n: creationCancelled }))
  }
  if (cancelledTools > 0 && parts.length === 0) {
    parts.push(cancelledTools === 1
      ? i18next.t('ai_assist_recap_tool_cancelled_one', '__n__ tool cancelled', { n: cancelledTools })
      : i18next.t('ai_assist_recap_tool_cancelled_many', '__n__ tools cancelled', { n: cancelledTools }))
  }
  const configuredSettingsCount =
    (counts['configure_project_settings'] ?? 0) +
    (counts['configure_editor_settings'] ?? 0) +
    (counts['configure_appearance_settings'] ?? 0) +
    (counts['configure_compiler_settings'] ?? 0)
  if (configuredSettingsCount > 0) {
    parts.push(i18next.t('ai_assist_recap_configured_settings', 'configured settings__suffix__', { suffix: configuredSettingsCount > 1 ? ` (${configuredSettingsCount})` : '' }))
  }
  const checkedSettingsCount =
    (counts['get_project_settings'] ?? 0) +
    (counts['get_editor_settings'] ?? 0) +
    (counts['list_available_settings'] ?? 0)
  if (checkedSettingsCount > 0) {
    parts.push(i18next.t('ai_assist_recap_checked_settings', 'checked settings__suffix__', { suffix: checkedSettingsCount > 1 ? ` (${checkedSettingsCount})` : '' }))
  }

  if (parts.length > 0 && parts.length <= 2) {
    return parts
      .map((p, idx) => (idx === 0 ? p.charAt(0).toUpperCase() + p.slice(1) : p))
      .join(i18next.t('ai_assist_recap_separator', ', '))
  }
  return validCount === 1
    ? i18next.t('ai_assist_recap_fallback_one', 'Used __n__ tool', { n: validCount })
    : i18next.t('ai_assist_recap_fallback_many', 'Used __n__ tools', { n: validCount })
}

export function formatSubresultsSummary(
  items: SubresultItem[],
  isLive: boolean
): { title: string; isOnlyThinking: boolean; diffStats: DiffStats | null } {
  const toolCalls = items
    .filter(
      (i): i is Extract<AssistantBlock, { type: 'tool_call' }> =>
        i.type === 'tool_call' && Boolean(i.call)
    )
    .map(i => i.call)

  const callsToTally = isLive ? settledCalls(toolCalls) : toolCalls

  const diffStats = sumDiffStats(callsToTally)

  const thinkingBlocks = items.filter(
    (i): i is Extract<AssistantBlock, { type: 'thinking' }> => i.type === 'thinking'
  )

  const totalThinkingMs = thinkingBlocks.reduce(
    (sum, b) => sum + (b.elapsedMs ?? 0),
    0
  )
  const totalSec = Math.max(1, Math.round(totalThinkingMs / 1000))
  const thoughtTimeStr = totalThinkingMs > 0
    ? i18next.t('ai_assist_thought_duration', 'Thought for __count__s', { count: totalSec })
    : null

  if (callsToTally.length === 0) {
    if (!isLive && thoughtTimeStr) {
      return { title: thoughtTimeStr, isOnlyThinking: true, diffStats: null }
    }
    return { title: '', isOnlyThinking: false, diffStats: null }
  }

  const actionsStr = summariseToolCallActions(callsToTally)
  if (!actionsStr) {
    return { title: '', isOnlyThinking: false, diffStats: null }
  }

  if (!isLive && thoughtTimeStr) {
    return {
      title: `${actionsStr} · ${thoughtTimeStr}`,
      isOnlyThinking: false,
      diffStats,
    }
  }

  return { title: actionsStr, isOnlyThinking: false, diffStats }
}

function isEditAction(
  value: unknown
): value is NonNullable<EditRequest['action']> {
  return (
    value === 'create' ||
    value === 'append' ||
    value === 'delete' ||
    value === 'edit'
  )
}

/**
 * The lines an edit covers, "14-25", from where it lands and how long the
 * longer of its old and new text is. Null while the start is unknown.
 */
function editLineRange(
  call: ToolCallRecord,
  approvalContext: ApprovalContext | null | undefined
): string | null {
  const args = toArgs(call.args)
  const start =
    typeof args.startLine === 'number' && args.startLine > 0
      ? args.startLine
      : approvalContext?.callId === call.id
        ? approvalContext.startLine
        : undefined
  if (!start) return null
  const edit = getSafeEdit(call)
  const span = Math.max(
    edit.oldText ? edit.oldText.split('\n').length : 0,
    edit.newText ? edit.newText.split('\n').length : 0,
    1
  )
  return span > 1 ? `${start}-${start + span - 1}` : String(start)
}

function getSafeEdit(call: ToolCallRecord): EditRequest {
  const name = call.name || ''
  const args = toArgs(call.args)
  const isCreateTool = name === 'create_file'
  const oldText = isCreateTool
    ? ''
    : firstText(args.oldText, args.old_text, args.old_string)
  const newText = isCreateTool
    ? firstText(args.content, args.newText)
    : firstText(args.newText, args.new_text, args.new_string, args.content)

  const action: NonNullable<EditRequest['action']> = isEditAction(args.action)
    ? args.action
    : isCreateTool
      ? 'create'
      : !oldText
        ? 'append'
        : !newText
          ? 'delete'
          : 'edit'

  return {
    path: firstText(args.path),
    oldText,
    newText,
    action,
    toolName: name,
    startLine: typeof args.startLine === 'number' ? args.startLine : undefined,
  }
}

export const SubresultGroup: FC<{
  groupId?: string
  items: SubresultItem[]
  isLive?: boolean
  pendingApprovalId?: string | null
  approvalContext?: ApprovalContext | null
  onDecision: DecisionHandler
}> = ({
  groupId,
  items,
  isLive = false,
  pendingApprovalId,
  approvalContext,
  onDecision,
}) => {
  const { t } = useTranslation()

  // A new activity line starts folded. Only the user's click on this line's
  // own header folds or unfolds it; nothing the run does afterwards does.
  const firstItem = items[0]
  const signature = !firstItem
    ? ''
    : firstItem.type === 'tool_call'
      ? toolCallSignature(firstItem.call)
      : thinkingSignature(firstItem.thinking)

  const [expanded, setExpanded] = useState<boolean>(
    () =>
      (groupId && subresultExpansionStore.read(groupId, signature)) || false
  )

  const handleToggle = () => {
    const next = !expanded
    setExpanded(next)
    if (groupId) {
      subresultExpansionStore.write(groupId, next, signature)
    }
    if (next) {
      window.dispatchEvent(new CustomEvent('aiAssist:stickToBottom'))
    }
  }

  const pendingCallItem = items.find(
    (i): i is Extract<AssistantBlock, { type: 'tool_call' }> =>
      i.type === 'tool_call' &&
      Boolean(i.call) &&
      i.call.id === pendingApprovalId &&
      (i.call.name === 'edit_file' ||
        i.call.name === 'create_file' ||
        COMMENT_WRITE_TOOLS.has(i.call.name) ||
        FILE_OPERATION_TOOLS.has(i.call.name) ||
        i.call.name.startsWith('configure_') ||
        i.call.name.startsWith('mcp__') ||
        i.call.name === 'web_fetch' ||
        i.call.name === 'present_plan')
  )

  const pastItems = pendingCallItem
    ? items.filter(i => i !== pendingCallItem)
    : items

  if (items.length === 0) return null

  // If the only item in this segment is pending approval, show the card directly without empty group
  if (pastItems.length === 0 && pendingCallItem) {
    return renderApprovalCard(pendingCallItem.call, approvalContext, onDecision)
  }

  const toolCalls = pastItems.filter(
    (i): i is Extract<AssistantBlock, { type: 'tool_call' }> => i.type === 'tool_call'
  )

  // If there are only thinking items and no tool calls yet
  if (toolCalls.length === 0) {
    return (
      <>
        {pastItems.map((item, idx) => {
          if (item.type === 'thinking') {
            return (
              <ThinkingBlock
                key={`thinking-${idx}`}
                groupId={groupId}
                blockId={`${groupId}-think-${idx}`}
                thinking={item.thinking}
                isLive={isLive && !item.elapsedMs}
                elapsedMs={item.elapsedMs}
              />
            )
          }
          return null
        })}
        {pendingCallItem && renderApprovalCard(pendingCallItem.call, approvalContext, onDecision)}
      </>
    )
  }

  const { title: rawTitle, diffStats } = formatSubresultsSummary(pastItems, isLive)

  const callsForSummary = isLive
    ? settledCalls(toolCalls.map(i => i.call))
    : toolCalls.map(i => i.call)

  // In-flight active tool call or thinking block
  const inFlightCall = toolCalls.find(
    i => i.call && i.call.result === undefined
  )?.call
  const inFlightThinking = pastItems.find(
    i => i.type === 'thinking' && !i.elapsedMs
  )
  const isGroupActive = Boolean(isLive && (inFlightCall || inFlightThinking))

  const inFlightLabel = inFlightCall
    ? (() => {
        const args = toArgs(inFlightCall.args)
        const target =
          [args.path, args.file_path, args.query, args.url].find(
            isNonEmptyString
          ) ?? ''
        switch (inFlightCall.name) {
          case 'rename_symbol': {
            const symbols = renameTarget(args)
            return symbols
              ? t('ai_assist_inflight_rename_target', 'Rename __target__…', { target: symbols })
              : t('ai_assist_inflight_rename', 'Renaming…')
          }
          case 'move_file':
            return target
              ? t('ai_assist_inflight_move_target', 'Move __target__…', { target })
              : t('ai_assist_inflight_move', 'Moving file…')
          case 'delete_file':
            return target
              ? t('ai_assist_inflight_delete_target', 'Delete __target__…', { target })
              : t('ai_assist_inflight_delete', 'Deleting file…')
          case 'search_library':
            return target
              ? t('ai_assist_inflight_library_target', 'Search library: __target__…', { target })
              : t('ai_assist_inflight_library', 'Searching library…')
          case 'read_file':
            return target
              ? t('ai_assist_inflight_read_target', 'Read __target__…', { target })
              : t('ai_assist_inflight_read_file', 'Reading file…')
          case 'edit_file':
          case 'create_file': {
            const isEdit = inFlightCall.name === 'edit_file'
            if (!target) {
              return isEdit
                ? t('ai_assist_inflight_edit_file', 'Editing file…')
                : t('ai_assist_inflight_create_file', 'Creating file…')
            }
            const range = isEdit ? editLineRange(inFlightCall, approvalContext) : null
            return isEdit
              ? t('ai_assist_inflight_edit_target', 'Edit __target__…', { target: range ? `${target} (${range})` : target })
              : t('ai_assist_inflight_create_target', 'Create __target__…', { target })
          }
          case 'search_text':
          case 'search_project':
            return target
              ? t('ai_assist_inflight_search_target', 'Search "__target__"…', { target })
              : t('ai_assist_inflight_search_project', 'Searching project…')
          case 'compile_project':
            return t('ai_assist_inflight_compile', 'Compiling project…')
          case 'web_search':
            return target
              ? t('ai_assist_inflight_search_web_target', 'Search web: __target__…', { target })
              : t('ai_assist_web_search_running', 'Searching the web…')
          case 'web_fetch':
            return target
              ? t('ai_assist_inflight_fetch_target', 'Fetch __target__…', { target })
              : t('ai_assist_inflight_fetch', 'Fetching…')
          default: {
            if (isMcpToolName(inFlightCall.name)) {
              const server = humanizeServer(mcpServerSegment(inFlightCall.name))
              const tool = mcpToolLabel(inFlightCall.name)
              return `${tool}${server ? ` · ${server}` : ''}${target ? ` · ${target}` : ''}…`
            }
            return target
              ? t('ai_assist_inflight_action', 'Running: __action__…', { action: target })
              : `${t('ai_assist_status_running_tools', 'Running tools')}…`
          }
        }
      })()
    : inFlightThinking
      ? t('ai_assist_thinking_live', 'Thinking…')
      : `${t('ai_assist_status_running_tools', 'Running tools')}…`

  const title = isGroupActive
    ? rawTitle && rawTitle.trim()
      ? `${rawTitle} · ${inFlightLabel}`
      : inFlightLabel
    : rawTitle && rawTitle.trim()
      ? rawTitle
      : expanded && toolCalls.length > 0
        ? (summariseToolCallActions(callsForSummary) || t('ai_assist_status_running_tools', 'Running tools'))
        : rawTitle

  const hasTitle = Boolean(title && title.trim())

  // If there is no title to summarize (e.g. live in-flight tool call before completion)
  if (!hasTitle) {
    const thinkingItems = pastItems.filter(
      (i): i is Extract<AssistantBlock, { type: 'thinking' }> => i.type === 'thinking'
    )
    if (thinkingItems.length > 0) {
      return (
        <>
          {thinkingItems.map((item, idx) => (
            <ThinkingBlock
              key={`thinking-${idx}`}
              groupId={groupId}
              blockId={`${groupId}-think-${idx}`}
              thinking={item.thinking}
              isLive={isLive && !item.elapsedMs}
              elapsedMs={item.elapsedMs}
            />
          ))}
          {pendingCallItem && renderApprovalCard(pendingCallItem.call, approvalContext, onDecision)}
        </>
      )
    }

    return pendingCallItem
      ? renderApprovalCard(pendingCallItem.call, approvalContext, onDecision)
      : null
  }

  return (
    <>
      <div className={`ai-assist-subresult-group ${isGroupActive ? 'is-active' : ''}`}>
        <button
          type="button"
          className={`ai-assist-subresult-group-header ${isGroupActive ? 'is-active' : ''}`}
          aria-expanded={expanded}
          onClick={handleToggle}
        >
          {isGroupActive && (
            <span className="ai-assist-activity-dot" aria-hidden="true" />
          )}
          <span
            className={`ai-assist-subresult-group-title ${isGroupActive ? 'is-active' : ''}`}
          >
            {title}
          </span>

          {diffStats && <DiffStatBadge stats={diffStats} />}

          <svg
            className={`ai-assist-subresult-group-chevron ${expanded ? 'is-expanded' : ''}`}
            xmlns="http://www.w3.org/2000/svg"
            viewBox="0 0 16 16"
            width="13"
            height="13"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <polyline points="6 4 10 8 6 12" />
          </svg>
        </button>

        {expanded && (
          <div className="ai-assist-subresult-group-dropdown">
            {pastItems.map((item, idx) => {
              if (item.type === 'thinking') {
                return (
                  <div key={`think-${idx}`} className="ai-assist-subresult-item">
                    <ThinkingBlock
                      groupId={groupId}
                      blockId={`${groupId}-think-${idx}`}
                      thinking={item.thinking}
                      isLive={isLive && !item.elapsedMs}
                      elapsedMs={item.elapsedMs}
                    />
                  </div>
                )
              }

              const { call } = item
              if (!call) return null

              const isCallActive = Boolean(isLive && call.result === undefined)

              return (
                <div
                  key={call.id || `call-${idx}`}
                  className={`ai-assist-subresult-item ${isCallActive ? 'is-active' : ''}`}
                >
                  <ToolCallCard call={call} isActive={isCallActive} />
                </div>
              )
            })}
          </div>
        )}
      </div>

      {pendingCallItem &&
        renderApprovalCard(pendingCallItem.call, approvalContext, onDecision)}
    </>
  )
}
