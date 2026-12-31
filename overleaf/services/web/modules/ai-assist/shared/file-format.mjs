// What a project file is written in, from its name: the one place that decides,
// for the agent, the AI features of the editor and the MCP tools.

/** @typedef {'latex'|'typst'|'bib'|'markdown'|'code'|'text'} FileFormat */

const EXTENSIONS = {
  latex:
    'tex latex ltx sty cls clo def ldf lco dtx ins inc tikz pgf bbx cbx lbx dbx fd bbl xmpdata pdf_tex pdf_t eps_tex rtex rnw lhs hak brf hva pstex pstex_t gin fontspec pygstyle pygtex ps_tex',
  typst: 'typ',
  bib: 'bib bibtex',
  markdown: 'md markdown rmd qmd',
}

/** The languages of the `code` files, as a prompt names them. */
const CODE_LANGUAGES = {
  py: 'Python',
  lua: 'Lua',
  m: 'MATLAB',
  asy: 'Asymptote',
  hs: 'Haskell',
  lean: 'Lean',
  lean4: 'Lean',
  gv: 'Graphviz DOT',
  mf: 'Metafont',
  mk: 'Make',
  yml: 'YAML',
  yaml: 'YAML',
  cfg: 'configuration',
  bst: 'BibTeX style',
  ist: 'MakeIndex style',
  mtx: 'font metrics',
}

const CODE_FILE_NAMES = {
  latexmkrc: 'Perl (latexmk configuration)',
  '.latexmkrc': 'Perl (latexmk configuration)',
  makefile: 'Make',
  gnumakefile: 'Make',
}

const FORMAT_OF_EXTENSION = new Map(
  Object.entries(EXTENSIONS).flatMap(([format, list]) =>
    list.split(' ').map(extension => [extension, format])
  )
)

function nameOf(path) {
  return String(path ?? '')
    .split('/')
    .pop()
    .toLowerCase()
}

function extensionOf(path) {
  const name = nameOf(path)
  const dot = name.lastIndexOf('.')
  return dot === -1 ? '' : name.slice(dot + 1)
}

/** The language of a `code` file, or null for any other file. */
export function codeLanguageOf(path) {
  const name = nameOf(path)
  if (Object.hasOwn(CODE_FILE_NAMES, name)) return CODE_FILE_NAMES[name]
  const extension = extensionOf(path)
  return Object.hasOwn(CODE_LANGUAGES, extension)
    ? CODE_LANGUAGES[extension]
    : null
}

/**
 * The format of a file. The case of its name does not matter, and a name that
 * says nothing is plain text.
 *
 * @param {string | null | undefined} path
 * @returns {FileFormat}
 */
export function formatOf(path) {
  if (codeLanguageOf(path)) return 'code'
  return FORMAT_OF_EXTENSION.get(extensionOf(path)) ?? 'text'
}

/** Whether R code in the file runs when the project compiles. */
export function hasRChunks(path) {
  return /^(?:rmd|rnw|rtex)$/.test(extensionOf(path))
}

/** Whether the file sets up what a compile runs: latexmk, or the lexers of minted. */
export function isBuildScript(path) {
  return /^(?:\.?latexmkrc|\.latexminted_config)$/.test(nameOf(path))
}
