const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const config = fs.readFileSync(
  path.resolve(__dirname, '../nginx/git-bridge.conf.template'),
  'utf8'
)
const id = '60f1b4a9e1b2c3d4e5f6a7b8'

test('nginx forwards only Git client requests to git-bridge', () => {
  assert.match(config, /location \/git\/ \{\s*return 404;\s*\}/)
  assert.equal(config.match(/proxy_pass/g).length, 1)
  const location = config.match(/location ~ (\S+) \{[^}]*proxy_pass/)
  assert.ok(location, 'the proxied location must match by pattern')
  const pattern = new RegExp(location[1])

  for (const uri of [
    `/git/${id}/info/refs`,
    `/git/${id}.git/info/refs`,
    `/git/${id}/git-upload-pack`,
    `/git/${id}/git-receive-pack`,
    `/git/${id}.git/info/lfs/objects/batch`,
    // git-bridge answers this common mistake with a hint
    `/git/project/${id}/info/refs`,
  ]) {
    assert.ok(pattern.test(uri), `${uri} must reach git-bridge`)
  }
  for (const uri of [
    `/git/api/projects/${id}`,
    `/git/api;x/projects/${id}`,
    `/git/api/${id}/key/postback`,
    '/git/diags',
    '/git/metrics',
    '/git/status',
    '/git/health_check',
  ]) {
    assert.equal(pattern.test(uri), false, `${uri} must not reach git-bridge`)
  }
})
