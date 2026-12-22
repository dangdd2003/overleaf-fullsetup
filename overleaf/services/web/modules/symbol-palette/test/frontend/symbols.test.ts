import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'chai'
import extractedTranslations from '../../../../frontend/extracted-translations.json'
import enTranslations from '../../../../locales/en.json'
import viTranslations from '../../../../locales/vi.json'
import texliveManifest from '../../scripts/sources/texlive-full-packages.json'
import amssymbPackage from '../../scripts/sources/packages-amssymb.json'
import { SYMBOLS, SYMBOL_CATEGORIES } from '../../frontend/js/data/symbols'
import { loadSymbols, getCachedSymbols } from '../../frontend/js/data/loadSymbols'
import { createSymbolSearchIndex, searchSymbolIndex } from '../../frontend/js/hooks/useSymbolSearch'

describe('symbol catalog', function () {
  it('contains 3,000+ unique entries with zero unrenderable or unverified packages', function () {
    expect(SYMBOLS.length).to.be.at.least(3000)
    expect(SYMBOLS.length).to.be.at.most(4500)

    const ids = new Set(SYMBOLS.map(s => s.id))
    expect(ids.size).to.equal(SYMBOLS.length)

    const validCategories = new Set(SYMBOL_CATEGORIES.map(c => c.id))
    for (const symbol of SYMBOLS) {
      expect(symbol.cmd).to.be.a('string').and.not.be.empty
      expect(symbol.cmd.startsWith('\\')).to.equal(true)
      expect(Boolean(symbol.glyph) || symbol.katex).to.equal(
        true,
        `Entry ${symbol.id} (${symbol.cmd}) has neither glyph nor katex`
      )
      if (symbol.glyph) {
        expect(symbol.glyph).not.to.match(/[\uE000-\uF8FF]/)
      }
      expect(validCategories.has(symbol.category)).to.equal(
        true,
        `Invalid category ${symbol.category} on ${symbol.id}`
      )
      expect([1, 2, 3]).to.include(symbol.tier)
      expect(['math', 'text', 'both']).to.include(symbol.mode)
      expect(['unicode', 'any']).to.include(symbol.engine)
      expect(symbol.name).to.be.a('string').and.not.be.empty
      expect(symbol.aliases).to.be.an('array')
    }

    const validTexLivePkgs = new Set(texliveManifest.valid)
    const brokenPkgs = new Set([
      ...texliveManifest.missing,
      'wrisym',
      'mtpro2',
      'lucimatx',
      'mathsfbf',
      'omlmathsfit',
      'omlmathbf',
      'omlmathsfbf',
      'slantedGreek',
      'undertilde',
    ])
    for (const symbol of SYMBOLS) {
      if (symbol.pkg) {
        expect(
          brokenPkgs.has(symbol.pkg),
          `Unexpected invalid TeX Live pkg ${symbol.pkg} on ${symbol.id}`
        ).to.equal(false)
        expect(
          validTexLivePkgs.has(symbol.pkg),
          `Package ${symbol.pkg} on ${symbol.id} is not in texlive-full-packages.json valid list`
        ).to.equal(true)
      }
      if (symbol.pkg === 'unicode-math') {
        expect(symbol.engine).to.equal('unicode')
        expect(symbol.safeAutoImport).to.equal(false)
      } else {
        expect(symbol.engine).to.equal('any')
      }
    }
  })

  it('classifies safeAutoImport accurately for additive vs font-overriding packages', function () {
    const safePackages = [
      'amssymb',
      'amsmath',
      'stmaryrd',
      'upgreek',
      'wasysym',
      'mathtools',
      'esint',
      'bbm',
      'cancel',
      'eurosym',
      'mathrsfs',
      'textcomp',
      'gensymb',
      'cmll',
      'marvosym',
      'braket',
      'dsfont',
      'pifont',
      'tipa',
      'mhchem',
      'siunitx',
    ]
    for (const pkg of safePackages) {
      const entries = SYMBOLS.filter(s => s.pkg === pkg)
      expect(entries.length, `Expected entries for safe package ${pkg}`).to.be.greaterThan(0)
      for (const e of entries) {
        expect(e.safeAutoImport, `${e.id} should allow safe auto-import`).to.equal(true)
        expect(e.engine, `${e.id} should work on any engine`).to.equal('any')
      }
    }

    const unsafeFontPackages = [
      'isomath',
      'mathabx',
      'txfonts',
      'fourier',
      'fdsymbol',
      'MnSymbol',
      'stix',
      'oz',
      'mathbbol',
    ]
    for (const pkg of unsafeFontPackages) {
      const entries = SYMBOLS.filter(s => s.pkg === pkg)
      expect(entries.length, `Expected entries for font package ${pkg}`).to.be.greaterThan(0)
      for (const e of entries) {
        expect(e.safeAutoImport, `${e.id} (${pkg}) must NOT auto-import silently`).to.equal(
          false
        )
        expect(e.engine, `${e.id} (${pkg}) works on pdflatex too`).to.equal('any')
      }
    }
  })

  it('never shadows standard amssymb symbols with stix or font-overriding packages', function () {
    const byCmd = new Map(SYMBOLS.map(s => [s.cmd, s]))
    const fontOverrides = new Set([
      'stix',
      'stix2',
      'fdsymbol',
      'txfonts',
      'pxfonts',
      'MnSymbol',
      'mathabx',
      'fourier',
      'isomath',
      'arevmath',
      'boisik',
      'kpfonts',
      'oz',
      'mathbbol',
      'unicode-math',
    ])
    const criticalAms = [
      '\\varnothing',
      '\\nexists',
      '\\leqslant',
      '\\geqslant',
      '\\therefore',
      '\\because',
      '\\triangleq',
      '\\blacksquare',
      '\\square',
      '\\lesssim',
      '\\gtrsim',
    ]
    for (const cmd of criticalAms) {
      const entry = byCmd.get(cmd)
      expect(entry, `Expected ${cmd} in catalog`).to.exist
      expect(entry?.pkg).to.equal('amssymb')
    }
    for (const macro of amssymbPackage.macros) {
      if ('arg' in macro && macro.arg) continue
      const cmd = `\\${macro.name}`
      const entry = byCmd.get(cmd)
      if (!entry) continue
      expect(
        fontOverrides.has(entry.pkg ?? ''),
        `Standard amssymb command ${cmd} was shadowed by ${entry.pkg}`
      ).to.equal(false)
    }
  })

  it('populates Templates, Dingbats & Teaching, Phonetics / IPA, and W3C aliases', function () {
    const templates = SYMBOLS.filter(s => s.category === 'Templates')
    expect(templates.length).to.be.at.least(45)
    expect(templates.length).to.be.at.most(60)
    expect(templates.every(t => t.katex)).to.equal(true)

    const dingbats = SYMBOLS.filter(s => s.category === 'Dingbats & Teaching')
    expect(dingbats.length).to.be.greaterThan(150)
    expect(dingbats.every(d => d.pkg === 'pifont')).to.equal(true)

    const ipa = SYMBOLS.filter(s => s.category === 'Phonetics / IPA')
    expect(ipa.length).to.be.greaterThan(100)
    expect(ipa.every(i => i.pkg === 'tipa')).to.equal(true)

    const index = createSymbolSearchIndex(SYMBOLS)
    expect(searchSymbolIndex(index, 'not equal').slice(0, 8).map(s => s.cmd)).to.include('\\neq')
    expect(searchSymbolIndex(index, 'approximately').slice(0, 8).map(s => s.cmd)).to.include('\\approx')
    expect(searchSymbolIndex(index, 'such that').slice(0, 12).map(s => s.cmd)).to.include('\\ni')
    expect(searchSymbolIndex(index, 'square root').slice(0, 8).map(s => s.cmd)).to.include('\\sqrt')
    expect(searchSymbolIndex(index, 'therefore').slice(0, 8).map(s => s.cmd)).to.include('\\therefore')
  })

  it('includes curated structural snippets, key STEM symbols, and rich aliases', function () {
    const byCmd = new Map(SYMBOLS.map(s => [s.cmd, s]))

    const alpha = byCmd.get('\\alpha')
    expect(alpha?.category).to.equal('Greek')
    expect(alpha?.tier).to.equal(1)
    expect(alpha?.glyph).to.equal('α')
    expect(alpha?.pkg).to.equal(undefined)

    const varnothing = byCmd.get('\\varnothing')
    expect(varnothing?.pkg).to.equal('amssymb')
    expect(varnothing?.safeAutoImport).to.equal(true)
    expect(varnothing?.glyph).to.equal('∅')

    const lightning = byCmd.get('\\lightning')
    expect(lightning?.pkg).to.equal('stmaryrd')
    expect(lightning?.aliases).to.include('contradiction')

    const implies = byCmd.get('\\Rightarrow')
    expect(implies?.aliases).to.include('implies')

    const iff = byCmd.get('\\Leftrightarrow')
    expect(iff?.aliases).to.include('iff')

    const frac = byCmd.get('\\frac')
    expect(frac?.snippet).to.equal('\\frac{$1}{$2}')
    expect(frac?.katex).to.equal(true)

    const sqrt = byCmd.get('\\sqrt')
    expect(sqrt?.snippet).to.equal('\\sqrt{$1}')
    expect(sqrt?.katex).to.equal(true)

    const binom = byCmd.get('\\binom')
    expect(binom?.snippet).to.equal('\\binom{$1}{$2}')
    expect(binom?.pkg).to.equal('amsmath')

    const overset = byCmd.get('\\overset')
    expect(overset?.snippet).to.equal('\\overset{$1}{$2}')
    expect(overset?.pkg).to.equal('amsmath')

    const textReg = byCmd.get('\\textregistered')
    expect(textReg?.mode).to.equal('text')

    const textDeg = byCmd.get('\\textdegree')
    expect(textDeg?.mode).to.equal('text')
    expect(textDeg?.pkg).to.equal('textcomp')
  })

  it('loads the catalog asynchronously via loadSymbols and caches it', async function () {
    const loaded = await loadSymbols()
    expect(loaded.length).to.be.greaterThan(0)
    expect(getCachedSymbols()).to.equal(loaded)
  })

  it('registers all symbol-palette i18n keys in extracted-translations.json and locale bundles', function () {
    const requiredKeys = [
      ...SYMBOL_CATEGORIES.map(c => c.translationKey),
      'symbol_palette_pinned',
      'symbol_palette_in_this_doc',
      'symbol_palette_pin',
      'symbol_palette_unpin',
      'symbol_palette_search_placeholder',
      'symbol_palette_quick_picker_title',
      'symbol_palette_loading',
      'symbol_palette_pkg_added',
      'symbol_palette_pkg_confirm',
      'symbol_palette_pkg_conflict',
      'symbol_palette_only_compilers',
      'add',
      'symbol_palette_pkg_reminder',
      'symbol_palette_undo',
      'symbol_palette_no_pinned',
      'symbol_palette_no_recent',
      'symbol_palette_no_in_doc',
    ]

    const localesDir = path.resolve(__dirname, '../../../../locales')
    const localeFiles = fs.readdirSync(localesDir).filter(f => f.endsWith('.json'))
    expect(localeFiles.length).to.equal(19)

    for (const key of requiredKeys) {
      expect(
        Object.prototype.hasOwnProperty.call(extractedTranslations, key),
        `Key "${key}" missing from frontend/extracted-translations.json`
      ).to.equal(true)
      expect(
        (enTranslations as Record<string, string>)[key],
        `Key "${key}" missing from locales/en.json`
      ).to.be.a('string').and.not.be.empty
      expect(
        (viTranslations as Record<string, string>)[key],
        `Key "${key}" missing from locales/vi.json`
      ).to.be.a('string').and.not.be.empty
      for (const file of localeFiles) {
        const bundle = JSON.parse(
          fs.readFileSync(path.join(localesDir, file), 'utf8')
        ) as Record<string, string>
        expect(
          bundle[key],
          `Key "${key}" missing from locales/${file}`
        ).to.be.a('string').and.not.be.empty
      }
    }
  })
})
