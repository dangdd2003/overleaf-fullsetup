import { expect } from 'chai'
import fs from 'node:fs'
import sinon from 'sinon'

const defaultsPath = require.resolve('../../../../config/settings.defaults.js')

describe('symbol palette settings', function () {
  it('enables the bundled symbol palette by default', function () {
    const settings = require(defaultsPath)
    expect(settings.moduleImportSequence).to.include('symbol-palette')
    expect(
      settings.overleafModuleImports.sourceEditorSymbolPalette
    ).to.have.length(1)
  })

  it('does not register absent AI Assist imports', function () {
    const cached = require.cache[defaultsPath]
    const existsSync = fs.existsSync
    const stub = sinon.stub(fs, 'existsSync').callsFake(path =>
      String(path).endsWith('/modules/ai-assist/index.mjs') ? false : existsSync(path)
    )
    try {
      delete require.cache[defaultsPath]
      const settings = require(defaultsPath)
      expect(settings.moduleImportSequence).not.to.include('ai-assist')
      for (const imports of Object.values(settings.overleafModuleImports) as string[][]) {
        expect(imports.some(path => path.includes('/modules/ai-assist/'))).to.equal(false)
      }
    } finally {
      stub.restore()
      delete require.cache[defaultsPath]
      if (cached) require.cache[defaultsPath] = cached
    }
  })

  it('does not enable or register an absent palette', function () {
    const cached = require.cache[defaultsPath]
    const existsSync = fs.existsSync
    const stub = sinon.stub(fs, 'existsSync').callsFake(path => {
      if (
        String(path).endsWith(
          '/modules/symbol-palette/frontend/js/components/symbol-palette.tsx'
        )
      ) {
        return false
      }
      return existsSync(path)
    })
    try {
      delete require.cache[defaultsPath]
      const settings = require(defaultsPath)
      expect(settings.moduleImportSequence).not.to.include('symbol-palette')
      expect(settings.overleafModuleImports.sourceEditorSymbolPalette).to.be
        .empty
      for (const imports of Object.values(settings.overleafModuleImports) as string[][]) {
        expect(imports.some(path => path.includes('/modules/symbol-palette/'))).to.equal(false)
      }
    } finally {
      stub.restore()
      delete require.cache[defaultsPath]
      if (cached) require.cache[defaultsPath] = cached
    }
  })
})
