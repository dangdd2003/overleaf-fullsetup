#!/bin/sh
# Compiles a document with PhiTeX in place of latexmk, with the same results:
#
#   compile.sh latexmk <options> <main file>
#
# PhiTeX chooses between pdfLaTeX and XeLaTeX. latexmk runs instead when PhiTeX
# cannot compile the document. See README.md.

for arg; do
  case $arg in
  -outdir=*) outdir=${arg#-outdir=} ;;
  -halt-on-error) halt=1 ;;
  esac
done
main=$arg
folder=$(dirname "$main")
file=$(basename "$main")
job=${file%.*}
export PHITEX_CACHE_DIR=/opt/phitex/cache PHITEX_NO_UPDATE_CHECK=1

# The compile service names a folder when the engine may stay in the container.
# Otherwise the folder is the same for each run of a document, as PhiTeX then
# continues from what it has saved of the last one
if [ -n "$PHITEX_KEEP" ]; then
  work=$PHITEX_KEEP
else
  work=$PHITEX_CACHE_DIR/run/$(echo "$main" | md5sum | cut -c1-32)
  # what it knows of the document ends with "Recompile from scratch"
  [ -e "$outdir/output.aux" ] || rm -rf "$work"
  # nor is it needed once the compile service has removed the files of a project
  find "$PHITEX_CACHE_DIR/run" -mindepth 1 -maxdepth 1 -mtime +1 -exec rm -rf {} + 2>/dev/null
  trap 'rm -rf "$work/out"' EXIT
fi
mkdir -p "$work"

run_latexmk() {
  if grep -qsE '(needs LuaLaTeX|lualatex is not supported)' "$work/engine.log"; then
    engine=-lualatex
  elif grep -qsE '(ms,|\.pdf ) xelatex' "$work/engine.log" "$work/status" || grep -qsE '^[^%]*\\(usepackage|RequirePackage)(\[[^]]*\])?\{[^}]*(fontspec|unicode-math|polyglossia|xeCJK)' \
    "$folder"/*.tex "$folder"/*.sty "$folder"/*.cls; then
    engine=-xelatex
  else
    engine=-pdf
  fi
  "$@" $engine
}

# Says at the end of the log which compiler ran in place of PhiTeX, and the
# packages it named, for the message in the editor (phitex-fallback-toast.tsx)
tell_editor() {
  [ -e "$work/unsupported" ] && [ -f "$outdir/output.log" ] || return 0
  case $engine in
  -lualatex) compiler=lualatex ;;
  -xelatex) compiler=xelatex ;;
  *) compiler=pdflatex ;;
  esac
  packages=$(cat "$work/unsupported")
  echo "PhiTeX fell back to $compiler.${packages:+ Unsupported packages: $packages}" >>"$outdir/output.log"
}

# Not for PhiTeX: a syntax check, a main file that latexmk has to make first
# (knitr), and what it could not compile before
if [ -n "$CHKTEX_EXIT_ON_ERROR$CHKTEX_VALIDATE" ] || [ ! -f "$main" ] || [ -e "$work/unsupported" ]; then
  run_latexmk "$@"
  status=$?
  [ -n "$CHKTEX_EXIT_ON_ERROR$CHKTEX_VALIDATE" ] || tell_editor
  exit $status
fi

# latexmk runs programs that PhiTeX does not: by its own rules, those of
# ../common/LatexMk and those of the project. LaTeX goes on without their files
needs_latexmk() {
  out=$work/out/$job
  # nomenclature, MusiXTeX, xindy, an index with a style of the project
  [ -s "$out.nlo" ] || [ -e "$out.mx1" ] || { [ -s "$out.glo" ] && [ -e "$out.xdy" ]; } && return
  [ -s "$out.idx" ] && grep -Ls 'created by the glossaries package' ./*.ist | grep -q . && return
  # settings of the project: those that PhiTeX does not see, as the main file is
  # in another folder, and those it names, but for some that change nothing here
  if [ -e "$outdir/latexmkrc" ] || [ -e "$outdir/.latexmkrc" ]; then
    [ "$folder" != "$outdir" ] && return
    grep -E '^warning: \.?latexmkrc:' "$work/engine.log" |
      grep -qvE '\$(pdf_mode|bibtex_use|max_repeat|out_dir|aux_dir) |it is latexmk.s' && return
  fi
  # what the log names: shell escape, the biber of an older biblatex, MetaFont,
  # MetaPost, Asymptote, other glossaries, bib2gls, PythonTeX, other documents
  awk '
    (last $0) ~ /\)\.\.\.disabled \(restricted\)/ || /\(re\)run Biber|^feynm[fp]: .* not found/ ||
      /^Package asymptote Warning: file/ { print "program"; exit }
    { last = $0 }
    / No file `|^Package zref-xr Warning: File `/ { sub(/^[^`]*`/, ""); sub(/\047.*/, ""); print; next }
    /^No file / { sub(/^No file /, ""); sub(/\.*$/, ""); print }' "$out.log" |
    while read -r name; do
      case $name in
      *.aux) grep -s '^[^%]*\\documentclass' "${name%.aux}.tex" ;; # not a part, as for \includeonly
      *.tex | *.bbl | *.toc | *.lof | *.lot | *.ind | *.gls | *.acr | *.nls) ;;
      *) echo "$name" ;;
      esac
    done | grep -q .
}

stop_engine() {
  [ -s "$work/pid" ] && kill -9 "$(cat "$work/pid")" 2>/dev/null
  rm -rf "$work/out" "$work/phitex" "$work/pid" "$work/synctex" "$work/compiled"
}
is_running() { kill -0 "$(cat "$work/pid" 2>/dev/null)" 2>/dev/null; }

# After an undo PhiTeX leaves out the SyncTeX records of whole pages: "{2", then
# "}2". Such a page gets those of an earlier compile: one with the same PDF, or
# else the last one
empty_pages() { zcat "$1" | awk '/^[{]/ { start = NR } /^}/ && NR == start + 1'; }
fill_synctex() {
  new=$work/out/$job.synctex.gz
  saved=$work/synctex
  mkdir -p "$saved"
  id=$(md5sum <"$work/out/$job.pdf")
  id=${id%% *}
  from=$saved/$id.gz
  [ -f "$from" ] || from=$saved/$(cat "$saved/last" 2>/dev/null).gz
  empty=$(empty_pages "$new")
  if [ -f "$from" ] && [ "$empty" != "$(cat "$from.empty")" ]; then
    zcat "$from" "$new" | awk '
      /^SyncTeX Version/ { file++ }
      /^Input:/ { inputs[file] = inputs[file] $0 }
      file == 1 {
        line[NR] = $0
        if (/^[{]/) start[$0] = NR
        if (/^}/) end["{" substr($0, 2)] = NR
        next
      }
      /^}/ && last == "{" substr($0, 2) && inputs[1] == inputs[2] {
        for (i = start[last] + 1; i < end[last]; i++) print line[i]
      }
      { print; last = $0 }' | gzip -1 >"$saved/filled"
    mv "$saved/filled" "$new"
    empty=$(empty_pages "$new")
  fi
  cp "$new" "$saved/$id.gz"
  echo "$empty" >"$saved/$id.gz.empty"
  echo "$id" >"$saved/last"
  set -- "$saved"/*.gz
  [ $# -gt 20 ] && ls -t "$@" | tail -n +11 | while read -r old; do rm -f "$old" "$old.empty"; done
}

cd "$folder" || exit
if [ -n "$PHITEX_KEEP" ]; then
  export XDG_RUNTIME_DIR=$work # where it says how to reach it
  if [ "$(cat "$work/main" 2>/dev/null)" != "$main" ] || ! is_running; then
    first=1
    stop_engine
    mkdir "$work/out"
    echo "$main" >"$work/main"
    setsid /opt/phitex/phitex watch "$file" -o "$work/out" --write --synctex --no-view --idle 0 -y \
      >"$work/engine.log" 2>&1 </dev/null &
    echo $! >"$work/pid"
    until ls "$work"/phitex/*.json >/dev/null 2>&1 || ! is_running; do sleep 0.02; done
  fi
  # reads the files as they are now, and ends when that build is done
  /opt/phitex/phitex session rebuild >/dev/null 2>&1
  code=$?
  [ $code -le 1 ] && /opt/phitex/phitex session log >"$work/out/$job.log"
else
  [ -e "$work/compiled" ] || first=1
  mkdir -p "$work/out"
  /opt/phitex/phitex build "$file" -o "$work/out" --synctex -y >"$work/engine.log" 2>&1
  code=$?
fi

# It may not know a package: latexmk tells whether the errors of a first compile
# are in the document
[ $code -le 1 ] && needs_latexmk && unsupported=1
if [ $code -gt 1 ] || [ -n "$unsupported" ] || { [ $code = 1 ] && [ -n "$first" ]; }; then
  # says which engine it chose
  [ -z "$PHITEX_KEEP" ] || /opt/phitex/phitex session status >"$work/status" 2>&1
  cd "$outdir" && run_latexmk "$@"
  status=$?
  if [ $code -gt 1 ] || [ -n "$unsupported" ] || [ $status = 0 ]; then
    stop_engine
    # not for a crash after an edit, which may not come again. With the package
    # that PhiTeX names: the first one that needs LuaLaTeX
    [ -z "$unsupported$first" ] ||
      sed -n 's/.* needs LuaLaTeX (it loads \([^)]*\)).*/\1/p' "$work/engine.log" >"$work/unsupported"
  fi
  tell_editor
  exit $status
fi
touch "$work/compiled"

# An error can leave no PDF, or one that the user does not want
if [ -n "$PHITEX_KEEP" ]; then
  if timeout 60 /opt/phitex/phitex session pdf --synctex >/dev/null 2>&1; then
    fill_synctex
  else
    rm -f "$work/out/$job.pdf" "$work/out/$job.synctex.gz"
  fi
fi
[ $code = 1 ] && [ -n "$halt" ] && rm -f "$work/out/$job.pdf"
for result in "$work/out/$job".*; do
  cp -f "$result" "$outdir/output${result#"$work/out/$job"}"
done
# In the words of latexmk, from which the compile service takes its counters
echo "Run number 1 of rule 'pdflatex' (PhiTeX)"
[ $code = 0 ] || echo 'Latexmk: Errors in the log file'
