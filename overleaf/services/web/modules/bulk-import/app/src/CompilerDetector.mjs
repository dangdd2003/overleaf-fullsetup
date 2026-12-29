import Path from "node:path";

// Overleaf ZIP exports do not contain the project's compiler setting, so it is
// inferred, most explicit source first: a "% !TeX program" comment, latexmkrc,
// then packages that only work with one engine.

const ENGINES = {
  pdflatex: "pdflatex",
  pdftex: "pdflatex",
  xelatex: "xelatex",
  xetex: "xelatex",
  lualatex: "lualatex",
  luatex: "lualatex",
  luahbtex: "lualatex",
  latex: "latex",
};

const LATEXMK_PDF_MODES = {
  1: "pdflatex",
  2: "latex",
  3: "latex",
  4: "lualatex",
  5: "xelatex",
};

const LUALATEX_PACKAGES =
  /^(luacode|luatextra|luamplib|luaotfload|lua-ul|luatexja.*|luatexko|emoji)$/;
const XELATEX_PACKAGES =
  /^(fontspec|unicode-math|polyglossia|mathspec|xltxtra|xunicode|xeCJK.*|xecolor|ctex)$/;
const XELATEX_CLASSES = /^ctex(art|book|rep|beamer)$/;
const LATEX_PACKAGES = /^(pstricks.*|pst-.*|psfrag)$/;
// These let the packages above run under pdfLaTeX
const PSTRICKS_PDF_PACKAGES = /^(auto-pst-pdf|pdftricks2?|pstool)$/;

// Compiler detection runs synchronously on uploaded files. Skip generated
// lines and bound the scan across the entire include tree.
const MAX_LINE_LENGTH = 4096;
const MAX_SOURCE_LENGTH = 256 * 1024;

const ENGINE_CONDITIONAL =
  /^if(?:pdf|PDFTeX|pdfTeX|pdftex|XeTeX|xetex|LuaTeX|luatex|TUTeX|xetexorluatex)$/;
const TOKEN =
  /\\newif\s*\\if[a-zA-Z@]*|(\\ifthenelse\s*\{\s*\\boolean\{(?:xetex|luatex)\}\s*\}|\\boolean\{(?:xetex|luatex)\}(?=\s*\{))|\\[a-zA-Z@]+|\\.|[{}]/g;
const LOAD_ARGUMENT = /\s*(?:\[[^\]]{0,2000}\]\s*)?\{([^{}]{1,2000})\}/y;

const EXTENSIONS = {
  usepackage: ".sty",
  RequirePackage: ".sty",
  documentclass: ".cls",
  LoadClass: ".cls",
  input: ".tex",
  include: ".tex",
  subfile: ".tex",
};

/**
 * @param {Record<string, {lines: string[]}>} docs project docs by absolute path
 * @param {string} mainPath absolute path of the main document
 * @param {boolean} typst whether the owner of the project may use Typst
 * @return {string | undefined} a Project.compiler value, undefined if unknown
 */
export function detectCompiler(docs, mainPath, typst) {
  // A Typst main file leaves no choice, whatever a latexmkrc says
  if (typst && mainPath.toLowerCase().endsWith(".typ")) {
    return "typst";
  }
  return (
    fromMagicComment(docs[mainPath]?.lines ?? []) ||
    fromLatexmkrc(docs["/latexmkrc"] ?? docs["/.latexmkrc"]) ||
    fromPackages(docs, mainPath)
  );
}

function fromMagicComment(lines) {
  for (const line of lines.slice(0, 50)) {
    if (line.length > MAX_LINE_LENGTH) continue;
    const match = line.match(
      /^\s*%+\s*!\s*T[eE]X\s+(?:TS-)?program\s*=\s*([a-zA-Z]+)/,
    );
    const engine = match && ENGINES[match[1].toLowerCase()];
    if (engine) return engine;
  }
}

function readSource(lines, comment, budget = { left: MAX_SOURCE_LENGTH }) {
  const source = [];
  for (const line of lines) {
    budget.left -= Math.min(line.length, MAX_LINE_LENGTH) + 1;
    if (budget.left < 0) break;
    if (line.length <= MAX_LINE_LENGTH) source.push(line.replace(comment, ""));
  }
  return source.join("\n");
}

function fromLatexmkrc(doc) {
  if (!doc) return;
  const source = readSource(doc.lines, /#[^\n]*/);
  // `$pdflatex = 'xelatex %O %S'` swaps the engine of the default mode
  const command = source.match(/\$pdflatex\s*=\s*['"]\s*([a-z]+)/);
  if (command && ENGINES[command[1]]) return ENGINES[command[1]];
  const mode = source.match(/\$pdf_mode\s*=\s*['"]?(\d)/);
  return mode ? LATEXMK_PDF_MODES[mode[1]] : undefined;
}

// Ignore both branches of an engine check, not the rest of the file. Treat
// \newif\ifpdf as a declaration, and track nested tests through their \fi.
function* unguardedCommands(source) {
  let depth = 0;
  let branches = 0;
  let braces = 0;
  const tokens = new RegExp(TOKEN);
  let match;
  while ((match = tokens.exec(source))) {
    const token = match[0];
    const command = token.slice(1);
    if (branches) {
      if (token === "{") braces++;
      if (token === "}") {
        braces--;
        if (braces === 0) branches--;
      }
    } else if (depth) {
      if (command === "fi") depth--;
      if (command.startsWith("if") && !command.startsWith("ifthenelse")) {
        depth++;
      }
    } else if (ENGINE_CONDITIONAL.test(command)) {
      depth++;
    } else if (match[1]) {
      // \ifthenelse{\boolean{xetex}}{...}{...} uses groups instead of \fi.
      branches = 2;
    } else if (command === "directlua") {
      yield [command];
    } else if (Object.hasOwn(EXTENSIONS, command)) {
      LOAD_ARGUMENT.lastIndex = tokens.lastIndex;
      const argument = LOAD_ARGUMENT.exec(source);
      if (argument) {
        tokens.lastIndex = LOAD_ARGUMENT.lastIndex;
        yield [command, argument[1]];
      }
    }
  }
}

function fromPackages(docs, mainPath) {
  const packages = new Set();
  const classes = new Set();
  const queue = [mainPath];
  const seen = new Set(queue);

  const budget = { left: MAX_SOURCE_LENGTH };
  for (const path of queue) {
    if (budget.left <= 0) break;
    const source = readSource(docs[path].lines, /(?<!\\)%[^\n]*/, budget);
    for (const [command, argument] of unguardedCommands(source)) {
      if (command === "directlua") return "lualatex";
      const extension = EXTENSIONS[command];
      for (const name of argument.split(",").map((name) => name.trim())) {
        if (extension === ".sty") packages.add(name);
        if (extension === ".cls") classes.add(name);
        // Follow the project's own files; TeX resolves from the main document
        const local = Path.posix.join(Path.posix.dirname(mainPath), name);
        for (const candidate of [local, local + extension]) {
          if (Object.hasOwn(docs, candidate) && !seen.has(candidate)) {
            seen.add(candidate);
            queue.push(candidate);
          }
        }
      }
    }
  }

  const loads = (pattern) => [...packages].some((name) => pattern.test(name));
  if (loads(LUALATEX_PACKAGES)) return "lualatex";
  if (
    loads(XELATEX_PACKAGES) ||
    [...classes].some((name) => XELATEX_CLASSES.test(name))
  ) {
    return "xelatex";
  }
  if (loads(LATEX_PACKAGES) && !loads(PSTRICKS_PDF_PACKAGES)) return "latex";
}
