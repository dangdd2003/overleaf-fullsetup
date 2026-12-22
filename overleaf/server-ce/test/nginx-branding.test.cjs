const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const serverCe = path.resolve(__dirname, '..')
const publicDir = path.resolve(serverCe, '../services/web/public')
const config = fs.readFileSync(path.join(serverCe, 'nginx/overleaf.conf'), 'utf8')

test('nginx serves existing branding assets without the web upstream', () => {
  assert.match(config, /root\s+\/overleaf\/services\/web\/public\//)
  const location = config.match(/location ~ (\^\/\(favicon[^\s]+) \{\s*try_files \$uri =404;\s*\}/)
  assert.ok(location, 'branding location must serve files directly')
  const pattern = new RegExp(location[1])
  for (const name of [
    'favicon.ico',
    'favicon.svg',
    'favicon-16x16.png',
    'favicon-32x32.png',
    'favicon-compiled.svg',
    'favicon-compiling.svg',
    'favicon-error.svg',
    'overleaf-logo.svg',
  ]) {
    assert.ok(pattern.test(`/${name}`), `${name} must match the nginx location`)
    assert.ok(fs.statSync(path.join(publicDir, name)).isFile(), `${name} must exist`)
  }
  assert.equal(pattern.test('/project/123'), false)
})
