import { describe, it, beforeEach, vi } from 'vitest'
import { expect } from 'chai'
import fs from 'node:fs'
import path from 'node:path'
import logger from '@overleaf/logger'
import { fileURLToPath } from 'node:url'

const mockSetDocument = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock(
  '../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs',
  () => ({ default: { promises: { setDocument: mockSetDocument } } })
)

const mockProject = vi.hoisted(() => ({ track_changes: false }))
vi.mock('../../../../../app/src/Features/Project/ProjectGetter.mjs', () => ({
  default: { promises: { getProject: async () => mockProject } },
}))

const mockDocVersions = vi.hoisted(() => vi.fn())
vi.mock('../../../../../app/src/Features/Docstore/DocstoreManager.mjs', () => ({
  default: { promises: { getAllDocVersions: mockDocVersions } },
}))

const mockCompile = vi.hoisted(() => vi.fn(async () => ({ status: 'success' })))
vi.mock('../../../../../app/src/Features/Compile/CompileManager.mjs', () => ({
  default: { promises: { compile: mockCompile } },
}))

const mockAuth = vi.hoisted(() => ({
  canUserReadProject: vi.fn(async () => true),
  canUserWriteProjectContent: vi.fn(async () => true),
}))
vi.mock(
  '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs',
  () => ({ default: { promises: mockAuth } })
)

const mockFindById = vi.hoisted(() => vi.fn())
vi.mock('../../../../../app/src/models/User.mjs', () => ({
  User: { findById: mockFindById },
}))

const {
  assertProjectAccess,
  runInProjectScope,
  projectGateway,
  restoreUploadedFile,
} = await import(
  '../../../app/src/AgentProjectGateway.mjs'
)

const { default: EditorController } = await import(
  '../../../../../app/src/Features/Editor/EditorController.mjs'
)

const APP_SRC = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../app/src'
)
const USER = '012345678901234567890123'

describe('assertProjectAccess', function () {
  beforeEach(function () {
    mockAuth.canUserReadProject.mockReset().mockResolvedValue(true)
    mockAuth.canUserWriteProjectContent.mockReset().mockResolvedValue(true)
  })

  it('forwards the expected version through the authorized gateway', async function () {
    mockSetDocument.mockClear()
    await runInProjectScope({ projectId: 'p1', userId: USER }, () =>
      projectGateway.docUpdater.setDocument('p1', 'doc', USER, ['x'], 'ai-assist', 42)
    )
    expect(mockSetDocument.mock.calls[0]).to.deep.equal([
      'p1', 'doc', USER, ['x'], 'ai-assist', false, 42,
    ])
  })

  it.each([
    ['for everyone', true, true],
    ['for this user', { [USER]: true }, true],
    ['for someone else', { other: true }, false],
    ['for no one', false, false],
  ])('saves an edit as the user would, with track changes on %s', async function (_who, state, isTracked) {
    mockProject.track_changes = state
    mockSetDocument.mockClear()
    const result = await runInProjectScope({ projectId: 'p1', userId: USER }, () =>
      projectGateway.docUpdater.setDocument('p1', 'doc', USER, ['x'], 'ai-assist', 42)
    )
    mockProject.track_changes = false
    expect(mockSetDocument.mock.calls[0][5]).to.equal(isTracked)
    expect(result.isTracked).to.equal(isTracked)
  })

  it('gives the stored version of each document by its id', async function () {
    mockDocVersions.mockResolvedValue([{ _id: 'd1', version: 103, rev: 4 }])
    const versions = await runInProjectScope({ projectId: 'p1', userId: USER }, () =>
      projectGateway.docUpdater.getStoredVersions('p1')
    )
    expect([...versions]).to.deep.equal([['d1', 103]])
  })

  it('checks read and write through AuthorizationManager', async function () {
    await assertProjectAccess('p1', USER, 'read')
    await assertProjectAccess('p1', USER, 'write')
    expect(mockAuth.canUserReadProject.mock.calls[0].slice(0, 2)).to.deep.equal([USER, 'p1'])
    expect(mockAuth.canUserWriteProjectContent.mock.calls[0].slice(0, 2)).to.deep.equal([USER, 'p1'])
  })

  it('throws accessRevoked when the user lost access', async function () {
    mockAuth.canUserWriteProjectContent.mockResolvedValue(false)
    let caught
    try {
      await assertProjectAccess('p1', USER, 'write')
    } catch (err) {
      caught = err
    }
    expect(caught?.code).to.equal('accessRevoked')
  })

  it('lets a viewer compile, and refuses their edits', async function () {
    mockAuth.canUserWriteProjectContent.mockResolvedValue(false)
    mockSetDocument.mockClear()
    const scope = { projectId: 'p1', userId: USER }
    const info = vi.spyOn(logger, 'info').mockImplementation(() => {})
    const result = await runInProjectScope(scope, () =>
      projectGateway.compileManager.compile('p1', USER, {})
    )
    const logged = info.mock.calls.map(([fields]) => fields.op)
    info.mockRestore()
    expect(result.status).to.equal('success')
    expect(logged).to.deep.equal(['compile'])
    let caught
    try {
      await runInProjectScope(scope, () =>
        projectGateway.docUpdater.setDocument('p1', 'doc', USER, ['x'], 'ai-assist', 1)
      )
    } catch (err) {
      caught = err
    }
    expect(caught?.code).to.equal('accessRevoked')
    expect(mockSetDocument.mock.calls).to.have.length(0)
  })

  it('gives the query of the user, so callers can select fields and run it', async function () {
    const user = { ace: { theme: 'textmate' } }
    mockFindById.mockReturnValue({ select: () => ({ exec: async () => user }) })
    const found = await runInProjectScope({ projectId: 'p1', userId: USER }, () =>
      projectGateway.userModel.findById(USER).select('ace').exec()
    )
    expect(found).to.equal(user)
    // The rest of the account is not even loaded
    expect(mockFindById.mock.calls).to.deep.equal([[USER, { ace: 1 }]])
  })

  it('refuses a gateway read with no project scope', async function () {
    let caught
    try {
      await projectGateway.projectGetter.getProject('p1', {})
    } catch (err) {
      caught = err
    }
    expect(caught).to.be.an('error')
  })

  it('checks the project and the write access of every file change', async function () {
    const { promises } = projectGateway.editorController
    const changes = {
      mkdirp: promises.mkdirp,
      moveEntity: promises.moveEntity,
      renameEntity: promises.renameEntity,
      deleteEntityWithPath: promises.deleteEntityWithPath,
      renameSymbol: projectGateway.crossReferences.apply,
      restoreUploadedFile,
    }
    const codeOf = (change, projectId) =>
      runInProjectScope({ projectId: 'p1', userId: USER }, () =>
        change(projectId, 'x', {}, {}, {})
      ).then(
        () => 'done',
        err => err.code
      )
    for (const [name, change] of Object.entries(changes)) {
      expect(await codeOf(change, 'p2'), name).to.equal('accessRevoked')
    }
    mockAuth.canUserWriteProjectContent.mockResolvedValue(false)
    for (const [name, change] of Object.entries(changes)) {
      expect(await codeOf(change, 'p1'), name).to.equal('accessRevoked')
    }
  })

  it('gives core a path from the root, which it needs to create a file', async function () {
    const upsert = vi
      .spyOn(EditorController.promises, 'upsertDocWithPath')
      .mockResolvedValue({})
    await runInProjectScope({ projectId: 'p1', userId: USER }, () =>
      projectGateway.editorController.promises.upsertDocWithPath(
        'p1',
        'a.tex',
        ['x'],
        'ai-assist',
        USER
      )
    )
    expect(upsert.mock.calls).to.deep.equal([
      ['p1', '/a.tex', ['x'], 'ai-assist', USER],
    ])
    upsert.mockRestore()
  })

  it('refuses a gateway call for another project than the scope', async function () {
    let caught
    await runInProjectScope({ projectId: 'p1', userId: USER }, async () => {
      try {
        await projectGateway.projectGetter.getProject('p2', {})
      } catch (err) {
        caught = err
      }
    })
    expect(caught?.code).to.equal('accessRevoked')
  })
})

describe('import boundary', function () {
  const GUARDED = [
    path.join(APP_SRC, 'AiAssistTools.mjs'),
    path.join(APP_SRC, 'AiAssistWebTools.mjs'),
    path.join(APP_SRC, 'connectors', 'ConnectorRuntime.mjs'),
  ]
  // The PhiTeX and Typst switches are account-level, not project access. Keep
  // project reads and writes behind the gateway while allowing these modules.
  const ACCOUNT_ACCESS = /^(?:\.\.\/)+app\/src\/Features\/Compile\/(?:Phitex|Typst)Access\.mjs$/

  for (const file of GUARDED) {
    it(`${path.basename(file)} reaches project core only through the gateway`, function () {
      const source = fs.readFileSync(file, 'utf8')
      const specs = [
        ...source.matchAll(/(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g),
        ...source.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g),
      ].map(m => m[1])
      const direct = specs.filter(
        spec =>
          /(^|\/)app\/src\/Features\//.test(spec) && !ACCOUNT_ACCESS.test(spec)
      )
      expect(direct).to.deep.equal([])
    })
  }
})
