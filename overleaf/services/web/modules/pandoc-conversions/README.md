# Pandoc Conversions Module (`pandoc-conversions`)

Access control for Word/Markdown import and Word/Markdown/HTML export.

## Upstream CE comparison

The conversions themselves are upstream Overleaf CE code, hidden behind `ENABLE_PANDOC_CONVERSIONS` and five interface flags. `server-ce/config/settings.js` turns all of them on with one variable; this module adds the rest without changing the upstream routes.

## Activation

Off by default. Set in `variable.env`:

| Variable                              | Default | Description                                               |
| :------------------------------------ | :------ | :-------------------------------------------------------- |
| `PANDOC_CONVERSIONS_ENABLED`          | `false` | Turn on the conversions                                   |
| `PANDOC_IMAGE`                        | `pandoc:3.14` | Image for `SANDBOXED_COMPILES=true`                     |
| `CLSI_CONVERSION_TIMEOUT_SECONDS`     | `60`    | Time limit of one conversion                              |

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
- Pandoc ignores `\graphicspath`: images found only through it are missing from exports.
- Word can't show PDF figures. Use PNG, JPEG or SVG in projects to be exported to Word.
- Word and HTML exports fail, naming the file, when a `.bib` file of the project is missing.
- A document containing emoji imports, but its `main.tex` can't be edited or compiled: upstream stores text with characters outside Unicode's basic plane as a binary file (`FileTypeManager.mjs`), because the history service can't hold them.
