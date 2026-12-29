import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const katex = require('katex')
require('katex/contrib/mhchem')

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const MODULE_ROOT = path.resolve(__dirname, '..')
const SOURCES_DIR = path.join(__dirname, 'sources')
const OVERRIDES_PATH = path.join(__dirname, 'symbol-overrides.json')
const TEMPLATES_PATH = path.join(__dirname, 'templates.json')
const TEXLIVE_MANIFEST_PATH = path.join(SOURCES_DIR, 'texlive-full-packages.json')
const TEXLIVE_SYMBOL_MAP_PATH = path.join(SOURCES_DIR, 'texlive-symbol-packages.json')
const OUTPUT_DIR = path.join(MODULE_ROOT, 'frontend/js/data')

const UPSTREAM_SOURCES = [
  {
    filename: 'unicode-math-table.tex',
    required: false,
    urls: [
      'https://raw.githubusercontent.com/latex3/unicode-math/main/unicode-math-table.tex',
      'https://raw.githubusercontent.com/latex3/unicode-math/master/unicode-math-table.tex',
    ],
  },
  {
    filename: 'unimathsymbols.txt',
    required: false,
    urls: [
      'https://raw.githubusercontent.com/James-Yu/LaTeX-Workshop/master/dev/unimathsymbols.txt',
      'https://raw.githubusercontent.com/kawabata/math-symbols/master/unimathsymbols.txt',
      'http://milde.users.sourceforge.net/LUCR/Math/data/unimathsymbols.txt',
    ],
  },
  {
    filename: 'unimathsymbols.json',
    required: false,
    urls: [
      'https://raw.githubusercontent.com/James-Yu/LaTeX-Workshop/master/data/unimathsymbols.json',
    ],
  },
  {
    filename: 'detexify-symbols.yaml',
    required: false,
    urls: [
      'https://raw.githubusercontent.com/kirel/detexify/master/lib/latex/symbols.yaml',
    ],
  },
  {
    filename: 'latex-workshop-commands.json',
    required: false,
    urls: [
      'https://raw.githubusercontent.com/James-Yu/LaTeX-Workshop/master/data/commands.json',
    ],
  },
  {
    filename: 'w3c-unicode.xml',
    required: false,
    urls: [
      'https://raw.githubusercontent.com/w3c/xml-entities/gh-pages/unicode.xml',
      'https://raw.githubusercontent.com/w3c/xml-entities/main/unicode.xml',
      'https://www.w3.org/2003/entities/2007xml/unicode.xml',
    ],
  },
  {
    filename: 'julia-latex-symbols.jl',
    required: false,
    urls: [
      'https://raw.githubusercontent.com/JuliaLang/julia/master/stdlib/REPL/src/latex_symbols.jl',
      'https://raw.githubusercontent.com/JuliaLang/julia/release-1.11/stdlib/REPL/src/latex_symbols.jl',
    ],
  },
  {
    filename: 'pylatexenc-uni2latexmap.py',
    required: false,
    urls: [
      'https://raw.githubusercontent.com/phfaist/pylatexenc/master/pylatexenc/latexencode/_uni2latexmap.py',
    ],
  },
  {
    filename: 'pylatexenc-defaultspecs.py',
    required: false,
    urls: [
      'https://raw.githubusercontent.com/phfaist/pylatexenc/master/pylatexenc/latex2text/_defaultspecs.py',
    ],
  },
  ...[
    'amsmath',
    'amssymb',
    'stmaryrd',
    'esint',
    'mathrsfs',
    'upgreek',
    'textcomp',
    'wasysym',
    'bbm',
    'MnSymbol',
    'fdsymbol',
    'stix2',
    'txfonts',
    'eurosym',
    'marvosym',
    'mathtools',
    'latexsym',
    'gensymb',
    'cancel',
    'braket',
    'dsfont',
    'siunitx',
    'pifont',
    'tipa',
    'mhchem',
  ].map(pkg => ({
    filename: `packages-${pkg}.json`,
    required: false,
    urls: [
      `https://raw.githubusercontent.com/James-Yu/LaTeX-Workshop/master/data/packages/${pkg}.json`,
      `https://raw.githubusercontent.com/James-Yu/LaTeX-Workshop/master/dev/packages/${pkg}.json`,
    ],
  })),
]

const SAFE_PACKAGES = new Set([
  'amsmath',
  'amssymb',
  'amsfonts',
  'stmaryrd',
  'esint',
  'mathrsfs',
  'bbm',
  'bbold',
  'upgreek',
  'textcomp',
  'mathtools',
  'latexsym',
  'wasysym',
  'dsfont',
  'marvosym',
  'eurosym',
  'cancel',
  'braket',
  'bm',
  'mathdots',
  'gensymb',
  'cmll',
  'tipa',
  'pifont',
  'mhchem',
  'siunitx',
  'skull',
  'colonequals',
  'statmath',
  'amsxtra',
  'mathcomp',
])

const UNICODE_ONLY_PACKAGES = new Set(['unicode-math'])

const UNSAFE_FONT_PACKAGES = new Set(
  require('../frontend/js/data/font-warning-packages.json')
)

const PACKAGE_PRIORITY_ORDER = [
  undefined, // 0: built-in LaTeX2e
  'amsmath',
  'amssymb',
  'mathtools',
  'stmaryrd',
  'upgreek',
  'gensymb',
  'cancel',
  'braket',
  'dsfont',
  'esint',
  'bbm',
  'wasysym',
  'pifont',
  'tipa',
  'mhchem',
  'siunitx',
  'eurosym',
  'marvosym',
  'mathrsfs',
  'textcomp',
  'cmll',
  'latexsym',
  'bm',
  'mathdots',
  'bbold',
  'mathbbol',
  'skull',
  'colonequals',
  'statmath',
  'amsxtra',
  'mathcomp',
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
  'urwchancal',
  'oz',
  'unicode-math',
]

const PACKAGE_PRIORITY_MAP = new Map(
  PACKAGE_PRIORITY_ORDER.map((pkg, idx) => [pkg, idx])
)

export function getPkgPriority(pkg) {
  if (pkg === undefined || pkg === null) return 0
  if (PACKAGE_PRIORITY_MAP.has(pkg)) return PACKAGE_PRIORITY_MAP.get(pkg)
  if (UNSAFE_FONT_PACKAGES.has(pkg)) return 40
  if (SAFE_PACKAGES.has(pkg)) return 29
  return 35
}

export function pickPreferredPkg(pkgA, pkgB) {
  if (pkgA === pkgB) return pkgA
  if (pkgA === undefined) return pkgB
  if (pkgB === undefined) return pkgA
  return getPkgPriority(pkgA) <= getPkgPriority(pkgB) ? pkgA : pkgB
}

const LATEX2E_BUILTIN_CMDS = new Set([
  '\\alpha', '\\beta', '\\gamma', '\\delta', '\\epsilon', '\\varepsilon',
  '\\zeta', '\\eta', '\\theta', '\\vartheta', '\\iota', '\\kappa', '\\lambda',
  '\\mu', '\\nu', '\\xi', '\\pi', '\\varpi', '\\rho', '\\varrho', '\\sigma',
  '\\varsigma', '\\tau', '\\upsilon', '\\phi', '\\varphi', '\\chi', '\\psi',
  '\\omega', '\\Gamma', '\\Delta', '\\Theta', '\\Lambda', '\\Xi', '\\Pi',
  '\\Sigma', '\\Upsilon', '\\Phi', '\\Psi', '\\Omega',
  '\\pm', '\\mp', '\\times', '\\div', '\\cdot', '\\ast', '\\star', '\\circ',
  '\\bullet', '\\cap', '\\cup', '\\uplus', '\\sqcap', '\\sqcup', '\\vee',
  '\\wedge', '\\setminus', '\\wr', '\\diamond', '\\bigtriangleup',
  '\\bigtriangledown', '\\triangleleft', '\\triangleright', '\\oplus',
  '\\ominus', '\\otimes', '\\oslash', '\\odot', '\\bigcirc', '\\dagger',
  '\\ddagger', '\\amalg', '\\leq', '\\le', '\\prec', '\\preceq', '\\ll',
  '\\subset', '\\subseteq', '\\sqsubseteq', '\\in', '\\vdash', '\\geq',
  '\\ge', '\\succ', '\\succeq', '\\gg', '\\supset', '\\supseteq',
  '\\sqsupseteq', '\\ni', '\\owns', '\\dashv', '\\equiv', '\\sim', '\\simeq',
  '\\asymp', '\\approx', '\\cong', '\\neq', '\\ne', '\\doteq', '\\propto',
  '\\models', '\\perp', '\\mid', '\\parallel', '\\bowtie', '\\smile',
  '\\frown', '\\notin', '\\leftarrow', '\\gets', '\\Leftarrow',
  '\\rightarrow', '\\to', '\\Rightarrow', '\\leftrightarrow',
  '\\Leftrightarrow', '\\mapsto', '\\hookleftarrow', '\\leftharpoonup',
  '\\leftharpoondown', '\\rightleftharpoons', '\\longleftarrow',
  '\\Longleftarrow', '\\longrightarrow', '\\Longrightarrow',
  '\\longleftrightarrow', '\\Longleftrightarrow', '\\longmapsto',
  '\\hookrightarrow', '\\rightharpoonup', '\\rightharpoondown', '\\uparrow',
  '\\Uparrow', '\\downarrow', '\\Downarrow', '\\updownarrow',
  '\\Updownarrow', '\\nearrow', '\\searrow', '\\swarrow', '\\nwarrow',
  '\\ldots', '\\cdots', '\\vdots', '\\ddots', '\\aleph', '\\prime',
  '\\emptyset', '\\nabla', '\\surd', '\\top', '\\bot', '\\|', '\\angle',
  '\\forall', '\\exists', '\\neg', '\\lnot', '\\flat', '\\natural', '\\sharp',
  '\\backslash', '\\partial', '\\infty', '\\triangle', '\\clubsuit',
  '\\diamondsuit', '\\heartsuit', '\\spadesuit', '\\sum', '\\prod',
  '\\coprod', '\\int', '\\oint', '\\bigcap', '\\bigcup', '\\bigsqcup',
  '\\bigvee', '\\bigwedge', '\\bigodot', '\\bigotimes', '\\bigoplus',
  '\\biguplus', '\\hbar', '\\imath', '\\jmath', '\\ell', '\\wp', '\\Re',
  '\\Im', '\\langle', '\\rangle', '\\lfloor', '\\rfloor', '\\lceil',
  '\\rceil', '\\lbrace', '\\rbrace', '\\lbrack', '\\rbrack', '\\vert',
  '\\Vert', '\\S', '\\P', '\\pounds', '\\copyright', '\\textregistered',
  '\\textcopyright', '\\texttrademark', '\\textbackslash', '\\textbar',
  '\\textless', '\\textgreater', '\\textasciitilde', '\\textasciicircum',
  '\\textunderscore', '\\dag', '\\ddag', '\\LaTeX', '\\TeX', '\\aa', '\\AA',
  '\\ae', '\\AE', '\\oe', '\\OE', '\\o', '\\O', '\\ss', '\\SS', '\\l', '\\L',
  '\\i', '\\j', '\\slash', '\\space', '\\quad', '\\qquad',
])

const PACKAGE_CANONICAL = new Map([
  ['amsfonts', 'amssymb'],
  ['mathbb', 'amssymb'],
  ['eufrak', 'amssymb'],
  ['amstext', 'amsmath'],
  ['amsopn', 'amsmath'],
  ['amsbsy', 'amsmath'],
  ['unicode-math-table', 'unicode-math'],
  ['latex2e', undefined],
  ['latex', undefined],
  ['kernel', undefined],
  ['base', undefined],
])

const ZAPF_DINGBATS_UNICODE = [
  [33, '✁', 'Upper blade scissors'],
  [34, '✂', 'Black scissors'],
  [35, '✃', 'Lower blade scissors'],
  [36, '✄', 'White scissors'],
  [37, '☎', 'Black telephone'],
  [38, '✆', 'Telephone location sign'],
  [39, '✇', 'Tape drive'],
  [40, '✈', 'Airplane'],
  [41, '✉', 'Envelope'],
  [42, '☛', 'Black right pointing index'],
  [43, '☞', 'White right pointing index'],
  [44, '✌', 'Victory hand'],
  [45, '✍', 'Writing hand'],
  [46, '✎', 'Lower right pencil'],
  [47, '✏', 'Pencil'],
  [48, '✐', 'Upper right pencil'],
  [49, '✑', 'White nib'],
  [50, '✒', 'Black nib'],
  [51, '✓', 'Check mark'],
  [52, '✔', 'Heavy check mark'],
  [53, '✕', 'Multiplication X'],
  [54, '✖', 'Heavy multiplication X'],
  [55, '✗', 'Ballot X'],
  [56, '✘', 'Heavy ballot X'],
  [57, '✙', 'Outlined Greek cross'],
  [58, '✚', 'Heavy Greek cross'],
  [59, '✛', 'Open centre cross'],
  [60, '✜', 'Heavy open centre cross'],
  [61, '✝', 'Latin cross'],
  [62, '✞', 'Shadowed white Latin cross'],
  [63, '✟', 'Outlined Latin cross'],
  [64, '✠', 'Maltese cross'],
  [65, '✡', 'Star of David'],
  [66, '✢', 'Four teardrop-spoked asterisk'],
  [67, '✣', 'Four balloon-spoked asterisk'],
  [68, '✤', 'Heavy four balloon-spoked asterisk'],
  [69, '✥', 'Four club-spoked asterisk'],
  [70, '✦', 'Black four pointed star'],
  [71, '✧', 'White four pointed star'],
  [72, '★', 'Black star'],
  [73, '✩', 'Stress outlined white star'],
  [74, '✪', 'Circled white star'],
  [75, '✫', 'Open centre black star'],
  [76, '✬', 'Black centre white star'],
  [77, '✭', 'Outlined black star'],
  [78, '✮', 'Heavy outlined black star'],
  [79, '✯', 'Pinwheel star'],
  [80, '✰', 'Shadowed white star'],
  [81, '✱', 'Heavy asterisk'],
  [82, '✲', 'Open centre asterisk'],
  [83, '✳', 'Eight spoked asterisk'],
  [84, '✴', 'Eight pointed black star'],
  [85, '✵', 'Eight pointed pinwheel star'],
  [86, '✶', 'Six pointed black star'],
  [87, '✷', 'Eight pointed rectilinear black star'],
  [88, '✸', 'Heavy eight pointed rectilinear black star'],
  [89, '✹', 'Twelve pointed black star'],
  [90, '✺', 'Sixteen pointed asterisk'],
  [91, '✻', 'Teardrop-spoked asterisk'],
  [92, '✼', 'Open centre teardrop-spoked asterisk'],
  [93, '✽', 'Heavy teardrop-spoked asterisk'],
  [94, '✾', 'Six petalled black and white florette'],
  [95, '✿', 'Black florette'],
  [96, '❀', 'White florette'],
  [97, '❁', 'Eight petalled outlined black florette'],
  [98, '❂', 'Circled open centre eight pointed star'],
  [99, '❃', 'Heavy teardrop-spoked pinwheel asterisk'],
  [100, '❄', 'Snowflake'],
  [101, '❅', 'Tight trifoliate snowflake'],
  [102, '❆', 'Heavy chevron snowflake'],
  [103, '❇', 'Sparkle'],
  [104, '❈', 'Heavy sparkle'],
  [105, '❉', 'Balloon-spoked asterisk'],
  [106, '❊', 'Eight teardrop-spoked propeller asterisk'],
  [107, '❋', 'Heavy eight teardrop-spoked propeller asterisk'],
  [108, '●', 'Black circle'],
  [109, '❍', 'Shadowed white circle'],
  [110, '■', 'Black square'],
  [111, '❏', 'Lower right drop-shadowed white square'],
  [112, '❐', 'Upper right drop-shadowed white square'],
  [113, '❑', 'Lower right shadowed white square'],
  [114, '❒', 'Upper right shadowed white square'],
  [115, '▲', 'Black up-pointing triangle'],
  [116, '▼', 'Black down-pointing triangle'],
  [117, '◆', 'Black diamond'],
  [118, '❖', 'Black diamond minus white X'],
  [119, '◗', 'Right half black circle'],
  [120, '❘', 'Light vertical bar'],
  [121, '❙', 'Medium vertical bar'],
  [122, '❚', 'Heavy vertical bar'],
  [123, '❛', 'Heavy single turned comma quotation mark'],
  [124, '❜', 'Heavy single comma quotation mark'],
  [125, '❝', 'Heavy double turned comma quotation mark'],
  [126, '❞', 'Heavy double comma quotation mark'],
  [161, '❡', 'Curved stem paragraph sign ornament'],
  [162, '❢', 'Heavy exclamation mark ornament'],
  [163, '❣', 'Heavy heart exclamation mark ornament'],
  [164, '❤', 'Heavy black heart'],
  [165, '❥', 'Rotated heavy black heart bullet'],
  [166, '❦', 'Floral heart'],
  [167, '❧', 'Rotated floral heart bullet'],
  [168, '♣', 'Black club suit'],
  [169, '♦', 'Black diamond suit'],
  [170, '♥', 'Black heart suit'],
  [171, '♠', 'Black spade suit'],
  [172, '①', 'Circled digit one'],
  [173, '②', 'Circled digit two'],
  [174, '③', 'Circled digit three'],
  [175, '④', 'Circled digit four'],
  [176, '⑤', 'Circled digit five'],
  [177, '⑥', 'Circled digit six'],
  [178, '⑦', 'Circled digit seven'],
  [179, '⑧', 'Circled digit eight'],
  [180, '⑨', 'Circled digit nine'],
  [181, '⑩', 'Circled number ten'],
  [182, '❶', 'Dingbat negative circled digit one'],
  [183, '❷', 'Dingbat negative circled digit two'],
  [184, '❸', 'Dingbat negative circled digit three'],
  [185, '❹', 'Dingbat negative circled digit four'],
  [186, '❺', 'Dingbat negative circled digit five'],
  [187, '❻', 'Dingbat negative circled digit six'],
  [188, '❼', 'Dingbat negative circled digit seven'],
  [189, '❽', 'Dingbat negative circled digit eight'],
  [190, '❾', 'Dingbat negative circled digit nine'],
  [191, '❿', 'Dingbat negative circled number ten'],
  [192, '➀', 'Dingbat circled sans-serif digit one'],
  [193, '➁', 'Dingbat circled sans-serif digit two'],
  [194, '➂', 'Dingbat circled sans-serif digit three'],
  [195, '➃', 'Dingbat circled sans-serif digit four'],
  [196, '➄', 'Dingbat circled sans-serif digit five'],
  [197, '➅', 'Dingbat circled sans-serif digit six'],
  [198, '➆', 'Dingbat circled sans-serif digit seven'],
  [199, '➇', 'Dingbat circled sans-serif digit eight'],
  [200, '➈', 'Dingbat circled sans-serif digit nine'],
  [201, '➉', 'Dingbat circled sans-serif number ten'],
  [202, '➊', 'Dingbat negative circled sans-serif digit one'],
  [203, '➋', 'Dingbat negative circled sans-serif digit two'],
  [204, '➌', 'Dingbat negative circled sans-serif digit three'],
  [205, '➍', 'Dingbat negative circled sans-serif digit four'],
  [206, '➎', 'Dingbat negative circled sans-serif digit five'],
  [207, '➏', 'Dingbat negative circled sans-serif digit six'],
  [208, '➐', 'Dingbat negative circled sans-serif digit seven'],
  [209, '➑', 'Dingbat negative circled sans-serif digit eight'],
  [210, '➒', 'Dingbat negative circled sans-serif digit nine'],
  [211, '➓', 'Dingbat negative circled sans-serif number ten'],
  [212, '➔', 'Heavy wide-headed rightwards arrow'],
  [213, '→', 'Rightwards arrow'],
  [214, '↔', 'Left right arrow'],
  [215, '↕', 'Up down arrow'],
  [216, '➘', 'Heavy south east arrow'],
  [217, '➙', 'Heavy rightwards arrow'],
  [218, '➚', 'Heavy north east arrow'],
  [219, '➛', 'Drafting point rightwards arrow'],
  [220, '➜', 'Heavy round-tipped rightwards arrow'],
  [221, '➝', 'Triangle-headed rightwards arrow'],
  [222, '➞', 'Heavy triangle-headed rightwards arrow'],
  [223, '➟', 'Dashed triangle-headed rightwards arrow'],
  [224, '➠', 'Heavy dashed triangle-headed rightwards arrow'],
  [225, '➡', 'Black rightwards arrow'],
  [226, '➢', 'Three-D top-lighted rightwards arrowhead'],
  [227, '➣', 'Three-D bottom-lighted rightwards arrowhead'],
  [228, '➤', 'Black rightwards arrowhead'],
  [229, '➥', 'Heavy black curved downwards and rightwards arrow'],
  [230, '➦', 'Heavy black curved upwards and rightwards arrow'],
  [231, '➧', 'Squat black rightwards arrow'],
  [232, '➨', 'Heavy concave-pointed black rightwards arrow'],
  [233, '➩', 'Right-shaded white rightwards arrow'],
  [234, '➪', 'Left-shaded white rightwards arrow'],
  [235, '➫', 'Back-tilted shadowed white rightwards arrow'],
  [236, '➬', 'Front-tilted shadowed white rightwards arrow'],
  [237, '➭', 'Heavy lower right-shadowed white rightwards arrow'],
  [238, '➮', 'Heavy upper right-shadowed white rightwards arrow'],
  [239, '➯', 'Notched lower right-shadowed white rightwards arrow'],
  [241, '➱', 'Notched upper right-shadowed white rightwards arrow'],
  [242, '➲', 'Circled heavy white rightwards arrow'],
  [243, '➳', 'White-feathered rightwards arrow'],
  [244, '➴', 'Black-feathered south east arrow'],
  [245, '➵', 'Black-feathered rightwards arrow'],
  [246, '➶', 'Black-feathered north east arrow'],
  [247, '➷', 'Heavy black-feathered south east arrow'],
  [248, '➸', 'Heavy black-feathered rightwards arrow'],
  [249, '➹', 'Heavy black-feathered north east arrow'],
  [250, '➺', 'Teardrop-barbed rightwards arrow'],
  [251, '➻', 'Heavy teardrop-shanked rightwards arrow'],
  [252, '➼', 'Wedge-tailed rightwards arrow'],
  [253, '➽', 'Heavy wedge-tailed rightwards arrow'],
  [254, '➾', 'Open-outlined rightwards arrow'],
]

const TIPA_UNICODE_MAP = new Map([
  ['\\textturna', ['ɐ', 'IPA near-open central vowel (turned a)']],
  ['\\textscripta', ['ɑ', 'IPA open back unrounded vowel (script a)']],
  ['\\textturnscripta', ['ɒ', 'IPA open back rounded vowel']],
  ['\\texthtb', ['ɓ', 'IPA voiced bilabial implosive']],
  ['\\textopeno', ['ɔ', 'IPA open-mid back rounded vowel (open o)']],
  ['\\textctc', ['ɕ', 'IPA voiceless alveolo-palatal fricative']],
  ['\\textrtaild', ['ɖ', 'IPA voiced retroflex plosive']],
  ['\\texthtd', ['ɗ', 'IPA voiced alveolar implosive']],
  ['\\textreve', ['ɘ', 'IPA close-mid central unrounded vowel']],
  ['\\textschwa', ['ə', 'IPA mid central vowel (schwa)']],
  ['\\textrhookschwa', ['ɚ', 'IPA rhotacized schwa']],
  ['\\textepsilon', ['ɛ', 'IPA open-mid front unrounded vowel']],
  ['\\textrevepsilon', ['ɜ', 'IPA open-mid central unrounded vowel']],
  ['\\textrhookrevepsilon', ['ɝ', 'IPA rhotacized open-mid central vowel']],
  ['\\textcloserevepsilon', ['ɞ', 'IPA open-mid central rounded vowel']],
  ['\\textbardotlessj', ['ɟ', 'IPA voiced palatal plosive']],
  ['\\texthtg', ['ɠ', 'IPA voiced velar implosive']],
  ['\\textscriptg', ['ɡ', 'IPA voiced velar plosive']],
  ['\\textscg', ['ɢ', 'IPA voiced uvular plosive']],
  ['\\textgamma', ['ɣ', 'IPA voiced velar fricative']],
  ['\\textramshorns', ['ɤ', 'IPA close-mid back unrounded vowel']],
  ['\\textturnh', ['ɥ', 'IPA voiced labial-palatal approximant']],
  ['\\texthth', ['ɦ', 'IPA voiced glottal fricative']],
  ['\\texththeng', ['ɧ', 'IPA voiceless palatal-velar fricative']],
  ['\\textbari', ['ɨ', 'IPA close central unrounded vowel']],
  ['\\textiota', ['ɩ', 'IPA obsolete near-close front unrounded vowel']],
  ['\\textsci', ['ɪ', 'IPA near-close near-front unrounded vowel']],
  ['\\textltilde', ['ɫ', 'IPA velarized alveolar lateral approximant']],
  ['\\textbeltl', ['ɬ', 'IPA voiceless alveolar lateral fricative']],
  ['\\textrtaill', ['ɭ', 'IPA retroflex lateral approximant']],
  ['\\textlyoghlig', ['ɮ', 'IPA voiced alveolar lateral fricative']],
  ['\\textturnm', ['ɯ', 'IPA close back unrounded vowel']],
  ['\\textturnmrleg', ['ɰ', 'IPA voiced velar approximant']],
  ['\\textltailm', ['ɱ', 'IPA voiced labiodental nasal']],
  ['\\textltailn', ['ɲ', 'IPA voiced palatal nasal']],
  ['\\textrtailn', ['ɳ', 'IPA retroflex nasal']],
  ['\\textscn', ['ɴ', 'IPA uvular nasal']],
  ['\\textbaro', ['ɵ', 'IPA close-mid central rounded vowel']],
  ['\\textscoelig', ['ɶ', 'IPA open front rounded vowel']],
  ['\\textcloseomega', ['ɷ', 'IPA obsolete near-close back rounded vowel']],
  ['\\textphi', ['ɸ', 'IPA voiceless bilabial fricative']],
  ['\\textturnr', ['ɹ', 'IPA voiced alveolar approximant']],
  ['\\textturnlonglegr', ['ɺ', 'IPA alveolar lateral flap']],
  ['\\textturnrrtail', ['ɻ', 'IPA retroflex approximant']],
  ['\\textlonglegr', ['ɼ', 'IPA obsolete alveolar trill/fricative']],
  ['\\textrtailr', ['ɽ', 'IPA retroflex flap']],
  ['\\textfishhookr', ['ɾ', 'IPA alveolar tap or flap']],
  ['\\textscr', ['ʀ', 'IPA uvular trill']],
  ['\\textinvscr', ['ʁ', 'IPA voiced uvular fricative']],
  ['\\textrtails', ['ʂ', 'IPA voiceless retroflex fricative']],
  ['\\textesh', ['ʃ', 'IPA voiceless postalveolar fricative (esh)']],
  ['\\texthtbardotlessj', ['ʄ', 'IPA voiced palatal implosive']],
  ['\\textdoublebaresh', ['ʆ', 'IPA palatalized voiceless postalveolar fricative']],
  ['\\textturny', ['ʎ', 'IPA palatal lateral approximant']],
  ['\\textrtailt', ['ʈ', 'IPA voiceless retroflex plosive']],
  ['\\textbaru', ['ʉ', 'IPA close central rounded vowel']],
  ['\\textupsilon', ['ʊ', 'IPA near-close near-back rounded vowel']],
  ['\\textscriptv', ['ʋ', 'IPA voiced labiodental approximant']],
  ['\\textturnv', ['ʌ', 'IPA open-mid back unrounded vowel']],
  ['\\textturnw', ['ʍ', 'IPA voiceless labial-velar fricative']],
  ['\\textchi', ['χ', 'IPA voiceless uvular fricative']],
  ['\\textrtailz', ['ʐ', 'IPA voiced retroflex fricative']],
  ['\\textezh', ['ʒ', 'IPA voiced postalveolar fricative (ezh)']],
  ['\\textyogh', ['ʒ', 'IPA voiced postalveolar fricative (yogh)']],
  ['\\textglotstop', ['ʔ', 'IPA glottal stop']],
  ['\\textrevglotstop', ['ʕ', 'IPA voiced pharyngeal fricative']],
  ['\\textinvglotstop', ['ʖ', 'IPA inverted glottal stop']],
  ['\\textstretchc', ['ʗ', 'IPA stretched c']],
  ['\\textbullseye', ['ʘ', 'IPA bilabial click']],
  ['\\textscb', ['ʙ', 'IPA bilabial trill']],
  ['\\textlschwa', ['ɘ', 'IPA close-mid central unrounded vowel']],
  ['\\texthtc', ['ƈ', 'IPA voiceless palatal implosive']],
  ['\\texthtk', ['ƙ', 'IPA voiceless velar implosive']],
  ['\\texthtp', ['ƥ', 'IPA voiceless bilabial implosive']],
  ['\\texthtt', ['ƭ', 'IPA voiceless alveolar implosive']],
  ['\\textbabygamma', ['ɣ', 'IPA voiced velar fricative']],
  ['\\texttheta', ['θ', 'IPA voiceless dental fricative']],
  ['\\textbeta', ['β', 'IPA voiced bilabial fricative']],
  ['\\textdh', ['ð', 'IPA voiced dental fricative']],
  ['\\texteth', ['ð', 'IPA voiced dental fricative']],
  ['\\ng', ['ŋ', 'IPA voiced velar nasal (eng)']],
  ['\\texteng', ['ŋ', 'IPA voiced velar nasal (eng)']],
  ['\\textprimstress', ['ˈ', 'IPA primary stress']],
  ['\\textsecstress', ['ˌ', 'IPA secondary stress']],
  ['\\textlengthmark', ['ː', 'IPA long vowel length mark']],
  ['\\texthalflength', ['ˑ', 'IPA half-long vowel mark']],
  ['\\textvertline', ['|', 'IPA minor (foot) group']],
  ['\\textdoublevertline', ['‖', 'IPA major (intonation) group']],
  ['\\textdoublebarpipe', ['ǂ', 'IPA palatoalveolar click']],
  ['\\textpipe', ['ǀ', 'IPA dental click']],
  ['\\textdoublepipe', ['ǁ', 'IPA alveolar lateral click']],
  ['\\textturncel', ['ʗ', 'IPA alveolar click']],
  ['\\textscl', ['ʟ', 'IPA velar lateral approximant']],
  ['\\textsch', ['ʜ', 'IPA voiceless epiglottal fricative']],
  ['\\textbarglotstop', ['ʡ', 'IPA epiglottal plosive']],
  ['\\textbarrevglotstop', ['ʢ', 'IPA voiced epiglottal fricative']],
  ['\\textcrb', ['ɓ', 'IPA voiced bilabial implosive']],
  ['\\textcrd', ['ɗ', 'IPA voiced alveolar implosive']],
  ['\\textcrg', ['ɠ', 'IPA voiced velar implosive']],
  ['\\textcrh', ['ħ', 'IPA voiceless pharyngeal fricative']],
  ['\\textctd', ['ȡ', 'IPA palatalized voiced alveolar stop']],
  ['\\textctl', ['ȴ', 'IPA palatalized alveolar lateral']],
  ['\\textctn', ['ȵ', 'IPA palatalized alveolar nasal']],
  ['\\textctt', ['ȶ', 'IPA palatalized voiceless alveolar stop']],
  ['\\textctz', ['ʑ', 'IPA voiced alveolo-palatal fricative']],
  ['\\textvibyi', ['ɿ', 'IPA apical dental vowel']],
  ['\\textvibyy', ['ʅ', 'IPA apical retroflex vowel']],
  ['\\textturnk', ['ʞ', 'IPA turned k']],
  ['\\textbarb', ['ƀ', 'IPA voiced bilabial fricative (b with bar)']],
  ['\\textbarc', ['ȼ', 'IPA c with bar']],
  ['\\textbard', ['đ', 'IPA d with bar']],
  ['\\textbarg', ['ǥ', 'IPA g with bar']],
  ['\\textbarl', ['ƚ', 'IPA l with bar']],
  ['\\textcloseepsilon', ['ʚ', 'IPA closed reversed open-mid central vowel']],
  ['\\textcommatailz', ['ȥ', 'IPA z with hook']],
  ['\\textcrlambda', ['ƛ', 'IPA barred lambda']],
  ['\\textcrtwo', ['ƻ', 'IPA crossed two']],
  ['\\textctj', ['ʝ', 'IPA voiced palatal fricative']],
  ['\\textctyogh', ['ʓ', 'IPA voiced alveolo-palatal fricative']],
  ['\\textdoublebarslash', ['ǂ', 'IPA alveolar click']],
  ['\\textdownstep', ['ꜜ', 'IPA downstep']],
  ['\\textupstep', ['ꜛ', 'IPA upstep']],
  ['\\textdyoghlig', ['ʤ', 'IPA voiced postalveolar affricate']],
  ['\\textdzlig', ['ʣ', 'IPA voiced alveolar affricate']],
  ['\\textdctzlig', ['ʥ', 'IPA voiced alveolo-palatal affricate']],
  ['\\texttctclig', ['ʨ', 'IPA voiceless alveolo-palatal affricate']],
  ['\\textteshlig', ['ʧ', 'IPA voiceless postalveolar affricate']],
  ['\\texttslig', ['ʦ', 'IPA voiceless alveolar affricate']],
  ['\\textg', ['ɡ', 'IPA voiced velar plosive']],
  ['\\textglobfall', ['↘', 'IPA global fall']],
  ['\\textglobrise', ['↗', 'IPA global rise']],
  ['\\texthardsign', ['ъ', 'IPA hard sign']],
  ['\\textsoftsign', ['ь', 'IPA soft sign']],
  ['\\texthtq', ['ʠ', 'IPA voiceless uvular implosive']],
  ['\\texthtscg', ['ʛ', 'IPA voiced uvular implosive']],
  ['\\texthvlig', ['ƕ', 'IPA hv ligature']],
  ['\\textlambda', ['λ', 'IPA Greek small letter lambda']],
  ['\\textomega', ['ω', 'IPA Greek small letter omega']],
  ['\\textlhookt', ['ƫ', 'IPA palatalized voiceless alveolar plosive']],
  ['\\textopencorner', ['⌜', 'IPA open corner (unreleased)']],
  ['\\textraiseglotstop', ['ˀ', 'IPA raised glottal stop']],
  ['\\textrevapostrophe', ['ʽ', 'IPA reversed apostrophe']],
  ['\\textrevyogh', ['ᴣ', 'IPA reversed yogh']],
  ['\\textrhoticity', ['˞', 'IPA rhoticity hook']],
  ['\\textsca', ['ᴀ', 'IPA small capital A']],
  ['\\textsce', ['ᴇ', 'IPA small capital E']],
  ['\\textscj', ['ᴊ', 'IPA small capital J']],
  ['\\textscu', ['ᴜ', 'IPA small capital U']],
  ['\\textscy', ['ʏ', 'IPA near-close near-front rounded vowel']],
  ['\\textthorn', ['þ', 'IPA thorn (voiceless dental fricative)']],
  ['\\textturnt', ['ʇ', 'IPA dental click (turned t)']],
  ['\\textwynn', ['ƿ', 'IPA wynn']],
])

const SIUNITX_UNIT_ENTRIES = [
  ['ampere', 'A', 'Ampere (SI electric current unit)'],
  ['volt', 'V', 'Volt (SI electric potential unit)'],
  ['watt', 'W', 'Watt (SI power unit)'],
  ['ohm', 'Ω', 'Ohm (SI electrical resistance unit)'],
  ['hertz', 'Hz', 'Hertz (SI frequency unit)'],
  ['newton', 'N', 'Newton (SI force unit)'],
  ['joule', 'J', 'Joule (SI energy unit)'],
  ['pascal', 'Pa', 'Pascal (SI pressure unit)'],
  ['kelvin', 'K', 'Kelvin (SI temperature unit)'],
  ['degreeCelsius', '℃', 'Degree Celsius (SI temperature unit)'],
  ['tesla', 'T', 'Tesla (SI magnetic flux density unit)'],
  ['weber', 'Wb', 'Weber (SI magnetic flux unit)'],
  ['henry', 'H', 'Henry (SI inductance unit)'],
  ['farad', 'F', 'Farad (SI capacitance unit)'],
  ['coulomb', 'C', 'Coulomb (SI electric charge unit)'],
  ['siemens', 'S', 'Siemens (SI conductance unit)'],
  ['becquerel', 'Bq', 'Becquerel (SI radioactivity unit)'],
  ['sievert', 'Sv', 'Sievert (SI radiation dose equivalent)'],
  ['gray', 'Gy', 'Gray (SI absorbed radiation dose)'],
  ['lumen', 'lm', 'Lumen (SI luminous flux unit)'],
  ['lux', 'lx', 'Lux (SI illuminance unit)'],
  ['candela', 'cd', 'Candela (SI luminous intensity unit)'],
  ['mole', 'mol', 'Mole (SI amount of substance unit)'],
  ['katal', 'kat', 'Katal (SI catalytic activity unit)'],
  ['meter', 'm', 'Meter (SI length unit)'],
  ['gram', 'g', 'Gram (mass unit)'],
  ['kilogram', 'kg', 'Kilogram (SI mass unit)'],
  ['second', 's', 'Second (SI time unit)'],
  ['litre', 'L', 'Litre (volume unit)'],
  ['hectare', 'ha', 'Hectare (area unit)'],
  ['tonne', 't', 'Tonne (metric ton)'],
  ['electronvolt', 'eV', 'Electronvolt (energy unit)'],
  ['dalton', 'Da', 'Dalton (atomic mass unit)'],
  ['arcminute', '′', 'Arcminute (angle unit)'],
  ['arcsecond', '″', 'Arcsecond (angle unit)'],
  ['micro\\meter', 'µm', 'Micrometer (length unit)'],
  ['nano\\meter', 'nm', 'Nanometer (length unit)'],
  ['percent', '%', 'Percent (siunitx)'],
  ['decibel', 'dB', 'Decibel (logarithmic ratio unit)'],
]

const DSFONT_SET_ENTRIES = [
  ['1', '𝟙', 'Double-stroke indicator 1 (dsfont)', ['indicator', 'characteristic', 'one']],
  ['R', 'ℝ', 'Double-stroke real numbers R (dsfont)', ['real numbers', 'reals']],
  ['N', 'ℕ', 'Double-stroke natural numbers N (dsfont)', ['natural numbers', 'naturals']],
  ['Z', 'ℤ', 'Double-stroke integers Z (dsfont)', ['integers']],
  ['Q', 'ℚ', 'Double-stroke rational numbers Q (dsfont)', ['rational numbers', 'rationals']],
  ['C', 'ℂ', 'Double-stroke complex numbers C (dsfont)', ['complex numbers']],
  ['E', '𝔼', 'Double-stroke expectation E (dsfont)', ['expectation', 'expected value']],
  ['P', 'ℙ', 'Double-stroke probability P (dsfont)', ['probability', 'primes']],
]

function normalizePkg(rawPkg) {
  if (!rawPkg || typeof rawPkg !== 'string') return undefined
  const trimmed = rawPkg.trim()
  if (!trimmed) return undefined
  if (PACKAGE_CANONICAL.has(trimmed)) {
    return PACKAGE_CANONICAL.get(trimmed)
  }
  return trimmed
}

function inferEngine(pkg) {
  return pkg && UNICODE_ONLY_PACKAGES.has(pkg) ? 'unicode' : 'any'
}

function isSafeAutoImport(pkg, engine = inferEngine(pkg)) {
  if (engine === 'unicode') return false
  if (!pkg) return true
  if (UNSAFE_FONT_PACKAGES.has(pkg)) return false
  return SAFE_PACKAGES.has(pkg)
}

function loadTexLiveCommandMap() {
  if (!fs.existsSync(TEXLIVE_SYMBOL_MAP_PATH)) {
    throw new Error(`Missing TeX Live symbol verification map: ${TEXLIVE_SYMBOL_MAP_PATH}`)
  }
  const data = JSON.parse(fs.readFileSync(TEXLIVE_SYMBOL_MAP_PATH, 'utf8'))
  const map = new Map()
  for (const [cmd, pkg] of Object.entries(data.commands || {})) {
    map.set(cmd, pkg === null ? undefined : pkg)
  }
  const undefinedSet = new Set(data.undefinedCommands || [])
  return { map, undefinedSet }
}
function createTexLiveValidator() {
  const manifest = fs.existsSync(TEXLIVE_MANIFEST_PATH)
    ? JSON.parse(fs.readFileSync(TEXLIVE_MANIFEST_PATH, 'utf8'))
    : { valid: [], missing: [] }
  const validSet = new Set(manifest.valid || [])
  const missingSet = new Set(manifest.missing || [])
  const missingRefs = new Map()

  const canRunKpsewhich = (() => {
    try {
      execFileSync('kpsewhich', ['--version'], { stdio: 'ignore' })
      return true
    } catch {
      return false
    }
  })()

  function checkPkg(rawPkg) {
    const pkg = normalizePkg(rawPkg)
    if (!pkg) return undefined
    if (validSet.has(pkg)) return pkg
    if (missingSet.has(pkg)) {
      missingRefs.set(pkg, (missingRefs.get(pkg) || 0) + 1)
      return null
    }
    if (canRunKpsewhich) {
      try {
        const out = execFileSync('kpsewhich', [`${pkg}.sty`], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }).trim()
        if (out) {
          validSet.add(pkg)
          return pkg
        }
      } catch {
        // fall through to missing
      }
      missingSet.add(pkg)
      missingRefs.set(pkg, (missingRefs.get(pkg) || 0) + 1)
      return null
    }
    // Unknown package not in validated TeX Live manifest -> treat as missing
    missingSet.add(pkg)
    missingRefs.set(pkg, (missingRefs.get(pkg) || 0) + 1)
    return null
  }

  return { checkPkg, missingSet, missingRefs, validSet }
}

function isValidGlyph(str) {
  if (!str || typeof str !== 'string') return false
  const trimmed = str.trim()
  if (!trimmed) return false
  const codePoints = Array.from(trimmed)
  if (codePoints.length > 4) return false
  // Reject lone combining marks so they render via KaTeX with a base glyph
  if (codePoints.length === 1 && /\p{Mn}|\p{Me}/u.test(codePoints[0])) {
    return false
  }
  for (const ch of codePoints) {
    const cp = ch.codePointAt(0)
    if (cp === undefined) return false
    if (cp < 0x20 || (cp >= 0x7f && cp <= 0x9f)) return false
    if (cp === 0xfffd || cp === 0xfeff) return false
    // Private Use Area (BMP + Supplementary)
    if (
      (cp >= 0xe000 && cp <= 0xf8ff) ||
      (cp >= 0xf0000 && cp <= 0x10ffff)
    ) {
      return false
    }
  }
  return true
}

function toCodepointString(glyph) {
  if (!glyph) return undefined
  const first = Array.from(glyph)[0]
  if (!first) return undefined
  const cp = first.codePointAt(0)
  if (cp === undefined) return undefined
  return `U+${cp.toString(16).toUpperCase().padStart(4, '0')}`
}

async function fetchSources({ force = false } = {}) {
  fs.mkdirSync(SOURCES_DIR, { recursive: true })
  const results = []
  for (const src of UPSTREAM_SOURCES) {
    const destPath = path.join(SOURCES_DIR, src.filename)
    if (!force && fs.existsSync(destPath) && fs.statSync(destPath).size > 0) {
      results.push({ filename: src.filename, status: 'cached' })
      continue
    }
    let downloaded = false
    let lastErr = null
    for (const url of src.urls) {
      try {
        const res = await fetch(url, {
          headers: { 'User-Agent': 'overleaf-symbol-palette-generator/1.0' },
          signal: AbortSignal.timeout(30000),
        })
        if (!res.ok) {
          lastErr = new Error(`HTTP ${res.status} for ${url}`)
          continue
        }
        const text = await res.text()
        if (!text || text.length < 10) {
          lastErr = new Error(`Empty response for ${url}`)
          continue
        }
        fs.writeFileSync(destPath, text, 'utf8')
        downloaded = true
        results.push({ filename: src.filename, status: `fetched (${text.length}B)` })
        break
      } catch (err) {
        lastErr = err
      }
    }
    if (!downloaded) {
      results.push({
        filename: src.filename,
        status: `failed: ${lastErr?.message ?? 'unknown error'}`,
      })
    }
  }
  return results
}

function readCached(filename) {
  const p = path.join(SOURCES_DIR, filename)
  if (!fs.existsSync(p)) return null
  return fs.readFileSync(p, 'utf8')
}

const SKIP_KATEX_MACROS = new Set([
  '\\noexpand', '\\expandafter', '\\TextOrMath', '\\char', '\\newcommand',
  '\\renewcommand', '\\providecommand', '\\message', '\\errmessage', '\\show',
  '\\bgroup', '\\egroup', '\\newline', '\\hspace', '\\tag', '\\tmspace',
  '\\DOTSI', '\\DOTSB', '\\DOTSX', '\\mathstrut', '\\llap', '\\rlap', '\\clap',
  '\\thinspace', '\\medspace', '\\thickspace', '\\negthinspace',
  '\\negmedspace', '\\negthickspace', '\\enspace', '\\enskip', '\\quad',
  '\\qquad', '\\ordinarycolon', '\\KaTeX', '\\dots', '\\dotso', '\\dotsc',
  '\\dotsb', '\\dotsm', '\\dotsi', '\\dotsx', '\\underbar', '\\bmod',
  '\\pod', '\\pmod', '\\mod', '\\substack', '\\boxed', '\\bra', '\\ket',
  '\\braket', '\\Bra', '\\Ket', '\\Braket', '\\Set', '\\set', '\\angln',
  '\\dddot', '\\ddddot',
])

const KATEX_MACRO_GLYPHS = new Map([
  ['\\implies', '⟹'],
  ['\\iff', '⟺'],
  ['\\impliedby', '⟸'],
  ['\\neq', '≠'],
  ['\\ne', '≠'],
  ['\\notin', '∉'],
  ['\\notni', '∌'],
  ['\\dblcolon', '∷'],
  ['\\coloneqq', '≔'],
  ['\\Coloneqq', '⩴'],
  ['\\eqqcolon', '≕'],
  ['\\eqcolon', '∹'],
  ['\\llbracket', '⟦'],
  ['\\rrbracket', '⟧'],
  ['\\lBrace', '⦃'],
  ['\\rBrace', '⦄'],
  ['\\minuso', '⦵'],
  ['\\vdots', '⋮'],
  ['\\ulcorner', '⌜'],
  ['\\urcorner', '⌝'],
  ['\\llcorner', '⌞'],
  ['\\lrcorner', '⌟'],
  ['\\gvertneqq', '≩'],
  ['\\lvertneqq', '≨'],
  ['\\ngeqq', '≱'],
  ['\\ngeqslant', '≱'],
  ['\\nleqq', '≰'],
  ['\\nleqslant', '≰'],
  ['\\nshortmid', '∤'],
  ['\\nshortparallel', '∦'],
  ['\\nsubseteqq', '⊈'],
  ['\\nsupseteqq', '⊉'],
  ['\\varsubsetneq', '⊊'],
  ['\\varsubsetneqq', '⫋'],
  ['\\varsupsetneq', '⊋'],
  ['\\varsupsetneqq', '⫌'],
  ['\\imath', 'ı'],
  ['\\jmath', 'ȷ'],
  ['\\copyright', '©'],
  ['\\textcopyright', '©'],
  ['\\textregistered', '®'],
  ['\\Bbbk', '𝕜'],
  ['\\varGamma', 'Γ'],
  ['\\varDelta', 'Δ'],
  ['\\varTheta', 'Θ'],
  ['\\varLambda', 'Λ'],
  ['\\varXi', 'Ξ'],
  ['\\varPi', 'Π'],
  ['\\varSigma', 'Σ'],
  ['\\varUpsilon', 'Υ'],
  ['\\varPhi', 'Φ'],
  ['\\varPsi', 'Ψ'],
  ['\\varOmega', 'Ω'],
])

function parseKatexMacros(katexPkgDir) {
  const macrosPath = path.join(katexPkgDir, 'src/macros.js')
  const entries = []
  if (!fs.existsSync(macrosPath)) return entries
  const content = fs.readFileSync(macrosPath, 'utf8')

  const reverseGlyphs = new Map(KATEX_MACRO_GLYPHS)
  for (const revMatch of content.matchAll(
    /defineMacro\(\s*["']([^"'\\]+)["']\s*,\s*["'](\\\\[a-zA-Z]+)["']\s*\)/g
  )) {
    const ch = revMatch[1]
    const targetCmd = revMatch[2].replace(/\\\\/g, '\\')
    if (isValidGlyph(ch) && !reverseGlyphs.has(targetCmd)) {
      reverseGlyphs.set(targetCmd, ch)
    }
  }

  let sectionPkg = undefined
  let skipSection = false
  for (const line of content.split(/\r?\n/)) {
    const secMatch = line.match(/^\/\/\s*(.+?)\s*$/)
    if (secMatch) {
      const hdr = secMatch[1]
      if (hdr.includes('texvc.sty') || hdr.includes('Custom Khan Academy') || hdr.includes('actuarialangle')) {
        skipSection = true
      } else if (hdr.includes('amsmath.sty') || hdr.includes('From amsopn.sty')) {
        sectionPkg = 'amsmath'
        skipSection = false
      } else if (hdr.includes('mathtools.sty')) {
        sectionPkg = 'mathtools'
        skipSection = false
      } else if (hdr.includes('colonequals.sty')) {
        sectionPkg = 'colonequals'
        skipSection = false
      } else if (hdr.includes('stmaryrd')) {
        sectionPkg = 'stmaryrd'
        skipSection = false
      } else if (hdr.includes('statmath.sty')) {
        sectionPkg = 'statmath'
        skipSection = false
      } else if (hdr.includes('braket.sty')) {
        sectionPkg = 'braket'
        skipSection = false
      } else if (hdr.includes('LaTeX_2') || hdr.includes('LaTeX source2e')) {
        sectionPkg = undefined
        skipSection = false
      } else if (hdr.includes('newtxmath')) {
        sectionPkg = 'txfonts'
        skipSection = false
      } else if (hdr.includes('MathML alternates')) {
        sectionPkg = 'amssymb'
        skipSection = false
      }
      continue
    }
    if (skipSection) continue

    const m = line.match(/defineMacro\(\s*(['"])(\\\\[a-zA-Z]+)\1\s*,/)
    if (!m) continue
    const cmd = m[2].replace(/\\\\/g, '\\')
    if (!/^\\[a-zA-Z]+$/.test(cmd)) continue
    if (SKIP_KATEX_MACROS.has(cmd)) continue
    if (line.includes('#1')) continue

    const isBuiltin = LATEX2E_BUILTIN_CMDS.has(cmd)
    const pkg = isBuiltin ? undefined : sectionPkg
    const glyph = reverseGlyphs.get(cmd)
    const mode = cmd === '\\textcopyright' || cmd === '\\textregistered' ? 'text' : 'math'

    entries.push({
      cmd,
      ...(glyph ? { glyph } : {}),
      pkg,
      mode,
      source: 'katex-macros',
      katexVerifiedHint: true,
    })
  }
  return entries
}

function parseKatexSources() {
  const katexPkgDir = path.dirname(require.resolve('katex/package.json'))
  const symbolsPath = path.join(katexPkgDir, 'src/symbols.js')
  const entries = []
  if (fs.existsSync(symbolsPath)) {
    const content = fs.readFileSync(symbolsPath, 'utf8')

    // Matches defineSymbol(math, main, rel, "\u2261", "\\equiv", true); as well as quoted strings
    const regex =
      /defineSymbol\(\s*(['"]?)(math|text)\1\s*,\s*(['"]?)(main|ams)\3\s*,\s*(['"]?)([a-zA-Z_-]+)\5\s*,\s*([^,]+?)\s*,\s*(['"])([^'"]+)\8(?:\s*,\s*(?:true|false))?\s*\)/gs
    for (const match of content.matchAll(regex)) {
      const mode = match[2]
      const font = match[4]
      const group = match[6]
      const replaceRaw = match[7].trim()
      const rawCmd = match[9].replace(/\\\\/g, '\\')

      if (!/^\\[a-zA-Z]+$/.test(rawCmd)) continue

      let glyph
      if (replaceRaw !== 'null' && replaceRaw !== 'undefined') {
        try {
          // Parse JS string literal safely
          const unquoted = JSON.parse(
            replaceRaw.startsWith("'")
              ? `"${replaceRaw.slice(1, -1).replace(/"/g, '\\"')}"`
              : replaceRaw
          )
          if (isValidGlyph(unquoted)) glyph = unquoted
        } catch {
          // ignore parse edge case
        }
      }

      const texClass = mapKatexGroupToTexClass(group)
      const pkg =
        font === 'ams' && !LATEX2E_BUILTIN_CMDS.has(rawCmd)
          ? 'amssymb'
          : undefined
      entries.push({
        cmd: rawCmd,
        glyph,
        mode,
        texClass,
        pkg,
        source: 'katex',
        katexVerifiedHint: true,
      })
    }
  }
  entries.push(...parseKatexMacros(katexPkgDir))
  return entries
}

function mapKatexGroupToTexClass(group) {
  switch (group) {
    case 'bin':
      return 'mathbin'
    case 'rel':
      return 'mathrel'
    case 'open':
      return 'mathopen'
    case 'close':
      return 'mathclose'
    case 'punct':
      return 'mathpunct'
    case 'op':
    case 'op-token':
      return 'mathop'
    case 'accent':
    case 'accent-token':
      return 'mathaccent'
    case 'mathord':
    case 'textord':
      return 'mathord'
    default:
      return undefined
  }
}

function parseUnicodeMathTable(raw) {
  if (!raw) return []
  const entries = []
  const re =
    /\\UnicodeMathSymbol\{"([0-9A-Fa-f]+)\}\{([^}]+)\}\{\\([a-zA-Z]+)\}\{([^}]*)\}/g
  for (const m of raw.matchAll(re)) {
    const cp = parseInt(m[1], 16)
    const cmd = m[2].trim()
    const texClassRaw = m[3].trim()
    const name = m[4].trim()
    if (!/^\\[a-zA-Z]+$/.test(cmd)) continue
    let glyph
    try {
      const ch = String.fromCodePoint(cp)
      if (isValidGlyph(ch)) glyph = ch
    } catch {
      // ignore invalid codepoint
    }
    const pkg = LATEX2E_BUILTIN_CMDS.has(cmd) ? undefined : 'unicode-math'
    entries.push({
      cmd,
      glyph,
      texClass: normalizeTexClass(texClassRaw),
      name,
      pkg,
      mode: 'math',
      source: 'unicode-math',
    })
  }
  return entries
}

function parseUnimathSymbolsTxt(raw, texLive) {
  if (!raw) return []
  const entries = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    const parts = line.split('^')
    if (parts.length < 8) continue
    const hex = parts[0].trim()
    const glyphRaw = parts[1].trim()
    const cmd = parts[2].trim()
    const texClassRaw = parts[4].trim().replace(/^\\/, '')
    const reqRaw = parts[6].trim()
    const desc = parts[7].trim()

    if (!/^\\[a-zA-Z]+$/.test(cmd)) continue
    let glyph
    if (isValidGlyph(glyphRaw)) {
      glyph = glyphRaw
    } else if (/^[0-9A-Fa-f]{4,6}$/.test(hex)) {
      const ch = String.fromCodePoint(parseInt(hex, 16))
      if (isValidGlyph(ch)) glyph = ch
    }

    // Parse package from requirements column, validating every candidate against TeX Live .sty files
    let pkg
    let hasInvalidPkgOnly = false
    if (reqRaw) {
      const pkgTokens = reqRaw
        .split(/[\s,]+/)
        .map(s => s.replace(/\([^)]*\)/g, '').trim())
        .filter(t => t && !t.startsWith('-') && !['#', 'latex', 'plain'].includes(t))
        .map(t => t.replace(/^\+/, ''))
        .filter(t => /^[a-zA-Z0-9-]+$/.test(t))
      const validTokens = []
      for (const token of pkgTokens) {
        const checked = texLive.checkPkg(token)
        if (checked) validTokens.push(checked)
      }
      if (validTokens.length > 0) {
        pkg = validTokens.reduce((best, cur) => pickPreferredPkg(best, cur))
      } else if (pkgTokens.length > 0) {
        hasInvalidPkgOnly = true
      }
    }
    if (LATEX2E_BUILTIN_CMDS.has(cmd)) {
      pkg = undefined
      hasInvalidPkgOnly = false
    }

    const cleanName = desc
      .replace(/^[^,]*,\s*/, '') // sometimes prefix flags exist, keep readable
      .replace(/^=\s*/, '')
      .trim()

    entries.push({
      cmd,
      glyph,
      texClass: normalizeTexClass(texClassRaw),
      pkg,
      hasInvalidPkgOnly,
      mode: desc.includes('text') && !desc.includes('math') ? 'text' : 'math',
      name: cleanName || desc || cmd.slice(1),
      source: 'unimathsymbols-txt',
    })
  }
  return entries
}

function parseUnimathSymbolsJson(raw, texLive) {
  if (!raw) return []
  try {
    const data = JSON.parse(raw)
    const entries = []
    const items = Array.isArray(data) ? data : Object.values(data || {})
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      const rawName = String(item.command || item.cmd || '').trim()
      const cmd = rawName.startsWith('\\') ? rawName : `\\${rawName}`
      if (!/^\\[a-zA-Z]+$/.test(cmd)) continue

      const detail = String(item.detail || '').trim()
      // detail looks like: '⍰' or '⍀ ("wasysym" command)'
      const glyphCandidate = detail.split(/\s+\(/)[0]?.trim()
      const glyph = isValidGlyph(glyphCandidate) ? glyphCandidate : undefined

      let pkg
      let hasInvalidPkgOnly = false
      const pkgMatch = detail.match(/\("([^"]+)" command\)/)
      if (pkgMatch) {
        const rawTokens = pkgMatch[1]
          .split(/\s+/)
          .filter(t => t && !t.startsWith('-'))
        const validTokens = []
        for (const token of rawTokens) {
          const checked = texLive.checkPkg(token)
          if (checked) validTokens.push(checked)
        }
        // Prefer additive standard packages over font-overriding alternatives if multiple satisfy the symbol
        if (validTokens.length > 0) {
          pkg = validTokens.reduce((best, cur) => pickPreferredPkg(best, cur))
        } else {
          hasInvalidPkgOnly = true
        }
      }
      if (LATEX2E_BUILTIN_CMDS.has(cmd)) {
        pkg = undefined
        hasInvalidPkgOnly = false
      }

      const doc = String(item.documentation || item.name || '').trim()
      // Clean cross-ref prefixes if documentation starts with "\altcmd (pkg), "
      const name = doc.replace(/^(?:\\[a-zA-Z]+\s*(?:\([^)]*\))?,\s*)+/, '').trim() || doc

      entries.push({
        cmd,
        glyph,
        pkg,
        hasInvalidPkgOnly,
        name: name || humanizeCmd(cmd),
        mode: 'math',
        source: 'unimathsymbols-json',
      })
    }
    return entries
  } catch {
    return []
  }
}

function parseDetexifyYaml(raw, texLive) {
  if (!raw) return []
  // Deterministic parser for kirel/detexify symbols.yaml
  const entries = []
  let currentPkg = undefined
  let currentPkgInvalid = false
  let currentMode = 'text'

  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '')
    if (!line.trim()) continue

    // Top-level list item directly naming a command: "- \textcopyright"
    const topCmdMatch = line.match(/^-\s+(['"]?)(\\[a-zA-Z]+)\1\s*$/)
    if (topCmdMatch) {
      currentPkg = undefined
      currentPkgInvalid = false
      currentMode = 'text'
      const cmd = topCmdMatch[2]
      entries.push({
        cmd,
        pkg: undefined,
        mode: 'text',
        source: 'detexify',
      })
      continue
    }

    const pkgMatch = line.match(/^-\s*package:\s*([^\s]+)/)
    if (pkgMatch) {
      const checked = texLive.checkPkg(pkgMatch[1])
      currentPkg = checked || undefined
      currentPkgInvalid = checked === null
      currentMode = 'math'
      continue
    }

    if (/^-\s*fontenc:/.test(line)) {
      currentPkg = undefined
      currentPkgInvalid = false
      currentMode = 'text'
      continue
    }

    if (/^-\s*textmode:/.test(line)) {
      currentPkg = undefined
      currentPkgInvalid = false
      currentMode = 'text'
      continue
    }
    if (/^-\s*mathmode:/.test(line)) {
      currentPkg = undefined
      currentPkgInvalid = false
      currentMode = 'math'
      continue
    }
    if (/^-\s*bothmodes:/.test(line)) {
      currentPkg = undefined
      currentPkgInvalid = false
      currentMode = 'both'
      continue
    }
    if (/^\s+textmode:/.test(line)) {
      currentMode = 'text'
      continue
    }
    if (/^\s+mathmode:/.test(line)) {
      currentMode = 'math'
      continue
    }
    if (/^\s+bothmodes:/.test(line)) {
      currentMode = 'both'
      continue
    }

    const itemMatch = line.match(/^\s+-\s+(['"]?)(\\[a-zA-Z]+)\1\s*$/)
    if (itemMatch) {
      const cmd = itemMatch[2]
      const isBuiltin = LATEX2E_BUILTIN_CMDS.has(cmd)
      entries.push({
        cmd,
        pkg: isBuiltin ? undefined : currentPkg,
        hasInvalidPkgOnly: isBuiltin ? false : currentPkgInvalid,
        mode: currentMode,
        source: 'detexify',
      })
    }
  }
  return entries
}

function parseLatexWorkshopPackages(texLive) {
  const entries = []
  const files = fs.existsSync(SOURCES_DIR)
    ? fs.readdirSync(SOURCES_DIR).filter(f => f.startsWith('packages-') && f.endsWith('.json'))
    : []
  for (const file of files) {
    const rawPkg = file.slice('packages-'.length, -'.json'.length)
    const pkg = texLive.checkPkg(rawPkg)
    if (pkg === null) continue
    const raw = readCached(file)
    if (!raw) continue
    try {
      const data = JSON.parse(raw)
      const macros = Array.isArray(data.macros) ? data.macros : []
      for (const macro of macros) {
        if (!macro || typeof macro !== 'object') continue
        const rawName = String(macro.name || '').trim()
        const cmd = rawName.startsWith('\\') ? rawName : `\\${rawName}`
        if (!/^\\[a-zA-Z]+$/.test(cmd)) continue
        // Skip argument-taking macros (handled via curated snippets/templates)
        if (macro.arg && (macro.arg.format || macro.arg.snippet)) continue
        const detail = typeof macro.detail === 'string' ? macro.detail : ''
        const glyphCandidate = detail.split(/\s+\(/)[0]?.trim()
        let glyph = isValidGlyph(glyphCandidate) ? glyphCandidate : undefined
        const doc = typeof macro.doc === 'string' ? macro.doc.trim() : ''
        let name = doc || undefined

        if (pkg === 'tipa' && TIPA_UNICODE_MAP.has(cmd)) {
          const [tipaGlyph, tipaDesc] = TIPA_UNICODE_MAP.get(cmd)
          if (!glyph && isValidGlyph(tipaGlyph)) glyph = tipaGlyph
          if (!name) name = tipaDesc
        }
        if (pkg === 'gensymb') {
          const gensymbMap = {
            '\\degree': ['°', 'Degree sign (gensymb)'],
            '\\celsius': ['℃', 'Degrees Celsius (gensymb)'],
            '\\perthousand': ['‰', 'Per mille / per thousand sign (gensymb)'],
            '\\micro': ['µ', 'Micro sign (gensymb)'],
            '\\ohm': ['Ω', 'Ohm sign (gensymb)'],
          }
          if (gensymbMap[cmd]) {
            if (!glyph) glyph = gensymbMap[cmd][0]
            if (!name) name = gensymbMap[cmd][1]
          }
        }
        if (pkg === 'siunitx') {
          // Handled via verified \unit{\...} entries in buildSiunitxEntries
          continue
        }

        const isTextPkg =
          pkg === 'textcomp' ||
          pkg === 'eurosym' ||
          pkg === 'marvosym' ||
          pkg === 'tipa' ||
          pkg === 'pifont'
        entries.push({
          cmd,
          glyph,
          name,
          pkg: LATEX2E_BUILTIN_CMDS.has(cmd) ? undefined : pkg,
          mode: pkg === 'gensymb' ? 'both' : isTextPkg ? 'text' : 'math',
          source: `lw-pkg:${pkg}`,
        })
      }
    } catch {
      // ignore malformed package JSON
    }
  }
  return entries
}

function buildSiunitxEntries(texLive) {
  const pkg = texLive.checkPkg('siunitx')
  if (!pkg) return []
  return SIUNITX_UNIT_ENTRIES.filter(([, glyph]) => isValidGlyph(glyph)).map(
    ([unitMacro, glyph, desc]) => ({
      id: `siunitx:${unitMacro.replace(/\\/g, '-')}`,
      cmd: `\\unit{\\${unitMacro}}`,
      glyph,
      pkg,
      safeAutoImport: true,
      mode: 'both',
      category: 'Text & Misc',
      name: desc,
      aliases: ['siunitx', 'unit', unitMacro.replace(/\\/g, ' '), desc.toLowerCase()],
      domains: ['physics', 'chemistry', 'engineering'],
      tier: 2,
      _fromExtra: true,
      source: 'siunitx-units',
    })
  )
}

function buildDsfontEntries(texLive) {
  const pkg = texLive.checkPkg('dsfont')
  if (!pkg) return []
  return DSFONT_SET_ENTRIES.map(([ch, glyph, desc, aliases]) => ({
    id: `dsfont:mathds-${ch}`,
    cmd: `\\mathds{${ch}}`,
    katexCmd: `\\mathbb{${ch}}`,
    glyph,
    pkg,
    safeAutoImport: true,
    mode: 'math',
    category: 'Logic & Sets',
    texClass: 'mathord',
    name: desc,
    aliases: ['dsfont', 'mathds', 'double stroke', ...aliases],
    domains: ['math', 'probability'],
    tier: 2,
    _fromExtra: true,
    source: 'dsfont-sets',
  }))
}

function buildGensymbEntries(texLive) {
  const pkg = texLive.checkPkg('gensymb')
  if (!pkg) return []
  const items = [
    ['\\degree', '°', 'Degree sign (gensymb)', ['degree', 'angle']],
    ['\\celsius', '℃', 'Degrees Celsius (gensymb)', ['celsius', 'temperature']],
    ['\\perthousand', '‰', 'Per mille / per thousand sign (gensymb)', ['per mille', 'permille', 'per thousand']],
    ['\\micro', 'µ', 'Micro sign (gensymb)', ['micro', 'mu']],
    ['\\ohm', 'Ω', 'Ohm resistance sign (gensymb)', ['ohm', 'omega', 'resistance']],
  ]
  return items.map(([cmd, glyph, desc, aliases]) => ({
    id: `gensymb:${cmd.slice(1)}`,
    cmd,
    glyph,
    pkg,
    safeAutoImport: true,
    mode: 'both',
    category: 'Text & Misc',
    name: desc,
    aliases: ['gensymb', ...aliases],
    domains: ['physics', 'engineering'],
    tier: 2,
    _fromExtra: true,
    source: 'gensymb-curated',
  }))
}

function buildTipaEntries(texLive) {
  const pkg = texLive.checkPkg('tipa')
  if (!pkg) return []
  const entries = []
  for (const [cmd, [glyph, desc]] of TIPA_UNICODE_MAP.entries()) {
    if (!isValidGlyph(glyph)) continue
    entries.push({
      cmd,
      glyph,
      name: desc,
      pkg,
      mode: 'text',
      source: 'tipa-unicode',
    })
  }
  return entries
}

function buildPifontEntries(texLive) {
  const pkg = texLive.checkPkg('pifont')
  if (!pkg) return []
  return ZAPF_DINGBATS_UNICODE.filter(([, glyph]) => isValidGlyph(glyph)).map(
    ([code, glyph, desc]) => ({
      id: `pifont:ding-${code}`,
      cmd: `\\ding{${code}}`,
      glyph,
      pkg,
      safeAutoImport: true,
      mode: 'text',
      category: 'Dingbats & Teaching',
      name: `${desc} (Zapf Dingbats ${code})`,
      aliases: ['dingbat', 'zapf dingbats', `ding ${code}`, desc.toLowerCase()],
      domains: ['teaching'],
      tier: 3,
      _fromExtra: true,
      source: 'pifont-unicode',
    })
  )
}

function parseJuliaLatexSymbols(raw) {
  if (!raw) return []
  const entries = []
  const re = /^\s*"\\\\([a-zA-Z]+)"\s*=>\s*"([^"]+)"/gm
  for (const m of raw.matchAll(re)) {
    const cmd = `\\${m[1]}`
    if (!/^\\[a-zA-Z]+$/.test(cmd)) continue
    let glyphRaw = m[2]
    try {
      glyphRaw = glyphRaw.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) =>
        String.fromCodePoint(parseInt(h, 16))
      )
      glyphRaw = glyphRaw.replace(/\\U([0-9a-fA-F]{8})/g, (_, h) =>
        String.fromCodePoint(parseInt(h, 16))
      )
    } catch {
      continue
    }
    if (!isValidGlyph(glyphRaw)) continue
    entries.push({
      cmd,
      glyph: glyphRaw,
      mode: 'math',
      source: 'julia',
    })
  }
  return entries
}

function isPlainAccentedLetter(glyph) {
  const chars = Array.from(glyph)
  if (chars.length !== 1) return false
  return /\p{Script=Latin}/u.test(chars[0])
}

function parsePylatexencSources(uni2latexRaw, defaultSpecsRaw) {
  const entries = []
  const seenCmd = new Set()
  if (uni2latexRaw) {
    // Format: 0x00A7: r'\textsection', # character §
    const re =
      /^\s*0x([0-9A-Fa-f]+)\s*:\s*(r)?(['"])(.+?)\3\s*,?(?:\s*#\s*(.+))?$/gm
    for (const m of uni2latexRaw.matchAll(re)) {
      const cp = parseInt(m[1], 16)
      let glyph
      try {
        glyph = String.fromCodePoint(cp)
      } catch {
        continue
      }
      if (!isValidGlyph(glyph) || isPlainAccentedLetter(glyph)) continue
      const isRaw = Boolean(m[2])
      const rawExpr = isRaw ? m[4] : m[4].replace(/\\\\/g, '\\')
      const latexExpr = rawExpr.replace(/\{\}$/, '').trim()
      if (!/^\\[a-zA-Z]+$/.test(latexExpr)) continue
      if (seenCmd.has(latexExpr)) continue
      seenCmd.add(latexExpr)
      const comment = m[5]?.replace(/^character\s+/i, '').trim()
      const name =
        comment && comment.length > 2 && !/^0x/i.test(comment)
          ? comment.toLowerCase().replace(/^./, c => c.toUpperCase())
          : undefined
      entries.push({
        cmd: latexExpr,
        glyph,
        ...(name ? { name } : {}),
        mode: 'text',
        source: 'pylatexenc',
      })
    }
  }
  if (defaultSpecsRaw) {
    const re =
      /MacroTextSpec\(\s*(['"])([a-zA-Z]+)\1\s*,\s*u?(['"])([^'"]+)\3\s*\)/g
    for (const m of defaultSpecsRaw.matchAll(re)) {
      const cmd = `\\${m[2]}`
      if (seenCmd.has(cmd)) continue
      let repl = m[4]
      try {
        repl = repl.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) =>
          String.fromCodePoint(parseInt(h, 16))
        )
      } catch {
        continue
      }
      if (!isValidGlyph(repl) || isPlainAccentedLetter(repl)) continue
      seenCmd.add(cmd)
      entries.push({
        cmd,
        glyph: repl,
        mode: 'text',
        source: 'pylatexenc-specs',
      })
    }
  }
  return entries
}

function parseW3cUnicodeXml(raw) {
  const byGlyph = new Map()
  const byCmd = new Map()
  if (!raw) return { byGlyph, byCmd }

  function addKeywords(map, key, phrases) {
    if (!key) return
    let set = map.get(key)
    if (!set) {
      set = new Set()
      map.set(key, set)
    }
    for (const phrase of phrases) {
      const clean = phrase.trim().toLowerCase()
      if (clean && clean.length >= 2 && clean.length <= 48) {
        set.add(clean)
      }
    }
  }

  function cleanEntityDesc(rawDesc) {
    return rawDesc
      .replace(/^(?:\/[a-zA-Z]+\s+)+[A-Z]:\s*=?\s*/, '')
      .replace(/^=\s*/, '')
      .replace(/^alias\s+\S+\s+/i, '')
      .trim()
  }

  const charRe = /<character\b([^>]*)>([\s\S]*?)<\/character>/g
  for (const m of raw.matchAll(charRe)) {
    const attrs = m[1]
    const body = m[2]
    const idMatch = attrs.match(/\bid="U([0-9A-Fa-f]{4,6})"/)
    if (!idMatch) continue
    let glyph
    try {
      glyph = String.fromCodePoint(parseInt(idMatch[1], 16))
    } catch {
      continue
    }
    if (!isValidGlyph(glyph)) continue

    const descMatch = body.match(/<description[^>]*>([^<]+)<\/description>/)
    const phrases = []
    if (descMatch) {
      const desc = descMatch[1].trim().toLowerCase()
      phrases.push(desc)
      if (desc === 'almost equal to') phrases.push('approximately')
      if (desc === 'not equal to') phrases.push('not equal')
      if (desc === 'contains as member') phrases.push('such that')
      if (desc === 'square root') phrases.push('square root')
      if (desc === 'therefore') phrases.push('therefore')
    }
    const commentMatch = body.match(/<unicodedata\b[^>]*\bcomment="([^"]+)"/)
    if (commentMatch) {
      for (const part of commentMatch[1].split(/[,;]+/)) {
        const cleaned = part.replace(/^\/[a-zA-Z]+\s*/, '').trim().toLowerCase()
        if (cleaned && !cleaned.startsWith('/')) phrases.push(cleaned)
      }
    }
    for (const elsevier of body.matchAll(/<Elsevier\b[^>]*>[\s\S]*?<desc>([^<]+)<\/desc>/g)) {
      for (const part of elsevier[1].split(/[;=]+/)) {
        const cleaned = part.trim().toLowerCase()
        if (cleaned) phrases.push(cleaned)
      }
    }
    for (const ent of body.matchAll(/<entity\b([^>]*)>([\s\S]*?)<\/entity>/g)) {
      const entId = ent[1].match(/\bid="([^"]+)"/)?.[1]
      if (entId && /[a-z][A-Z]/.test(entId)) {
        const splitCamel = entId.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
        phrases.push(splitCamel)
      }
      const entDesc = ent[2].match(/<desc>([^<]+)<\/desc>/)?.[1]
      if (entDesc) {
        const cleaned = cleanEntityDesc(entDesc)
        for (const part of cleaned.split(/[;=]+/)) {
          const p = part.trim().toLowerCase()
          if (p && !p.startsWith('iso') && !p.startsWith('(')) {
            phrases.push(p)
          }
        }
      }
    }

    if (phrases.length === 0) continue
    addKeywords(byGlyph, glyph, phrases)

    for (const texTag of body.matchAll(/<(?:latex|AMS|mathlatex\b[^>]*)>([^<]+)<\/(?:latex|AMS|mathlatex)>/g)) {
      const cmd = texTag[1].trim()
      if (/^\\[a-zA-Z]+$/.test(cmd)) {
        addKeywords(byCmd, cmd, phrases)
      }
    }
  }
  return { byGlyph, byCmd }
}

function normalizeTexClass(raw) {
  if (!raw) return undefined
  const lower = raw.toLowerCase().replace(/^\\/, '')
  const valid = new Set([
    'mathord',
    'mathop',
    'mathbin',
    'mathrel',
    'mathopen',
    'mathclose',
    'mathpunct',
    'mathaccent',
    'mathfence',
    'mathalpha',
  ])
  return valid.has(lower) ? lower : undefined
}

function classifyCategory(cmd, texClass, name = '', mode = 'math', pkg) {
  if (pkg === 'pifont') return 'Dingbats & Teaching'
  if (pkg === 'tipa') return 'Phonetics / IPA'
  const bare = cmd.slice(1)
  const lowerName = name.toLowerCase()

  // Greek letters
  if (
    /^(?:var)?(?:alpha|beta|gamma|delta|epsilon|zeta|eta|theta|iota|kappa|lambda|mu|nu|xi|omicron|pi|rho|sigma|tau|upsilon|phi|chi|psi|omega)$/i.test(
      bare
    ) ||
    /^(?:up|Up|var)?(?:Gamma|Delta|Theta|Lambda|Xi|Pi|Sigma|Upsilon|Phi|Psi|Omega|Alpha|Beta|Epsilon|Zeta|Eta|Iota|Kappa|Mu|Nu|Omicron|Rho|Tau|Chi)$/.test(
      bare
    ) ||
    /^up(?:alpha|beta|gamma|delta|epsilon|varepsilon|zeta|eta|theta|vartheta|iota|kappa|lambda|mu|nu|xi|pi|varpi|rho|varrho|sigma|varsigma|tau|upsilon|phi|varphi|chi|psi|omega)$/.test(
      bare
    ) ||
    /greek/i.test(lowerName)
  ) {
    return 'Greek'
  }

  // Arrows
  if (
    /arrow|harpoon|mapsto|implies|impliedby|iff|gets|to$|leadsto|squigarrow|rightleft|leftright|looparrow|curvearrow|circlearrow/i.test(
      bare
    ) ||
    /arrow|harpoon/i.test(lowerName)
  ) {
    return 'Arrows'
  }

  // Logic & Sets
  if (
    /^(?:forall|exists|nexists|neg|lnot|land|lor|in|notin|ni|owns|subset|subseteq|nsubseteq|subsetneq|supset|supseteq|nsupseteq|supsetneq|sqsubset|sqsubseteq|sqsupset|sqsupseteq|cup|cap|setminus|emptyset|varnothing|emptyset|models|vdash|nvdash|Vdash|vDash|nvDash|VDash|top|bot|aleph|beth|gimel|daleth|therefore|because|lightning|blacksquare|square|bigcup|bigcap|bigsqcup|biguplus|uplus|mathbb|complement|powerset|wp)$/i.test(
      bare
    ) ||
    /(?:subset|superset|union|intersection|element of|quantifier|for all|exists|empty set|entails|turnstile|proves|logical|complement|cardinality)/i.test(
      lowerName
    )
  ) {
    return 'Logic & Sets'
  }

  // Delimiters & Accents
  if (
    texClass === 'mathopen' ||
    texClass === 'mathclose' ||
    texClass === 'mathaccent' ||
    texClass === 'mathfence' ||
    /^(?:langle|rangle|lfloor|rfloor|lceil|rceil|lbrace|rbrace|lbrack|rbrack|lvert|rvert|lVert|rVert|ulcorner|urcorner|llcorner|lrcorner|hat|widehat|tilde|widetilde|bar|overline|underline|vec|dot|ddot|dddot|acute|grave|breve|check|mathring|overbrace|underbrace|overrightarrow|overleftarrow|boxed|cancel)/.test(
      bare
    ) ||
    /(?:delimiter|bracket|brace|parenthesis|parentheses|floor|ceiling|accent|combining|overline|underline)/i.test(
      lowerName
    )
  ) {
    return 'Delimiters & Accents'
  }

  // Relations
  if (
    texClass === 'mathrel' ||
    /^(?:eq|ne|neq|le|leq|ge|geq|leqslant|geqslant|ll|gg|lll|ggg|prec|succ|preceq|succeq|sim|simeq|approx|cong|equiv|propto|perp|parallel|nparallel|mid|nmid|asymp|bowtie|doteq|triangleq|coloneqq|eqqcolon|less|gtr|nless|ngtr|nleq|ngeq|lneq|gneq|approx|smile|frown|between|pitchfork|Join)/.test(
      bare
    )
  ) {
    return 'Relations'
  }

  // Operators
  if (
    texClass === 'mathop' ||
    texClass === 'mathbin' ||
    /^(?:sum|prod|coprod|int|iint|iiint|iiiint|oint|oiint|oiiint|frac|dfrac|tfrac|cfrac|sqrt|binom|tbinom|dbinom|overset|underset|pm|mp|times|div|cdot|ast|star|circ|bullet|oplus|ominus|otimes|oslash|odot|bigcirc|amalg|wr|partial|nabla|big|wedge|vee|boxplus|boxminus|boxtimes|boxdot|dotplus|ltimes|rtimes|divideontimes)/.test(
      bare
    ) ||
    /(?:integral|summation|product|operator|fraction|radical|root)/i.test(lowerName)
  ) {
    return 'Operators'
  }

  // Text & Misc
  if (mode === 'text' || mode === 'both') {
    return 'Text & Misc'
  }
  return 'Text & Misc'
}

function humanizeCmd(cmd) {
  return cmd
    .replace(/^\\/, '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .trim()
}

function generateAliases(cmd, name, existing = [], w3cKeywords = []) {
  const set = new Set(existing.map(a => a.toLowerCase()))
  const bare = cmd.replace(/^\\/, '').toLowerCase()
  set.add(bare)
  if (name) {
    for (const part of name.split(/[,;/()]+/)) {
      const cleaned = part.trim().toLowerCase()
      if (cleaned && cleaned.length > 1 && cleaned.length < 48) {
        set.add(cleaned)
      }
    }
  }
  for (const kw of w3cKeywords) {
    if (set.size >= 14) break
    const cleaned = kw.trim().toLowerCase()
    if (cleaned && cleaned.length > 1 && cleaned.length < 48) {
      set.add(cleaned)
    }
  }
  return Array.from(set)
}

function validateKatex(expr) {
  if (!expr) return false
  try {
    katex.__parse(expr, { strict: 'ignore' })
    katex.renderToString(expr, { throwOnError: true, strict: 'ignore' })
    return true
  } catch {
    return false
  }
}

function inferTier(entry, hasKatex, hasGlyph) {
  if (LATEX2E_BUILTIN_CMDS.has(entry.cmd)) {
    return hasKatex ? 1 : 2
  }
  if (entry.pkg && ['amsmath', 'amssymb'].includes(entry.pkg) && hasKatex) {
    return 2
  }
  if (
    entry.pkg &&
    ['stmaryrd', 'esint', 'mathtools', 'textcomp', 'mathrsfs', 'gensymb', 'cancel', 'braket', 'dsfont', 'mhchem'].includes(
      entry.pkg
    )
  ) {
    return 2
  }
  if (hasKatex && hasGlyph) {
    return 2
  }
  return 3
}

function buildCatalog() {
  const texLive = createTexLiveValidator()
  const { map: texLiveCmdMap, undefinedSet: texLiveUndefined } = loadTexLiveCommandMap()
  const overridesData = JSON.parse(fs.readFileSync(OVERRIDES_PATH, 'utf8'))
  const templatesData = fs.existsSync(TEMPLATES_PATH)
    ? JSON.parse(fs.readFileSync(TEMPLATES_PATH, 'utf8'))
    : { templates: [] }
  const overridesMap = overridesData.overrides || {}
  const snippets = [...(templatesData.templates || []), ...(overridesData.snippets || [])]
  const extraSymbols = overridesData.extraSymbols || []
  const w3c = parseW3cUnicodeXml(readCached('w3c-unicode.xml'))

  function lookupW3cKeywords(cmd, glyph) {
    const res = []
    if (cmd && w3c.byCmd.has(cmd)) {
      res.push(...w3c.byCmd.get(cmd))
    }
    if (glyph && w3c.byGlyph.has(glyph)) {
      res.push(...w3c.byGlyph.get(glyph))
    }
    return res
  }

  // Merge maps keyed by cmd for regular single-command entries
  const merged = new Map()

  function upsert(item, priority) {
    if (!item || !item.cmd) return
    const existing = merged.get(item.cmd)
    if (!existing) {
      merged.set(item.cmd, { ...item, _prio: priority })
      return
    }
    // Prefer higher-authority metadata when available
    if (!existing.glyph && item.glyph) existing.glyph = item.glyph
    if (!existing.texClass && item.texClass) existing.texClass = item.texClass
    if (!existing.name && item.name) existing.name = item.name
    if (!existing.category && item.category) existing.category = item.category

    // Strict additive > font-overriding > unicode-math package deduplication
    if (LATEX2E_BUILTIN_CMDS.has(item.cmd)) {
      existing.pkg = undefined
      existing.hasInvalidPkgOnly = false
    } else if (!item.hasInvalidPkgOnly) {
      if (existing.pkg && item.pkg) {
        existing.pkg = pickPreferredPkg(existing.pkg, item.pkg)
        existing.hasInvalidPkgOnly = false
      } else if (!existing.pkg && item.pkg && !existing.katexVerifiedHint) {
        existing.pkg = item.pkg
        existing.hasInvalidPkgOnly = false
      } else if (!existing.pkg && item.pkg && existing.source !== 'katex') {
        existing.pkg = item.pkg
        existing.hasInvalidPkgOnly = false
      }
    }

    if (priority >= existing._prio) {
      if (item.mode) existing.mode = item.mode
      if (item.name && item.name.length > (existing.name?.length ?? 0)) {
        existing.name = item.name
      }
      existing._prio = priority
    }
  }

  // Lowest priority first: unicode-math -> lw-packages -> julia/pylatexenc -> unimathsymbols.txt -> unimathsymbols.json -> detexify -> katex -> curated tipa
  for (const e of parseUnicodeMathTable(readCached('unicode-math-table.tex'))) {
    upsert(e, 1)
  }
  for (const e of parseLatexWorkshopPackages(texLive)) {
    upsert(e, 2)
  }
  for (const e of parseJuliaLatexSymbols(readCached('julia-latex-symbols.jl'))) {
    upsert(e, 2.5)
  }
  for (const e of parsePylatexencSources(
    readCached('pylatexenc-uni2latexmap.py'),
    readCached('pylatexenc-defaultspecs.py')
  )) {
    upsert(e, 2.5)
  }
  for (const e of parseUnimathSymbolsTxt(readCached('unimathsymbols.txt'), texLive)) {
    upsert(e, 3)
  }
  for (const e of parseUnimathSymbolsJson(readCached('unimathsymbols.json'), texLive)) {
    upsert(e, 4)
  }
  for (const e of parseDetexifyYaml(readCached('detexify-symbols.yaml'), texLive)) {
    upsert(e, 5)
  }
  for (const e of parseKatexSources()) {
    upsert(e, 6)
  }
  for (const e of buildTipaEntries(texLive)) {
    upsert(e, 7)
  }

  // Merge pifont Zapf Dingbats, siunitx units, dsfont sets, gensymb symbols, and extraSymbols
  for (const ding of buildPifontEntries(texLive)) {
    merged.set(ding.cmd, { ...ding, hasInvalidPkgOnly: false, _prio: 9 })
  }
  for (const si of buildSiunitxEntries(texLive)) {
    merged.set(si.cmd, { ...si, hasInvalidPkgOnly: false, _prio: 9 })
  }
  for (const ds of buildDsfontEntries(texLive)) {
    merged.set(ds.cmd, { ...ds, hasInvalidPkgOnly: false, _prio: 9 })
  }
  for (const gen of buildGensymbEntries(texLive)) {
    merged.set(gen.cmd, { ...gen, hasInvalidPkgOnly: false, _prio: 9 })
  }
  for (const extra of extraSymbols) {
    const existing = merged.get(extra.cmd)
    merged.set(extra.cmd, {
      ...(existing || {}),
      ...extra,
      hasInvalidPkgOnly: false,
      _fromExtra: true,
      _prio: 10,
    })
  }

  const usedIds = new Set()
  function makeUniqueId(preferredId, pkg, cmd) {
    let base =
      preferredId ||
      `${pkg || 'latex'}:${cmd.replace(/^\\/, '').replace(/[^a-zA-Z0-9_-]+/g, '-')}`
    if (!usedIds.has(base)) {
      usedIds.add(base)
      return base
    }
    let idx = 2
    while (usedIds.has(`${base}-${idx}`)) idx++
    const unique = `${base}-${idx}`
    usedIds.add(unique)
    return unique
  }

  const candidates = []

  // First process curated snippets (always included & tier preserved)
  const snippetCommandsHandled = new Set()
  for (const sn of snippets) {
    const expr = sn.katexCmd || sn.cmd
    const katexOk = validateKatex(expr)
    const glyph = isValidGlyph(sn.glyph) ? sn.glyph : undefined
    if (!glyph && !katexOk) {
      throw new Error(`Curated snippet failed validation: ${sn.cmd}`)
    }
    let pkg
    if (sn.pkg) {
      pkg = texLive.checkPkg(sn.pkg)
      if (!pkg) {
        throw new Error(`Curated snippet/template ${sn.cmd} references invalid TeX Live pkg: ${sn.pkg}`)
      }
    }
    const engine = sn.engine || inferEngine(pkg)
    const id = makeUniqueId(sn.id, pkg, sn.cmd)
    if (/^\\[a-zA-Z]+$/.test(sn.cmd)) {
      snippetCommandsHandled.add(sn.cmd)
    }
    candidates.push({
      id,
      cmd: sn.cmd,
      ...(sn.snippet ? { snippet: sn.snippet } : {}),
      ...(sn.katexCmd ? { katexCmd: sn.katexCmd } : {}),
      ...(glyph ? { glyph } : {}),
      ...(glyph ? { codepoint: sn.codepoint || toCodepointString(glyph) } : {}),
      katex: katexOk,
      category: sn.category,
      ...(sn.texClass ? { texClass: sn.texClass } : {}),
      ...(pkg ? { pkg } : {}),
      engine,
      safeAutoImport: sn.safeAutoImport ?? isSafeAutoImport(pkg, engine),
      mode: sn.mode || 'math',
      name: sn.name,
      aliases: generateAliases(
        sn.cmd,
        sn.name,
        sn.aliases || [],
        lookupW3cKeywords(sn.cmd, glyph)
      ),
      ...(sn.domains?.length ? { domains: sn.domains } : {}),
      tier: sn.tier || 1,
    })
  }

  // Process merged commands
  let droppedUndefined = 0
  for (const raw of merged.values()) {
    // Avoid duplicate command if a curated 0-arg command snippet already exists (like \sqrt)
    if (snippetCommandsHandled.has(raw.cmd)) continue

    const ov = overridesMap[raw.cmd]
    let pkg
    if (ov && 'pkg' in ov) {
      pkg = ov.pkg ? texLive.checkPkg(ov.pkg) || undefined : undefined
    } else if (raw._fromExtra) {
      pkg = raw.pkg ? texLive.checkPkg(raw.pkg) || undefined : undefined
    } else if (texLiveCmdMap.has(raw.cmd)) {
      pkg = texLiveCmdMap.get(raw.cmd)
    } else {
      // Command is not defined by any official TeX Live 2026 package
      droppedUndefined++
      continue
    }
    const engine = ov?.engine || (raw._fromExtra ? raw.engine : undefined) || inferEngine(pkg)
    const mode = ov?.mode || raw.mode || 'math'
    const glyph = isValidGlyph(ov?.glyph ?? raw.glyph)
      ? (ov?.glyph ?? raw.glyph).trim()
      : undefined
    const katexCmd = ov?.katexCmd || raw.katexCmd
    const snippet = ov?.snippet || raw.snippet
    const katexExpr =
      katexCmd || (mode === 'text' ? `\\text{${raw.cmd}}` : raw.cmd)
    const katexOk = validateKatex(katexExpr)

    // Discard unrenderable entries
    if (!glyph && !katexOk) continue

    const name = ov?.name || raw.name || humanizeCmd(raw.cmd)
    const category =
      ov?.category ||
      raw.category ||
      classifyCategory(raw.cmd, raw.texClass, name, mode, pkg)
    const safeAutoImport =
      engine === 'unicode'
        ? false
        : ov?.safeAutoImport !== undefined
          ? Boolean(ov.safeAutoImport)
          : raw._fromExtra && raw.safeAutoImport !== undefined
            ? Boolean(raw.safeAutoImport)
            : isSafeAutoImport(pkg, engine)
    const tier =
      ov?.tier ||
      (raw._fromExtra ? raw.tier : undefined) ||
      inferTier({ cmd: raw.cmd, pkg }, katexOk, Boolean(glyph))
    const aliases = generateAliases(
      raw.cmd,
      name,
      ov?.aliases || raw.aliases || [],
      lookupW3cKeywords(raw.cmd, glyph)
    )
    const domains = ov?.domains || raw.domains
    const id = makeUniqueId(ov?.id || raw.id, pkg, raw.cmd)

    candidates.push({
      id,
      cmd: raw.cmd,
      ...(snippet ? { snippet } : {}),
      ...(katexCmd ? { katexCmd } : {}),
      ...(glyph ? { glyph, codepoint: toCodepointString(glyph) } : {}),
      katex: katexOk,
      category,
      ...(raw.texClass ? { texClass: raw.texClass } : {}),
      ...(pkg ? { pkg } : {}),
      engine,
      safeAutoImport,
      mode,
      name,
      aliases,
      ...(domains?.length ? { domains } : {}),
      tier,
    })
  }

  // Curate to ~2,500-3,000 high-quality entries:
  // Always keep tier 1 & tier 2; score tier 3 by renderability + common STEM package usefulness
  const tier1And2 = candidates.filter(c => c.tier <= 2)
  const tier3 = candidates.filter(c => c.tier === 3)

  function tier3Score(c) {
    let score = 0
    if (c.katex) score += 100
    if (c.glyph) score += 50
    if (c.pkg === 'pifont' || c.pkg === 'tipa') score += 45
    if (c.pkg && SAFE_PACKAGES.has(c.pkg)) score += 30
    if (!c.pkg) score += 40
    if (c.pkg === 'unicode-math') score += 10
    if (c.cmd.length <= 14) score += 5
    return score
  }

  tier3.sort((a, b) => {
    const diff = tier3Score(b) - tier3Score(a)
    if (diff !== 0) return diff
    return a.cmd < b.cmd ? -1 : a.cmd > b.cmd ? 1 : 0
  })

  const TARGET_MAX = 3550
  const remainingSlots = Math.max(0, TARGET_MAX - tier1And2.length)
  const selected = [...tier1And2, ...tier3.slice(0, remainingSlots)]

  const categoryOrder = new Map([
    ['Greek', 0],
    ['Arrows', 1],
    ['Operators', 2],
    ['Relations', 3],
    ['Logic & Sets', 4],
    ['Delimiters & Accents', 5],
    ['Templates', 6],
    ['Dingbats & Teaching', 7],
    ['Phonetics / IPA', 8],
    ['Text & Misc', 9],
  ])

  selected.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier
    const ca = categoryOrder.get(a.category) ?? 99
    const cb = categoryOrder.get(b.category) ?? 99
    if (ca !== cb) return ca - cb
    if (a.cmd !== b.cmd) return a.cmd < b.cmd ? -1 : 1
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  })

  return { symbols: selected, texLive, droppedUndefined, texLiveUndefined }
}

function writeSymbolsTs(symbols) {
  const broken = symbols.filter(s => !s.glyph && !s.katex)
  if (broken.length > 0) {
    throw new Error(`Found ${broken.length} unrenderable symbols!`)
  }
  if (symbols.length < 2000) {
    throw new Error(
      `Catalog too small: ${symbols.length} < 2000. Ensure upstream datasets are cached in scripts/sources/.`
    )
  }

  const banner = `/*
 * Auto-generated by modules/symbol-palette/scripts/generate-symbols.mjs
 * Do not edit manually. Run:
 *   yarn node modules/symbol-palette/scripts/generate-symbols.mjs
 *
 * Derived from open-source LaTeX symbol registries:
 * - KaTeX (MIT License, Khan Academy and contributors)
 * - latex3/unicode-math (LPPL)
 * - kirel/detexify (MIT License)
 * - James-Yu/LaTeX-Workshop & unimathsymbols (MIT / LPPL)
 */
import type { SymbolEntry } from './types'
`
  const array = (name, entries) =>
    `const ${name}: readonly SymbolEntry[] = ${JSON.stringify(entries, null, 2)}`

  // Tier 1 is loaded on its own, so the other tiers go in a file apart
  const core = symbols.filter(s => s.tier === 1)
  const extended = symbols.filter(s => s.tier !== 1)

  const CHUNK_SIZE = 250
  const chunkDefs = []
  const chunkNames = []
  for (let i = 0; i < extended.length; i += CHUNK_SIZE) {
    const name = `EXTENDED_CHUNK_${i / CHUNK_SIZE}`
    chunkNames.push(`...${name}`)
    chunkDefs.push(array(name, extended.slice(i, i + CHUNK_SIZE)))
  }

  const files = {
    'core-symbols.ts': `${banner}
export ${array('CORE_SYMBOLS', core)}
`,
    'extended-symbols.ts': `${banner}
${chunkDefs.join('\n\n')}

export const EXTENDED_SYMBOLS: readonly SymbolEntry[] = [
  ${chunkNames.join(',\n  ')},
]
`,
    'symbols.ts': `${banner}export { SYMBOL_CATEGORIES } from './types'
export type {
  LegacySymbolPayload,
  SymbolCategory,
  SymbolEngine,
  SymbolEntry,
  SymbolWithCharacter,
  TexAtomClass,
} from './types'

import { CORE_SYMBOLS } from './core-symbols'
import { EXTENDED_SYMBOLS } from './extended-symbols'

export const SYMBOLS: readonly SymbolEntry[] = [
  ...CORE_SYMBOLS,
  ...EXTENDED_SYMBOLS,
]
`,
  }

  fs.mkdirSync(OUTPUT_DIR, { recursive: true })
  for (const [filename, content] of Object.entries(files)) {
    fs.writeFileSync(path.join(OUTPUT_DIR, filename), content, 'utf8')
  }
}

async function main() {
  const args = new Set(process.argv.slice(2))
  const forceFetch = args.has('--force-fetch')
  if (args.has('--fetch-only')) {
    const res = await fetchSources({ force: forceFetch })
    console.log('Fetch summary:')
    for (const item of res) {
      console.log(`  - ${item.filename}: ${item.status}`)
    }
    return
  }

  // Per-file cache check: fetch any missing upstream files unless --offline is specified
  const hasMissing = UPSTREAM_SOURCES.some(src => {
    const p = path.join(SOURCES_DIR, src.filename)
    return !fs.existsSync(p) || fs.statSync(p).size === 0
  })
  if ((forceFetch || hasMissing) && !args.has('--offline')) {
    console.log(
      forceFetch
        ? 'Force-fetching upstream sources into scripts/sources/...'
        : 'Fetching missing upstream sources into scripts/sources/...'
    )
    const res = await fetchSources({ force: forceFetch })
    for (const item of res) {
      if (item.status !== 'cached') {
        console.log(`  - ${item.filename}: ${item.status}`)
      }
    }
  }

  const { symbols, texLive, droppedUndefined, texLiveUndefined } = buildCatalog()
  writeSymbolsTs(symbols)

  const byCategory = {}
  const byTier = { 1: 0, 2: 0, 3: 0 }
  const byPkg = new Map()
  const byEngine = { any: 0, unicode: 0 }
  let glyphOnly = 0
  let katexOnly = 0
  let both = 0
  for (const s of symbols) {
    byCategory[s.category] = (byCategory[s.category] || 0) + 1
    byTier[s.tier] = (byTier[s.tier] || 0) + 1
    byEngine[s.engine] = (byEngine[s.engine] || 0) + 1
    const pkgKey = s.pkg || '(built-in)'
    byPkg.set(pkgKey, (byPkg.get(pkgKey) || 0) + 1)
    if (s.glyph && s.katex) both++
    else if (s.glyph) glyphOnly++
    else if (s.katex) katexOnly++
  }

  console.log(`Generated ${symbols.length} symbols -> ${OUTPUT_DIR}`)
  console.log('By tier:', byTier)
  console.log('By engine:', byEngine)
  console.log('By category:', byCategory)
  console.log('Renderability:', { both, glyphOnly, katexOnly, unrenderable: 0 })
  console.log(
    `Dropped ${droppedUndefined} undefined commands (${texLiveUndefined.size} unmapped in TeX Live 2026)`
  )
  console.log(
    'Missing in TeX Live full scheme (excluded from pkg):',
    Object.fromEntries(
      [...texLive.missingRefs.entries()].sort((a, b) => b[1] - a[1])
    )
  )
  console.log(
    'By package:',
    Object.fromEntries([...byPkg.entries()].sort((a, b) => b[1] - a[1]))
  )
}

export {
  UPSTREAM_SOURCES,
  SAFE_PACKAGES,
  PACKAGE_PRIORITY_ORDER,
  LATEX2E_BUILTIN_CMDS,
  TIPA_UNICODE_MAP,
  normalizePkg,
  readCached,
  parseUnicodeMathTable,
  parseUnimathSymbolsTxt,
  parseUnimathSymbolsJson,
  parseDetexifyYaml,
  parseLatexWorkshopPackages,
  parseKatexSources,
  parseJuliaLatexSymbols,
  parsePylatexencSources,
  buildTipaEntries,
  buildPifontEntries,
  buildCatalog,
}

if (path.resolve(process.argv[1] || '') === __filename) {
  main().catch(err => {
    console.error(err)
    process.exit(1)
  })
}
