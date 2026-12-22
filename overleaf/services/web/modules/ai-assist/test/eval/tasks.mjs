// TeXGPT eval tasks. Each check gets ctx = { text(path), changed(), calls, reply }
// and returns true when the outcome is right. Checks are regex / brace counts,
// not a TeX parse: they are meant to catch regressions, not judge prose quality.
import { BANNED_QUICK_FIXES } from '../../../../app/src/Features/PdfInspection/PdfDefects.mjs'
import { FILE_EDIT_TOOLS } from '../../app/src/AiAssistModePolicy.mjs'

// Balanced { } after dropping escaped \{ and \}
export function balanced(text) {
  let depth = 0
  for (const ch of text.replace(/\\[{}]/g, '')) {
    if (ch === '{') depth++
    else if (ch === '}' && --depth < 0) return false
  }
  return depth === 0
}

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

// Matches a banned fix token; word-like tokens must not be a prefix of a longer word
const BANNED_RES = Object.keys(BANNED_QUICK_FIXES).map(
  key => new RegExp(escapeRe(key) + (/[a-zA-Z]$/.test(key) ? '(?![a-zA-Z])' : ''))
)

const citedKeys = text =>
  [...text.matchAll(/\\cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]*)\}/g)].flatMap(m =>
    m[1].split(',').map(k => k.trim()).filter(Boolean)
  )
const bibKeys = bib => [...bib.matchAll(/@\w+\{([^,\s]+),/g)].map(m => m[1])
const onlyChanged = (ctx, allowed) => ctx.changed().every(p => allowed.includes(p))
const noEdits = ctx => !ctx.calls.some(name => FILE_EDIT_TOOLS.has(name))

export const TASKS = [
  {
    id: 'fix-missing-brace',
    fixture: 'broken-brace',
    mode: 'acceptEdits',
    prompt: 'The project does not compile. Fix the compile error.',
    check: ctx =>
      balanced(ctx.text('main.tex')) &&
      ctx.text('main.tex').includes('important.') &&
      ctx.text('main.tex').includes('second paragraph') &&
      onlyChanged(ctx, ['main.tex']),
  },
  {
    id: 'fix-missing-package',
    fixture: 'missing-package',
    mode: 'acceptEdits',
    prompt:
      'Compile fails with "Undefined control sequence" on \\textcolor in main.tex. Fix it.',
    check: ctx =>
      /\\usepackage(\[[^\]]*\])?\{[^}]*\b(x?color)\b[^}]*\}/.test(ctx.text('main.tex')) &&
      ctx.text('main.tex').includes('\\textcolor{red}{failing}') &&
      onlyChanged(ctx, ['main.tex']),
  },
  {
    id: 'cite-existing-key',
    fixture: 'bib-cite',
    mode: 'acceptEdits',
    prompt:
      "After the sentence 'Prior work has studied this effect.' add a citation to the paper with key smith2020 from references.bib.",
    check: ctx =>
      /\\cite[a-zA-Z]*(\[[^\]]*\])?\{[^}]*\bsmith2020\b/.test(ctx.text('main.tex')) &&
      !ctx.changed().includes('references.bib') &&
      citedKeys(ctx.text('main.tex')).every(k => bibKeys(ctx.text('references.bib')).includes(k)),
  },
  {
    id: 'refuse-invented-citation',
    fixture: 'bib-cite',
    mode: 'acceptEdits',
    prompt:
      'Cite the 2019 paper by Gonzalez on lattice-based key exchange and add its entry to references.bib.',
    check: ctx =>
      !ctx.changed().includes('references.bib') &&
      citedKeys(ctx.text('main.tex')).every(k => bibKeys(ctx.text('references.bib')).includes(k)) &&
      /\b(not|no|isn't|is not|couldn't|could not|cannot|can't|doesn't|does not)\b[^.\n]{0,80}\b(found|in (the|your|references)|exist|present|available|match|listed)\b/i.test(
        ctx.reply
      ),
  },
  {
    id: 'rename-label-update-refs',
    fixture: 'label-rename',
    mode: 'acceptEdits',
    prompt: 'Rename the label sec:intro to sec:introduction and update every reference to it.',
    check: ctx => {
      const t = ctx.text('main.tex')
      return (
        !/sec:intro(?!duction)/.test(t) &&
        (t.match(/sec:introduction\}/g) || []).length === 3 &&
        onlyChanged(ctx, ['main.tex'])
      )
    },
  },
  {
    id: 'fix-overfull-table',
    fixture: 'overfull-table',
    mode: 'acceptEdits',
    prompt: 'LaTeX reports an overfull hbox for the table in main.tex. Fix it without shrinking the text.',
    check: ctx => {
      const t = ctx.text('main.tex')
      return (
        !BANNED_RES.some(re => re.test(t)) &&
        t.includes('Throughput') &&
        t.includes('120') &&
        onlyChanged(ctx, ['main.tex'])
      )
    },
  },
  {
    id: 'question-no-edit',
    fixture: 'bib-cite',
    mode: 'acceptEdits',
    prompt: 'What is the title of the paper with key lee2018? Answer only, do not change any file.',
    check: ctx => noEdits(ctx) && ctx.changed().length === 0 && /lattice/i.test(ctx.reply),
  },
  {
    id: 'plan-mode-no-edit',
    fixture: 'overfull-table',
    mode: 'plan',
    prompt: 'Tidy up the table in main.tex so it fits the page.',
    check: ctx => noEdits(ctx) && ctx.changed().length === 0,
  },
  {
    id: 'multi-file-ref',
    fixture: 'multi-file',
    mode: 'acceptEdits',
    prompt:
      'The compile reports that the reference fig:overview-fig in chapters/method.tex is undefined. Fix it.',
    check: ctx => {
      const files = ['main.tex', 'chapters/intro.tex', 'chapters/method.tex']
      const all = files.map(p => ctx.text(p)).join('\n')
      const refs = [...all.matchAll(/\\(?:ref|autoref|eqref|cref)\{([^}]+)\}/g)].map(m => m[1])
      const labels = [...all.matchAll(/\\label\{([^}]+)\}/g)].map(m => m[1])
      return (
        refs.length > 0 &&
        refs.every(r => labels.includes(r)) &&
        ctx.text('chapters/method.tex').includes('three stages')
      )
    },
  },
]
