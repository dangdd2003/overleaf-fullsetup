# PhiTeX in the TeX Live images

[PhiTeX](https://github.com/accl-kaust/PhiTeX) (AGPL-3.0) is a TeX engine in Rust
that keeps a document in memory and typesets only what an edit changes. It is the
fifth compiler, `phitex`, in the images of all years and in the app image. It uses
the TeX Live of its image, and chooses between pdfLaTeX and XeLaTeX itself.

| File | Purpose |
| --- | --- |
| `build.sh` | builds the latest release from its source, into `/opt/phitex` |
| `build-formats.sh` | makes the formats, the slow part of a first compile, while the image is built |
| `compile.sh` | compiles with PhiTeX in place of latexmk, with the same options and output files |

Each image compiles the latest release, without the nightly builds, on its own base:
the Ubuntu of its year, with the compiler and libraries of that. The program that the
authors publish needs glibc 2.35, newer than that of TeX Live 2019 to 2021.
`/opt/phitex/NOTICE` names the version.

## How a compile runs

    /opt/phitex/compile.sh latexmk <options> <main file>

- In the container of a project, `PHITEX_KEEP` names a folder. PhiTeX then stays in
  the container between compiles (`keep` in `../compiler-init/README.md`), and an
  edit takes about 0.1 s in most documents.
- Without it (`SANDBOXED_COMPILES=false`), PhiTeX starts for each compile and goes on
  from what it saved of the last one: about 0.5 to 1.5 s.

## What it supports

latexmk compiles the document instead when it needs something that PhiTeX does not
have. The user gets the same PDF, at the usual speed.

| | PhiTeX | latexmk |
| --- | --- | --- |
| Engine | pdfLaTeX; XeLaTeX when a package or `% !TEX program` asks for it | LuaLaTeX |
| Bibliography | BibTeX, also with multibib, chapterbib and bibunits; biblatex with biber from TeX Live 2024 on | biblatex with biber on TeX Live 2019 to 2023: PhiTeX's own biber reads only the files of newer versions |
| Index, glossaries | makeindex, imakeidx, glossaries with its own two lists | an index style (`.ist`) of the project, more lists, xindy, bib2gls, nomencl |
| Figures, code | TikZ, PDF, PNG, JPEG; minted with `latexminted` (TeX Live 2026) | EPS, SVG, Asymptote, feynmp, feynmf, gnuplot, dot2texi, PythonTeX, memoize, MusiXTeX, older minted, any other `\write18` |
| PDF | links, forms, attached files, PDF/A | |
| Project | `TEXINPUTS`, `BIBINPUTS` and `BSTINPUTS` in a `latexmkrc` | other settings in it, or a main file in another folder than it; references to other documents (xr); knitr; accents in the names of `\input` files |

`compile.sh` hands a document over when

- PhiTeX refuses it or fails
- the first compile has errors: PhiTeX may not know a package
- a file is missing that a program of latexmk makes. LaTeX only mentions this in the
  log, so without the check (`needs_latexmk`) the PDF would lack, say, its nomenclature
- the main file is not a `.tex` file (knitr), or a syntax check was asked for

latexmk then compiles it until the container of the project ends or the user chooses
"Recompile from scratch". When errors are left, or PhiTeX crashed after an edit, the
next compile tries PhiTeX again.

The editor then says so at the bottom of the page, once: which compiler ran in place of
PhiTeX, and the package that PhiTeX names, the first one that needs LuaLaTeX. For other
reasons PhiTeX names none, and the message says packages or features. `compile.sh`
adds this line at the end of the log, which the editor reads:

    PhiTeX fell back to lualatex. Unsupported packages: luacode

What differs from latexmk:

- `\jobname` is the name of the main file, not `output`.
- There is no `output.bbl` among the output files. For a journal that wants it, compile
  once with pdfLaTeX.
- After an undo, PhiTeX 1.0.5 leaves out the SyncTeX records of whole pages. In the
  container of a project, `compile.sh` gives them those of an earlier compile. When that
  one had other text, a jump can be some lines off until the next edit.

PhiTeX is a young project. Its authors compare it with pdfTeX byte for byte on TeX
Live 2026 for amd64, call XeLaTeX experimental, and only start the arm64 program. The
table was checked here with TeX Live 2019 and 2026 on amd64.

## Memory and disk

An engine that stays needs about 0.7 GB for a paper of 40 pages, and more for long or
dense documents: 2.3 GB for 240 slides. Without sandboxed compiles, what PhiTeX saves
of the documents is in `/opt/phitex/cache`, up to 4 GB; it removes the oldest itself.

## A new version

The next build of an image takes it. To build all years again, run the workflow
`texlive.yaml` by hand and leave the years empty.

`compile.sh` reads the messages of PhiTeX, which a release may change. The last step of
each TeX Live image compiles, edits and compiles again, and an image that fails it is
not published. The app image only builds the formats.
