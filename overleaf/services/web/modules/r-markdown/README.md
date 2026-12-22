# R Markdown Module (`r-markdown`)

Editor support for `.Rmd` files. With `SANDBOXED_COMPILES=true`, `.Rmd` is a root document type (`server-ce/config/settings.js`) and compiles in the TeX Live image. Upstream CE then offers it the LaTeX visual mode, which does not fit Markdown.

`frontend/js/visual-extensions.ts` fills the `sourceEditorVisualExtensions` slot for `.Rmd` while it is a root document type. The LaTeX visual decorations stay off, `.Rmd` opens in code mode, and its last-used mode is stored apart from `.tex` files. Without sandboxed compiles it claims nothing. Upstream CE code is unchanged.
