# Python Runner Module (`python-runner`)

Runs a project's `.py` files in the user's browser with [Pyodide](https://pyodide.org) and saves the files they write to the project.

## Upstream CE comparison

Upstream CE pins Pyodide, copies its runtime with webpack and has an empty `pythonRunner` slot in the editor, shown behind the `overleaf-code` split test. It has no runner. This module fills the slot and turns the split test on.

`scripts/fetch-pyodide-packages.mjs` (`yarn pyodide:fetch`) is the upstream script, restored from an earlier CE release: the current one still refers to it but no longer ships it. It also fetches the wheels in `scripts/pyodide-extra-packages.json` (seaborn), which Pyodide lacks; webpack adds them to Pyodide's lock file.

## Activation

Off by default. Set in `variable.env`:

| Variable                | Default | Description                                  |
| :---------------------- | :------ | :------------------------------------------- |
| `PYTHON_RUNNER_ENABLED` | `false` | Turn on the Python runner and the code tools |

The full and slim images always include the editor integration and about 350 MB of Python packages; set `PYTHON_RUNNER_ENABLED=true` at runtime to turn it on. Outside Docker, run `yarn pyodide:fetch` in `services/web` once per Pyodide version.

## How a run works

- The script starts in the project's root folder, so `plt.savefig('figures/plot.pdf')` matches `\includegraphics{figures/plot.pdf}`.
- It can read the whole project, including modules next to it. Uploaded files count up to 50 MB in total, smallest first; the output names any that were left out.
- NumPy, pandas, Matplotlib, seaborn, SciPy and the other [Pyodide packages](https://pyodide.org/en/stable/usage/packages-in-pyodide.html) load when imported. Automatic detection also covers literal module names in `importlib.import_module()` and `__import__()`, but not computed names. For pandas, `read_html` loads HTML parsers and `read_excel` uses Calamine. There is no `pip install`.
- The output shows what the script prints and, as in a notebook, the Python representation of its last expression. Only the latest 100 lines are shown.
- For asynchronous code, use top-level `await main()`. `asyncio.run(main())` requires browser support for WebAssembly JSPI.
- The runner sets `SOURCE_DATE_EPOCH=0` so identical Matplotlib PDFs keep the same creation date and are not saved again.
- Files that are new or changed are saved when the script ends without an error, up to 50 files, 50 MB per file and 100 MB in total. Above a limit, none are saved. Existing files are replaced only if their contents still match the snapshot the script read. Concurrent edits are reported as conflicts. Files the script deletes stay in the project. Users who can't edit the project can run scripts but not save files.
- Editing a `.py` file marks the project as changed and respects the usual auto-compile setting.
- Opening a `.py` file loads Python and the packages the script imports in the background, so the first run doesn't have to wait for them.
- All `.py` files in the project share one worker. Between runs the runner resets the main namespace, project modules and files, standard streams, environment variables, warning filters, recursion limit, root logger handlers and level, and Matplotlib figures and settings.
- This is not a fresh Python process: changes to loaded packages or standard-library modules, named loggers and files under `/tmp` can persist. Cancel pending timers (`setTimeout`, `loop.call_later`) before returning, since callbacks can otherwise write during a later run. Reload the page to start with a fresh worker.
- One script runs at a time. A second one waits until the first has finished and its files are saved.
- **Stop** cancels a queued run, terminates running Python or aborts pending uploads. It cannot undo writes the server already accepted.
- If Python itself crashes, for example from `os.abort()`, the run ends with a message and a new worker starts.
- Runs and their output stay while any other file is open, until the page closes.

## Code tools

While a `.py` file is open, two tools run in the browser, each in its own worker:

- [Jedi](https://jedi.readthedocs.io) (Pyodide's package): completes members, imports and keyword arguments, shows a call's parameters after `(` or `,`, and shows documentation on hover. **F12**, or the button in the hover box, goes to a definition in the project. For a name from a package, F12 goes to its import.
- [Ruff](https://docs.astral.sh/ruff/) (`@astral-sh/ruff-wasm-web`): checks the code as it is typed, when **Code check** is on in the editor settings, and formats it with **Format code** or **Shift+Alt+F**. It uses Ruff's default rules except import sorting (`I001`). The project's own Ruff settings are not read.

Nothing is downloaded until a `.py` file is opened. Pyodide, Jedi and the packages the file imports then load in the background, and Jedi reads what the file's names refer to, so that most completions are ready when they are needed. Until that is done, an answer can take some seconds. After `import` and `from`, the packages Pyodide has but has not loaded yet are offered too. Jedi can't work out some types: NumPy functions written in C, such as `np.array`, have no documentation or signature, and neither their results nor the axes from `plt.subplots()` get completions.

## Access

The runner and the code tools are on for every account. A site admin can switch them off together for one account with **Python runner** in **Manage users → Features**; the server then refuses the worker scripts, the code tools don't load and the output panel reports that access is denied. Link-sharing visitors without an account get the plain editor.

## Security

Scripts never run on the server: Python runs in a Web Worker in the browser of the person who presses **Run**, with no access to the server's files, processes or network. Anyone who can edit a project can change its scripts, so a script must not be able to act as the person who runs it. The runner's and Jedi's worker scripts are served with their own Content Security Policy, which allows requests to `/js/libs/pyodide/` only. Before loading Python, both workers remove access to BroadcastChannel, IndexedDB, Cache Storage, Web Locks, the origin private file system and Storage Buckets, and refuse to start if a request outside `/js/libs/pyodide/` succeeds, as it would in a browser that ignores the worker's policy. Don't add `redirects` settings for paths under `/js/libs/pyodide/`: a redirect takes a request outside the path the policy allows. The detached preview checks PDF URLs against the project and configured origins. A script can affect later runs in the same project, until the worker is replaced by **Stop** or the page is reloaded. Jedi reads the project's scripts without running them, but may import a package to inspect it, so it has the same limits. Ruff only reads code.
