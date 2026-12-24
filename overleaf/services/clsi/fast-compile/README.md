# Fast compile engine

Lets a stock TeX engine continue from a page it has already typeset. LaTeX calls
a checkpoint at the start of the document and after each page. There the engine
can fork a paused copy of itself, a *saved page*. After an edit, the last saved
page before it wakes, forks again, and typesets from there with the new sources.

| File | Purpose |
| --- | --- |
| `src/preload.c` | `fcp.so`, preloaded into the engine: checkpoints, saved files, checks |
| `src/supervisor.c` | `fcp serve` (PID 1 of the container), `fcp engine` (engine for latexmk) and the TeX wrapper |
| `build.sh` | builds `bin/<arch>/` in a throwaway container with an old glibc |
| `harness/` | tests, see below |

Needs LaTeX 2020-10 or later (TeX Live 2021), and `qpdf` in the image. Supports
pdfLaTeX, XeLaTeX and LuaLaTeX.

## Running

    fcp serve <control dir> <project dir>

Run it as PID 1. `<control dir>` is a mount of its own; the supervisor listens on
`<control dir>/sock` (Unix stream socket, one client). It exits, and with it the
container, when the client disconnects or when no client comes within 60 s.
Scratch files are in `/tmp/fcp`. Engine command for latexmk:

    $pdflatex = q{/path/fcp engine pdflatex %O %S};

XeLaTeX needs `-no-pdf` before `%O`. Outside the supervisor this runs the stock engine.

## Protocol

One line per command and answer, fields separated by tabs. A new command that
starts work stops the work in progress, which then gets no answer, unless it was
done just before: a `done` that comes before the `ok` of a `cancel` has written
its results to the project. The client must send `cancel` and wait for `ok`
before it changes files in the project.
All answers come from an untrusted container.

| Command | Answer |
| --- | --- |
| (connect) | `fcp 1` |
| `full <argv...>` | `exit <code>`; output in `stdout` and `stderr` in the control dir |
| `page <n>` | `page <n> <ms>`: page n is in `page.pdf`, its SyncTeX in `page.synctex.gz` |
| | `done <rerun> <ms>`: the document ended before page n, as for `finish` |
| `finish` | `done <rerun> <ms>`: results are in the project; rerun is 1 when `.aux` or similar changed since the last full run, so latexmk has to run |
| `cancel` | `ok` |
| `drop` | `ok`: only the start of the document is still saved |
| `status` | `status <engine> <saved pages> <Pss in kB> <ok or reason>` |
| `stop` | the supervisor exits |

`page` and `finish` can always answer `normal <reason>`: use a normal compile.
`page` writes nothing to the project. `n` counts pages from 1; an `n` beyond the
end finishes the document. More `page` commands may follow without an edit, in any
order.

Reasons that say the project can never use this (in `status` after a full run, and in `normal`):

- `unsupported LaTeX: older than 2020-10-01`
- `unsupported compiler: <engine>`
- `the engine was not run`: latexmk did not call `fcp engine`

Source files may be rewritten in place or replaced by a new file, once `ok` has come.

## When a saved page may be used

Only if a fresh run on the current files would reach the same point: every
project file read so far is unchanged up to where it was read, files that were
missing are still missing, and files TeX does not read itself (`.bib`, `.Rtex`)
are unchanged. Content counts, not times: `\pdffilemoddate` may be stale after a file
was written again. The date (`\today`) has to be that of the last full run, the
time of day may be older. A missing file that the run itself wrote is no obstacle, but
`finish` then says that latexmk has to run (LuaLaTeX: `normal`, because Lua code can
list the directory). Runs that start other programs (`\write18`, minted), change
existing files, or write outside the project are not eligible.

## Tests

    harness/run.sh <image> <document> <engine> <edits> <seed> [corrupt] [halt]
    harness/suite.sh <out> < jobs     # many documents, two at a time
    harness/show.py <out>             # table
    harness/lifecycle.sh <image> <engine>
    harness/lifecycle.sh <image> <engine> 600 rewrite.py   # what the compile service does to files
    harness/suite.sh <out> < harness/cases.jobs   # seeds that once failed

Each edit is checked against a full pass that starts from the same files: every
page, SyncTeX, `.aux` files, log and rerun flag, and the text of the unwrapped engine.
`corrupt` spoils two results on purpose; that run has to fail.
