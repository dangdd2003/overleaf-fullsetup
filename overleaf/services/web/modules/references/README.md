# References Module (`references`)

My Library, Zotero and Mendeley accounts, citation search in the editor and a visual `.bib` editor.

## Upstream CE comparison

Upstream CE ships the frame but not the features: the slots this module fills (`dsNavLibraryLink`, `trashPageTabs`, `referenceLinkingWidgets`, `createFileModes`, `tprFileView*`, `referenceIndices`, `sourceEditorCompletionSources`, `referenceSearchSetting`, `visualEditorProviders`), the LinkedFiles framework, `shared/bibtex`, the library collections and most of the interface text.

## Activation

Off by default. Set in `variable.env`:

| Environment variable                          | Default | Purpose                                                                                                     |
| :-------------------------------------------- | :------ | :---------------------------------------------------------------------------------------------------------- |
| `REFERENCES_ENABLED`                          | `false` | Turn on the module.                                                                                         |
| `ZOTERO_CLIENT_KEY`, `ZOTERO_CLIENT_SECRET`   | —       | [Zotero app](https://www.zotero.org/oauth/apps). Callback: `<OVERLEAF_SITE_URL>/oauth/zotero/callback`       |
| `MENDELEY_CLIENT_ID`, `MENDELEY_CLIENT_SECRET` | —       | [Mendeley app](https://dev.mendeley.com/myapps.html). Redirect: `<OVERLEAF_SITE_URL>/oauth/mendeley/callback` |
| `REFERENCES_LIBRARY_SIZE_LIMIT_MB`            | —       | Storage limit of My Library for each user, in MB. Unset means no limit. When set, the Library page shows a usage bar. |
| `REFERENCES_TOKEN_ENCRYPTION_SECRET`          | Generated | Encrypts stored Zotero and Mendeley tokens. Generated and persisted by `server-ce/init_scripts/100_generate_references_secret.sh` when unset. |

A reference manager without keys is hidden everywhere.

## Access

Every account gets every feature. My Library has no size limit unless `REFERENCES_LIBRARY_SIZE_LIMIT_MB` is set. A site admin can switch each feature for one account in **Manage users → Features**.

## How it works

- **Library sync** is one-way. Synced entries are read-only, and are removed when they leave the ticked collections. One sync runs at a time per user: upstream's Bull queues do nothing outside overleaf.com, so the queue is a Mongo job with a lease. Entries are fetched and stored until the next one would go over the Library size; the sync then stops, keeps what was stored, and the Library shows an out-of-storage notice. The same notice shows when a reference added by hand does not fit. Its cursor stays, so the next sync picks up the rest.
- **Zotero**: 4 requests at a time per user, `If-Modified-Since-Version` (304 when nothing changed), `since` and `deleted` for changes, and `Backoff` and `Retry-After` are honoured.
- **Mendeley**: `modified_since` and `deleted_since`, following the `Link` header. Documents are converted to BibTeX here, because Mendeley's own export has no document ids.
- **Linked `.bib` files** can only be refreshed by the person who imported them. A Zotero refresh sends the stored library version, and keeps the file on a 304.
- **Citing** something from outside the project inserts its key and copies that one entry into the file that the Main bibliography file setting shows: the chosen one, else the first `.bib` in its list. When the project has no editable `.bib`, `references.bib` is created and set as the main one. Everyone who edits the project can edit the copy, and it is not refreshed. An entry that the project has already (same DOI, or same title and year) is marked in the lists and cited with the project's key, without a copy.
- **Library keys**: a key given by hand, in pasted BibTeX or by Zotero or Mendeley is kept as it is, even when another entry has it; the list then warns about it, as it does about missing required fields. A sync downloads again any synced entry stored without its provider's key, so older entries get it without relinking. A blank key is made from the first author and year (`Vaswani2017`); when that is taken, `_` and the first meaningful title word are added (`Vaswani2017_Attention`), then a word from each of the type's other fields in turn, then a, b. A Mendeley import into a `.bib` file gives a document without a key the one it has in the Library, or makes it the same way. The same paper (same DOI, or same first author, title and year) is found on the server through `matchTokens`, and marked as already in the Library, without being refused.
- **Tokens** are encrypted in `user.refProviders` with `REFERENCES_TOKEN_ENCRYPTION_SECRET`. They use `@overleaf/access-token-encryptor`. Changing the secret means linking accounts again.

**Citing in the editor** has three levels:

- While typing, the completion popup of a cite command is upstream's. The module only puts a separate box under it that opens the search dialog and names the shortcuts below. The box stays when nothing in the project matches what is typed, until Escape or the cursor moves.
- Ctrl-Space or Alt-Space in the braces switches that popup to live search, and back. Its rows show key, title, authors and year, under a heading for the project, My Library, Zotero and Mendeley when that place has results. Zotero and Mendeley are searched through the editor's scope and waited for, so the popup opens with their results even when nothing local matches; typing cancels the search. Their errors are only shown in the dialog. A work is listed once. The arrows of a heading go to the source above or below, and its gear opens the settings. Live search ends when an entry is picked or the popup is dismissed.
- The search dialog, from the box or the Insert citation button, searches the same sources and takes several references at once.

Their settings are behind **Settings > References > Reference search**.

**Live search** starts at 2 characters, 300 ms after the last key. Each source fills its own group: the project and My Library at once, Zotero and Mendeley when they answer (8 seconds at most). The dialog also says why one has no results.

- A newer search cancels the older one, and the same search at the same time is one request.
- Results have only the fields that the lists show. The whole entry is loaded when it is picked.
- Results are kept for 5 minutes in the browser and in Redis. A Zotero search, refresh or sync with a newer `Last-Modified-Version` drops those found before it, and older ones are confirmed with `If-Modified-Since-Version`. Mendeley's only expire.
- Zotero gets the words of a query without punctuation, and a citation key as its words (`knuth1986` as `knuth 1986`), as it finds nothing otherwise.
- After Zotero or Mendeley refused an account, it is not searched again for 5 minutes, or until it is linked again or its status is refreshed.
- A longer query is answered from a shorter one when Zotero said that those were all of its results.
- An account has at most 4 requests at a time. After `Backoff`, or a 429 with or without `Retry-After`, its live search pauses and the other sources go on.

Live Mendeley search uses `GET /search/documents`, as Mendeley's own Python SDK does; it is not in the public API reference. It covers the personal library only, not groups, and has not been confirmed with a real account. It returns no citation keys, so the lists show one made from author and year, and the copy gets that key.

**Account status** is shown when the Zotero or Mendeley row in the Integrations panel is opened: whether the account still works, and why not, its name, the number of references, live search and the last Library sync. For Zotero this takes two small requests the first time (`/keys/current`, and a count from `Total-Results`), none for the next 10 minutes, and then one with `If-Modified-Since-Version`. Mendeley takes as many (`/documents?limit=1` for its `Mendeley-Count` header, and `/profiles/me` the first time), but has no conditional requests, so each later check counts again. **Refresh** asks at once.

## Data

| Collection          | Purpose                                                                        |
| :------------------ | :----------------------------------------------------------------------------- |
| `libraryReferences` | Library entries, in upstream's document shape. Trash is emptied after 30 days. |
| `librarySyncStates` | Ticked collections, position and last result for each synced library.          |
| `librarySyncJobs`   | The sync queue.                                                                |

They are deleted when a deleted account expires, not before, so a restored account keeps its Library.
