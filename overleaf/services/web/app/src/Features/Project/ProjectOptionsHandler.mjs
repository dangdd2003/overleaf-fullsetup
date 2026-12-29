import { Project } from '../../models/Project.mjs'
import settings from '@overleaf/settings'
import { callbackify } from 'node:util'
import { db, ObjectId } from '../../infrastructure/mongodb.mjs'
import { getTypstVersion } from '../Compile/TypstAccess.mjs'
import Errors from '../Errors/Errors.js'
import mongodb from 'mongodb-legacy'
import OError from '@overleaf/o-error'

const { ReturnDocument } = mongodb

const ProjectOptionsHandler = {
  /**
   * @param {string} compiler
   * @return {string}
   */
  normalizeCompiler(compiler) {
    compiler = compiler.toLowerCase()
    if (!settings.safeCompilers.includes(compiler)) {
      throw new OError('invalid compiler', { compiler })
    }
    return compiler
  },

  async setCompiler(projectId, compiler) {
    if (!compiler) {
      return
    }
    compiler = ProjectOptionsHandler.normalizeCompiler(compiler)
    const conditions = { _id: projectId }
    const update = { compiler }
    if (compiler === 'typst') {
      // remember the LaTeX compiler for when the main file is LaTeX again
      const project = await Project.findOne(conditions, {
        compiler: 1,
        typstVersion: 1,
      })
        .lean()
        .exec()
      if (project?.compiler && project.compiler !== 'typst') {
        update.latexCompiler = project.compiler
      }
      // stays when the server gets a newer one, as the TeX Live version does
      update.typstVersion = getTypstVersion(project)
    }
    return Project.updateOne(conditions, update, {})
  },

  /**
   * @param {string} imageName
   * @return {string | undefined}
   */
  normalizeImageName(imageName) {
    if (!imageName || !Array.isArray(settings.allowedImageNames)) {
      return undefined
    }
    imageName = imageName.toLowerCase()
    const isAllowed = settings.allowedImageNames.find(
      allowed => imageName === allowed.imageName
    )
    if (!isAllowed) {
      // a client-chosen value the deployment does not allow is a bad request (400)
      throw new Errors.InvalidError('invalid imageName', { imageName })
    }
    return settings.imageRoot
      ? settings.imageRoot + '/' + imageName
      : imageName
  },

  async setImageName(projectId, imageName) {
    imageName = ProjectOptionsHandler.normalizeImageName(imageName)
    if (!imageName) {
      return
    }
    const conditions = { _id: projectId }
    const update = { imageName }
    return Project.updateOne(conditions, update, {})
  },

  async setTypstVersion(projectId, typstVersion) {
    if (!settings.typstVersions.includes(typstVersion)) {
      throw new Errors.InvalidError('invalid typstVersion', { typstVersion })
    }
    return Project.updateOne({ _id: projectId }, { typstVersion }, {})
  },

  async setPng2pdf(projectId, png2pdf) {
    const conditions = { _id: projectId }
    const update = { png2pdf: Boolean(png2pdf) }
    return Project.updateOne(conditions, update, {})
  },

  async setSpellCheckLanguage(projectId, languageCode) {
    if (!Array.isArray(settings.languages)) {
      return
    }
    const language = settings.languages.find(
      language => language.code === languageCode
    )
    if (languageCode && !language) {
      throw new OError('invalid languageCode', { languageCode })
    }
    const conditions = { _id: projectId }
    const update = { spellCheckLanguage: languageCode }
    return Project.updateOne(conditions, update, {})
  },

  async setBrandVariationId(projectId, brandVariationId) {
    if (!brandVariationId) {
      return
    }
    const conditions = { _id: projectId }
    const update = { brandVariationId }
    return Project.updateOne(conditions, update, {})
  },

  async unsetBrandVariationId(projectId) {
    const conditions = { _id: projectId }
    const update = { $unset: { brandVariationId: 1 } }
    return Project.updateOne(conditions, update, {})
  },

  async setHistoryRangesSupport(projectId, enabled) {
    const conditions = { _id: new ObjectId(projectId) }
    const update = {
      $set: { 'overleaf.history.rangesSupportEnabled': enabled },
    }
    // NOTE: Updating the Mongoose model with the same query doesn't work. Maybe
    // because rangesSupportEnabled is not part of the schema?
    return db.projects.updateOne(conditions, update)
  },

  async setOTMigrationStage(projectId, nextStage) {
    const project = await db.projects.findOneAndUpdate(
      { _id: new ObjectId(projectId) },
      // Use $max to ensure that we never downgrade the migration stage.
      { $max: { 'overleaf.history.otMigrationStage': nextStage } },
      {
        returnDocument: ReturnDocument.AFTER,
        projection: { 'overleaf.history.otMigrationStage': 1 },
      }
    )
    if (!project) throw new Errors.NotFoundError('project does not exist')
    const { otMigrationStage } = project.overleaf.history
    return { otMigrationStage }
  },

  async setReferenceFormat(projectId, newReferenceFormat) {
    if (!newReferenceFormat) {
      return
    }
    const conditions = { _id: projectId }
    const update = { referenceFormat: newReferenceFormat }
    return Project.updateOne(conditions, update, {})
  },
}

export default {
  setCompiler: callbackify(ProjectOptionsHandler.setCompiler),
  setImageName: callbackify(ProjectOptionsHandler.setImageName),
  setTypstVersion: callbackify(ProjectOptionsHandler.setTypstVersion),
  setPng2pdf: callbackify(ProjectOptionsHandler.setPng2pdf),
  setSpellCheckLanguage: callbackify(
    ProjectOptionsHandler.setSpellCheckLanguage
  ),
  setBrandVariationId: callbackify(ProjectOptionsHandler.setBrandVariationId),
  unsetBrandVariationId: callbackify(
    ProjectOptionsHandler.unsetBrandVariationId
  ),
  setHistoryRangesSupport: callbackify(
    ProjectOptionsHandler.setHistoryRangesSupport
  ),
  setReferenceFormat: callbackify(ProjectOptionsHandler.setReferenceFormat),
  promises: ProjectOptionsHandler,
}
