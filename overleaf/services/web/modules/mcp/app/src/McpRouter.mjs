import Settings from '@overleaf/settings'
import Errors from '../../../../app/src/Features/Errors/Errors.js'
import { requireMcpAuth } from './McpAuthMiddleware.mjs'
import {
  blockMcpRestrictedUser,
  requireMcpProjectRead,
  requireMcpProjectSettingsWrite,
  requireMcpProjectWrite,
} from './McpAuthorizationMiddleware.mjs'
import McpProjectsController from './McpProjectsController.mjs'
import McpProfileController from './McpProfileController.mjs'
import McpFilesController from './McpFilesController.mjs'
import McpCompileController from './McpCompileController.mjs'
import McpHistoryController from './McpHistoryController.mjs'
import McpReviewingController from './McpReviewingController.mjs'
import McpTagsController from './McpTagsController.mjs'
import McpOpenApiController from './McpOpenApiController.mjs'
import McpErrors from './McpErrors.mjs'
import { requireToolGroup } from './McpToolGroup.mjs'
import { getMcpRateLimiters, mcpRateLimited, rateLimitGate } from './McpRateLimit.mjs'

/**
 * Wrap an async MCP route handler so a thrown manager error becomes a proper
 * McpErrors envelope instead of an Express 500 with a stack trace.
 *
 * Domain rejections (a blocked or over-long file name, a name already in use)
 * and malformed ids are reported as the client error they are. Anything else
 * is an upstream failure and is logged.
 */
function mcpHandler(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res, next)
    } catch (err) {
      if (res.headersSent) {
        return
      }
      if (
        err instanceof Errors.NotFoundError ||
        err?.name === 'CastError' ||
        err?.name === 'BSONError'
      ) {
        return McpErrors.send(res, McpErrors.CODES.NOT_FOUND)
      }
      if (err instanceof Errors.InvalidNameError) {
        return McpErrors.send(res, McpErrors.CODES.VALIDATION, err.message)
      }
      if (err instanceof Errors.DuplicateNameError) {
        return McpErrors.send(res, McpErrors.CODES.CONFLICT, err.message)
      }
      return McpErrors.sendInternal(res, err, {
        route: req.route?.path,
        mcpUserId: req.mcpUserId,
      })
    }
  }
}

const McpRouter = {
  apply(webRouter, privateApiRouter, publicApiRouter) {
    if (!Settings.enableMcp) {
      return
    }

    // Register on `publicApiRouter` (no session, no csurf, JSON error
    // handling), mirroring how git-bridge registers its `/api/v0/*` routes.
    // A cookieless `Authorization: Bearer` client would otherwise be blocked
    // by the global csurf middleware on `webRouter` for every write route.
    const router = publicApiRouter

    // The per-IP budget is checked before authentication in the request guard
    // (McpRequestGuard.mjs, mounted ahead of the body parsers). This is the
    // per-token budget, applied after authentication on protected endpoints.
    const tokenRateLimit = rateLimitGate(getMcpRateLimiters().token, {
      getUserId: req => req.mcpTokenId,
      respond: mcpRateLimited,
    })
    function requireMcpAuthWithRateLimit(req, res, next) {
      return requireMcpAuth(req, res, () => tokenRateLimit(req, res, next))
    }
    Object.defineProperty(requireMcpAuthWithRateLimit, 'name', {
      value: 'requireMcpAuth',
    })

    router.get(
      '/api/v0/mcp/openapi.json',
      McpOpenApiController.getSpec
    )

    // Each route names the tool group whose admin switch covers it.
    router.get(
      '/api/v0/mcp/projects',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      mcpHandler(McpProjectsController.listProjects)
    )
    // No tool group: the MCP service also checks a token's validity here
    router.get(
      '/api/v0/mcp/profile',
      requireMcpAuthWithRateLimit,
      mcpHandler(McpProfileController.getProfile)
    )
    router.post(
      '/api/v0/mcp/projects',
      requireMcpAuthWithRateLimit,
      requireToolGroup('projectTools'),
      mcpHandler(McpProjectsController.createProject)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      requireMcpProjectRead,
      mcpHandler(McpProjectsController.getProject)
    )
    router.patch(
      '/api/v0/mcp/projects/:projectId/settings',
      requireMcpAuthWithRateLimit,
      requireToolGroup('settingsTools'),
      requireMcpProjectSettingsWrite,
      mcpHandler(McpProjectsController.updateSettings)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/status',
      requireMcpAuthWithRateLimit,
      requireToolGroup('projectTools'),
      requireMcpProjectRead,
      mcpHandler(McpProjectsController.setStatus)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/copy',
      requireMcpAuthWithRateLimit,
      requireToolGroup('projectTools'),
      requireMcpProjectRead,
      mcpHandler(McpProjectsController.copyProject)
    )
    router.delete(
      '/api/v0/mcp/projects/:projectId',
      requireMcpAuthWithRateLimit,
      requireToolGroup('projectTools'),
      requireMcpProjectRead,
      mcpHandler(McpProjectsController.deleteProject)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/tree',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      requireMcpProjectRead,
      mcpHandler(McpFilesController.getTree)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/search',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      requireMcpProjectRead,
      mcpHandler(McpFilesController.searchFiles)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/doc',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      requireMcpProjectRead,
      mcpHandler(McpFilesController.getDoc)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/docs/read',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      requireMcpProjectRead,
      mcpHandler(McpFilesController.readDocs)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/doc',
      requireMcpAuthWithRateLimit,
      requireToolGroup('editingTools'),
      requireMcpProjectWrite,
      mcpHandler(McpFilesController.writeDoc)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/folder',
      requireMcpAuthWithRateLimit,
      requireToolGroup('editingTools'),
      requireMcpProjectWrite,
      mcpHandler(McpFilesController.createFolder)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/file',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      requireMcpProjectRead,
      mcpHandler(McpFilesController.downloadFile)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/file',
      requireMcpAuthWithRateLimit,
      requireToolGroup('editingTools'),
      requireMcpProjectWrite,
      mcpHandler(McpFilesController.uploadFile)
    )
    router.delete(
      '/api/v0/mcp/projects/:projectId/file',
      requireMcpAuthWithRateLimit,
      requireToolGroup('editingTools'),
      requireMcpProjectWrite,
      mcpHandler(McpFilesController.deleteEntity)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/move',
      requireMcpAuthWithRateLimit,
      requireToolGroup('editingTools'),
      requireMcpProjectWrite,
      mcpHandler(McpFilesController.moveEntity)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/zip',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      requireMcpProjectRead,
      mcpHandler(McpFilesController.downloadProjectZip)
    )
    router.get(
      '/api/v0/mcp/projects-zip',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      mcpHandler(McpFilesController.downloadMultipleProjectsZip)
    )
    router.post(
      '/api/v0/mcp/projects-zip',
      requireMcpAuthWithRateLimit,
      requireToolGroup('readingTools'),
      mcpHandler(McpFilesController.downloadMultipleProjectsZip)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/compile',
      requireMcpAuthWithRateLimit,
      requireToolGroup('compileTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.compile)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/compile/log',
      requireMcpAuthWithRateLimit,
      requireToolGroup('compileTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.getLog)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/compile/diagnostics',
      requireMcpAuthWithRateLimit,
      requireToolGroup('compileTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.getDiagnostics)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/compile/pdf',
      requireMcpAuthWithRateLimit,
      requireToolGroup('pdfTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.getPdf)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/compile/pdf-page',
      requireMcpAuthWithRateLimit,
      requireToolGroup('pdfTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.getPdfPage)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/compile/pdf-overview',
      requireMcpAuthWithRateLimit,
      requireToolGroup('pdfTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.getPdfOverview)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/compile/pdf-search',
      requireMcpAuthWithRateLimit,
      requireToolGroup('pdfTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.searchPdf)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/compile/clean',
      requireMcpAuthWithRateLimit,
      requireToolGroup('compileTools'),
      requireMcpProjectWrite,
      mcpHandler(McpCompileController.clean)
    )
    // Deprecated name for compile/clean, still served for older MCP services.
    router.post(
      '/api/v0/mcp/projects/:projectId/compile/clear-cache',
      requireMcpAuthWithRateLimit,
      requireToolGroup('compileTools'),
      requireMcpProjectWrite,
      mcpHandler(McpCompileController.clearCache)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/compile/pdf-diff',
      requireMcpAuthWithRateLimit,
      requireToolGroup('pdfTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.getPdfDiff)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/compile/pdf-block',
      requireMcpAuthWithRateLimit,
      requireToolGroup('pdfTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.getPdfBlock)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/wordcount',
      requireMcpAuthWithRateLimit,
      requireToolGroup('compileTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.wordCount)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/synctex',
      requireMcpAuthWithRateLimit,
      requireToolGroup('pdfTools'),
      requireMcpProjectRead,
      mcpHandler(McpCompileController.synctex)
    )

    router.get(
      '/api/v0/mcp/projects/:projectId/history',
      requireMcpAuthWithRateLimit,
      requireToolGroup('collaboratorTools'),
      requireMcpProjectRead,
      blockMcpRestrictedUser,
      mcpHandler(McpHistoryController.listHistory)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/history/diff',
      requireMcpAuthWithRateLimit,
      requireToolGroup('collaboratorTools'),
      requireMcpProjectRead,
      blockMcpRestrictedUser,
      mcpHandler(McpHistoryController.getDiff)
    )

    // Reviewers may comment and suggest, so these ask for read access here;
    // the services check the rest, as the review panel's routes do.
    router.get(
      '/api/v0/mcp/projects/:projectId/comments',
      requireMcpAuthWithRateLimit,
      requireToolGroup('collaboratorTools'),
      requireMcpProjectRead,
      mcpHandler(McpReviewingController.listComments)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/comments',
      requireMcpAuthWithRateLimit,
      requireToolGroup('collaboratorTools'),
      requireMcpProjectRead,
      mcpHandler(McpReviewingController.addComment)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/comments/:threadId/reply',
      requireMcpAuthWithRateLimit,
      requireToolGroup('collaboratorTools'),
      requireMcpProjectRead,
      mcpHandler(McpReviewingController.replyToComment)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/comments/:threadId/resolve',
      requireMcpAuthWithRateLimit,
      requireToolGroup('collaboratorTools'),
      requireMcpProjectRead,
      mcpHandler(McpReviewingController.resolveComment)
    )
    router.get(
      '/api/v0/mcp/projects/:projectId/reviews',
      requireMcpAuthWithRateLimit,
      requireToolGroup('collaboratorTools'),
      requireMcpProjectRead,
      mcpHandler(McpReviewingController.listReviews)
    )
    router.post(
      '/api/v0/mcp/projects/:projectId/reviews',
      requireMcpAuthWithRateLimit,
      requireToolGroup('collaboratorTools'),
      requireMcpProjectRead,
      mcpHandler(McpReviewingController.addReview)
    )

    // Tags belong to the caller, so there is no project-level guard here.
    router.get(
      '/api/v0/mcp/tags',
      requireMcpAuthWithRateLimit,
      requireToolGroup('tagTools'),
      mcpHandler(McpTagsController.listTags)
    )
    router.post(
      '/api/v0/mcp/tags',
      requireMcpAuthWithRateLimit,
      requireToolGroup('tagTools'),
      mcpHandler(McpTagsController.createTag)
    )
    router.patch(
      '/api/v0/mcp/tags/:tagId',
      requireMcpAuthWithRateLimit,
      requireToolGroup('tagTools'),
      mcpHandler(McpTagsController.updateTag)
    )
    router.delete(
      '/api/v0/mcp/tags/:tagId',
      requireMcpAuthWithRateLimit,
      requireToolGroup('tagTools'),
      mcpHandler(McpTagsController.deleteTag)
    )
    router.post(
      '/api/v0/mcp/tags/:tagId/projects',
      requireMcpAuthWithRateLimit,
      requireToolGroup('tagTools'),
      mcpHandler(McpTagsController.addProjects)
    )
    router.post(
      '/api/v0/mcp/tags/:tagId/projects/remove',
      requireMcpAuthWithRateLimit,
      requireToolGroup('tagTools'),
      mcpHandler(McpTagsController.removeProjects)
    )
  },
}

export default McpRouter
export { mcpHandler }
