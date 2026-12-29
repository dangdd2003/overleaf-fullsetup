#!/bin/sh
# Compiles and exports one document with each engine: the last step of slim/Dockerfile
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

# HTML5 and EPUB exports, as clsi's ConversionManager runs them
cd "$work"
printf '%s\n' '\documentclass{article}' '\begin{document}$x^2$\end{document}' > export.tex
for engine in '' -x -l; do
  make4ht $engine -d out -f html5+latexmk_build export.tex mathml
  grep -q '<math' out/export.html
  rm -r out
done
tex4ebook -d out -f epub3+latexmk_build export.tex mathml
test -s out/export.epub
cd /
rm -r "$work"
