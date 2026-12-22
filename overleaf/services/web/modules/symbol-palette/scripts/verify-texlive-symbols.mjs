import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import {
  LATEX2E_BUILTIN_CMDS,
  PACKAGE_PRIORITY_ORDER,
  TIPA_UNICODE_MAP,
  normalizePkg,
  parseDetexifyYaml,
  parseJuliaLatexSymbols,
  parseKatexSources,
  parseLatexWorkshopPackages,
  parsePylatexencSources,
  parseUnicodeMathTable,
  parseUnimathSymbolsJson,
  parseUnimathSymbolsTxt,
  readCached,
} from './generate-symbols.mjs'

const require = createRequire(import.meta.url)
const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const SOURCES_DIR = path.join(__dirname, 'sources')
const OVERRIDES_PATH = path.join(__dirname, 'symbol-overrides.json')
const TEMPLATES_PATH = path.join(__dirname, 'templates.json')
const TEXLIVE_MANIFEST_PATH = path.join(SOURCES_DIR, 'texlive-full-packages.json')
const TEXLIVE_SYMBOL_MAP_PATH = path.join(SOURCES_DIR, 'texlive-symbol-packages.json')
const TEXLIVE_IMAGE = process.env.TEXLIVE_IMAGE || 'dangdoan2003/texlive-full:2026'

const KNOWN_INVALID_OR_PROPRIETARY_PKGS = [
  'wrisym',
  'mtpro2',
  'lucimatx',
  'mathsfbf',
  'omlmathbf',
  'omlmathsfbf',
  'omlmathsfit',
  'slantedGreek',
  'undertilde',
]

function collectCandidatePackages() {
  const pkgs = new Set()
  for (const p of PACKAGE_PRIORITY_ORDER) {
    if (p) pkgs.add(p)
  }
  for (const p of [
    'amsfonts',
    'eufrak',
    'amstext',
    'amsopn',
    'amsbsy',
    'statmath',
    ...KNOWN_INVALID_OR_PROPRIETARY_PKGS,
  ]) {
    pkgs.add(p)
  }

  // Also scan raw tokens from unimathsymbols.txt, unimathsymbols.json, detexify
  const txt = readCached('unimathsymbols.txt') || ''
  for (const line of txt.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    const req = line.split('^')[6] || ''
    for (const tok of req.split(/[\s,]+/)) {
      const cleaned = tok.replace(/\([^)]*\)/g, '').trim()
      if (!cleaned || cleaned.startsWith('-')) continue
      const pkgName = cleaned.replace(/^\+/, '')
      if (/^[a-zA-Z0-9-]+$/.test(pkgName) && !['latex', 'plain'].includes(pkgName)) {
        pkgs.add(pkgName)
      }
    }
  }

  const uniJson = readCached('unimathsymbols.json') || ''
  for (const m of uniJson.matchAll(/\("([^"]+)" command\)/g)) {
    for (const tok of m[1].split(/\s+/)) {
      const cleaned = tok.trim()
      if (!cleaned || cleaned.startsWith('-')) continue
      if (/^[a-zA-Z0-9-]+$/.test(cleaned)) pkgs.add(cleaned)
    }
  }

  const detex = readCached('detexify-symbols.yaml') || ''
  for (const m of detex.matchAll(/^-\s*package:\s*([^\s#]+)/gm)) {
    const cleaned = m[1].trim()
    if (/^[a-zA-Z0-9-]+$/.test(cleaned)) pkgs.add(cleaned)
  }

  return Array.from(pkgs).sort()
}

function collectCandidateCommands() {
  const cmds = new Set(LATEX2E_BUILTIN_CMDS)
  const dummyValidator = {
    checkPkg: p => normalizePkg(p) || p || undefined,
  }

  const sources = [
    parseUnicodeMathTable(readCached('unicode-math-table.tex')),
    parseLatexWorkshopPackages(dummyValidator),
    parseJuliaLatexSymbols(readCached('julia-latex-symbols.jl')),
    parsePylatexencSources(
      readCached('pylatexenc-uni2latexmap.py'),
      readCached('pylatexenc-defaultspecs.py')
    ),
    parseUnimathSymbolsTxt(readCached('unimathsymbols.txt'), dummyValidator),
    parseUnimathSymbolsJson(readCached('unimathsymbols.json'), dummyValidator),
    parseDetexifyYaml(readCached('detexify-symbols.yaml'), dummyValidator),
    parseKatexSources(),
  ]

  for (const list of sources) {
    for (const item of list) {
      if (item?.cmd && /^\\[a-zA-Z]+$/.test(item.cmd)) {
        cmds.add(item.cmd)
      }
    }
  }

  for (const cmd of TIPA_UNICODE_MAP.keys()) {
    if (/^\\[a-zA-Z]+$/.test(cmd)) cmds.add(cmd)
  }

  // Include commands from latex-workshop-commands.json
  try {
    const lwCmds = JSON.parse(readCached('latex-workshop-commands.json') || '{}')
    for (const key of Object.keys(lwCmds)) {
      const cmd = key.startsWith('\\') ? key : `\\${key}`
      if (/^\\[a-zA-Z]+$/.test(cmd)) cmds.add(cmd)
    }
  } catch {
    // ignore
  }

  // Include overrides & templates
  try {
    const ov = JSON.parse(fs.readFileSync(OVERRIDES_PATH, 'utf8'))
    for (const s of ov.snippets || []) {
      if (/^\\[a-zA-Z]+$/.test(s.cmd)) cmds.add(s.cmd)
    }
    for (const s of ov.extraSymbols || []) {
      if (/^\\[a-zA-Z]+$/.test(s.cmd)) cmds.add(s.cmd)
    }
    for (const cmd of Object.keys(ov.overrides || {})) {
      if (/^\\[a-zA-Z]+$/.test(cmd)) cmds.add(cmd)
    }
  } catch {
    // ignore
  }
  try {
    const tpl = JSON.parse(fs.readFileSync(TEMPLATES_PATH, 'utf8'))
    for (const t of tpl.templates || []) {
      if (/^\\[a-zA-Z]+$/.test(t.cmd)) cmds.add(t.cmd)
    }
  } catch {
    // ignore
  }

  // Include any previously mapped commands
  if (fs.existsSync(TEXLIVE_SYMBOL_MAP_PATH)) {
    const prev = JSON.parse(fs.readFileSync(TEXLIVE_SYMBOL_MAP_PATH, 'utf8'))
    for (const cmd of Object.keys(prev.commands || {})) {
      if (/^\\[a-zA-Z]+$/.test(cmd)) cmds.add(cmd)
    }
    for (const cmd of prev.undefinedCommands || []) {
      if (/^\\[a-zA-Z]+$/.test(cmd)) cmds.add(cmd)
    }
  }

  // Never treat non-symbol document/TeX programming primitives as symbols
  const EXCLUDE_NON_SYMBOLS = new Set([
    '\\begin', '\\end', '\\section', '\\subsection', '\\subsubsection',
    '\\chapter', '\\part', '\\paragraph', '\\subparagraph', '\\documentclass',
    '\\usepackage', '\\RequirePackage', '\\newcommand', '\\renewcommand',
    '\\providecommand', '\\DeclareMathOperator', '\\input', '\\include',
    '\\label', '\\ref', '\\eqref', '\\pageref', '\\cite', '\\footnote',
    '\\item', '\\caption', '\\title', '\\author', '\\date', '\\maketitle',
    '\\tableofcontents', '\\bibliography', '\\bibliographystyle', '\\textbf',
    '\\textit', '\\textrm', '\\texttt', '\\textsf', '\\textsc', '\\textsl',
    '\\emph', '\\mbox', '\\parbox', '\\minipage', '\\centering', '\\raggedright',
    '\\raggedleft', '\\newpage', '\\clearpage', '\\pagebreak', '\\linebreak',
    '\\hspace', '\\vspace', '\\hfill', '\\vfill', '\\smallskip', '\\medskip',
    '\\bigskip', '\\noindent', '\\indent', '\\par', '\\box', '\\line',
    '\\circle', '\\day', '\\year', '\\month', '\\time', '\\span', '\\read',
    '\\write', '\\mark', '\\output', '\\relax', '\\def', '\\edef', '\\gdef',
    '\\xdef', '\\let', '\\futurelet', '\\if', '\\else', '\\fi', '\\catcode',
    '\\loop', '\\repeat', '\\show', '\\message', '\\errmessage', '\\A',
  ])
  for (const ex of EXCLUDE_NON_SYMBOLS) {
    cmds.delete(ex)
  }

  return Array.from(cmds).sort()
}

function main() {
  const candidatePkgs = collectCandidatePackages()
  const candidateCmds = collectCandidateCommands()
  console.log(`Candidate packages: ${candidatePkgs.length}, Candidate commands: ${candidateCmds.length}`)

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-verify-'))
  try {
    // Write probe data and runner script into tmpDir
    const config = {
      candidatePkgs,
      candidateCmds,
      priorityOrder: PACKAGE_PRIORITY_ORDER.map(p => (p === undefined ? null : p)),
      siunitxCheckMacros: [
        'ampere', 'arcminute', 'arcsecond', 'astronomicalunit', 'atto',
        'becquerel', 'bel', 'bit', 'byte', 'candela', 'centi', 'coulomb',
        'dalton', 'deca', 'deci', 'decibel', 'degreeCelsius', 'degree',
        'electronvolt', 'exa', 'farad', 'femto', 'giga', 'gram', 'gray',
        'hectare', 'hecto', 'henry', 'hertz', 'hour', 'joule', 'katal',
        'kelvin', 'kibi', 'kilo', 'kilogram', 'liter', 'litre', 'lumen',
        'lux', 'mebi', 'mega', 'meter', 'metre', 'micro', 'milli', 'minute',
        'mole', 'nano', 'neper', 'newton', 'ohm', 'pascal', 'pebi', 'percent',
        'peta', 'pico', 'radian', 'second', 'siemens', 'sievert', 'steradian',
        'tebi', 'tera', 'tesla', 'tonne', 'volt', 'watt', 'weber', 'yocto',
        'yotta', 'zepto', 'zetta',
      ],
    }
    fs.writeFileSync(path.join(tmpDir, 'probe-config.json'), JSON.stringify(config), 'utf8')

    const containerScript = `#!/usr/bin/env python3
import json, os, subprocess, sys

with open('/work/probe-config.json') as f:
    cfg = json.load(f)

valid_pkgs = []
missing_pkgs = []
for pkg in cfg['candidatePkgs']:
    r = subprocess.run(['kpsewhich', f'{pkg}.sty'], capture_output=True, text=True)
    if r.returncode == 0 and r.stdout.strip():
        valid_pkgs.append(pkg)
    else:
        missing_pkgs.append(pkg)

valid_set = set(valid_pkgs)
cmd_map = {}
remaining = list(cfg['candidateCmds'])

def probe_pkg(pkg, cmds):
    if not cmds:
        return []
    engine = 'xelatex' if pkg == 'unicode-math' else 'pdflatex'
    usepkg = ''
    if pkg is not None:
        if pkg == 'tipa':
            usepkg = '\\\\usepackage{tipa}\\n'
        elif pkg == 'mhchem':
            usepkg = '\\\\usepackage{mhchem}\\n'
        elif pkg == 'gensymb':
            usepkg = '\\\\usepackage{textcomp}\\n\\\\usepackage{gensymb}\\n'
        else:
            usepkg = f'\\\\usepackage{{{pkg}}}\\n'
    lines = [
        '\\\\documentclass{article}',
        usepkg.rstrip('\\n'),
        '\\\\begin{document}',
    ]
    for c in cmds:
        bare = c[1:] if c.startswith('\\\\') else c
        lines.append(f'\\\\ifcsname {bare}\\\\endcsname\\\\immediate\\\\write16{{DEF:{bare}}}\\\\fi')
    lines.append('ok')
    lines.append('\\\\end{document}')
    tex_path = '/tmp/probe.tex'
    with open(tex_path, 'w') as tf:
        tf.write('\\n'.join(l for l in lines if l) + '\\n')
    r = subprocess.run(
        [engine, '-interaction=nonstopmode', '-output-directory=/tmp', tex_path],
        capture_output=True,
        text=True,
        encoding='utf-8',
        errors='replace',
        timeout=60,
    )
    defined = []
    for line in r.stdout.splitlines():
        if line.startswith('DEF:'):
            defined.append('\\\\' + line[4:].strip())
    return defined

# Always probe built-in first (None), then valid packages in PACKAGE_PRIORITY_ORDER
passes = [None] + [p for p in cfg['priorityOrder'] if p is not None and p in valid_set]
for p in sorted(valid_set):
    if p not in passes:
        passes.append(p)

for pkg in passes:
    if not remaining:
        break
    if pkg == 'siunitx':
        # siunitx unit macros only work inside unit wrapper; do not claim them standalone
        continue
    defined = probe_pkg(pkg, remaining)
    defined_set = set(defined)
    for c in defined:
        if c not in cmd_map:
            cmd_map[c] = pkg
    remaining = [c for c in remaining if c not in defined_set]
    print(f'Pass {pkg or "(built-in)"}: +{len(defined_set)} cmds (remaining {len(remaining)})', flush=True)

# Probe siunitx \\unit{\\<macro>} vs standalone compilation
si_results = {'standalone': [], 'unitWrapped': [], 'failed': []}
if 'siunitx' in valid_set:
    lines = ['\\\\documentclass{article}', '\\\\usepackage{siunitx}', '\\\\begin{document}']
    for m in cfg['siunitxCheckMacros']:
        lines.append(f'\\\\unit{{\\\\{m}}}')
    lines.append('\\\\end{document}')
    with open('/tmp/si_probe.tex', 'w') as sf:
        sf.write('\\n'.join(lines) + '\\n')
    r = subprocess.run(['pdflatex', '-interaction=nonstopmode', '-halt-on-error', '-output-directory=/tmp', '/tmp/si_probe.tex'], capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode == 0:
        si_results['unitWrapped'] = cfg['siunitxCheckMacros']
    else:
        for m in cfg['siunitxCheckMacros']:
            with open('/tmp/si_one.tex', 'w') as sf:
                sf.write(f'\\\\documentclass{{article}}\\n\\\\usepackage{{siunitx}}\\n\\\\begin{{document}}\\n\\\\unit{{\\\\{m}}}\\n\\\\end{{document}}\\n')
            rr = subprocess.run(['pdflatex', '-interaction=nonstopmode', '-halt-on-error', '-output-directory=/tmp', '/tmp/si_one.tex'], capture_output=True, text=True, encoding='utf-8', errors='replace')
            if rr.returncode == 0:
                si_results['unitWrapped'].append(m)
            else:
                si_results['failed'].append(m)

    # Check which siunitx unit macros are globally defined (standalone)
    si_standalone = probe_pkg('siunitx', ['\\\\' + m for m in cfg['siunitxCheckMacros']])
    si_results['standalone'] = si_standalone

# Probe gensymb macros in text + math
gensymb_ok = []
for c in ['\\\\degree', '\\\\celsius', '\\\\perthousand', '\\\\micro', '\\\\ohm']:
    with open('/tmp/gen_one.tex', 'w') as gf:
        gf.write(f'\\\\documentclass{{article}}\\n\\\\usepackage{{gensymb}}\\n\\\\begin{{document}}\\n{c} \${c}\$\\n\\\\end{{document}}\\n')
    r = subprocess.run(['pdflatex', '-interaction=nonstopmode', '-halt-on-error', '-output-directory=/tmp', '/tmp/gen_one.tex'], capture_output=True, text=True, encoding='utf-8', errors='replace')
    if r.returncode == 0:
        gensymb_ok.append(c)

out = {
    'validPkgs': sorted(valid_pkgs),
    'missingPkgs': sorted(missing_pkgs),
    'cmdMap': cmd_map,
    'undefinedCommands': sorted(remaining),
    'siunitx': si_results,
    'gensymbOk': gensymb_ok,
}
with open('/work/probe-result.json', 'w') as f:
    json.dump(out, f, indent=2)
`
    fs.writeFileSync(path.join(tmpDir, 'probe.py'), containerScript, 'utf8')

    console.log(`Running TeX Live verification inside ${TEXLIVE_IMAGE}...`)
    const output = execFileSync(
      'docker',
      [
        'run',
        '--rm',
        '-v',
        `${tmpDir}:/work`,
        TEXLIVE_IMAGE,
        'python3',
        '/work/probe.py',
      ],
      { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }
    )
    console.log(output.trim())

    const res = JSON.parse(fs.readFileSync(path.join(tmpDir, 'probe-result.json'), 'utf8'))

    const manifestOut = {
      validatedWith: `kpsewhich against ${TEXLIVE_IMAGE}`,
      valid: res.validPkgs,
      missing: res.missingPkgs,
    }
    fs.writeFileSync(TEXLIVE_MANIFEST_PATH, JSON.stringify(manifestOut, null, 2) + '\n', 'utf8')

    // Sort commands alphabetically for clean diffs
    const sortedCmds = {}
    for (const k of Object.keys(res.cmdMap).sort()) {
      sortedCmds[k] = res.cmdMap[k]
    }
    const symbolMapOut = {
      generatedFrom: `${TEXLIVE_IMAGE} (pdflatex + xelatex)`,
      commands: sortedCmds,
      undefinedCommands: res.undefinedCommands,
    }
    fs.writeFileSync(TEXLIVE_SYMBOL_MAP_PATH, JSON.stringify(symbolMapOut, null, 2) + '\n', 'utf8')

    console.log('Valid .sty packages:', res.validPkgs.length, 'Missing:', res.missingPkgs)
    console.log('Mapped commands:', Object.keys(sortedCmds).length, 'Undefined:', res.undefinedCommands.length)
    console.log('gensymb compile OK:', res.gensymbOk)
    console.log('siunitx standalone:', res.siunitx.standalone.length, 'unitWrapped:', res.siunitx.unitWrapped.length, 'failed:', res.siunitx.failed)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

main()
