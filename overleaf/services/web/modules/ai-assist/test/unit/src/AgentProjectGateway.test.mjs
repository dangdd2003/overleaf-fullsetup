import { describe, it, beforeEach, afterEach, vi } from 'vitest'
import { expect } from 'chai'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import logger from '@overleaf/logger'

const mockSetDocument = vi.hoisted(() => vi.fn(async () => ({})))
vi.mock(
  '../../../../../app/src/Features/DocumentUpdater/DocumentUpdaterHandler.mjs',
  () => ({ default: { promises: { setDocument: mockSetDocument } } })
)

const mockAuth = vi.hoisted(() => ({
  canUserReadProject: vi.fn(async () => true),
  canUserWriteProjectContent: vi.fn(async () => true),
}))
vi.mock(
  '../../../../../app/src/Features/Authorization/AuthorizationManager.mjs',
  () => ({ default: { promises: mockAuth } })
)

const mockReview = vi.hoisted(() => ({
  listComments: vi.fn(async () => []),
  addComment: vi.fn(async () => ({ path: '/main.tex', startLine: 1, endLine: 1, text: 'x' })),
}))
vi.mock(
  '../../../../collaboration/app/src/ReviewService.mjs',
  () => {
    class ReviewError extends Error {
      constructor(code, message) {
        super(message)
        this.code = code
        this.name = 'ReviewError'
      }
    }
    return {
      ReviewError,
      listComments: (...args) => mockReview.listComments(...args),
      addComment: (...args) => mockReview.addComment(...args),
    }
  }
)

const {
  assertProjectAccess,
  runInProjectScope,
  projectGateway,
  ReviewError,
} = await import('../../../app/src/AgentProjectGateway.mjs')
const { ReviewError: ServiceReviewError } = await import(
  '../../../../collaboration/app/src/ReviewService.mjs'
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
      projectGateway.docUpdater.setDocument('p1', 'doc', USER, ['x'], 'ai-assist', false, 42)
    )
    expect(mockSetDocument.mock.calls[0]).to.deep.equal([
      'p1', 'doc', USER, ['x'], 'ai-assist', false, 42,
    ])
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

  it('refuses a gateway read with no project scope', async function () {
    let caught
    try {
      await projectGateway.projectGetter.getProject('p1', {})
    } catch (err) {
      caught = err
    }
    expect(caught).to.be.an('error')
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
  // Empty: nothing in these files may import core directly.
  const ALLOWED_EXCEPTIONS = []

  for (const file of GUARDED) {
    it(`${path.basename(file)} reaches core only through the gateway`, function () {
      const source = fs.readFileSync(file, 'utf8')
      const specs = [
        ...source.matchAll(/(?:import|export)[^'"]*?from\s+['"]([^'"]+)['"]/g),
        ...source.matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g),
      ].map(m => m[1])
      const direct = specs.filter(
        spec =>
          /(^|\/)app\/src\/Features\//.test(spec) &&
          !ALLOWED_EXCEPTIONS.includes(spec)
      )
      expect(direct).to.deep.equal([])
    })
  }
})

describe('review service gateway', function () {
  let infoSpy
  const MUTATION_LOG = 'ai-assist project mutation'
  const mutationLines = () =>
    infoSpy.mock.calls.filter(call => call[1] === MUTATION_LOG)

  beforeEach(function () {
    mockAuth.canUserReadProject.mockReset().mockResolvedValue(true)
    mockAuth.canUserWriteProjectContent.mockReset().mockResolvedValue(true)
    mockReview.listComments.mockClear()
    mockReview.addComment.mockClear()
    infoSpy = vi.spyOn(logger, 'info').mockImplementation(() => {})
  })

  afterEach(function () {
    infoSpy.mockRestore()
  })

  it('lists comments as the user in the scope', async function () {
    await runInProjectScope({ projectId: 'p1', userId: USER }, () =>
      projectGateway.reviewService.listComments('p1', 'main.tex')
    )
    expect(mockReview.listComments.mock.calls[0]).to.deep.equal([
      { projectId: 'p1', userId: USER, path: 'main.tex' },
    ])
  })

  it('adds comments as the user in the scope, whatever userId the caller names', async function () {
    await runInProjectScope({ projectId: 'p1', userId: USER }, () =>
      projectGateway.reviewService.addComment('p1', {
        path: 'main.tex',
        startLine: 1,
        endLine: 1,
        oldText: 'x',
        comment: 'c',
        userId: '999999999999999999999999',
      })
    )
    const [sent] = mockReview.addComment.mock.calls[0]
    expect(sent.userId).to.equal(USER)
    expect(sent.projectId).to.equal('p1')
  })

  it('refuses another project with accessRevoked', async function () {
    let listErr
    let addErr
    await runInProjectScope({ projectId: 'p1', userId: USER }, async () => {
      try {
        await projectGateway.reviewService.listComments('p2')
      } catch (err) {
        listErr = err
      }
      try {
        await projectGateway.reviewService.addComment('p2', { path: 'a.tex' })
      } catch (err) {
        addErr = err
      }
    })
    expect(listErr?.code).to.equal('accessRevoked')
    expect(addErr?.code).to.equal('accessRevoked')
    expect(mockReview.listComments.mock.calls).to.have.lengthOf(0)
    expect(mockReview.addComment.mock.calls).to.have.lengthOf(0)
  })

  it('throws when called with no project scope', async function () {
    let caught
    try {
      await projectGateway.reviewService.listComments('p1')
    } catch (err) {
      caught = err
    }
    expect(caught).to.be.an('error')
    expect(mockReview.listComments.mock.calls).to.have.lengthOf(0)
  })

  it('logs one mutation line for an added comment', async function () {
    mockReview.addComment.mockResolvedValueOnce({
      path: 'main.tex',
      startLine: 1,
      endLine: 1,
      text: 'x',
    })
    await runInProjectScope({ projectId: 'p1', userId: USER, runId: 'r1' }, () =>
      projectGateway.reviewService.addComment('p1', {
        path: 'main.tex',
        startLine: 1,
        endLine: 1,
        oldText: 'x',
        comment: 'c',
      })
    )
    expect(mutationLines()).to.have.lengthOf(1)
    expect(mutationLines()[0][0]).to.include({
      op: 'addComment',
      path: 'main.tex',
      projectId: 'p1',
      userId: USER,
      runId: 'r1',
    })
  })

  it('logs no mutation when the service rejects the comment', async function () {
    mockReview.addComment.mockRejectedValueOnce(new Error('Document not found'))
    let caught
    await runInProjectScope({ projectId: 'p1', userId: USER }, async () => {
      try {
        await projectGateway.reviewService.addComment('p1', { path: 'x.tex' })
      } catch (err) {
        caught = err
      }
    })
    expect(caught?.message).to.equal('Document not found')
    expect(mutationLines()).to.have.lengthOf(0)
  })

  it('logs no mutation when listing comments', async function () {
    await runInProjectScope({ projectId: 'p1', userId: USER }, () =>
      projectGateway.reviewService.listComments('p1')
    )
    expect(mutationLines()).to.have.lengthOf(0)
  })

  it('re-exports ReviewError from the review service', function () {
    expect(ReviewError).to.equal(ServiceReviewError)
  })
})
