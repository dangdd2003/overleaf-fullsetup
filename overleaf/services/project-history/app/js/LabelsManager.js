import logger from '@overleaf/logger'
import OError from '@overleaf/o-error'
import { db, ObjectId } from './mongodb.js'
import * as HistoryStoreManager from './HistoryStoreManager.js'
import * as UpdatesProcessor from './UpdatesProcessor.js'
import * as WebApiManager from './WebApiManager.js'

// Automatic labels kept per project
const MAX_AUTOMATIC_LABELS = 20

export function cloneLabels(sourceProjectId, targetProjectId, callback) {
  db.projectHistoryLabels
    .find({ project_id: new ObjectId(sourceProjectId) })
    .project({ _id: 0, project_id: 0 })
    .toArray((err, labels) => {
      if (err) return callback(OError.tag(err))
      if (labels.length === 0) return callback()
      db.projectHistoryLabels.insertMany(
        labels.map(label => ({
          ...label,
          project_id: new ObjectId(targetProjectId),
        })),
        err => {
          if (err) return callback(OError.tag(err))
          callback()
        }
      )
    })
}

export function getLabels(projectId, callback) {
  _toObjectId(projectId, function (error, projectId) {
    if (error) {
      return callback(OError.tag(error))
    }
    db.projectHistoryLabels
      .find({ project_id: new ObjectId(projectId) })
      .toArray(function (error, labels) {
        if (error) {
          return callback(OError.tag(error))
        }
        const formattedLabels = labels.map(_formatLabel)
        callback(null, formattedLabels)
      })
  })
}

export function createLabel(
  projectId,
  userId,
  version,
  comment,
  createdAt,
  shouldValidateExists,
  automatic,
  callback
) {
  const validateVersionExists = function (callback) {
    if (shouldValidateExists === false) {
      callback()
    } else {
      _validateChunkExistsForVersion(projectId.toString(), version, callback)
    }
  }

  _toObjectId(projectId, userId, function (error, projectId, userId) {
    if (error) {
      return callback(OError.tag(error))
    }
    validateVersionExists(function (error) {
      if (error) {
        return callback(OError.tag(error))
      }

      createdAt = createdAt != null ? new Date(createdAt) : new Date()

      const label = {
        project_id: new ObjectId(projectId),
        comment,
        version,
        created_at: createdAt,
      }
      if (userId) {
        label.user_id = userId
      }
      if (automatic) {
        label.automatic = automatic
        return _insertAutomaticLabel(label, callback)
      }
      _insertLabel(label, callback)
    })
  })
}

function _insertLabel(label, callback) {
  db.projectHistoryLabels.insertOne(label, function (error, confirmation) {
    if (error) {
      return callback(OError.tag(error))
    }
    label._id = confirmation.insertedId
    callback(null, _formatLabel(label))
  })
}

// A version that already has a label, of any kind, gets no second one
function _insertAutomaticLabel(label, callback) {
  const { project_id: projectId, version } = label
  db.projectHistoryLabels.findOne(
    { project_id: projectId, version },
    function (error, existingLabel) {
      if (error) {
        return callback(OError.tag(error))
      }
      if (existingLabel) {
        return callback(null, _formatLabel(existingLabel))
      }
      _insertLabel(label, function (error, formattedLabel) {
        if (error) {
          return callback(error)
        }
        _deleteOldAutomaticLabels(projectId, function (error) {
          if (error) {
            logger.warn(
              { err: error, projectId },
              'failed to delete old automatic labels'
            )
          }
          callback(null, formattedLabel)
        })
      })
    }
  )
}

function _deleteOldAutomaticLabels(projectId, callback) {
  const automaticLabels = {
    project_id: projectId,
    automatic: { $exists: true },
  }
  db.projectHistoryLabels
    .find(automaticLabels)
    .sort({ created_at: -1, _id: -1 })
    .skip(MAX_AUTOMATIC_LABELS)
    .project({ _id: 1 })
    .toArray(function (error, oldLabels) {
      if (error) {
        return callback(OError.tag(error))
      }
      if (oldLabels.length === 0) {
        return callback()
      }
      db.projectHistoryLabels.deleteMany(
        { ...automaticLabels, _id: { $in: oldLabels.map(({ _id }) => _id) } },
        callback
      )
    })
}

export function deleteLabelForUser(projectId, userId, labelId, callback) {
  _toObjectId(
    projectId,
    userId,
    labelId,
    function (error, projectId, userId, labelId) {
      if (error) {
        return callback(OError.tag(error))
      }
      db.projectHistoryLabels.deleteOne(
        {
          _id: new ObjectId(labelId),
          project_id: new ObjectId(projectId),
          user_id: new ObjectId(userId),
        },
        callback
      )
    }
  )
}

export function deleteLabel(projectId, labelId, callback) {
  _toObjectId(projectId, labelId, function (error, projectId, labelId) {
    if (error) {
      return callback(OError.tag(error))
    }
    db.projectHistoryLabels.deleteOne(
      {
        _id: new ObjectId(labelId),
        project_id: new ObjectId(projectId),
      },
      callback
    )
  })
}

export function transferLabels(fromUserId, toUserId, callback) {
  _toObjectId(fromUserId, toUserId, function (error, fromUserId, toUserId) {
    if (error) {
      return callback(OError.tag(error))
    }
    db.projectHistoryLabels.updateMany(
      {
        user_id: fromUserId,
      },
      {
        $set: { user_id: toUserId },
      },
      callback
    )
  })
}

function _toObjectId(...args1) {
  const adjustedLength = Math.max(args1.length, 1)
  const args = args1.slice(0, adjustedLength - 1)
  const callback = args1[adjustedLength - 1]
  try {
    const ids = args.map(id => {
      if (id) {
        return new ObjectId(id)
      } else {
        return undefined
      }
    })
    callback(null, ...ids)
  } catch (error) {
    callback(error)
  }
}

function _formatLabel(label) {
  const formattedLabel = {
    id: label._id,
    comment: label.comment,
    version: label.version,
    user_id: label.user_id,
    created_at: label.created_at,
  }
  if (label.automatic) {
    formattedLabel.automatic = label.automatic
  }
  return formattedLabel
}

function _validateChunkExistsForVersion(projectId, version, callback) {
  UpdatesProcessor.processUpdatesForProject(projectId, function (error) {
    if (error) {
      return callback(error)
    }
    WebApiManager.getHistoryId(projectId, function (error, historyId) {
      if (error) {
        return callback(error)
      }
      HistoryStoreManager.getChunkAtVersion(
        projectId,
        historyId,
        version,
        function (error) {
          if (error) {
            return callback(error)
          }
          callback()
        }
      )
    })
  })
}
