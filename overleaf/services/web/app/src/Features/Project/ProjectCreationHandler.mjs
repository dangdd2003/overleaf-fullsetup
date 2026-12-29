import OError from '@overleaf/o-error'
import metrics from '@overleaf/metrics'
import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import mongodb from 'mongodb-legacy'
import Features from '../../infrastructure/Features.mjs'
import { Project } from '../../models/Project.mjs'
import { Folder } from '../../models/Folder.mjs'
import ProjectEntityUpdateHandler from './ProjectEntityUpdateHandler.mjs'
import ProjectDetailsHandler from './ProjectDetailsHandler.mjs'
import HistoryManager from '../History/HistoryManager.mjs'
import { User } from '../../models/User.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { callbackify } from 'node:util'
import _ from 'lodash'
import AnalyticsManager from '../Analytics/AnalyticsManager.mjs'
import TpdsUpdateSender from '../ThirdPartyDataStore/TpdsUpdateSender.mjs'
import Modules from '../../infrastructure/Modules.mjs'
import SplitTestHandler from '../SplitTests/SplitTestHandler.mjs'
import SplitTestUserGetter from '../SplitTests/SplitTestUserGetter.mjs'
import ClsiCacheManager from '../Compile/ClsiCacheManager.mjs'
import crypto from 'node:crypto'
import { getTypstVersion } from '../Compile/TypstAccess.mjs'

const { ObjectId } = mongodb

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
]

const templateProjectDir = Features.hasFeature('saas')
  ? 'example-project'
  : 'example-project-sp'

async function createBlankProject(
  ownerId,
  projectName,
  attributes = {},
  options
) {
  const isImport = attributes && attributes.overleaf
  const project = await _createBlankProject(
    ownerId,
    projectName,
    attributes,
    options
  )
  const segmentation = _.pick(attributes, [
    'fromV1TemplateId',
    'fromV1TemplateVersionId',
  ])
  Object.assign(segmentation, attributes.segmentation)
  segmentation.projectId = project._id
  if (isImport) {
    AnalyticsManager.recordEventForUserInBackground(
      ownerId,
      'project-imported',
      segmentation
    )
  } else {
    AnalyticsManager.recordEventForUserInBackground(
      ownerId,
      'project-created',
      segmentation
    )
  }
  return project
}

async function createProjectFromSnippet(
  ownerId,
  projectName,
  docLines,
  filename
) {
  const project = await _createBlankProject(ownerId, projectName)
  AnalyticsManager.recordEventForUserInBackground(ownerId, 'project-created', {
    projectId: project._id,
  })
  await _createRootDoc(project, ownerId, docLines, filename)
  return project
}

async function createBasicProject(ownerId, projectName) {
  const project = await _createBlankProject(ownerId, projectName)

  const docLines = await _buildTemplate('mainbasic.tex', ownerId, projectName)
  await _createRootDoc(project, ownerId, docLines)

  AnalyticsManager.recordEventForUserInBackground(ownerId, 'project-created', {
    projectId: project._id,
  })

  return project
}

// Set at creation, so the main file (main.typ) finds the compiler in place
function typstAttributes() {
  return { compiler: 'typst', typstVersion: getTypstVersion() }
}

async function createBasicTypstProject(ownerId, projectName) {
  const project = await _createBlankProject(
    ownerId,
    projectName,
    typstAttributes()
  )

  const docLines = await _buildTemplate('mainbasic.typ', ownerId, projectName)
  await _createRootDoc(project, ownerId, docLines, 'main.typ')

  AnalyticsManager.recordEventForUserInBackground(ownerId, 'project-created', {
    projectId: project._id,
  })

  return project
}

function hashProjectContent({ fileEntries, docEntries }) {
  const entries = []
  for (const {
    path,
    file: { hash },
  } of fileEntries) {
    entries.push(`${path}:${hash}`)
  }
  for (const { path, docLines } of docEntries) {
    entries.push(`${path}:${docLines}`)
  }
  entries.sort()
  const hash = crypto.createHash('sha256')
  for (const item of entries) {
    hash.update(item)
  }
  return hash.digest('hex')
}

// one per example, by the name of its main file
const exampleProjectContentHashes = new Map()

async function populateClsiCacheForExampleProject(
  ownerId,
  project,
  fileEntries,
  docEntries
) {
  const hash = hashProjectContent({ fileEntries, docEntries })
  const mainName = docEntries[0].path
  const knownHash = exampleProjectContentHashes.get(mainName)
  if (knownHash && knownHash !== hash) {
    // We need a stable identifier for example projects. Otherwise we will
    // generate a lot of cruft in clsi-cache/GCS.
    const err = new Error('example project content is not static')
    logger.error({ err }, err.message)
    return
  }
  exampleProjectContentHashes.set(mainName, hash)

  const templateVersionId = `example-project-${hash}`
  const { _id: projectId, imageName } = project
  const found = await ClsiCacheManager.prepareClsiCache(projectId, ownerId, {
    templateVersionId,
    imageName: imageName && path.basename(imageName),
  }).catch(err => {
    logger.error(
      { err, templateVersionId, projectId },
      'failed to prepare clsi-cache from example project'
    )
    return undefined
  })
  if (found === false) {
    ClsiCacheManager.createTemplateClsiCache({
      templateVersionId,
      project,
      fileEntries,
      docEntries,
    }).catch(err => {
      logger.error(
        { err, templateVersionId },
        'failed to create example project clsi-cache'
      )
    })
  }
  return projectId
}

async function createExampleProject(ownerId, projectName, attributes = {}) {
  return await _createExampleProject(ownerId, projectName, attributes, {
    mainTemplate: `${templateProjectDir}/main.tex`,
    mainName: 'main.tex',
  })
}

async function createExampleTypstProject(ownerId, projectName) {
  return await _createExampleProject(ownerId, projectName, typstAttributes(), {
    mainTemplate: 'example-project-typst/main.typ',
    mainName: 'main.typ',
  })
}

async function _createExampleProject(ownerId, projectName, attributes, main) {
  const project = await _createBlankProject(ownerId, projectName, attributes)

  const { fileEntries, docEntries } = await _addExampleProjectFiles(
    ownerId,
    projectName,
    project,
    main
  )
  await populateClsiCacheForExampleProject(
    ownerId,
    project,
    fileEntries,
    docEntries
  )

  AnalyticsManager.recordEventForUserInBackground(ownerId, 'project-created', {
    projectId: project._id,
  })

  return project
}

async function _addExampleProjectFiles(
  ownerId,
  projectName,
  project,
  { mainTemplate, mainName }
) {
  const mainDocLines = await _buildTemplate(mainTemplate, ownerId, projectName)
  const rootDoc = await _createRootDoc(project, ownerId, mainDocLines, mainName)

  const bibDocLines = await _buildTemplate(
    `${templateProjectDir}/sample.bib`,
    ownerId,
    projectName
  )
  const bibDoc = await ProjectEntityUpdateHandler.promises.addDoc(
    project._id,
    project.rootFolder[0]._id,
    'sample.bib',
    bibDocLines,
    ownerId,
    null
  )

  const frogPath = path.join(
    import.meta.dirname,
    `/../../../templates/project_files/${templateProjectDir}/frog.jpg`
  )
  const { fileRef } = await ProjectEntityUpdateHandler.promises.addFile(
    project._id,
    project.rootFolder[0]._id,
    'frog.jpg',
    frogPath,
    null,
    ownerId,
    null
  )
  return {
    fileEntries: [{ path: fileRef.name, file: fileRef }],
    docEntries: [
      { path: mainName, doc: rootDoc, docLines: mainDocLines.join('\n') },
      { path: 'sample.bib', doc: bibDoc, docLines: bibDocLines.join('\n') },
    ],
  }
}

async function _createBlankProject(
  ownerId,
  projectName,
  attributes = {},
  { skipCreatingInTPDS = false, skipCloudLink = false } = {}
) {
  metrics.inc('project-creation')
  const timer = new metrics.Timer('project-creation')
  await ProjectDetailsHandler.promises.validateProjectName(projectName)

  const rootFolder = new Folder({ name: 'rootFolder' })

  attributes.lastUpdatedBy = attributes.owner_ref = new ObjectId(ownerId)
  attributes.name = projectName
  const project = new Project(attributes)

  // Initialise the history unless the caller has overridden it in the attributes
  // (to allow scripted creation of projects without full project history)
  if (project.overleaf.history.id == null && !attributes.overleaf) {
    const historyId = await HistoryManager.promises.initializeProject(
      project._id
    )
    if (historyId != null) {
      project.overleaf.history.id = historyId
    }
  }

  // All the projects are initialised with Full Project History. This property
  // is still set for backwards compatibility: Server Pro requires all projects
  // have it set to `true` since SP 4.0
  project.overleaf.history.display = true

  if (Settings.currentImageName) {
    // avoid clobbering any imageName already set in attributes (e.g. importedImageName)
    if (!project.imageName) {
      project.imageName = Settings.currentImageName
    }
  }
  project.rootFolder[0] = rootFolder
  const user = await User.findById(ownerId, {
    'ace.spellCheckLanguage': 1,
    _id: 1,
    ...SplitTestUserGetter.getProjection('history-ranges-support'),
  })
  project.spellCheckLanguage = user.ace.spellCheckLanguage
  const historyRangesSupportAssignment =
    await SplitTestHandler.promises.getAssignmentForMongoUser(
      user,
      'history-ranges-support'
    )
  if (historyRangesSupportAssignment.variant === 'enabled') {
    project.overleaf.history.rangesSupportEnabled = true
  }

  if (attributes.isDebugCopyOf) {
    project.overleaf.isDebugCopyOf = new ObjectId(attributes.isDebugCopyOf)
  }

  await project.save()
  if (!skipCreatingInTPDS) {
    await TpdsUpdateSender.promises.createProject({
      projectId: project._id,
      projectName,
      ownerId,
      userId: ownerId,
    })
  }
  // Modules may link the new project, in the background so creation never waits
  if (!skipCloudLink) {
    Modules.promises.hooks
      .fire('projectCreated', String(project._id), String(ownerId))
      .catch(err => logger.warn({ err, projectId: project._id }, 'projectCreated hook failed'))
  }
  timer.done()
  return project
}

async function _createRootDoc(
  project,
  ownerId,
  docLines,
  filename = 'main.tex'
) {
  try {
    const { doc } = await ProjectEntityUpdateHandler.promises.addDoc(
      project._id,
      project.rootFolder[0]._id,
      filename,
      docLines,
      ownerId,
      null
    )
    await ProjectEntityUpdateHandler.promises.setRootDoc(project._id, doc._id)
    // update the rootDoc id on the project in memory
    // used to identify the rootResourcePath when doing an initial compile from history
    project.rootDoc_id = doc._id
    return doc
  } catch (error) {
    throw OError.tag(error, 'error adding root doc when creating project')
  }
}

// Inside a Typst string literal, a name is never read as markup or code
function typstString(value) {
  return `"${String(value).replace(/["\\]/g, '\\$&')}"`
}

async function _buildTemplate(templateName, userId, projectName) {
  const user = await User.findById(userId, 'first_name last_name')

  const templatePath = path.join(
    import.meta.dirname,
    `/../../../templates/project_files/${templateName}`
  )
  const template = fs.readFileSync(templatePath)
  const data = {
    project_name: projectName,
    user,
    year: new Date().getUTCFullYear(),
    month: MONTH_NAMES[new Date().getUTCMonth()],
    typst_string: typstString,
  }
  const output = _.template(template.toString())(data)
  return output.split('\n')
}

export default {
  createBlankProject: callbackify(createBlankProject),
  createProjectFromSnippet: callbackify(createProjectFromSnippet),
  createBasicProject: callbackify(createBasicProject),
  createBasicTypstProject: callbackify(createBasicTypstProject),
  createExampleProject: callbackify(createExampleProject),
  createExampleTypstProject: callbackify(createExampleTypstProject),
  promises: {
    createBlankProject,
    createProjectFromSnippet,
    createBasicProject,
    createBasicTypstProject,
    createExampleProject,
    createExampleTypstProject,
  },
}
