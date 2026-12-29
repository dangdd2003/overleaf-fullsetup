import logger from '@overleaf/logger'
import Settings from '@overleaf/settings'
import fs from 'node:fs/promises'
import Path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import CommandRunner from './CommandRunner.js'
import LatexRunner from './LatexRunner.js'
import LockManager from './LockManager.js'
import TypstPackages from './TypstPackages.js'
import OError from '@overleaf/o-error'
import { ConversionError } from './Errors.js'

const CONVERSION_CONFIGS = {
  docx: {
    inputFilename: 'input.docx',
    pandocArgs: ['--extract-media=.', '--from', 'docx+citations', '--citeproc'],
  },
  markdown: {
    inputFilename: 'input.md',
    pandocArgs: ['--from', 'markdown'],
  },
}

const PDF_TO_JPEG_CONFIGS = {
  preview: { width: 794, quality: 90 },
  thumbnail: { width: 190, quality: 50 },
}

const PDF_TO_JPEG_INPUT_FILENAME = 'input.pdf'
const PDF_TO_JPEG_OUTPUT_FILENAME = 'output.jpg'
const PDF_TO_JPEG_OUTPUT_BASENAME = Path.basename(
  PDF_TO_JPEG_OUTPUT_FILENAME,
  '.jpg'
)

async function convertToLaTeXWithLock(conversionId, inputPath, conversionType) {
  const conversionDir = Path.join(Settings.path.compilesDir, conversionId)
  const lock = LockManager.acquire(conversionDir)
  try {
    return await convertToLaTeX(
      conversionId,
      conversionDir,
      inputPath,
      conversionType
    )
  } finally {
    lock.release()
  }
}

async function convertToLaTeX(
  conversionId,
  conversionDir,
  inputPath,
  conversionType
) {
  const config = CONVERSION_CONFIGS[conversionType]
  if (!config) {
    throw new OError('unsupported conversion type', { conversionType })
  }
  await fs.mkdir(conversionDir, { recursive: true })
  const newSourcePath = Path.join(conversionDir, config.inputFilename)
  await fs.copyFile(inputPath, newSourcePath)
  const outputName = crypto.randomUUID() + '.zip'

  try {
    const {
      stdout: stdoutPandoc,
      stderr: stderrPandoc,
      exitCode: exitCodePandoc,
    } = await CommandRunner.promises.run(
      conversionId,
      [
        'pandoc',
        config.inputFilename,
        '--output',
        'main.tex',
        '--to',
        'latex',
        '--standalone',
        ...config.pandocArgs,
      ],
      conversionDir,
      Settings.pandocImage,
      Settings.conversionTimeoutSeconds * 1000,
      {},
      'conversions',
      null
    )
    if (exitCodePandoc !== 0) {
      throw new ConversionError('Non-zero exit code from pandoc', {
        type: conversionType,
        exitCode: exitCodePandoc,
        stderr: stderrPandoc,
      })
    }
    logger.debug(
      { stdout: stdoutPandoc, stderr: stderrPandoc, exitCode: exitCodePandoc },
      'conversion command completed'
    )

    // Clean up the source document to leave only the conversion result
    await fs.unlink(newSourcePath).catch(() => {})

    const {
      stdout: stdoutZip,
      stderr: stderrZip,
      exitCode: exitCodeZip,
    } = await CommandRunner.promises.run(
      conversionId,
      ['zip', '-r', outputName, '.'],
      conversionDir,
      Settings.pandocImage,
      Settings.conversionTimeoutSeconds * 1000,
      {},
      'conversions',
      null
    )
    if (exitCodeZip !== 0) {
      throw new OError('Non-zero exit code from pandoc', {
        exitCode: exitCodeZip,
        stderr: stderrZip,
      })
    }
    logger.debug(
      { stdout: stdoutZip, stderr: stderrZip, exitCode: exitCodeZip },
      'conversion output compressed'
    )
  } catch (error) {
    // Clean up the conversion directory on error to avoid leaving failed conversions around
    await fs.rm(conversionDir, { force: true, recursive: true }).catch(() => {})
    if (error instanceof ConversionError) {
      throw error
    }
    throw new OError('pandoc conversion failed').withCause(error)
  }

  return Path.join(conversionDir, outputName)
}

const LATEX_EXPORT_CONFIGS = {
  docx: {
    fileExtension: 'docx',
    compressOutput: false,
    getPandocArgs: ({ outputPath, from }) => [
      '--output',
      outputPath,
      '--from',
      from,
      '--to',
      'docx',
      '--citeproc',
      '--number-sections',
    ],
  },
  markdown: {
    fileExtension: 'md',
    compressOutput: true,
    getPandocArgs: ({ outputPath, from }) => [
      '--output',
      outputPath,
      '--from',
      from,
      '--to',
      'markdown',
    ],
  },
  html: {
    fileExtension: 'html',
    compressOutput: true,
    getPandocArgs: ({ outputPath, from }) => [
      '--output',
      outputPath,
      '--from',
      from,
      '--to',
      'html',
      '--standalone',
      '--mathml',
      '--citeproc',
      '--number-sections',
    ],
  },
  epub: {
    fileExtension: 'epub',
    compressOutput: false,
    getPandocArgs: ({ outputPath, from }) => [
      '--output',
      outputPath,
      '--from',
      from,
      '--to',
      'epub3',
      '--mathml',
      '--citeproc',
      '--number-sections',
    ],
  },
}
LATEX_EXPORT_CONFIGS.html5 = LATEX_EXPORT_CONFIGS.html

// TeX4ht converts with LaTeX itself, in the TeX Live image of the project, so
// packages, bibliographies and TikZ work as they do in a compile. It only
// reads LaTeX: Pandoc makes these types for Typst projects.
const TEX4HT_CONFIGS = {
  html5: {
    command: 'make4ht',
    format: 'html5+latexmk_build',
    // MathML, and footnotes on the page they belong to
    options: 'mathml,fn-in',
  },
  epub: {
    command: 'tex4ebook',
    format: 'epub3+latexmk_build',
    options: 'mathml',
  },
}
const TEX4HT_ENGINE_FLAGS = { xelatex: ['-x'], lualatex: ['-l'] }

// Web gives up on an export after 10 minutes
const MAX_TEX4HT_TIMEOUT_MS = 9 * 60 * 1000

// - chmod: clsi, another user, has to delete the folders that TeX4ht makes. The
//   script has its own time limit, so that this also runs after a timeout.
// - extractbb: in DVI mode LaTeX reads image sizes from .xbb files. Without
//   them every image comes out square.
// - The copy of the root doc: TeX4ht can't open names with spaces, and would
//   take a name that starts with a dash as an option.
// - latexmkrc: without force mode, latexmk ends after one run, and so without a
//   bibliography, if the document has errors or the compiler is XeLaTeX, whose
//   output is not the .dvi that TeX4ht asks for. In TeX Live 2019, TeX4ht does
//   not tell latexmk the job name either.
const TEX4HT_SCRIPT = `
seconds=$1 command=$2 format=$3 options=$4 projectDir=$5 rootDoc=$6 name=$7 jobname=$8 outputDir=$9
shift 9
exec 2>&1
if ! command -v "$command" > /dev/null; then
  echo "[ERROR] The TeX Live version of this project has no $command. Choose another version in the project settings."
  exit 127
fi
find "$projectDir" -type f '(' -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.pdf' ')' -print0 |
  xargs -0 -r -n 1 -P 4 extractbb -x
cp "./$rootDoc" "$name.tex"
cat > "$name.latexmkrc" << 'EOF'
do '/usr/local/share/latexmk/LatexMk';
$force_mode = 1;
$jobname = $ENV{jobname};
EOF
export jobname LATEXMKRCSYS="$PWD/$name.latexmkrc"
timeout -k 5 "$seconds" "$command" "$@" -j "$jobname" -f "$format" -d "$outputDir" "$name.tex" "$options"
status=$?
chmod -R a+rwX "$projectDir" 2> /dev/null
exit "$status"
`
// Exit codes of timeout: it stopped the command, or had to kill it
const TIMEOUT_EXIT_CODES = [124, 137]
// The TeX Live image has no TeX4ht. Web explains this one to the user.
const COMMAND_NOT_FOUND_EXIT_CODE = 127

// Pandoc's own reader for Typst can't read most packages and templates. So Typst
// makes HTML, with the packages downloaded, and Pandoc converts that. Always
// with the newest version: older ones leave formulas out of HTML.
//
// Typst also leaves out what is about the layout of a page, with the text in it.
// These rules keep the text, and turn drawings into SVG images. A box of a fixed
// size is a drawing: that is how packages for diagrams and plots make them.
const TYPST_HTML_RULES = [
  '#let in-html(rule) = it => context if target() == "html" { rule(it) } else { it }',
  '#let cells(children) = for it in children { if it.has("children") { cells(it.children) } else if it.has("body") { block(it.body) } }',
  '#let fixed(size) = type(size) == length or type(size) == relative and size.ratio == 0%',
  '#show selector.or(place, columns, pad, rotate, scale, move): in-html(it => block(it.body))',
  '#show align: in-html(it => if it.alignment.x in (center, right) { html.elem("div", attrs: (class: repr(it.alignment.x)), it.body) } else { block(it.body) })',
  '#show pagebreak: in-html(it => html.elem("div", attrs: (class: "pagebreak")))',
  '#let is-bold(weight) = if type(weight) == int { weight >= 600 } else { weight in ("semibold", "bold", "extrabold", "black") }',
  '#show selector.or(text, smartquote): in-html(it => { let styled = it; if text.style != "normal" { styled = html.elem("em", styled) }; if is-bold(text.weight) { styled = html.elem("strong", styled) }; styled })',
  '#show grid: in-html(it => cells(it.children))',
  '#show stack: in-html(it => for child in it.children { if type(child) == content { block(child) } })',
  '#show selector.or(rect, square, circle, ellipse): in-html(it => if it.body == none { html.frame(it) } else { block(it.body) })',
  '#show selector.or(polygon, curve): in-html(html.frame)',
  '#show layout(size => none).func(): in-html(it => (it.func)((width: 450pt, height: 650pt)))',
  '#show line: in-html(it => html.elem("hr"))',
  '#show math.equation: set h(weak: true)',
  '#show math.equation.where(block: true): in-html(it => if it.numbering == none { it } else { it; [ #numbering(it.numbering, ..counter(math.equation).at(it.location()))] })',
  '#show h: it => context if target() == "html" and not it.weak and (type(it.amount) != length or it.amount.em + it.amount.abs.pt() > 0) [ ] else { it }',
  '#show selector.or(block, box): in-html(it => if fixed(it.width) and fixed(it.height) { html.frame(it) } else { it })',
].join(';')

// Many templates draw headings in their own way, which makes them plain text in
// HTML. The last rule wins, so this one goes right before the first heading.
const TYPST_HEADING_RULE =
  '#show heading: it => context if target() == "html" { html.elem("h" + str(calc.min(it.level + 1, 6)), { if it.numbering != none { counter(heading).display(it.numbering); [ ] }; it.body }) } else { it }'

// HTML has no pages, but Typst still knows the page and text settings where this
// is: after the rules of a template. They are for the styles of a Word file.
const TYPST_LAYOUT = [
  '#context if target() == "html" {',
  'let (width, height) = if page.flipped { (page.height, page.width) } else { (page.width, page.height) }',
  'let side(name, alias, size) = { let margin = page.margin',
  'if type(margin) == dictionary { margin = margin.at(name, default: margin.at(alias, default: auto)) }',
  'if margin == auto { return 2.5 / 21 * calc.min(width, height).pt() }',
  'let relative = 0% + 0pt + margin',
  'relative.length.to-absolute().pt() + relative.ratio / 100% * size.pt() }',
  'let font = if type(text.font) == array { text.font.first() } else { text.font }',
  'let layout = (',
  'font: if type(font) == dictionary { font.name } else { font },',
  'size: text.size.to-absolute().pt(), leading: par.leading.to-absolute().pt(), justify: par.justify,',
  'columns: page.columns, numbering: if page.numbering == none or type(page.numbering) == str { page.numbering } else { "1" },',
  'number-align: repr(page.number-align.x))',
  'if auto not in (width, height) { layout += (width: width.pt(), height: height.pt(),',
  'top: side("top", "top", height), bottom: side("bottom", "bottom", height),',
  'left: side("left", "inside", width), right: side("right", "outside", width)) }',
  'html.elem("div", attrs: (data-layout: json.encode(layout))) }',
]
  .join('; ')
  // no statement ends after an open bracket or a comma
  .replace(/([{(,]); /g, '$1 ')

// Without the <div> that only hold styles. Word files have use for some of them.
const TYPST_HTML_FORMAT = 'html-native_divs'
const TYPST_DOCX_HTML_FORMAT = 'html'

// - Image: not all programs show SVG images of Word files. Pandoc adds PNG
//   copies, but only for images it has as files, and Typst puts them in the HTML.
//   Pandoc also takes the width of the page for that of a column.
// - Div: page breaks, and the styles for text that is not on the left.
// - Pandoc: makes the reference doc, the default one with the styles of the
//   Typst document (see getWordLayout). Pandoc only reads it after the filter.
const TYPST_DOCX_FILTER = `
local layout = {}
local page_break = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>'
local styles = { center = 'Centered', right = 'Right Aligned' }

local function read_layout(meta)
  if meta.layout then
    layout = pandoc.json.decode(pandoc.utils.stringify(meta.layout), false)
    meta.layout = nil
  end
  return meta
end

local function fit_column(image, contents)
  local size, unit = (image.attributes.width or ''):match('^([%d.]+)(.*)$')
  if unit == '%' then
    image.attributes.width = size / layout.columns .. '%'
    return
  end
  if unit == '' or unit == 'px' then
    size = size * 0.75
  elseif not size and contents then
    size = contents:match('^<svg[^>]- width="([%d.]+)pt"')
  elseif unit ~= 'pt' then
    return
  end
  if size and tonumber(size) > layout.columnWidth then
    image.attributes.width = layout.columnWidth .. 'pt'
    image.attributes.height = nil
  end
end

local function convert_image(image)
  local type, contents
  if image.src:match('^data:image/svg') then
    type, contents = pandoc.mediabag.fetch(image.src)
    image.src = pandoc.utils.sha1(contents) .. '.svg'
    pandoc.mediabag.insert(image.src, type, contents)
  end
  if layout.columns then fit_column(image, contents) end
  return image
end

local function convert_div(div)
  if div.classes:includes('pagebreak') then
    return pandoc.RawBlock('openxml', page_break)
  end
  for class, style in pairs(styles) do
    if div.classes:includes(class) then
      return pandoc.Div(div.content, { ['custom-style'] = style })
    end
  end
  return div.content
end

local function is_break(block)
  return block and block.t == 'RawBlock' and block.text == page_break
end

-- a document does not start or end with an empty page
local function clean_breaks(doc)
  local blocks = pandoc.Blocks({})
  local has_title = pandoc.utils.stringify(doc.meta.title or '') ~= ''
  for _, block in ipairs(doc.blocks) do
    local is_extra = is_break(blocks[#blocks]) or #blocks == 0 and not has_title
    if not (is_break(block) and is_extra) then blocks:insert(block) end
  end
  if is_break(blocks[#blocks]) then blocks:remove(#blocks) end
  doc.blocks = blocks
  return doc
end

local function before(xml, tag, text)
  return (xml:gsub(tag, function(found) return text .. found end, 1))
end

local function make_reference(doc)
  local archive = pandoc.zip.Archive(
    pandoc.pipe('pandoc', { '--print-default-data-file', 'reference.docx' }, '')
  )
  local edits = {}
  edits['word/styles.xml'] = function(xml)
    if layout.scale then
      local function scale(start, size)
        return start .. math.floor(size * layout.scale + 0.5)
      end
      xml = xml:gsub('(<w:sz w:val=")(%d+)', scale)
        :gsub('(<w:szCs w:val=")(%d+)', scale)
        :gsub('( w:before=")(%d+)', scale)
        :gsub('( w:after=")(%d+)', scale)
      -- Typst headings have the color of the text
      xml = xml:gsub('<w:color [^>]*w:themeColor="accent1"%s+w:themeShade="BF"%s*/>', '')
    end
    if layout.line then
      xml = xml:gsub('(<w:pPrDefault>%s*<w:pPr>%s*<w:spacing [^>]-)%s*/>', '%1 ' .. layout.line .. '/>')
    end
    if layout.justify then
      xml = xml:gsub('(<w:pPrDefault>.-)(</w:pPr>)', '%1<w:jc w:val="both"/>%2')
    end
    for align, name in pairs(styles) do
      xml = before(xml, '</w:styles>',
        '<w:style w:type="paragraph" w:customStyle="1" w:styleId="' .. name:gsub(' ', '') ..
        '"><w:name w:val="' .. name .. '"/><w:basedOn w:val="BodyText"/><w:pPr><w:jc w:val="' ..
        align .. '"/></w:pPr></w:style>')
    end
    return xml
  end
  if layout.font then
    edits['word/theme/theme1.xml'] = function(xml)
      return (xml:gsub('(<a:m%l+Font>%s*)<a:latin[^>]*>', function(start)
        return start .. '<a:latin typeface="' .. layout.font .. '"/>'
      end))
    end
  end
  if layout.section then
    edits['word/document.xml'] = function(xml)
      xml = before(xml, '</w:sectPr>', layout.section)
      if not layout.footer then return xml end
      return (xml:gsub('<w:sectPr[^>]*>', function(start)
        return start .. '<w:footerReference w:type="default" r:id="rIdFooter"/>'
      end))
    end
  end
  local entries = pandoc.List({})
  if layout.section and layout.footer then
    edits['word/_rels/document.xml.rels'] = function(xml)
      return before(xml, '</Relationships>',
        '<Relationship Id="rIdFooter" Target="footer1.xml" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer"/>')
    end
    edits['[Content_Types].xml'] = function(xml)
      return before(xml, '</Types>',
        '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>')
    end
    entries:insert(pandoc.zip.Entry('word/footer1.xml', layout.footer))
  end
  for _, entry in ipairs(archive.entries) do
    local edit = edits[entry.path]
    entries:insert(edit and pandoc.zip.Entry(entry.path, edit(entry:contents())) or entry)
  end
  local file = assert(io.open(PANDOC_WRITER_OPTIONS.reference_doc, 'wb'))
  file:write(pandoc.zip.Archive(entries):bytestring())
  file:close()
  return doc
end

return {
  { Meta = read_layout },
  { Image = convert_image, Div = convert_div },
  { Pandoc = function(doc) return make_reference(clean_breaks(doc)) end },
}
`

// For <folder of the project> <name of the file, without its extension>
const TYPST_HTML_SCRIPT =
  LatexRunner.TYPST_SETUP +
  '"$typst" compile --root "$1" --font-path "$1" --features html --format html ' +
  '--diagnostic-format short "$2.typ" "$2.typst.html"'

async function convertLaTeXToDocumentInDirWithLock(
  conversionId,
  compileDir,
  rootDocPath,
  type,
  compileOptions
) {
  const lock = LockManager.acquire(compileDir)
  try {
    return await convertLaTeXToDocumentInDir(
      conversionId,
      compileDir,
      rootDocPath,
      type,
      compileOptions
    )
  } finally {
    lock.release()
  }
}

async function convertLaTeXToDocumentInDir(
  conversionId,
  compileDir,
  rootDocPath = 'main.tex',
  type,
  compileOptions
) {
  if (!Object.hasOwn(LATEX_EXPORT_CONFIGS, type)) {
    throw new OError('unsupported conversion type', { type })
  }
  const isTypst = /\.typ$/i.test(rootDocPath)
  if (!isTypst && Object.hasOwn(TEX4HT_CONFIGS, type)) {
    return await convertWithTeX4ht(
      conversionId,
      compileDir,
      rootDocPath,
      type,
      compileOptions
    )
  }
  const config = LATEX_EXPORT_CONFIGS[type]

  const timeoutMs = Settings.conversionTimeoutSeconds * 1000
  const outputId = crypto.randomUUID()

  // Run in the folder of the root doc, as latexmk -cd does for compiles:
  // pandoc looks for included files, bibliographies and images without an
  // extension in its cwd.
  const rootDir = Path.dirname(rootDocPath)
  const cwd = rootDir === '.' ? null : rootDir
  const pathToCompileDir = Path.relative(rootDir, '.')
  // The prefix keeps a file named like an option (--lua-filter=x.tex) a file
  let rootDoc = `./${Path.basename(rootDocPath)}`
  let from = 'latex'
  let typstArgs = []
  if (isTypst) {
    const { html, layout } = await convertTypstToHTML(
      conversionId,
      compileDir,
      rootDocPath,
      outputId
    )
    rootDoc = `./${outputId}.html`
    from = type === 'docx' ? TYPST_DOCX_HTML_FORMAT : TYPST_HTML_FORMAT
    await fs.writeFile(Path.join(compileDir, rootDir, rootDoc), html)
    typstArgs = getTypstPandocArgs(html, Path.parse(rootDocPath).name, type)
    if (type === 'docx') {
      const filter = `${outputId}.lua`
      await fs.writeFile(
        Path.join(compileDir, rootDir, filter),
        TYPST_DOCX_FILTER
      )
      typstArgs.push(
        `--lua-filter=${filter}`,
        // the filter makes this file
        `--reference-doc=${outputId}.reference.docx`,
        `--metadata=layout=${JSON.stringify(getWordLayout(layout))}`
      )
    }
  }

  logger.debug(
    { compileDir, rootDocPath, type },
    'running pandoc latex-to-document in compile dir'
  )

  if (!config.compressOutput) {
    const outputName = `${outputId}.${config.fileExtension}`
    const { exitCode, stdout, stderr } = await CommandRunner.promises.run(
      conversionId,
      [
        'pandoc',
        rootDoc,
        ...config.getPandocArgs({
          outputPath: Path.join(pathToCompileDir, outputName),
          from,
        }),
        ...typstArgs,
        '--resource-path=.',
      ],
      compileDir,
      Settings.pandocImage,
      timeoutMs,
      {},
      'conversions',
      cwd
    )

    if (exitCode !== 0) {
      throw new ConversionError('pandoc latex-to-document conversion failed', {
        type,
        exitCode,
        stderr,
      })
    }

    logger.debug(
      { stdout, stderr, exitCode },
      'pandoc latex-to-document conversion completed'
    )

    return Path.join(compileDir, outputName)
  }

  // For compressed outputs we stage everything inside a uuid subdir so
  // the archive root ends up flat:
  //   - pandoc writes main.<ext> and, with --extract-media, the images into it.
  //     Its links to the images start with that path, which we then remove.
  //   - zip runs with cwd=<outputId>, so `zip -r ../<id>.zip .` produces an
  //     archive whose root is main.<ext> + the media files (no uuid leak,
  //     no collision with anything already in compileDir).
  await fs.mkdir(Path.join(compileDir, outputId), { recursive: true })

  const outputName = `main.${config.fileExtension}`
  const stagingPath = Path.join(pathToCompileDir, outputId)

  const { exitCode, stdout, stderr } = await CommandRunner.promises.run(
    conversionId,
    [
      'pandoc',
      rootDoc,
      ...config.getPandocArgs({
        outputPath: Path.join(stagingPath, outputName),
        from,
      }),
      ...typstArgs,
      '--resource-path=.',
      `--extract-media=${stagingPath}`,
    ],
    compileDir,
    Settings.pandocImage,
    timeoutMs,
    {},
    'conversions',
    cwd
  )

  if (exitCode !== 0) {
    throw new ConversionError('pandoc latex-to-document conversion failed', {
      type,
      exitCode,
      stderr,
    })
  }

  logger.debug(
    { stdout, stderr, exitCode },
    'pandoc latex-to-document conversion completed'
  )

  const outputPath = Path.join(compileDir, outputId, outputName)
  const output = await fs.readFile(outputPath, 'utf8')
  await fs.writeFile(outputPath, output.replaceAll(`${stagingPath}/`, ''))

  return await compressExport(conversionId, compileDir, outputId)
}

/** The project as HTML for pandoc. <name> is for files next to the root doc. */
async function convertTypstToHTML(conversionId, compileDir, rootDocPath, name) {
  const rootDir = Path.dirname(rootDocPath)
  const path = Path.join(compileDir, rootDir, name)
  const { source, getLine } = addTypstRules(
    await fs.readFile(Path.join(compileDir, rootDocPath), 'utf8')
  )
  await fs.writeFile(`${path}.typ`, source)
  TypstPackages.findImports(compileDir) // they are in use

  const { exitCode, stderr } = await CommandRunner.promises.run(
    conversionId,
    [
      'sh',
      '-c',
      TYPST_HTML_SCRIPT,
      'sh',
      Path.relative(rootDir, '.') || '.',
      name,
    ],
    compileDir,
    Settings.clsi?.docker?.typstImage,
    Settings.conversionTimeoutSeconds * 1000,
    {},
    'conversions',
    rootDir === '.' ? null : rootDir
  )
  if (exitCode !== 0) {
    // A message can have several lines
    const errors = stderr
      .split(/\n(?=(?:.+?:\d+:\d+: )?(?:error|warning): )/)
      .filter(message => /^(?:.+?: )?error: /.test(message))
    throw new ConversionError('typst conversion failed', {
      type: 'typst',
      exitCode,
      stderr: (errors.length > 0 ? errors.join('\n') : stderr)
        .replace(
          new RegExp(`${name}\\.typ:(\\d+)`, 'g'),
          (_, line) => `${Path.basename(rootDocPath)}:${getLine(line)}`
        )
        .replaceAll(`${compileDir}/`, '')
        .replaceAll('/compile/', ''),
    })
  }
  const html = await fs.readFile(`${path}.typst.html`, 'utf8')
  return { html: prepareTypstHTML(html), layout: readTypstLayout(html) }
}

// What decides whether a line is at the top of a Typst document. Comments, raw
// text, strings and formulas come whole, as brackets and headings in them are
// something else. Without an end, they go on to the end of the document.
const TYPST_TOKEN = new RegExp(
  [
    /^(?:=+[ \t]|#include\b)/, // a heading, or a file that can have headings
    /\\[^]/,
    /https?:\/\/[^\s\])]*/,
    /\/\/.*/,
    /\/\*[^]*?(?:\*\/|$(?![^]))/,
    /(`{3,})[^]*?(?:\1|$(?![^]))/,
    /`[^`]*`?/,
    /"[^"\\\n]*(?:\\.[^"\\\n]*)*"/,
    /\$[^$\\]*(?:\\[^][^$\\]*)*\$?/,
    /[#\n()[\]{}]/,
  ]
    .map(({ source }) => source)
    .join('|'),
  'gm'
)

/** Where the first heading is that is not in brackets, -1 without one. */
function findTypstHeading(source) {
  const ends = { '(': ')', '[': ']', '{': '}' }
  const open = []
  // in text, brackets are only text
  let isCode = false
  for (const { 0: token, index } of source.matchAll(TYPST_TOKEN)) {
    if (/^(?:=|#include)/.test(token)) {
      if (open.length === 0) return index
    } else if (token === '#') {
      isCode = true
    } else if (token === '\n') {
      isCode = open.length > 0
    } else if (Object.hasOwn(ends, token)) {
      if (isCode) open.push(ends[token])
    } else if (token === ')') {
      if (open.at(-1) === ')') open.pop()
    } else if (token === ']' || token === '}') {
      while (open.length > 0 && open.pop() !== token);
    }
  }
  return -1
}

// With getLine, from a line of the result to the line of the user
function addTypstRules(source) {
  // A byte order mark and a #! line are only allowed at the start of a file
  const text = source.replace(/^\uFEFF/, '').replace(/^#!.*/, '')
  const heading = findTypstHeading(text)
  if (heading === -1) {
    return {
      source: `${TYPST_HTML_RULES}\n${text}\n${TYPST_LAYOUT}\n`,
      getLine: line => line - 1,
    }
  }
  const before = text.slice(0, heading)
  const linesBefore = before.split('\n').length - 1
  return {
    source: `${TYPST_HTML_RULES}\n${before}${TYPST_HEADING_RULE}; ${TYPST_LAYOUT}\n${text.slice(heading)}`,
    getLine: line => (line > linesBefore + 1 ? line - 2 : line - 1),
  }
}

const TYPST_LAYOUT_TAG = /<div data-layout="([^"]*)"><\/div>/g

/** What TYPST_LAYOUT has written, lengths in pt. */
function readTypstLayout(html) {
  const [found] = html.matchAll(TYPST_LAYOUT_TAG)
  if (!found) return {}
  try {
    return (
      JSON.parse(found[1].replaceAll('&quot;', '"').replaceAll('&amp;', '&')) ??
      {}
    )
  } catch {
    // not ours: documents can write any HTML
    return {}
  }
}

const escapeXML = text =>
  text
    // not allowed in XML
    .replace(/[\0-\x1f\ufffe\uffff]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('"', '&quot;')

// The names Word has for the symbols of a Typst numbering
const WORD_NUMBER_FORMATS = {
  1: 'Arabic',
  a: 'alphabetic',
  A: 'ALPHABETIC',
  i: 'roman',
  I: 'ROMAN',
}

/** Page numbers: Typst has the page first in "1 / 1", then the total. */
function getWordFooter(numbering, align) {
  const fields = ['PAGE', 'NUMPAGES']
  const parts = (/[1aAiI]/.test(numbering) ? numbering : '1')
    .split(/([1aAiI])/)
    .filter(Boolean)
    .map(part => {
      const format = WORD_NUMBER_FORMATS[part]
      const field = format && fields.shift()
      return field
        ? `<w:fldSimple w:instr=" ${field} \\* ${format} "><w:r><w:t>1</w:t></w:r></w:fldSimple>`
        : `<w:r><w:t xml:space="preserve">${escapeXML(part)}</w:t></w:r>`
    })
  const side = /^(?:left|start)$/.test(align)
    ? 'left'
    : /^(?:right|end)$/.test(align)
      ? 'right'
      : 'center'
  return (
    '<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:p><w:pPr><w:jc w:val="${side}"/></w:pPr>${parts.join('')}</w:p></w:ftr>`
  )
}

const WORD_FONT_SIZE = 12 // of the default reference doc of Pandoc
const WORD_MAX_PAGE_SIZE = 1584 // 22 inches
// Typst measures lines from the top of a capital letter, Word whole lines. Its
// single spacing is what Typst has by default.
const TYPST_CAPITAL_HEIGHT = 0.66
const TYPST_LEADING = 0.65

/** What TYPST_DOCX_FILTER puts in the reference doc, for a Typst layout. */
function getWordLayout(layout) {
  const isSize = (...sizes) => sizes.every(size => size > 0 && size < 1000)
  const { font, size, leading, columns, numbering } = layout
  const result = { justify: layout.justify === true }
  if (typeof font === 'string') result.font = escapeXML(font)
  if (isSize(size)) {
    result.scale = size / WORD_FONT_SIZE
    const lines =
      (TYPST_CAPITAL_HEIGHT + leading / size) /
      (TYPST_CAPITAL_HEIGHT + TYPST_LEADING)
    if (lines > 0.5 && lines < 10) {
      result.line = `w:line="${Math.round(lines * 240)}" w:lineRule="auto"`
    }
  }

  const { width, height, top, right, bottom, left } = layout
  const textWidth = width - left - right
  if (
    !isSize(textWidth, height - top - bottom) ||
    ![top, right, bottom, left].every(margin => margin >= 0) ||
    Math.max(width, height) > WORD_MAX_PAGE_SIZE
  ) {
    // such as a page that is as high as its text
    return result
  }
  const twips = length => Math.round(length * 20)
  const orientation = width > height ? ' w:orient="landscape"' : ''
  result.section =
    `<w:pgSz w:w="${twips(width)}" w:h="${twips(height)}"${orientation}/>` +
    `<w:pgMar w:top="${twips(top)}" w:right="${twips(right)}" w:bottom="${twips(bottom)}" w:left="${twips(left)}"` +
    ` w:header="${twips(top / 2)}" w:footer="${twips(bottom / 2)}" w:gutter="0"/>`
  if (Number.isInteger(columns) && columns > 1 && columns < 10) {
    const gutter = textWidth * 0.04 // as in Typst
    result.section += `<w:cols w:num="${columns}" w:space="${twips(gutter)}"/>`
    result.columns = columns
    result.columnWidth = (textWidth - gutter * (columns - 1)) / columns
  }
  if (typeof numbering === 'string') {
    result.footer = getWordFooter(numbering, layout['number-align'])
  }
  return result
}

// Typst allows any character in the name of an attribute but \0-\x20"'>/=, also
// < and the spaces of Unicode. It only escapes & and " in a value.
const HTML_ATTRIBUTES = /(?:[\0-\x20]+[^\0-\x20"'=>/]+(?:="[^"]*")?)*[\0-\x20]*/
  .source
const HTML_TAG = new RegExp(
  `<(style|script)${HTML_ATTRIBUTES}>[^]*?</\\1>|<[a-z][\\w-]*${HTML_ATTRIBUTES}/?>`,
  'gi'
)

// Documents can write any HTML. Without < and > in attributes, an expression can
// look for the end of a tag. Typst puts images in the HTML, so another source is
// not from the project: Pandoc would read that file of the server. It also reads
// the page in an <iframe>, which can have such images.
function cleanTags(html) {
  return html.replace(HTML_TAG, (tag, rawElement) =>
    rawElement
      ? ''
      : tag
          .replace(/ src="[^"]*"/gi, src =>
            /^<img\s/i.test(tag) && /^ src="data:image\//i.test(src) ? src : ''
          )
          .replace(/="[^"]*"/g, value =>
            value.replaceAll('<', '&lt;').replaceAll('>', '&gt;')
          )
  )
}

// With a margin: lines and letters can reach over the edge of a drawing, which an
// image cuts off. Drawings without contents are only space.
function toSVGImage(svg) {
  if (/^<svg[^>]*>\s*(?:<g\/>\s*)?<\/svg>$/.test(svg)) return ''
  const margin = 4
  const image = svg.replace(
    /style="[^"]*" viewBox="0 0 ([\d.]+) ([\d.]+)" width="[^"]*" height="[^"]*"/,
    (_, ...sizes) => {
      const [width, height] = sizes.slice(0, 2).map(size => +size + 2 * margin)
      return `viewBox="-${margin} -${margin} ${width} ${height}" width="${width}pt" height="${height}pt"`
    }
  )
  return `<img src="data:image/svg+xml;base64,${Buffer.from(image).toString('base64')}">`
}

const STYLE_TAG = /<(\/?)(h[1-6]|pre|code|strong|em|span)\b([^>]*)>/g

// Bold text in headings and code is their own style, and bold text in bold text
// comes from rules for it. Text that only a <span> underlines has to be in <u>
// for Pandoc, and small capitals need its own class.
function cleanStyles(html) {
  const open = []
  return (
    html
      .replace(STYLE_TAG, (tag, slash, name, attributes) => {
        if (slash) return open.pop()?.end ?? ''
        const isIn = names => open.some(element => names.test(element.name))
        let [start, end] = [tag, `</${name}>`]
        if (name === 'span') {
          if (/small-caps/.test(attributes)) start = '<span class="smallcaps">'
          else if (/underline/.test(attributes)) [start, end] = ['<u>', '</u>']
          else start = end = ''
        }
        const isExtra =
          (name === 'strong' && isIn(/^(?:h\d|pre|code|strong)$/)) ||
          (name === 'em' && isIn(/^(?:pre|code|em)$/)) ||
          (name === 'span' && isIn(/^(?:pre|code)$/))
        if (isExtra) start = end = ''
        open.push({ name, end })
        return start
      })
      // every word can have its own tag
      .replace(/<\/strong>(\s*)<strong>/g, '$1')
      .replace(/<\/em>(\s*)<em>/g, '$1')
  )
}

const MATHML_TAG = /^(?:(?!mark$)m\w+|semantics|annotation)$/
const MATHML_TEXT_TAG = /^(?:m[inos]|mtext|annotation)$/
const VOID_TAG =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|source|track|wbr)$/

// Pandoc turns a formula with other tags than MathML in it into plain text. They
// come from boxes, links, bold text, drawings and packages that number lines. It
// also only reads text in <mtext> and the like, and no tags in there.
function cleanMath(html) {
  // the elements around a position in a formula
  const open = []
  return html.replace(
    /<(\/?)(\w+)\b[^>]*>|[^<]+/g,
    (part, slash, name, index) => {
      if (open.length === 0) {
        if (name === 'math' && !slash) open.push({ end: '</math>' })
        return part
      }
      if (!name) {
        return open.at(-1).isText || !part.trim()
          ? part
          : `<mtext>${part}</mtext>`
      }
      if (slash) return open.pop().end
      // not nothing: a fraction needs both of its parts
      if (VOID_TAG.test(name)) return '<mrow></mrow>'
      if (part.endsWith('/>')) return part

      const onlyText = /[^<]*<\//y
      onlyText.lastIndex = index + part.length
      const isText = MATHML_TEXT_TAG.test(name) && onlyText.test(html)
      const isKept =
        isText ||
        (name !== 'math' &&
          MATHML_TAG.test(name) &&
          !MATHML_TEXT_TAG.test(name))
      open.push({ end: isKept ? `</${name}>` : '</mrow>', isText })
      return isKept ? part : '<mrow>'
    }
  )
}

// Pandoc reads footnotes only if the role is on the link, and takes only a
// heading at the start for the title: a logo can come before it. A <div> in the
// links of the outline would leave them empty. Pandoc also needs the size of
// images and the language of code in its own attributes, and drops the targets of
// links on elements it has no use for. It would write the names in drawings in
// lower case (viewbox), which breaks them, so they become images.
function prepareTypstHTML(html) {
  const images = cleanTags(html.replace(TYPST_LAYOUT_TAG, '')).replace(
    /<svg[ >][^]*?<\/svg>/g,
    toSVGImage
  )
  const withTargets = cleanMath(images)
    .replace(
      // a rule for links can put something around the link
      /<sup([^>]*) role="doc-noteref">(?:(?!<\/sup>)[^])*?<a href="([^"]*)"[^>]*>((?:(?!<\/a>)[^])*)<\/a>(?:(?!<\/sup>)[^])*<\/sup>/g,
      '<a$1 role="doc-noteref" href="$2">$3</a>'
    )
    .replace(/<sup role="doc-backlink">.*?<\/sup>/gs, '')
    .replace(/<nav role="doc-toc">.*?<\/nav>/gs, outline =>
      outline.replace(/<\/?div[^>]*>/g, '')
    )
    .replace(
      /(<img [^>]*?)width="\d+" height="\d+" style="[^"]*?\b(width|height): ([\d.]+(?:%|pt|em))[^"]*"/g,
      '$1$2="$3"'
    )
    .replace(/<pre><code data-lang="([^"]*)">/g, '<pre class="$1"><code>')
    .replace(
      /<(div|p|span|strong|em|s|sub|sup)\b([^>]*) id="([^"]*)"([^>]*)>/g,
      '<$1$2$4><a id="$3"></a>'
    )
    .replace(/<math id="([^"]*)"/g, '<a id="$1"></a><math')
    .replace(/(<body[^>]*>)(.*?)(<h1[ >].*?<\/h1>)/s, '$1$3$2')
  // last: it removes tags that can have a target
  return cleanStyles(withTargets)
}

// The headings: Typst has numbered them, if the document asks for it. It makes
// <h1> of title(), and <h2> of the first level, which Pandoc turns back into a
// title and the first level. Markdown has no title but a heading.
//
// Without title(), the text has its own title, or none. HTML and EPUB files
// need one for the reader, which is then not in the text.
function getTypstPandocArgs(html, name, type) {
  const args = ['--number-sections=false']
  if (/<html[^>]* lang="(ar|fa|he|ur)\b/.test(html))
    args.push('--metadata=dir=rtl')
  const hasTitle = html.includes('<h1')
  if (!hasTitle || type !== 'markdown') args.push('--shift-heading-level-by=-1')
  if (hasTitle) return args

  if (type === 'docx') return [...args, '--metadata=title=']
  if (!html.includes('<title>')) args.push(`--metadata=title=${name}`)
  return [...args, '--variable=title=']
}

// Packs the contents of the folder outputId of the compile dir
async function compressExport(conversionId, compileDir, outputId) {
  const finalOutputName = `${outputId}.zip`
  const {
    exitCode: zipExitCode,
    stdout: zipStdout,
    stderr: zipStderr,
  } = await CommandRunner.promises.run(
    conversionId,
    ['zip', '-r', Path.join('..', finalOutputName), '.'],
    compileDir,
    Settings.pandocImage,
    Settings.conversionTimeoutSeconds * 1000,
    {},
    'conversions',
    outputId
  )

  if (zipExitCode !== 0) {
    throw new OError('zip compression of export failed', {
      exitCode: zipExitCode,
      stdout: zipStdout,
      stderr: zipStderr,
    })
  }

  logger.debug(
    { stdout: zipStdout, stderr: zipStderr, exitCode: zipExitCode },
    'export compressed'
  )

  return Path.join(compileDir, finalOutputName)
}

async function convertWithTeX4ht(
  conversionId,
  compileDir,
  rootDocPath,
  type,
  { compiler, imageName, timeout }
) {
  const { command, format, options } = TEX4HT_CONFIGS[type]
  const outputId = crypto.randomUUID()
  const rootDir = Path.dirname(rootDocPath)
  const projectDir = Path.relative(rootDir, '.') || '.'
  // The export keeps the folder of the root doc: its links to images in other
  // folders (../figures/a.png) then stay inside the archive
  const outputDir = Path.join(outputId, rootDir)
  await fs.mkdir(Path.join(compileDir, outputDir), { recursive: true })

  // The name of an EPUB file is also the ID of the book in e-readers
  const jobname = type === 'epub' ? outputId : 'index'
  const timeoutMs =
    timeout === -1
      ? MAX_TEX4HT_TIMEOUT_MS
      : Math.min(timeout, MAX_TEX4HT_TIMEOUT_MS)

  const { stdout: output, exitCode } = await CommandRunner.promises.run(
    conversionId,
    [
      'sh',
      '-c',
      TEX4HT_SCRIPT,
      'sh',
      timeoutMs / 1000,
      command,
      format,
      options,
      projectDir,
      Path.basename(rootDocPath),
      outputId,
      jobname,
      Path.join(projectDir, outputDir),
      ...(TEX4HT_ENGINE_FLAGS[compiler] ?? []),
    ].map(String),
    compileDir,
    imageName,
    // Only for a script that hangs: it ends itself after timeoutMs
    timeoutMs + 30_000,
    {},
    'conversions',
    rootDir === '.' ? null : rootDir
  )
  if (TIMEOUT_EXIT_CODES.includes(exitCode)) {
    throw new ConversionError('tex4ht conversion timed out', {
      type,
      exitCode: 1,
      stderr: `The conversion took longer than ${timeoutMs / 1000} seconds.`,
    })
  }

  // As for a PDF, errors in the document still give a result in most cases
  const extension = type === 'epub' ? 'epub' : 'html'
  const outputPath = Path.join(outputDir, `${jobname}.${extension}`)
  if (!(await isFileOf(compileDir, outputPath))) {
    throw new ConversionError('tex4ht conversion failed', {
      type,
      exitCode:
        exitCode === COMMAND_NOT_FOUND_EXIT_CODE
          ? COMMAND_NOT_FOUND_EXIT_CODE
          : 1,
      stderr: getTeX4htErrors(output).replaceAll(
        `${outputId}.tex`,
        Path.basename(rootDocPath)
      ),
    })
  }
  logger.debug({ exitCode, type }, 'tex4ht conversion completed')

  if (type === 'epub') return Path.join(compileDir, outputPath)
  const zipPath = await compressExport(conversionId, compileDir, outputId)
  if (!(await isFileOf(compileDir, Path.basename(zipPath)))) {
    throw new OError('export archive is not a regular file', { zipPath })
  }
  return zipPath
}

// TeX4ht runs code of the project (its .make4ht file), which can leave a link
// to any file of this server where clsi expects the export
async function isFileOf(dir, path) {
  try {
    const realPath = await fs.realpath(Path.join(dir, path))
    return realPath === Path.join(await fs.realpath(dir), path)
  } catch (err) {
    if (err.code === 'ENOENT') return false
    throw err
  }
}

function getTeX4htErrors(output) {
  const lines = stripVTControlCharacters(output).trim().split('\n')
  const errors = lines
    .filter(line => /^\[(ERROR|FATAL)\]/.test(line))
    .map(line => line.replace(/^\[\w+\]\s+/, ''))
  return (errors.length > 0 ? errors : lines.slice(-20)).join('\n')
}

async function convertPDFToJPEGWithLock(conversionId, inputPath, mode) {
  const conversionDir = Path.join(Settings.path.compilesDir, conversionId)
  const lock = LockManager.acquire(conversionDir)
  try {
    return await convertPDFToJPEG(conversionId, conversionDir, inputPath, mode)
  } finally {
    lock.release()
  }
}

async function convertPDFToJPEG(conversionId, conversionDir, inputPath, mode) {
  const config = PDF_TO_JPEG_CONFIGS[mode]
  await fs.mkdir(conversionDir, { recursive: true })
  const newSourcePath = Path.join(conversionDir, PDF_TO_JPEG_INPUT_FILENAME)
  await fs.copyFile(inputPath, newSourcePath)
  const dstPath = Path.join(conversionDir, PDF_TO_JPEG_OUTPUT_FILENAME)

  try {
    const { stdout, stderr, exitCode } = await CommandRunner.promises.run(
      conversionId,
      [
        'pdftocairo',
        '-jpeg',
        '-jpegopt',
        `quality=${config.quality}`,
        '-singlefile',
        '-scale-to-x',
        config.width.toString(),
        '-scale-to-y',
        '-1', // maintain aspect ratio
        PDF_TO_JPEG_INPUT_FILENAME,
        PDF_TO_JPEG_OUTPUT_BASENAME,
      ],
      conversionDir,
      Settings.pdftocairoImage,
      Settings.conversionTimeoutSeconds * 1000,
      {},
      'conversions',
      null
    )
    if (exitCode !== 0) {
      throw new OError('Non-zero exit code from pdftocairo', {
        exitCode,
        stderr,
      })
    }
    logger.debug(
      { stdout, stderr, exitCode },
      'pdf-to-jpeg conversion completed'
    )

    const stat = await fs.lstat(dstPath)
    if (!stat.isFile()) {
      throw new OError('output.jpg is not a regular file', { stat })
    }

    // Clean up the source PDF to leave only the conversion result
    await fs.unlink(newSourcePath).catch(() => {})
  } catch (error) {
    await fs.rm(conversionDir, { force: true, recursive: true }).catch(() => {})
    throw new OError('pdf-to-jpeg conversion failed').withCause(error)
  }

  return dstPath
}

export default {
  promises: {
    convertToLaTeXWithLock,
    convertLaTeXToDocumentInDirWithLock,
    convertPDFToJPEGWithLock,
  },
}
