#!/bin/sh
# Compiles one document with each engine: the last step of slim/Dockerfile
set -eu

work=$(mktemp -d)
cat > "$work/main.tex" <<'EOF'
\documentclass{article}
\usepackage{minted,hyperref}
\begin{document}
\begin{minted}{python}
print("highlighted")
\end{minted}
\end{document}
EOF
for engine in -pdf -xelatex -lualatex; do
  mkdir "$work/out"
  latexmk -cd -jobname=output -auxdir="$work/out" -outdir="$work/out" -synctex=1 \
    -interaction=batchmode -halt-on-error "$engine" "$work/main.tex" ||
    { tail -50 "$work/out/output.log"; exit 1; }
  test -s "$work/out/output.pdf" && test -s "$work/out/output.synctex.gz"
  rm -r "$work/out"
done
rm -r "$work"
