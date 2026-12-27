#!/bin/sh
# Compiles documents as CLSI does, with the tools that differ between the TeX
# Live images: the last step of <year>/Dockerfile, so an image that cannot compile
# them is not published.
#
# Usage: test-compile.sh
set -u

work=$(mktemp -d)
failed=0

# compile <folder> <latexmk engine option> <main file> <text the PDF must have>
compile() {
  latexmk -cd -jobname=output -auxdir="$work/$1" -outdir="$work/$1" -synctex=1 \
    -interaction=batchmode -f "$2" "$work/$1/$3" > "$work/$1/stdout" 2>&1
  if pdftotext "$work/$1/output.pdf" - 2>/dev/null | tr '\n' ' ' | grep -q "$4" &&
    ! grep -q '^!' "$work/$1/output.log"; then
    echo "ok: $1"
  else
    echo "FAILED: $1"
    grep -A3 '^!' "$work/$1/output.log" | head -40
    tail -40 "$work/$1/stdout"
    failed=1
  fi
}

mkdir "$work/tools" "$work/knitr" "$work/pstricks" "$work/xetex" "$work/luatex"

# biber, Pygments, xindy, Asymptote, Inkscape, Ghostscript, and a file written
# outside the folder
cat > "$work/tools/a.bib" <<'EOF'
@article{key, author={Knuth, Donald}, title={Literate programming}, journaltitle={Journal}, date={1984}}
EOF
cat > "$work/tools/figure.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="30" height="30" fill="red"/></svg>
EOF
cat > "$work/tools/figure.eps" <<'EOF'
%!PS-Adobe-3.0 EPSF-3.0
%%BoundingBox: 0 0 40 40
newpath 5 5 moveto 30 0 rlineto 0 30 rlineto closepath fill
%%EOF
EOF
cat > "$work/tools/main.tex" <<'EOF'
\documentclass{article}
\usepackage[backend=biber]{biblatex}\addbibresource{a.bib}
\usepackage{graphicx,svg,minted,asymptote}
\usepackage[xindy]{glossaries}\makeglossaries
\newglossaryentry{entry}{name=entry,description={sorted by xindy}}
\newwrite\outside\immediate\openout\outside=../outside.txt
\begin{document}
\cite{key} \gls{entry} \includesvg[width=1cm]{figure} \includegraphics[width=1cm]{figure.eps}
\begin{minted}{python}
print("highlighted")
\end{minted}
\begin{asy}
size(2cm); draw(unitcircle); label("$x^2$", (0,0));
\end{asy}
\printglossary \printbibliography
\end{document}
EOF
compile tools -pdf main.tex 'highlighted.*sorted by xindy.*Literate programming'
if ! [ -e "$work/outside.txt" ]; then
  echo 'FAILED: cannot write outside the folder'
  failed=1
fi

cat > "$work/knitr/main.Rtex" <<'EOF'
\documentclass{article}
\usepackage{booktabs}
\begin{document}
%% begin.rcode plot, fig.height=3
% library(ggplot2); ggplot(mtcars, aes(wt, mpg)) + geom_point()
%% end.rcode
%% begin.rcode packages, results='asis'
% for (p in c("sf", "tidyverse", "lme4", "rstan", "rjags", "rJava", "V8")) loadNamespace(p)
% kableExtra::kbl(head(mtcars, 2), booktabs=TRUE)
%% end.rcode
Mean \rinline{mean(1:9) * 111}.
\end{document}
EOF
compile knitr -pdf main.tex 'Mazda.*Mean 555'

# The LaTeX compiler: dvips and Ghostscript, which must keep transparency
cat > "$work/pstricks/main.tex" <<'EOF'
\documentclass{article}
\usepackage{pstricks}
\begin{document}
\begin{pspicture}(4,3)
\psframe[fillstyle=solid,fillcolor=blue](0,0)(3,2)
\psframe[fillstyle=solid,fillcolor=red,opacity=0.5](1,1)(4,3)
\end{pspicture}
transparent
\end{document}
EOF
compile pstricks -pdfdvi main.tex transparent
if ! qpdf --qdf --object-streams=disable "$work/pstricks/output.pdf" - | grep -aqE '^ */ca (0?\.5|0\.5)'; then
  echo 'FAILED: pstricks lost its transparency'
  failed=1
fi

# Microsoft, Ubuntu and Google fonts by name, with Vietnamese
for engine in xetex luatex; do
  cat > "$work/$engine/main.tex" <<'EOF'
\documentclass{article}
\usepackage{fontspec}
\setmainfont{Arial}
\begin{document}
Tiếng Việt {\fontspec{Bitstream Vera Serif}Vera} {\fontspec{Gentium Basic}Gentium} {\fontspec{Be Vietnam Pro}Chữ}
\end{document}
EOF
done
compile xetex -xelatex main.tex 'Tiếng Việt Vera Gentium Chữ'
compile luatex -lualatex main.tex 'Tiếng Việt Vera Gentium Chữ'

rm -rf "$work"
exit "$failed"
