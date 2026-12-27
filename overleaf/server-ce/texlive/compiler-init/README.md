# The init process of the TeX Live images

`compiler-init` is the init process (PID 1) of the TeX Live container of a project.
It starts every compile there: the whole document with latexmk, and the pages of
"Current page", for which it holds the saved pages.

For those pages it lets a stock TeX engine continue from a page it has already typeset. LaTeX calls
a checkpoint at the start of the document and after each page. There the engine
can fork a paused copy of itself, a *saved page*. After an edit, the last saved
page before it wakes, forks again, and typesets from there with the new sources.

| File | Purpose |
| --- | --- |
| `src/preload.c` | `compiler-init.so`, preloaded into the engine: checkpoints, saved files, checks |
| `src/supervisor.c` | `compiler-init serve` (PID 1 of the container), `compiler-init engine` (engine for latexmk) and the TeX wrapper |
| `src/build.sh` | builds `/compiler-init/compiler-init` and `/compiler-init/compiler-init.so`, a step of the TeX Live Dockerfiles |
| `harness/` | tests, see below |

It is in all images, each built with the compiler of its own Ubuntu. Saved pages
need LaTeX 2020-10 or later, pdfLaTeX, XeLaTeX or LuaLaTeX, and `qpdf` in the image.
The app uses them from TeX Live 2022 on (`FIRST_TEX_LIVE` in the compile service).

## Running

    compiler-init serve <control dir> <project dir>

Run it as PID 1. The images have no entry point: the app gives this command when it
creates the container, so they still work as plain TeX Live images. `<control dir>` is a mount of its own; the supervisor listens on
`<control dir>/sock` (Unix stream socket, one client). It exits, and with it the
container, when the client disconnects or when no client comes within 60 s.
After each full run it kills what the run left behind, except saved pages and
what `docker exec` started (PDF jumps and word counts).
Scratch files are in `/tmp/compiler-init`. Engine command for latexmk:

    $pdflatex = q{/compiler-init/compiler-init engine pdflatex %O %S};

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
| (connect) | `compiler-init 1` |
| `full <argv...>` | `exit <code>`; output in `stdout` and `stderr` in the control dir |
| `keep <argv...>` | as `full`, but the program whose process id is in `/tmp/compiler-init/keep/pid` stays: the engine of PhiTeX. It is paused from `cancel` to the next `keep`, and ends with `full`, `drop`, `free`, `stop` or a stopped run |
| `page <n>` | `page <n> <ms>`: page n is in `page.pdf`, its SyncTeX in `page.synctex.gz` |
| | `done <rerun> <ms>`: the document ended before page n, as for `finish` |
| `finish` | `done <rerun> <ms>`: results are in the project; rerun is 1 when `.aux` or similar changed since the last full run, so latexmk has to run |
| `cancel` | `ok` |
| `drop` | `ok`: only the start of the document is still saved |
| `free` | `ok`: nothing is saved any more, and the memory is free |
| `status` | `status <engine> <saved pages> <Pss in kB> <ok or reason>` |
| `stop` | the supervisor exits |

`page` and `finish` can always answer `normal <reason>`: use a normal compile.
`page` writes nothing to the project. `n` counts pages from 1; an `n` beyond the
end finishes the document. More `page` commands may follow without an edit, in any
order.

Reasons that say the project can never use this (in `status` after a full run, and in `normal`):

- `unsupported LaTeX: older than 2020-10-01`
- `unsupported compiler: <engine>`
- `the engine was not run`: latexmk did not call `compiler-init engine`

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

`../test/test-compiler-init.py` is the last step of each image build: a full run with each
engine and, from 2022 on, an edited page. After a change of the sources, run the harness. To test them without a new
image, build them in an image that has gcc; the harness uses `bin/` when it exists:

    docker run --rm -u 0 -v "$PWD/src:/src:ro" -v "$PWD/bin:/compiler-init" <image> sh /src/build.sh

    harness/run.sh <image> <document> <engine> <edits> <seed> [corrupt] [halt]
    harness/suite.sh <out> < jobs     # many documents, two at a time
    harness/show.py <out>             # table
    harness/lifecycle.sh <image> <engine>
    harness/lifecycle.sh <image> <engine> 600 rewrite.py   # what the compile service does to files
    harness/suite.sh <out> < harness/cases.jobs   # seeds that once failed

Each edit is checked against a full pass that starts from the same files: every
page, SyncTeX, `.aux` files, log and rerun flag, and the text of the unwrapped engine.
`corrupt` spoils two results on purpose; that run has to fail.
