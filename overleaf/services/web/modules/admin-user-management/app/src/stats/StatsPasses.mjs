import Settings from '@overleaf/settings'
import { db } from '../../../../../app/src/infrastructure/mongodb.mjs'
import { ADMIN_OVERRIDE_NOTE, FEATURE_KEYS } from '../AdminUserFeatures.mjs'
import { daysAgo, runPipeline, sizeOf, sumIf } from './StatsQueries.mjs'

// No index serves most numbers about users and projects. One read of each
// collection answers all of them, for the parts of every section. Mongo groups
// by the few values that are chosen from a list and adds up the rest, so a
// handful of small rows come back.

/** A part that is worked out from the rows of a read shared with other parts */
export const fromPass = (source, load) =>
  Object.assign(options => load(options), { source })

/** Sum of a column over the rows of a pass */
export const total = (rows, column) =>
  rows.reduce((sum, row) => sum + row[column], 0)

/** Like the rows of $sortByCount, for one of the values the rows are grouped by */
export function countBy(rows, key) {
  const counts = new Map()
  for (const row of rows) {
    const value = row._id[key] ?? null
    counts.set(value, (counts.get(value) ?? 0) + row.count)
  }
  return [...counts]
    .map(([_id, count]) => ({ _id, count }))
    .sort((a, b) => b.count - a.count)
}

const languageCodes = () => [
  '',
  'off',
  ...(Settings.languages ?? []).map(language => language.code),
]

const listOf = field => ({ $cond: [{ $isArray: field }, field, []] })

// Keeps the number of groups small, whatever text a field holds
const oneOf = (field, values) => {
  const value = { $ifNull: [field, null] }
  return {
    $cond: [{ $in: [value, { $literal: [null, ...values] }] }, value, 'other'],
  }
}

const sumFlags = flags =>
  Object.fromEntries(Object.keys(flags).map(key => [key, sumIf(`$${key}`)]))

// ---- users ----

const seenSince = date => ({
  $or: [{ $gte: ['$lastActive', date] }, { $gte: ['$lastLoggedIn', date] }],
})

const primaryEmailConfirmed = {
  $anyElementTrue: {
    $map: {
      input: listOf('$emails'),
      in: {
        $and: [
          { $eq: ['$$this.email', '$email'] },
          { $gt: ['$$this.confirmedAt', null] },
        ],
      },
    },
  },
}

const hasLoggedIn = {
  $and: [{ $isNumber: '$loginCount' }, { $gt: ['$loginCount', 0] }],
}
const notSuspended = { $ne: ['$suspended', true] }

// The same as buildStatusMatch in AdminUserQuery
const statusFlags = () => ({
  suspended: { $eq: ['$suspended', true] },
  never_logged_in: {
    $and: [
      notSuspended,
      {
        $or: [
          { $eq: ['$loginCount', 0] },
          { $eq: [{ $type: '$loginCount' }, 'missing'] },
        ],
      },
    ],
  },
  active: { $and: [notSuspended, hasLoggedIn, seenSince(daysAgo(365))] },
  inactive: {
    $and: [notSuspended, hasLoggedIn, { $not: [seenSince(daysAgo(365))] }],
  },
})

// The same as buildAuthMatch in AdminUserQuery
function signInFlags() {
  const local = {
    $and: [
      { $eq: [{ $type: '$hashedPassword' }, 'string'] },
      { $ne: ['$hashedPassword', ''] },
    ],
  }
  const saml = { $gt: [sizeOf('$samlIdentifiers'), 0] }
  const thirdParty = { $gt: [sizeOf('$thirdPartyIdentifiers'), 0] }
  const none = { $not: [{ $or: [local, saml, thirdParty] }] }
  return {
    local,
    saml,
    ldap: { $and: [none, hasLoggedIn] },
    pending: { $and: [none, { $not: [hasLoggedIn] }] },
    oidc: {
      $in: [
        { $literal: Settings.oidc?.providerId ?? null },
        listOf('$thirdPartyIdentifiers.providerId'),
      ],
    },
  }
}

const linkedTo = provider => ({
  $not: [
    {
      $in: [{ $ifNull: [`$refProviders.${provider}`, null] }, [null, false]],
    },
  ],
})

const userFlags = () => ({
  ...statusFlags(),
  ...signInFlags(),
  activeDay: seenSince(daysAgo(1)),
  activeWeek: seenSince(daysAgo(7)),
  activeMonth: seenSince(daysAgo(30)),
  neverOpenedProject: { $lte: ['$lastActive', null] },
  admins: { $eq: ['$isAdmin', true] },
  unconfirmedEmail: { $not: [primaryEmailConfirmed] },
  waitingForCode: {
    $and: [
      { $eq: ['$must_reconfirm', true] },
      { $in: [{ $ifNull: ['$loginCount', null] }, [0, null]] },
    ],
  },
  secondaryEmails: { $gt: [sizeOf('$emails'), 1] },
  betaProgram: { $eq: ['$betaProgram', true] },
  adminOverrides: {
    $anyElementTrue: {
      $map: {
        input: '$overrides',
        in: {
          $not: [
            {
              $in: [
                { $ifNull: ['$$this.features', null] },
                { $literal: [null, {}] },
              ],
            },
          ],
        },
      },
    },
  },
  failedSignInDay: { $gte: ['$lastFailedLogin', daysAgo(1)] },
  aiEnabled: { $eq: ['$aiFeatures.enabled', true] },
  aiBlocked: { $in: [false, '$overrides.features.ai'] },
  zotero: linkedTo('zotero'),
  mendeley: linkedTo('mendeley'),
})

// Every feature that an admin set for the user
const overriddenFeatures = {
  $reduce: {
    input: '$overrides',
    initialValue: [],
    in: {
      $concatArrays: [
        '$$value',
        {
          $map: {
            input: {
              $cond: [
                { $eq: [{ $type: '$$this.features' }, 'object'] },
                { $objectToArray: '$$this.features' },
                [],
              ],
            },
            as: 'feature',
            in: { k: '$$feature.k', off: { $eq: ['$$feature.v', false] } },
          },
        },
      ],
    },
  },
}

const countOf = (list, match) => ({
  $sum: { $size: { $filter: { input: list, cond: match } } },
})

export function readUsers() {
  const flags = userFlags()
  return runPipeline(db.users, [
    {
      $set: {
        overrides: {
          $filter: {
            input: listOf('$featuresOverrides'),
            cond: { $eq: ['$$this.note', ADMIN_OVERRIDE_NOTE] },
          },
        },
      },
    },
    {
      $project: {
        ...flags,
        features: overriddenFeatures,
        choices: {
          language: oneOf('$ace.spellCheckLanguage', languageCodes()),
          theme: oneOf('$ace.overallTheme', [
            '',
            'light-',
            'dark',
            'light',
            'system',
            'default',
          ]),
          keybinding: oneOf('$ace.mode', ['none', 'default', 'vim', 'emacs']),
          pdfViewer: oneOf('$ace.pdfViewer', ['pdfjs', 'native']),
        },
      },
    },
    {
      $group: {
        _id: '$choices',
        count: { $sum: 1 },
        ...sumFlags(flags),
        ...Object.fromEntries(
          FEATURE_KEYS.flatMap(key =>
            ['on', 'off'].map(state => [
              `${key}_${state}`,
              countOf('$features', {
                $and: [
                  { $eq: ['$$this.k', key] },
                  { $eq: ['$$this.off', state === 'off'] },
                ],
              }),
            ])
          )
        ),
      },
    },
  ])
}

// ---- projects ----

export const COMPILERS = [
  'pdflatex',
  'latex',
  'xelatex',
  'lualatex',
  'phitex',
  'typst',
]
export const FILE_ORIGINS = [
  'uploaded',
  'url',
  'project_file',
  'project_output_file',
  'zotero',
  'mendeley',
]
// Folders inside folders that are looked into
const FOLDER_DEPTH = 12

// People who joined by link count only while link sharing is on
const linkSharing = { $eq: ['$publicAccesLevel', 'tokenBased'] }
const linked = field => ({ $cond: [linkSharing, sizeOf(field), 0] })

const trackChangesOn = {
  $or: [
    { $eq: ['$track_changes', true] },
    {
      $in: [
        true,
        {
          $map: {
            input: {
              $cond: [
                { $eq: [{ $type: '$track_changes' }, 'object'] },
                { $objectToArray: '$track_changes' },
                [],
              ],
            },
            in: '$$this.v',
          },
        },
      ],
    },
  ],
}

function projectFlags() {
  const since = (field, days) => ({ $gte: [field, daysAgo(days)] })
  return {
    editedDay: since('$lastUpdated', 1),
    editedWeek: since('$lastUpdated', 7),
    editedMonth: since('$lastUpdated', 30),
    openedDay: since('$lastOpened', 1),
    openedWeek: since('$lastOpened', 7),
    openedMonth: since('$lastOpened', 30),
    neverOpened: { $lte: ['$lastOpened', null] },
    archived: { $gt: [sizeOf('$archived'), 0] },
    archivedByOwner: { $in: ['$owner_ref', listOf('$archived')] },
    trashed: { $gt: [sizeOf('$trashed'), 0] },
    trashedByOwner: { $in: ['$owner_ref', listOf('$trashed')] },
    inactive: { $eq: ['$active', false] },
    linkSharing,
    trackChanges: trackChangesOn,
  }
}

const flatten = (list, field) => ({
  $reduce: {
    input: list,
    initialValue: [],
    in: { $concatArrays: ['$$value', listOf(`$$this.${field}`)] },
  },
})

// The origin of every uploaded file. They live in a tree inside the project;
// each round goes one level down.
const fileOrigins = {
  $reduce: {
    input: { $range: [0, FOLDER_DEPTH] },
    initialValue: { files: [], folders: listOf('$rootFolder') },
    in: {
      $cond: [
        { $eq: ['$$value.folders', []] },
        '$$value',
        {
          files: {
            $concatArrays: [
              '$$value.files',
              {
                $map: {
                  input: flatten('$$value.folders', 'fileRefs'),
                  in: {
                    $ifNull: ['$$this.linkedFileData.provider', 'uploaded'],
                  },
                },
              },
            ],
          },
          folders: flatten('$$value.folders', 'folders'),
        },
      ],
    },
  },
}

export function readProjects() {
  const flags = projectFlags()
  return runPipeline(db.projects, [
    {
      $project: {
        ...flags,
        compiler: oneOf('$compiler', COMPILERS),
        imageName: 1,
        language: oneOf('$spellCheckLanguage', languageCodes()),
        editors: {
          $add: [
            sizeOf('$collaberator_refs'),
            linked('$tokenAccessReadAndWrite_refs'),
          ],
        },
        viewers: {
          $add: [sizeOf('$readOnly_refs'), linked('$tokenAccessReadOnly_refs')],
        },
        reviewers: sizeOf('$reviewer_refs'),
        accessRequests: sizeOf('$editAccessRequests'),
        files: { $getField: { field: 'files', input: fileOrigins } },
      },
    },
    { $set: { people: { $add: ['$editors', '$viewers', '$reviewers'] } } },
    {
      $group: {
        _id: {
          compiler: '$compiler',
          image: '$imageName',
          language: '$language',
          people: {
            $switch: {
              branches: [
                { case: { $eq: ['$people', 0] }, then: '0' },
                { case: { $eq: ['$people', 1] }, then: '1' },
                { case: { $lte: ['$people', 5] }, then: '2-5' },
              ],
              default: '6+',
            },
          },
        },
        count: { $sum: 1 },
        ...sumFlags(flags),
        editors: { $sum: '$editors' },
        viewers: { $sum: '$viewers' },
        reviewers: { $sum: '$reviewers' },
        mostPeople: { $max: '$people' },
        accessRequests: { $sum: '$accessRequests' },
        files: { $sum: { $size: '$files' } },
        mostFiles: { $max: { $size: '$files' } },
        ...Object.fromEntries(
          FILE_ORIGINS.map(origin => [
            `files_${origin}`,
            countOf('$files', { $eq: ['$$this', origin] }),
          ])
        ),
      },
    },
  ])
}
