import { strict as assert } from 'node:assert'
import Settings from '@overleaf/settings'
import { describe, it, afterEach } from 'vitest'
import { resolveRunCapabilities, TURNED_OFF_BY_ADMIN, FIX_TOOLS } from '../../../app/src/AiAssistCapabilities.mjs'
import { READ_ONLY_TOOLS, toolGroupOf } from '../../../app/src/AiAssistModePolicy.mjs'
import { WEB_TOOL_NAMES } from '../../../app/src/AiAssistWebTools.mjs'

describe('AI run capabilities', () => {
  const originalCollaboration = Settings.enableCollaboration
  afterEach(() => {
    Settings.enableCollaboration = originalCollaboration
  })

  it('permits every tool and places no limit for an ordinary run', () => {
    const capabilities = resolveRunCapabilities()
    assert.equal(capabilities.promptLimits, null)
    assert.equal(capabilities.canCarryOutPlan, true)
    for (const name of ['edit_file', 'web_search', 'highlight_in_pdf', 'compile_project', 'read_file']) {
      assert.equal(capabilities.permitsTool(name), true, name)
    }
  })

  it('gives comments, tracked changes and history only when collaboration is on', () => {
    Settings.enableCollaboration = true
    for (const name of ['list_comments', 'add_comment', 'list_reviews', 'add_review', 'list_history', 'get_history_diff']) {
      assert.equal(resolveRunCapabilities().permitsTool(name), true, name)
    }
    Settings.enableCollaboration = false
    const capabilities = resolveRunCapabilities({ switches: { collaboratorTools: true } })
    assert.equal(capabilities.permitsTool('list_comments'), false)
    assert.equal(capabilities.permitsTool('add_review'), false)
    assert.equal(capabilities.permitsTool('list_history'), true)
  })

  it('puts a site admin switch before everything, for its group only', () => {
    Settings.enableCollaboration = true
    const groups = {
      readingTools: ['list_files', 'read_file', 'project_map', 'search_project'],
      editingTools: ['edit_file', 'create_file'],
      compileTools: ['compile_project', 'get_compile_result', 'get_compile_log'],
      pdfTools: ['view_compiled_pdf_page', 'highlight_in_pdf'],
      settingsTools: ['get_project_settings', 'list_available_settings', 'configure_compiler_settings', 'configure_editor_settings'],
      collaboratorTools: ['add_comment', 'add_review', 'list_history', 'get_history_diff'],
      webTools: ['web_search', 'web_fetch'],
      connectorTools: ['mcp__notion__search', 'search_connector_tools', 'read_connector_result'],
    }
    const names = Object.values(groups).flat()
    for (const [group, own] of Object.entries(groups)) {
      const off = resolveRunCapabilities({ switches: { [group]: false } })
      assert.deepEqual(names.filter(name => !off.permitsTool(name)), own, group)
      assert.equal(off.toolRefusal(own[0]).error, TURNED_OFF_BY_ADMIN)
      const on = resolveRunCapabilities({ switches: { [group]: true } })
      assert.deepEqual(names.filter(name => !on.permitsTool(name)), [], group)
    }
    const fix = resolveRunCapabilities({ source: 'suggest-fix', switches: { collaboratorTools: true } })
    assert.equal(fix.permitsTool('add_comment'), false)
  })

  it('has a switch for every tool the assistant offers', async () => {
    const { default: tools } = await import('../../../app/src/AiAssistTools.mjs')
    for (const { name } of tools.getToolSpecs()) assert.ok(toolGroupOf(name), name)
    for (const name of [...READ_ONLY_TOOLS, ...WEB_TOOL_NAMES]) assert.ok(toolGroupOf(name), name)
  })

  it('lets the whole-AI switch win over a group switch', () => {
    const off = resolveRunCapabilities({ switches: { ai: false, readingTools: true } })
    assert.equal(off.permitsTool('read_file'), false)
  })

  it('tells a Reviewer the refusal without naming a plan', () => {
    const reviewer = resolveRunCapabilities({ reviewOnly: true }).toolRefusal('edit_file')
    assert.doesNotMatch(reviewer.error, /plan/)
    assert.equal(resolveRunCapabilities({ reviewOnly: true }).permitsTool('edit_file'), false)
  })

  it('gives a viewer the view-only refusal and no plan to carry out', () => {
    const viewer = resolveRunCapabilities({ reviewOnly: true, viewOnly: true })
    assert.match(viewer.toolRefusal('edit_file').error, /only view/)
    assert.equal(viewer.canCarryOutPlan, false)
  })

  it('tells the model what a switch changes about editing', () => {
    assert.deepEqual(resolveRunCapabilities({ switches: { editingTools: false } }).promptLimits, { fileEditing: false })
    assert.deepEqual(
      resolveRunCapabilities({ reviewOnly: true, switches: { collaboratorTools: false } }).promptLimits,
      { editFiles: false, trackedSuggestions: false }
    )
  })

  it('leaves a Reviewer the tracked changes, not the edits', () => {
    Settings.enableCollaboration = true
    const reviewer = resolveRunCapabilities({ reviewOnly: true })
    for (const name of ['edit_file', 'create_file', 'configure_compiler_settings']) {
      assert.equal(reviewer.permitsTool(name), false, name)
    }
    assert.equal(reviewer.permitsTool('add_review'), true)
    assert.equal(reviewer.permitsTool('read_file'), true)
    assert.equal(reviewer.permitsTool('compile_project'), true)
    assert.deepEqual(reviewer.promptLimits, { editFiles: false })
  })

  it('refuses a viewer every tool that changes the project, and nothing else', () => {
    Settings.enableCollaboration = true
    // The admin switches turn tools on, never past the project role
    const switches = { editingTools: true, settingsTools: true, collaboratorTools: true }
    const viewer = resolveRunCapabilities({ reviewOnly: true, viewOnly: true, switches })
    for (const name of [
      'edit_file', 'create_file', 'configure_compiler_settings',
      'add_comment', 'reply_comment', 'resolve_comment', 'add_review',
    ]) {
      assert.equal(viewer.permitsTool(name), false, name)
    }
    for (const name of [
      'read_file', 'search_text', 'compile_project', 'view_compiled_pdf_page',
      'list_comments', 'list_reviews', 'list_history', 'web_search', 'configure_editor_settings',
    ]) {
      assert.equal(viewer.permitsTool(name), true, name)
    }
    assert.deepEqual(viewer.promptLimits, { viewOnly: true })
  })

  it('refuses every tool outside the fix tool set for a suggest-fix run', () => {
    const fix = resolveRunCapabilities({ source: 'suggest-fix' })
    assert.equal(fix.permitsTool('edit_file'), true)
    assert.equal(fix.permitsTool('compile_project'), false)
    assert.equal(fix.permitsTool('create_file'), false)
    for (const name of FIX_TOOLS) assert.equal(fix.permitsTool(name), true, name)
  })
})
