#!/bin/sh
# Prebuilds what a first compile would otherwise build: any missing format,
# the fontconfig cache, luaotfload's font names database and the LuaTeX cache
# of every font in that database. Caching a CJK font takes about 1.5 GB and
# half a minute, more than a compile is given.
#
# luaotfload reads its names database only from the writable cache, TEXMFVAR,
# so the compile user must own it. Font caches go to TEXMFSYSVAR, which
# compiles read but cannot write.
set -eu

fmtutil-sys --missing >/dev/null
fc-cache -f

TEXMFCACHE=$(kpsewhich -var-value=TEXMFVAR)
export TEXMFCACHE
luaotfload-tool --update --force

# A cache is named after the font file without its directory and suffix, so
# fonts sharing that name (DejaVu in TeX Live and in /usr/share/fonts) share
# one cache. Keep the one luaotfload picks: system before TeX Live, then
# otf, ttc, ttf
work=$(mktemp -d)
cd "$work"
luaotfload-tool --list=fullpath --fields=fullpath,subfont 2>/dev/null |
  awk -F '\t' -v OFS='\t' '
    tolower($1) ~ /\.(otf|ttf|ttc|otc)$/ {
      sub_ = $2 == "<none>" ? "" : $2
      key = $1
      sub(/.*\//, "", key)
      sub(/\.[^.]*$/, "", key)
      key = tolower(key (sub_ == "" ? "" : "-" sub_))
      location = $1 ~ /^\/usr\/local\/texlive\// ? 1 : 0
      format = index("otf ttc otc ttf", tolower(substr($1, length($1) - 2)))
      print key, location, format, $1, sub_
    }' |
  sort -t "$(printf '\t')" -k1,1 -k2,2n -k3,3n |
  awk -F '\t' -v OFS='\t' '$1 != last { print $4, $5 } { last = $1 }' >fonts

cat >cache-fonts.lua <<'EOF'
-- Loads each font of FONT_LIST (path, tab, subfont) as luaotfload does,
-- which writes its cache, then frees it
local otf = fonts.handlers.otf
for line in io.lines(os.getenv("FONT_LIST")) do
  local path, sub = line:match("^(.-)\t(.*)$")
  local ok, err = pcall(otf.load, path, tonumber(sub))
  if not ok then
    texio.write_nl("term and log", "cannot cache " .. path .. ": " .. tostring(err))
  end
  otf.cache.storage = {}
  collectgarbage("collect")
end
EOF

# A LuaTeX keeps the memory of the fonts it loaded, so each run loads at most 100
# fonts or 30 MB of them. The largest go first: left to the end, they would keep
# one CPU busy
cut -f1 fonts | tr '\n' '\0' | xargs -0 stat -Lc %s | paste - fonts | sort -rn |
  awk -F '\t' -v OFS='\t' '
    !part || count == 100 || size + $1 > 30000000 {
      if (part) close(part)
      part = sprintf("part.%05d", ++parts)
      count = size = 0
    }
    { count++; size += $1; print $2, $3 >part }'
# One run per CPU. A CJK font takes over 1 GB, so 3 GB for each is enough
jobs=$(nproc)
memory_jobs=$(awk '/^MemAvailable:/ { print int($2 / 3000000) }' /proc/meminfo)
[ "$memory_jobs" -lt "$jobs" ] && jobs=$memory_jobs
[ "$jobs" -ge 1 ] || jobs=1

sysvar=$(kpsewhich -var-value=TEXMFSYSVAR)
printf '%s\n' part.* | TEXMFCACHE=$sysvar xargs -P "$jobs" -I '{}' env 'FONT_LIST={}' \
  luatex --interaction=batchmode '--jobname={}' \
  '\input luaotfload.sty \directlua{dofile("cache-fonts.lua")}\end' >/dev/null
echo "Cached $(wc -l <fonts) fonts"

# The compiled .luc is what LuaTeX loads; its .lua source only takes space
find "$sysvar/luatex-cache" -path '*/otl/*.lua' -delete
cd /
rm -rf "$work"
