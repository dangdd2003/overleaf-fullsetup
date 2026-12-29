# Pandoc Conversions Module (`pandoc-conversions`)

Access control for Word/Markdown import and Word/Markdown/HTML/HTML5/EPUB export.

## Upstream CE comparison

The conversions themselves are upstream Overleaf CE code, hidden behind `ENABLE_PANDOC_CONVERSIONS` and five interface flags. `server-ce/config/settings.js` turns all of them on with one variable; this module adds the rest without changing the upstream routes.

Added to upstream's exports, in clsi's `ConversionManager.js`:

| Export                  | LaTeX project                  | Typst project (`.typ`) |
| :---------------------- | :----------------------------- | :--------------------- |
| Word, Markdown, HTML    | Pandoc                         | Typst, then Pandoc     |
| Responsive HTML5 (zip)  | TeX4ht (`make4ht`)             | Typst, then Pandoc     |
| EPUB 3                  | TeX4ht (`tex4ebook`)           | Typst, then Pandoc     |

TeX4ht runs LaTeX itself, in the TeX Live image and with the compiler of the project. Packages, macros, BibTeX, Biber and TikZ (as SVG) therefore work as in a compile, and formulas become MathML. As with a PDF, a document with errors still gives a result in most cases.

Pandoc can't read most Typst packages and templates by itself. So Typst first makes HTML of the project, in the Typst image and with the newest version in it, whichever one the project compiles with. It downloads the packages as in a compile. Pandoc then converts that HTML. References, numbering and bibliographies are therefore as in the PDF, formulas stay formulas, and drawings (CeTZ, Fletcher, Lilaq) become SVG images. When Typst finds an error, the export fails and shows it.

## Activation

Off by default. Set in `variable.env`:

| Variable                              | Default | Description                                               |
| :------------------------------------ | :------ | :-------------------------------------------------------- |
| `PANDOC_CONVERSIONS_ENABLED`          | `false` | Turn on the conversions                                   |
| `PANDOC_IMAGE`                        | `pandoc:3.14` | Image for `SANDBOXED_COMPILES=true`                     |
| `CLSI_CONVERSION_TIMEOUT_SECONDS`     | `60`    | Time limit of one Pandoc or Typst run. TeX4ht gets the compile timeout of the project, 9 minutes at most |

Either `PANDOC_CONVERSIONS_ENABLED=true` or the legacy `ENABLE_PANDOC_CONVERSIONS=true` enables conversions. With sandboxed compiles, build the default image with `server-ce/Dockerfile.pandoc` on the Docker host or set `PANDOC_IMAGE` to an image you published. `server-ce/test/pandoc-image.sh` builds and tests it. Without them, as on the standard image, Pandoc runs inside the app container, with no image to build but without the limits and network block below: fine for a private instance, not for one where others can sign up.

Each conversion runs in its own container: no network, 1 GB of memory at most, one CPU, 256 processes. That is enough for about 600 KB of Markdown full of tables and math, or over 3 MB of plain prose; larger documents fail. To raise it, replace the whole group in `COMPILE_GROUP_DOCKER_CONFIGS`:

```json
{"conversions": {"HostConfig.AutoRemove": true, "HostConfig.Memory": 2147483648, "HostConfig.MemorySwap": 2147483648, "HostConfig.NanoCpus": 1000000000, "HostConfig.PidsLimit": 256}}
```

## Access

On for every account. A site admin can switch it off for one account in **Manage users → Features**; the server then answers `403 conversion_unavailable` and the interface says that conversion is not available for the account.

Imports use the same 50 MB upload limit as every other upload. Exports have no separate size check: the project limits and the conversion timeout cap them.

## Known limitations

- Imported documents need more LaTeX packages than the slim TeX Live image has (`xcolor` is the first one missing). Use a full TeX Live image to compile them.
- HTML5 and EPUB exports of LaTeX projects need TeX4ht in the TeX Live image. Full images have it; older slim images don't, and the export then says so.
- An EPUB lacks the images outside the folder of the main file (`../figures/a.png`). In an HTML5 export they work.
- Exports of Typst projects keep the content, not the layout of the page: no columns, page headers or colors. Heading numbers that a template draws itself can be missing or differ from the PDF.
- Pandoc ignores `\graphicspath`: images found only through it are missing from exports.
- Word can't show PDF figures. Use PNG, JPEG or SVG in projects to be exported to Word.
- Word and HTML exports fail, naming the file, when a `.bib` file of the project is missing.
- A document containing emoji imports, but its `main.tex` can't be edited or compiled: upstream stores text with characters outside Unicode's basic plane as a binary file (`FileTypeManager.mjs`), because the history service can't hold them.
