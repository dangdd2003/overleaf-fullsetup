/* eslint-disable
    camelcase,
    no-cond-assign,
    no-dupe-keys,
    no-unused-vars,
*/
// TODO: This file was created by bulk-decaffeinate.
// Fix any style issues and re-enable lint.
/*
 * decaffeinate suggestions:
 * DS205: Consider reworking code to avoid use of IIFEs
 * DS207: Consider shorter variations of null checks
 * Full docs: https://github.com/decaffeinate/decaffeinate/blob/master/docs/suggestions.md
 */
let redisConfig, siteUrl
let e
const Path = require('node:path')

// These credentials are used for authenticating api requests
// between services that may need to go over public channels
const httpAuthUser = process.env.WEB_API_USER
const httpAuthPass = process.env.WEB_API_PASSWORD
const httpAuthUsers = {}
if (httpAuthUser && httpAuthPass) {
  httpAuthUsers[httpAuthUser] = httpAuthPass
}

const parse = function (option) {
  if (option != null) {
    try {
      const opt = JSON.parse(option)
      return opt
    } catch (err) {
      throw new Error(`problem parsing ${option}, invalid JSON`)
    }
  }
}

const parseIntOrFail = function (value) {
  const parsedValue = parseInt(value, 10)
  if (isNaN(parsedValue)) {
    throw new Error(`'${value}' is an invalid integer`)
  }
  return parsedValue
}

const DATA_DIR = '/var/lib/overleaf/data'
const TMP_DIR = '/var/lib/overleaf/tmp'

const sandboxedCompiles =
  (process.env.DOCKER_RUNNER || process.env.SANDBOXED_COMPILES) === 'true'

// Only set the keys that are configured: the settings merge copies undefined
// values over the clsi defaults.
const dockerOverrides = {
  autoPullImages: process.env.TEX_LIVE_AUTO_PULL_ENABLED === 'true',
}
const texLiveImage =
  process.env.TEXLIVE_IMAGE || process.env.TEX_LIVE_DOCKER_IMAGE
if (texLiveImage) {
  dockerOverrides.image = texLiveImage
}
// Always set, and always containing the effective default image (clsi's own
// default when none is configured), so the default is compilable and any
// other client-named image is refused. An unset list would let clsi accept
// and auto-pull any image a client names.
const DEFAULT_TEXLIVE_IMAGE = 'quay.io/sharelatex/texlive-full:2017.1'
// The images users can pick; web's editor menu and the startup check read
// this same list (allowedImageNames below)
const texLiveImages = (
  process.env.ALLOWED_IMAGES ||
  process.env.ALL_TEX_LIVE_DOCKER_IMAGES ||
  ''
)
  .split(/[ ,]+/)
  .map(s => s.trim())
  .filter(Boolean)
// ALL_TEX_LIVE_DOCKER_IMAGE_NAMES labels ALL_TEX_LIVE_DOCKER_IMAGES by
// position, so labels follow that list even when ALLOWED_IMAGES is used
const texLiveImageLabels = new Map()
const texLiveLabelList = (process.env.ALL_TEX_LIVE_DOCKER_IMAGE_NAMES || '')
  .split(',')
  .map(s => s.trim())
;(process.env.ALL_TEX_LIVE_DOCKER_IMAGES || '')
  .split(/[ ,]+/)
  .map(s => s.trim())
  .filter(Boolean)
  .forEach((img, i) => {
    if (texLiveLabelList[i]) texLiveImageLabels.set(img, texLiveLabelList[i])
  })
const defaultTexLiveImage = texLiveImage || DEFAULT_TEXLIVE_IMAGE
dockerOverrides.allowedImages = texLiveImages.includes(defaultTexLiveImage)
  ? texLiveImages
  : [defaultTexLiveImage, ...texLiveImages]
// Typst has an image of its own (server-ce/typst), next to the TeX Live images
if (process.env.TYPST_ENABLED === 'true') {
  dockerOverrides.typstImage = defaultTexLiveImage.replace(
    /[^/]*$/,
    'typst:latest'
  )
  dockerOverrides.allowedImages = [
    ...dockerOverrides.allowedImages,
    dockerOverrides.typstImage,
  ]
  // The docker volume with the packages that all projects share
  dockerOverrides.typstPackagesVolume =
    process.env.TYPST_PACKAGES_VOLUME || 'typst-packages-cache'
}

// Word/Markdown import and Word/Markdown/HTML export. Upstream CE ships these
// behind ENABLE_PANDOC_CONVERSIONS (still honoured) plus five split tests.
const pandocConversionsEnabled =
  process.env.PANDOC_CONVERSIONS_ENABLED === 'true' ||
  process.env.ENABLE_PANDOC_CONVERSIONS === 'true'

const settings = {
  splitTestOverrides: {
    // Modals follow the user's overall theme, as on overleaf.com
    'themed-modals': 'enabled',
    // Enhanced offline editing (time limit: see defaultFeatures.offlineMode)
    'intermittent-connection-improvements': 'enabled',
    // Restore an older version of a file, or of the whole project, from the
    // History page
    'revert-file': 'enabled',
    'revert-project': 'enabled',
    // Set on new projects, and needed for that restore
    'history-ranges-support': 'enabled',
    // Count words in the browser, without a compile
    'word-count-client': 'enabled',
    ...(pandocConversionsEnabled && {
      'import-docx': 'enabled',
      'import-markdown': 'enabled',
      'export-docx': 'enabled',
      'export-markdown': 'enabled',
      'export-html': 'enabled',
    }),
  },

  // Read by document-updater: ops kept per doc for clients to catch up on after
  // being offline. Upstream keeps 100, too few for the longer offline limit.
  docOpsMaxLength: 1000,

  // Read by web (routes and UI) and by clsi (conversion endpoints)
  enablePandocConversions: pandocConversionsEnabled,

  // Upstream's list plus R Markdown, which the full TeX Live image's latexmk
  // turns into .tex (rmarkdown and pandoc). Only sandboxed compiles run in
  // that image: this container has no R.
  validRootDocExtensions: [
    'tex',
    'Rtex',
    'ltx',
    'Rnw',
    ...(sandboxedCompiles ? ['Rmd'] : []),
    ...(process.env.TYPST_ENABLED === 'true' ? ['typ'] : []),
  ],

  clsi: {
    optimiseInDocker: process.env.OPTIMISE_PDF === 'true',
    dockerRunner: sandboxedCompiles,
    docker: dockerOverrides,
  },

  brandPrefix: '',

  allowAnonymousReadAndWriteSharing:
    process.env.OVERLEAF_ALLOW_ANONYMOUS_READ_AND_WRITE_SHARING === 'true',

  enableGitBridge:
    String(process.env.GIT_BRIDGE_ENABLED || 'false').toLowerCase() === 'true',

  // Databases
  // ---------

  // Overleaf Community Edition's main persistent data store is MongoDB (http://www.mongodb.org/)
  // Documentation about the URL connection string format can be found at:
  //
  //    http://docs.mongodb.org/manual/reference/connection-string/
  //
  // The following works out of the box with Mongo's default settings:
  mongo: {
    url: process.env.OVERLEAF_MONGO_URL || 'mongodb://dockerhost/sharelatex',
  },

  // Redis is used in Overleaf Community Edition for high volume queries, like real-time
  // editing, and session management.
  //
  // The following config will work with Redis's default settings:
  redis: {
    web: (redisConfig = {
      host: process.env.OVERLEAF_REDIS_HOST || 'dockerhost',
      port: process.env.OVERLEAF_REDIS_PORT || '6379',
      password: process.env.OVERLEAF_REDIS_PASS || undefined,
      tls: process.env.OVERLEAF_REDIS_TLS === 'true' ? {} : undefined,
      key_schema: {
        // document-updater
        blockingKey({ doc_id }) {
          return `Blocking:${doc_id}`
        },
        docLines({ doc_id }) {
          return `doclines:${doc_id}`
        },
        docOps({ doc_id }) {
          return `DocOps:${doc_id}`
        },
        docVersion({ doc_id }) {
          return `DocVersion:${doc_id}`
        },
        docHash({ doc_id }) {
          return `DocHash:${doc_id}`
        },
        projectKey({ doc_id }) {
          return `ProjectId:${doc_id}`
        },
        docsInProject({ project_id }) {
          return `DocsIn:${project_id}`
        },
        ranges({ doc_id }) {
          return `Ranges:${doc_id}`
        },
        // document-updater:realtime
        pendingUpdates({ doc_id }) {
          return `PendingUpdates:${doc_id}`
        },
        // document-updater:history
        uncompressedHistoryOps({ doc_id }) {
          return `UncompressedHistoryOps:${doc_id}`
        },
        docsWithHistoryOps({ project_id }) {
          return `DocsWithHistoryOps:${project_id}`
        },
        // document-updater:lock
        blockingKey({ doc_id }) {
          return `Blocking:${doc_id}`
        },
        // realtime
        clientsInProject({ project_id }) {
          return `clients_in_project:${project_id}`
        },
        connectedUser({ project_id, client_id }) {
          return `connected_user:${project_id}:${client_id}`
        },
      },
    }),
    fairy: redisConfig,
    // document-updater
    realtime: redisConfig,
    documentupdater: redisConfig,
    lock: redisConfig,
    history: redisConfig,
    websessions: redisConfig,
    api: redisConfig,
    pubsub: redisConfig,
    project_history: redisConfig,

    project_history_migration: {
      host: redisConfig.host,
      port: redisConfig.port,
      password: redisConfig.password,
      maxRetriesPerRequest: parseInt(
        process.env.REDIS_MAX_RETRIES_PER_REQUEST || '20'
      ),
      key_schema: {
        projectHistoryOps({ projectId }) {
          return `ProjectHistory:Ops:{${projectId}}` // NOTE: the extra braces are intentional
        },
      },
    },
  },

  // Local disk caching
  // ------------------
  path: {
    // If we ever need to write something to disk (e.g. incoming requests
    // that need processing but may be too big for memory), then write
    // them to disk here:
    dumpFolder: Path.join(TMP_DIR, 'dumpFolder'),
    // Where to write uploads before they are processed
    uploadFolder: Path.join(TMP_DIR, 'uploads'),
    // Where to write intermediate file for full project history migration
    projectHistories: Path.join(TMP_DIR, 'projectHistories'),
    // Where to write the project to disk before running LaTeX on it
    compilesDir: Path.join(DATA_DIR, 'compiles'),
    // Where to cache downloaded URLs for the CLSI
    clsiCacheDir: Path.join(DATA_DIR, 'cache'),
    // Where to write the output files to disk after running LaTeX
    outputDir: Path.join(DATA_DIR, 'output'),
  },

  // Server Config
  // -------------

  // Where your instance of Overleaf Community Edition can be found publicly. This is used
  // when emails are sent out and in generated links:
  siteUrl: (siteUrl = process.env.OVERLEAF_SITE_URL || 'http://localhost'),

  // Status page URL as displayed on the maintenance/500 pages.
  statusPageUrl: process.env.OVERLEAF_STATUS_PAGE_URL
    ? // Add https:// protocol prefix if not set (Allow plain-text http:// for Server Pro/CE).
      process.env.OVERLEAF_STATUS_PAGE_URL.startsWith('http://') ||
      process.env.OVERLEAF_STATUS_PAGE_URL.startsWith('https://')
      ? process.env.OVERLEAF_STATUS_PAGE_URL
      : `https://${process.env.OVERLEAF_STATUS_PAGE_URL}`
    : undefined,
  maintenanceMessage: process.env.OVERLEAF_MAINTENANCE_MESSAGE,
  maintenanceMessageHTML: process.env.OVERLEAF_MAINTENANCE_MESSAGE_HTML,

  // The name this is used to describe your Overleaf Community Edition Installation
  appName: process.env.OVERLEAF_APP_NAME || 'Overleaf Community Edition',

  restrictInvitesToExistingAccounts:
    process.env.OVERLEAF_RESTRICT_INVITES_TO_EXISTING_ACCOUNTS === 'true',

  nav: {
    title:
      process.env.OVERLEAF_NAV_TITLE ||
      process.env.OVERLEAF_APP_NAME ||
      'Overleaf Community Edition',
  },

  // The email address which users will be directed to as the main point of
  // contact for this installation of Overleaf Community Edition.
  adminEmail: process.env.OVERLEAF_ADMIN_EMAIL || 'placeholder@example.com',

  // If provided, a sessionSecret is used to sign cookies so that they cannot be
  // spoofed. This is recommended.
  security: {
    sessionSecret:
      process.env.OVERLEAF_SESSION_SECRET || process.env.CRYPTO_RANDOM,
  },

  csp: {
    enabled: process.env.OVERLEAF_CSP_ENABLED !== 'false',
  },

  rateLimit: {
    subnetRateLimiterDisabled:
      process.env.SUBNET_RATE_LIMITER_DISABLED !== 'false',
  },

  // These credentials are used for authenticating api requests
  // between services that may need to go over public channels
  httpAuthUsers,

  // Should javascript assets be served minified or not.
  useMinifiedJs: true,

  // Should static assets be sent with a header to tell the browser to cache
  // them. This should be false in development where changes are being made,
  // but should be set to true in production.
  cacheStaticAssets: true,

  // If you are running Overleaf Community Edition over https, set this to true to send the
  // cookie with a secure flag (recommended).
  secureCookie: !['', 'false'].includes(
    process.env.OVERLEAF_SECURE_COOKIE?.trim().toLowerCase() ?? ''
  ),

  // If you are running Overleaf Community Edition behind a proxy (like Apache, Nginx, etc)
  // then set this to true to allow it to correctly detect the forwarded IP
  // address and http/https protocol information.

  behindProxy: true,
  trustedProxyIps: process.env.OVERLEAF_TRUSTED_PROXY_IPS || 'loopback',

  // The amount of time, in milliseconds, until the (rolling) cookie session expires
  cookieSessionLength: parseInt(
    process.env.OVERLEAF_COOKIE_SESSION_LENGTH || 5 * 24 * 60 * 60 * 1000, // default 5 days
    10
  ),

  redisLockTTLSeconds: parseInt(
    process.env.OVERLEAF_REDIS_LOCK_TTL_SECONDS || '60',
    10
  ),

  i18n: {
    subdomainLang: {
      www: {
        lngCode: process.env.OVERLEAF_SITE_LANGUAGE || 'en',
        url: siteUrl,
      },
    },
    defaultLng: process.env.OVERLEAF_SITE_LANGUAGE || 'en',
  },

  currentImageName: texLiveImage,

  // As in Server Pro: projects store the full image name, the editor offers
  // bare names (texlive-full:2026) and web re-prefixes them with imageRoot,
  // so every image must share the default image's registry and namespace.
  imageRoot: texLiveImage?.includes('/') ? Path.dirname(texLiveImage) : '',

  // Without sandboxed compiles every project uses the container's TeX Live,
  // so there is no version to pick (as upstream)
  allowedImageNames:
    sandboxedCompiles && texLiveImages.length > 0
      ? texLiveImages.map(img => ({
          imageName: Path.basename(img),
          imageDesc: texLiveImageLabels.get(img) || Path.basename(img),
        }))
      : undefined,

  apis: {
    web: {
      url: 'http://127.0.0.1:3000',
      user: httpAuthUser,
      pass: httpAuthPass,
    },
    project_history: {
      sendProjectStructureOps: true,
      url: 'http://127.0.0.1:3054',
    },
    v1_history: {
      url: process.env.V1_HISTORY_URL || 'http://127.0.0.1:3100/api',
      user: 'staging',
      pass: process.env.STAGING_PASSWORD,
      requestTimeout: parseInt(
        process.env.OVERLEAF_HISTORY_V1_HTTP_REQUEST_TIMEOUT || '300000', // default is 5min
        10
      ),
    },
  },
  notifications: undefined,

  defaultFeatures: {
    collaborators: -1,
    dropbox: true,
    versioning: true,
    compileTimeout: parseIntOrFail(process.env.COMPILE_TIMEOUT || -1),
    compileGroup: 'standard',
    trackChanges: true,
    references: true,
    // Keep typing for 30 minutes after losing the connection, not 2
    offlineMode: true,
  },
}

// This secret is used for encrypting sharing link tokens in the database
if (process.env.OVERLEAF_INVITE_TOKEN_SECRET) {
  settings.projectInviteEncryptorOptions = {
    cipherLabel: '2026.3-v3',
    cipherPasswords: {
      '2026.3-v3': process.env.OVERLEAF_INVITE_TOKEN_SECRET,
    },
  }
}

// # OPTIONAL CONFIGURABLE SETTINGS

if (process.env.OVERLEAF_LEFT_FOOTER != null) {
  try {
    settings.nav.left_footer = JSON.parse(process.env.OVERLEAF_LEFT_FOOTER)
  } catch (error) {
    e = error
    console.error('could not parse OVERLEAF_LEFT_FOOTER, not valid JSON')
  }
}

if (process.env.OVERLEAF_RIGHT_FOOTER != null) {
  settings.nav.right_footer = process.env.OVERLEAF_RIGHT_FOOTER
  try {
    settings.nav.right_footer = JSON.parse(process.env.OVERLEAF_RIGHT_FOOTER)
  } catch (error1) {
    e = error1
    console.error('could not parse OVERLEAF_RIGHT_FOOTER, not valid JSON')
  }
}

if (process.env.OVERLEAF_HEADER_IMAGE_URL != null) {
  settings.nav.custom_logo = process.env.OVERLEAF_HEADER_IMAGE_URL
}

if (process.env.OVERLEAF_HEADER_IMAGE_URL_LIGHT != null) {
  settings.nav.custom_logo_light = process.env.OVERLEAF_HEADER_IMAGE_URL_LIGHT
}

if (process.env.OVERLEAF_HEADER_IMAGE_URL_DARK != null) {
  settings.nav.custom_logo_dark = process.env.OVERLEAF_HEADER_IMAGE_URL_DARK
}

if (process.env.OVERLEAF_HEADER_EXTRAS != null) {
  try {
    settings.nav.header_extras = JSON.parse(process.env.OVERLEAF_HEADER_EXTRAS)
  } catch (error2) {
    e = error2
    console.error('could not parse OVERLEAF_HEADER_EXTRAS, not valid JSON')
  }
}

if (process.env.OVERLEAF_LOGIN_SUPPORT_TEXT != null) {
  settings.nav.login_support_text = process.env.OVERLEAF_LOGIN_SUPPORT_TEXT
}

if (process.env.OVERLEAF_LOGIN_SUPPORT_TITLE != null) {
  settings.nav.login_support_title = process.env.OVERLEAF_LOGIN_SUPPORT_TITLE
}

// Sending Email
// -------------
//
// You must configure a mail server to be able to send invite emails from
// Overleaf Community Edition. The config settings are passed to nodemailer. See the nodemailer
// documentation for available options:
//
//     http://www.nodemailer.com/docs/transports

if (process.env.OVERLEAF_EMAIL_FROM_ADDRESS != null) {
  settings.email = {
    fromAddress: process.env.OVERLEAF_EMAIL_FROM_ADDRESS,
    replyToAddress: process.env.OVERLEAF_EMAIL_REPLY_TO || '',
    driver: process.env.OVERLEAF_EMAIL_DRIVER,
    parameters: {
      // AWS Creds
      AWSAccessKeyID: process.env.OVERLEAF_EMAIL_AWS_SES_ACCESS_KEY_ID,
      AWSSecretKey: process.env.OVERLEAF_EMAIL_AWS_SES_SECRET_KEY,
      region: process.env.OVERLEAF_EMAIL_AWS_SES_REGION || 'us-east-1',

      // SMTP Creds
      host: process.env.OVERLEAF_EMAIL_SMTP_HOST,
      port: process.env.OVERLEAF_EMAIL_SMTP_PORT,
      secure: parse(process.env.OVERLEAF_EMAIL_SMTP_SECURE),
      ignoreTLS: parse(process.env.OVERLEAF_EMAIL_SMTP_IGNORE_TLS),
      name: process.env.OVERLEAF_EMAIL_SMTP_NAME,
      logger: process.env.OVERLEAF_EMAIL_SMTP_LOGGER === 'true',
    },

    textEncoding: process.env.OVERLEAF_EMAIL_TEXT_ENCODING,
    template: {
      customFooter: process.env.OVERLEAF_CUSTOM_EMAIL_FOOTER,
    },
  }

  if (
    process.env.OVERLEAF_EMAIL_SMTP_USER != null ||
    process.env.OVERLEAF_EMAIL_SMTP_PASS != null
  ) {
    settings.email.parameters.auth = {
      user: process.env.OVERLEAF_EMAIL_SMTP_USER,
      pass: process.env.OVERLEAF_EMAIL_SMTP_PASS,
    }
  }

  if (process.env.OVERLEAF_EMAIL_SMTP_TLS_REJECT_UNAUTH != null) {
    settings.email.parameters.tls = {
      rejectUnauthorized: parse(
        process.env.OVERLEAF_EMAIL_SMTP_TLS_REJECT_UNAUTH
      ),
    }
  }
}

// i18n
if (process.env.OVERLEAF_LANG_DOMAIN_MAPPING != null) {
  settings.i18n.subdomainLang = parse(process.env.OVERLEAF_LANG_DOMAIN_MAPPING)
}

// Password Settings
// -----------
// These restrict the passwords users can use when registering
// opts are from http://antelle.github.io/passfield
if (
  process.env.OVERLEAF_PASSWORD_VALIDATION_PATTERN ||
  process.env.OVERLEAF_PASSWORD_VALIDATION_MIN_LENGTH ||
  process.env.OVERLEAF_PASSWORD_VALIDATION_MAX_LENGTH
) {
  settings.passwordStrengthOptions = {
    pattern: process.env.OVERLEAF_PASSWORD_VALIDATION_PATTERN || 'aA$3',
    length: {
      min: process.env.OVERLEAF_PASSWORD_VALIDATION_MIN_LENGTH || 8,
      max: process.env.OVERLEAF_PASSWORD_VALIDATION_MAX_LENGTH || 72,
    },
  }
}

// filestore
switch (process.env.OVERLEAF_FILESTORE_BACKEND) {
  case 's3':
    settings.filestore = {
      backend: 's3',
      stores: {
        template_files:
          process.env.OVERLEAF_FILESTORE_TEMPLATE_FILES_BUCKET_NAME,
        project_blobs: process.env.OVERLEAF_HISTORY_PROJECT_BLOBS_BUCKET,
        global_blobs: process.env.OVERLEAF_HISTORY_BLOBS_BUCKET,
      },
      s3: {
        key:
          process.env.OVERLEAF_FILESTORE_S3_ACCESS_KEY_ID ||
          process.env.AWS_ACCESS_KEY_ID,
        secret:
          process.env.OVERLEAF_FILESTORE_S3_SECRET_ACCESS_KEY ||
          process.env.AWS_SECRET_ACCESS_KEY,
        endpoint: process.env.OVERLEAF_FILESTORE_S3_ENDPOINT,
        pathStyle: process.env.OVERLEAF_FILESTORE_S3_PATH_STYLE === 'true',
        region:
          process.env.OVERLEAF_FILESTORE_S3_REGION ||
          process.env.AWS_DEFAULT_REGION,
      },
    }
    break
  default:
    settings.filestore = {
      backend: 'fs',
      stores: {
        template_files: Path.join(DATA_DIR, 'template_files'),

        // NOTE: The below paths are hard-coded in server-ce/config/production.json, so hard code them here as well.
        // We can use DATA_DIR after switching history-v1 from 'config' to '@overleaf/settings'.
        project_blobs:
          process.env.OVERLEAF_HISTORY_PROJECT_BLOBS_BUCKET ||
          '/var/lib/overleaf/data/history/overleaf-project-blobs',
        global_blobs:
          process.env.OVERLEAF_HISTORY_BLOBS_BUCKET ||
          '/var/lib/overleaf/data/history/overleaf-global-blobs',
      },
    }
}

settings.converter = process.env.CONVERTER || 'pdftocairo'

if (
  !settings.trustedProxyIps.includes('loopback') &&
  !settings.trustedProxyIps.includes('localhost') &&
  !settings.trustedProxyIps.includes('127.0.0.1')
) {
  throw new Error(
    'OVERLEAF_TRUSTED_PROXY_IPS must include one of "loopback", "localhost" or "127.0.0.1", which trusts the nginx instance running inside the container'
  )
}

// With lots of incoming and outgoing HTTP connections to different services,
// sometimes long running, it is a good idea to increase the default number
// of sockets that Node will hold open.
const http = require('node:http')
http.globalAgent.maxSockets = 300
const https = require('node:https')
https.globalAgent.maxSockets = 300

module.exports = settings
// Files of web in S3, with the account of history or filestore. Without a bucket
// they stay in local folders.
const webFilesInS3 = function (bucketVariable, backendVariable, s3) {
  const bucket = process.env[bucketVariable]
  if (!bucket) return undefined
  if (process.env[backendVariable] !== 's3') {
    throw new Error(`${bucketVariable} needs ${backendVariable}=s3`)
  }
  return { bucket, s3 }
}
settings.aiConversationFiles = webFilesInS3(
  'OVERLEAF_HISTORY_AI_CONVERSATION_BUCKET',
  'OVERLEAF_HISTORY_BACKEND',
  {
    key: process.env.OVERLEAF_HISTORY_S3_ACCESS_KEY_ID,
    secret: process.env.OVERLEAF_HISTORY_S3_SECRET_ACCESS_KEY,
    endpoint: process.env.OVERLEAF_HISTORY_S3_ENDPOINT,
    pathStyle: process.env.OVERLEAF_HISTORY_S3_PATH_STYLE === 'true',
    region: process.env.OVERLEAF_HISTORY_S3_REGION,
    maxRetries: parseInt(process.env.OVERLEAF_HISTORY_S3_MAX_RETRIES || '1', 10),
    httpOptions: {
      timeout: parseInt(process.env.OVERLEAF_HISTORY_S3_TIMEOUT || '8000', 10),
    },
  }
)
settings.prefetchTemplateFiles = webFilesInS3(
  'OVERLEAF_FILESTORE_PREFETCH_TEMPLATE_FILES_BUCKET_NAME',
  'OVERLEAF_FILESTORE_BACKEND',
  settings.filestore.s3
)

