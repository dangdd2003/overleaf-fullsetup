const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const serverCe = path.resolve(__dirname, '..')
const settingsPath = path.join(serverCe, 'config/settings.js')

function loadSettings(env = {}) {
  const prev = process.env.OVERLEAF_SECURE_COOKIE
  delete process.env.OVERLEAF_SECURE_COOKIE
  Object.assign(process.env, env)
  delete require.cache[settingsPath]
  const settings = require(settingsPath)
  if (prev === undefined) delete process.env.OVERLEAF_SECURE_COOKIE
  else process.env.OVERLEAF_SECURE_COOKIE = prev
  return settings
}

test('OVERLEAF_SECURE_COOKIE enables secure cookies unless empty or false', () => {
  assert.equal(loadSettings({}).secureCookie, false)
  assert.equal(loadSettings({ OVERLEAF_SECURE_COOKIE: '' }).secureCookie, false)
  assert.equal(
    loadSettings({ OVERLEAF_SECURE_COOKIE: 'false' }).secureCookie,
    false
  )
  for (const value of ['true', 'TRUE', '1', 'yes']) {
    assert.equal(
      loadSettings({ OVERLEAF_SECURE_COOKIE: value }).secureCookie,
      true,
      value
    )
  }
})

test('container nginx preserves upstream X-Forwarded-Proto', () => {
  const template = fs.readFileSync(
    path.join(serverCe, 'nginx/nginx.conf.template'),
    'utf8'
  )
  assert.match(template, /map\s+\$http_x_forwarded_proto\s+\$forwarded_proto/)
  for (const file of [
    'nginx/overleaf.conf',
    'nginx/mcp.conf.template',
    'nginx/git-bridge.conf.template',
  ]) {
    const content = fs.readFileSync(path.join(serverCe, file), 'utf8')
    assert.doesNotMatch(content, /X-Forwarded-Proto\s+\$scheme\b/, file)
    assert.match(content, /X-Forwarded-Proto\s+\$forwarded_proto;/, file)
  }
})
