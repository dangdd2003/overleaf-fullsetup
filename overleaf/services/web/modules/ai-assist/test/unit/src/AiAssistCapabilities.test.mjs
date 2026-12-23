import { strict as assert } from 'node:assert'
import Settings from '@overleaf/settings'
import { describe, it, afterEach, beforeEach } from 'vitest'
import { runPermitsTool, toolRefusal } from '../../../app/src/AiAssistCapabilities.mjs'
import { AiAssistTools } from '../../../app/src/AiAssistTools.mjs'
import { toolGroupOf } from '../../../app/src/AiAssistModePolicy.mjs'
import { TOOL_GROUP_KEYS } from '../../../../../app/src/Features/Subscription/AdminFeatureOverride.mjs'

describe('AI run capabilities', () => {
  const original = Settings.enableCollaboration
  beforeEach(() => {
    Settings.enableCollaboration = true
  })
  afterEach(() => {
    Settings.enableCollaboration = original
  })

  it('permits every tool by default', () => {
    for (const name of [
      'edit_file', 'web_search', 'highlight_in_pdf', 'compile_project',
      'read_file', 'list_comments', 'add_comment', 'list_reviews',
      'add_review', 'list_history', 'get_history_diff',
    ]) {
      assert.equal(runPermitsTool(name), true, name)
    }
  })

  it('keeps only history where the server has collaboration off', () => {
    Settings.enableCollaboration = false
    assert.equal(runPermitsTool('list_comments'), false)
    assert.equal(runPermitsTool('add_review'), false)
    assert.equal(runPermitsTool('list_history'), true)
  })

  // one or more tools of each group
  const GROUPS = {
    readingTools: ['read_file', 'list_files', 'project_map', 'search_project'],
    editingTools: ['edit_file', 'create_file'],
    compileTools: ['compile_project', 'get_compile_result', 'get_compile_log'],
    pdfTools: ['view_compiled_pdf_page', 'highlight_in_pdf'],
    settingsTools: ['get_project_settings', 'configure_editor_settings'],
    collaboratorTools: ['add_comment', 'add_review', 'list_history'],
    webTools: ['web_search', 'web_fetch'],
    connectorTools: ['mcp__docs__search', 'search_connector_tools', 'read_connector_result'],
  }

  it('follows the site admin switch of each group, for that group only', () => {
    for (const off of Object.keys(GROUPS)) {
      const run = { switches: { [off]: false } }
      for (const [group, names] of Object.entries(GROUPS)) {
        for (const name of names) {
          assert.equal(runPermitsTool(name, run), group !== off, `${name}, ${off} off`)
        }
      }
    }
  })

  it('has a switch for every tool the chat offers', () => {
    const names = new AiAssistTools().getToolSpecs().map(spec => spec.name)
    assert.ok(names.length > 20)
    for (const name of names) {
      assert.ok(TOOL_GROUP_KEYS.includes(toolGroupOf(name)), name)
    }
  })

  it('refuses every group when AI is off, whatever the group switches say', () => {
    const switches = { ai: false, ...Object.fromEntries(TOOL_GROUP_KEYS.map(key => [key, true])) }
    for (const name of Object.values(GROUPS).flat()) {
      assert.equal(runPermitsTool(name, { switches }), false, name)
    }
  })

  it('does not let a switch give a Reviewer or a fix run more tools', () => {
    const switches = { editingTools: true, compileTools: true }
    assert.equal(runPermitsTool('edit_file', { reviewOnly: true, switches }), false)
    assert.equal(runPermitsTool('compile_project', { source: 'suggest-fix', switches }), false)
  })

  it('says when an admin turned the tool off', () => {
    const run = { switches: { pdfTools: false } }
    assert.match(toolRefusal('highlight_in_pdf', run).error, /site admin turned this tool off/)
    assert.match(toolRefusal('add_review', run).error, /not available for this run/)
  })

  it('leaves a Reviewer the tracked changes, not the edits', () => {
    const run = { reviewOnly: true }
    for (const name of ['edit_file', 'create_file', 'configure_compiler_settings', 'compile_project']) {
      assert.equal(runPermitsTool(name, run), false, name)
    }
    assert.equal(runPermitsTool('add_review', run), true)
    assert.equal(runPermitsTool('read_file', run), true)
  })

  it('refuses every tool outside the fix tool set for a suggest-fix run', () => {
    const run = { source: 'suggest-fix' }
    assert.equal(runPermitsTool('edit_file', run), true)
    for (const name of ['compile_project', 'create_file', 'add_comment', 'list_history']) {
      assert.equal(runPermitsTool(name, run), false, name)
    }
  })
})
