# Cross-References Module (`cross-references`)

Previews and opens what `\ref` and `\cite` point to, lists where a name is used, warns of undefined and repeated names, and renames labels, citation keys and macros across a project's files.

## Upstream CE comparison

Upstream CE previews an equation while the cursor is in it, completes reference and citation names, and opens a label only when it is in the same file. It does not show what a reference points to, and has no rename. This module adds that and leaves the upstream features as they are.

## What it does

- **Hover preview.** Hovering a `\ref` or `\cite` command shows a card with its target, also when the target is in another file: the equation, the caption or heading, the text of a theorem, list item or footnote, or the entry's author, title and year. Each user can switch it off with **Reference preview** in the editor settings, under **Tools**; the rest keeps working.
- **It knows the source from a reference.** The right-click menu offers **Go to target** on a `\ref` or `\cite`, never on what defines the name (`\label`, `\bibitem`, a `.bib` key). **Rename** is left out for LaTeX's own commands, and stays disabled for a macro until the project turns out to define it. All of `\cite[p. 3]{a}` counts as its name, also the word `\cite`.
- **Go to target.** From the card, the right-click menu, or Overleaf's own **Open target** button, also when the target is in another file.
- **Find usages.** From the card or the right-click menu. Lists every definition and use of a label, citation key or macro by file; a click opens the place.
- **Warnings.** With **Code check** on, the editor marks references and citations to nothing, and names that are defined twice. When the project has something the scanner cannot see (labels from another document, knitr, a `.bib` file that is missing or could not be read), or when an `\if` chooses between two definitions, it says nothing rather than guess.
- **Rename across files.** Press **Shift+F2** on a label, citation key or one of your own macros, or choose **Rename** on the card or in the right-click menu. Completion offers the new name at once. All changes are shown first, then applied. Renaming needs write or review access; a reviewer's changes are tracked.

## Access

On by default for every user. A site admin can switch it off for one account with **Cross-references** in **Manage users → Features**.

## HTTP routes

All need a login and are rate limited. An account with the feature off gets 403 `feature_not_available`.

| Route                                                   | Access          | Description                                                  |
| :------------------------------------------------------ | :-------------- | :----------------------------------------------------------- |
| `GET /project/:Project_id/cross-references/target`      | read            | Where a `label`, `citation` or `macro` is defined (`type`, `name`), looking first at the files typeset with `doc_id` |
| `GET /project/:Project_id/cross-references/usages`      | read            | Where a `label`, `citation` or `macro` is defined and used   |
| `GET /project/:Project_id/cross-references/doc/:doc_id/problems` | read     | The undefined and repeated names in one document             |
| `POST /project/:Project_id/cross-references/rename/preview` | write or review | The changes a rename of `from` to `to` would make            |
| `POST /project/:Project_id/cross-references/rename`     | write or review | Applies the rename to the files and versions of the preview |

## Where the names come from

`shared/latex-scanner.mjs` finds the names, for the server and for the editor, so the menu and the server never disagree on what is under the cursor. `shared/kernel-commands.mjs` lists the commands of TeX, LaTeX and the standard classes.

In Typst files, `shared/typst-scanner.mjs` finds labels, `@name`, citation keys, and the functions and variables of `#let`, which are what macros are for LaTeX. An `@name` is a label, or else a citation key. A function is followed through imports, so requests for Typst names carry the open document (`doc_id`) and the file it imports the name from (`module`). LaTeX and Typst files only share the keys of `.bib` files; Typst also reads the YAML files that `bibliography()` names. A repeated label is a warning only when something points to it, as in Typst.

## How the index stays small

- The server does the searching. The index holds only which names each file defines, and for Typst which labels it uses and what it imports, never its text.
- It is built in memory when a project is first asked about, and is not stored in the database.
- It is at most 2 seconds old when used. A refresh reads only documents and `.bib` files that changed.
- A project's index is dropped after 10 minutes without use, and all of them together are capped at 32 MB, the least recently used going first.
- Uploaded and linked `.bib` files over 5 MB are not read.

## Known limits

- A macro that passes its argument to `\ref`, `\cite` or `\label` is followed, but not a macro that calls such a macro.
- A name that a macro builds is renamed only if the new name keeps the part that the macro adds.
- Text between `\iffalse` and `\fi` counts as a comment.
- Names made with `\csname` or in LaTeX3 syntax, and `.bib` entries in round brackets, are not read in full.
- The editor knows a macro that passes its argument on only when the open file defines it; the server knows those of all files.
- A macro can't be given the name of a LaTeX command, or of one in a package that the project loads. With another document class, the commands of every known package count.
- A list of usages shows the first 1000, and a file shows its first 200 warnings.
- R Markdown files are not covered.
- In Typst, a package, a `label()` with a computed name, a computed path or a missing file switches the warnings of undefined names off for the whole project.
- In Typst, parameters and variables inside a function or block are not renamed, nor names from `let (a, b) = c`. A new name that is used anywhere in the project's Typst files counts as taken.
- Keys in uploaded or linked `.bib` files cannot be renamed.
- Files are saved one at a time. Ctrl+Z takes a rename back in the open file only; the project history does so for the others.
- A file that changed after the preview is skipped and named. **Show changes** in the same dialog goes on with it. When a definition can't be changed, nothing is renamed.
