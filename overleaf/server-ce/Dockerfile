# syntax=docker/dockerfile:1-labs
# ---------------------------------------------
# Overleaf Community Edition (overleaf/overleaf)
# ---------------------------------------------

ARG OVERLEAF_BASE_TAG=dangdoan2003/sharelatex-base:latest
FROM $OVERLEAF_BASE_TAG

ARG TEXLIVE_MIRROR=https://mirrors.mit.edu/CTAN/systems/texlive/tlnet
ARG TEXLIVE_HISTORIC_MIRROR=https://ftp.math.utah.edu/pub/tex/historic/systems/texlive

# Fully set up image as production ready: the system packages and fonts of the
# TeX Live images (Dockerfile.texlive-base) that Dockerfile-base lacks, with
# Microsoft core fonts (Arial, Times New Roman, ...), and TeX Live's latest
# year in full
RUN echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections && \
    apt-get update && apt-get upgrade -y && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      xz-utils make fontconfig pandoc zip imagemagick ghostscript librsvg2-bin inkscape \
      chktex lacheck gnuplot-nox libgl1 libglut3.12 libncurses6 graphviz dot2tex default-jre-headless lilypond abcm2ps plantuml \
      python3-pygments python3-numpy python3-scipy python3-matplotlib python3-fonttools \
      python3-pandas python3-seaborn python3-sympy python3-pil python3-jinja2 python3-openpyxl python3-tabulate \
      libyaml-tiny-perl libfile-homedir-perl libunicode-linebreak-perl liblog-log4perl-perl liblog-dispatch-perl libpdf-api2-perl \
      r-base-core r-base-dev r-recommended r-cran-knitr r-cran-stringr r-cran-ggplot2 r-cran-dplyr r-cran-tidyr \
      r-cran-xtable r-cran-rmarkdown r-cran-kableextra \
      r-bioc-biobase r-bioc-biocgenerics r-bioc-biocversion r-bioc-pcamethods r-cran-abind r-cran-acepack \
      r-cran-admisc r-cran-aer r-cran-afex r-cran-animation r-cran-askpass r-cran-assertthat \
      r-cran-backports r-cran-base64enc r-cran-bayesfactor r-cran-bayesm r-cran-bayesplot r-cran-bayestestr \
      r-cran-bbmle r-cran-bdsmatrix r-cran-bh r-cran-bibtex r-cran-bindr r-cran-biocmanager r-cran-bit \
      r-cran-bit64 r-cran-bitops r-cran-blob r-cran-boot r-cran-brio r-cran-broom r-cran-bslib r-cran-ca \
      r-cran-cachem r-cran-calculus r-cran-callr r-cran-car r-cran-cardata r-cran-cards r-cran-caret \
      r-cran-catools r-cran-cellranger r-cran-checkmate r-cran-chron r-cran-circular r-cran-class \
      r-cran-classint r-cran-cli r-cran-clipr r-cran-clock r-cran-cluster r-cran-cmprsk r-cran-coda \
      r-cran-codetools r-cran-coin r-cran-collapse r-cran-colorspace r-cran-combinat r-cran-commonmark \
      r-cran-conflicted r-cran-contfrac r-cran-corpcor r-cran-corrplot r-cran-cowplot r-cran-cpp11 \
      r-cran-crayon r-cran-crosstalk r-cran-crul r-cran-cubature r-cran-curl r-cran-cvar r-cran-data.table \
      r-cran-datawizard r-cran-dbi r-cran-dbplyr r-cran-deldir r-cran-dendextend r-cran-deoptim \
      r-cran-deoptimr r-cran-deriv r-cran-desc r-cran-desolve r-cran-dfoptim r-cran-diagram r-cran-dials \
      r-cran-dicedesign r-cran-dichromat r-cran-diffobj r-cran-digest r-cran-distributional r-cran-doby \
      r-cran-doparallel r-cran-dotcall64 r-cran-dt r-cran-dtplyr r-cran-dynlm r-cran-e1071 r-cran-earth \
      r-cran-effects r-cran-effectsize r-cran-ellipse r-cran-ellipsis r-cran-elliptic r-cran-emmeans \
      r-cran-energy r-cran-erm r-cran-estimability r-cran-estimatr r-cran-evaluate r-cran-exactranktests \
      r-cran-expm r-cran-factoextra r-cran-factominer r-cran-farver r-cran-fastica r-cran-fastmap \
      r-cran-fastmatch r-cran-fbasics r-cran-fdrtool r-cran-fftwtools r-cran-fgarch r-cran-fields \
      r-cran-filehash r-cran-flashclust r-cran-flexmix r-cran-fnn r-cran-fontawesome r-cran-forcats \
      r-cran-foreach r-cran-forecast r-cran-foreign r-cran-formatr r-cran-formula r-cran-fracdiff r-cran-fs \
      r-cran-furrr r-cran-future r-cran-future.apply r-cran-gamm4 r-cran-gargle r-cran-gbm r-cran-gbutils \
      r-cran-gdata r-cran-geepack r-cran-generics r-cran-geometry r-cran-ggeffects r-cran-ggpubr \
      r-cran-ggrepel r-cran-ggridges r-cran-ggsci r-cran-ggsignif r-cran-ggtext r-cran-glasso r-cran-glmnet \
      r-cran-globals r-cran-glue r-cran-gmodels r-cran-gmp r-cran-gnm r-cran-goftest r-cran-googledrive \
      r-cran-googlesheets4 r-cran-gower r-cran-gparotation r-cran-gplots r-cran-gridbase r-cran-gridextra \
      r-cran-gridgraphics r-cran-gridsvg r-cran-gridtext r-cran-grimport2 r-cran-gsl r-cran-gss \
      r-cran-gsubfn r-cran-gtable r-cran-gtools r-cran-hardhat r-cran-haven r-cran-hexbin r-cran-highr \
      r-cran-hmisc r-cran-hms r-cran-htmltable r-cran-htmltools r-cran-htmlwidgets r-cran-httpcode \
      r-cran-httpuv r-cran-httr r-cran-hypergeo r-cran-ids r-cran-igraph r-cran-inline r-cran-insight \
      r-cran-interp r-cran-ipred r-cran-irlba r-cran-isoband r-cran-iterators r-cran-itertools r-cran-jomo \
      r-cran-jpeg r-cran-jquerylib r-cran-jsonlite r-cran-kernlab r-cran-kernsmooth r-cran-kmsurv r-cran-ks \
      r-cran-ksamples r-cran-labeling r-cran-labelled r-cran-later r-cran-lattice r-cran-latticeextra \
      r-cran-lava r-cran-lavaan r-cran-lazyeval r-cran-leaps r-cran-learnbayes r-cran-libcoin \
      r-cran-lifecycle r-cran-linprog r-cran-listenv r-cran-littler r-cran-lme4 r-cran-lmertest \
      r-cran-lmtest r-cran-locfit r-cran-logger r-cran-loo r-cran-lpsolve r-cran-lsmeans r-cran-lubridate \
      r-cran-lwgeom r-cran-magic r-cran-magick r-cran-magrittr r-cran-mapdata r-cran-mapproj r-cran-maps \
      r-cran-marginaleffects r-cran-markdown r-cran-mass r-cran-mathjaxr r-cran-matrix r-cran-matrixmodels \
      r-cran-matrixstats r-cran-maxlik r-cran-maxstat r-cran-mclust r-cran-memoise r-cran-metadat \
      r-cran-metafor r-cran-mets r-cran-mgcv r-cran-mice r-cran-microbenchmark r-cran-mime r-cran-miniui \
      r-cran-minqa r-cran-misc3d r-cran-misctools r-cran-mitml r-cran-mitools r-cran-mlbench r-cran-mlmrev \
      r-cran-mnormt r-cran-modeldata r-cran-modelmetrics r-cran-modelr r-cran-modeltools r-cran-msm \
      r-cran-multcomp r-cran-multcompview r-cran-multicool r-cran-multitaper r-cran-munsell r-cran-mvtnorm \
      r-cran-nanotime r-cran-network r-cran-nlme r-cran-nloptr r-cran-nmf r-cran-nnet r-cran-nortest \
      r-cran-numderiv r-cran-openmx r-cran-openssl r-cran-openxlsx r-cran-optimx r-cran-ordinal r-cran-pan \
      r-cran-parallelly r-cran-parameters r-cran-party r-cran-patchwork r-cran-pbapply r-cran-pbivnorm \
      r-cran-pbkrtest r-cran-pcapp r-cran-pec r-cran-performance r-cran-permute r-cran-pillar r-cran-pixmap \
      r-cran-pkgbuild r-cran-pkgconfig r-cran-pkgkitten r-cran-pkgload r-cran-plm r-cran-plot3d \
      r-cran-plotly r-cran-plotmo r-cran-plotrix r-cran-pls r-cran-plyr r-cran-png r-cran-polspline \
      r-cran-polyclip r-cran-polycor r-cran-polynom r-cran-posterior r-cran-pracma r-cran-praise \
      r-cran-prettyunits r-cran-proc r-cran-processx r-cran-prodlim r-cran-progress r-cran-progressr \
      r-cran-promises r-cran-proto r-cran-proxy r-cran-ps r-cran-psych r-cran-publish r-cran-purrr \
      r-cran-quadprog r-cran-quantmod r-cran-quantreg r-cran-quickjsr r-cran-qvcalc r-cran-r.cache \
      r-cran-r.methodss3 r-cran-r.oo r-cran-r.utils r-cran-r6 r-cran-ragg r-cran-randomforest r-cran-ranger \
      r-cran-rappdirs r-cran-raster r-cran-rbibutils r-cran-rcolorbrewer r-cran-rcpp r-cran-rcpparmadillo \
      r-cran-rcppcctz r-cran-rcppdate r-cran-rcppeigen r-cran-rcppparallel r-cran-rcppprogress r-cran-rcurl \
      r-cran-rdpack r-cran-readr r-cran-readstata13 r-cran-readxl r-cran-recipes r-cran-reformulas \
      r-cran-registry r-cran-relimp r-cran-rematch r-cran-rematch2 r-cran-reprex r-cran-reshape \
      r-cran-reshape2 r-cran-rex r-cran-rio r-cran-riskregression r-cran-rjags r-cran-rjava r-cran-rjson \
      r-cran-rlang r-cran-rlinsolve r-cran-rmpfr r-cran-rms r-cran-rngtools r-cran-robustbase r-cran-rpart \
      r-cran-rpf r-cran-rprojroot r-cran-rrcov r-cran-rsample r-cran-rsolnp r-cran-rsqlite r-cran-rstan \
      r-cran-rstantools r-cran-rstatix r-cran-rstudioapi r-cran-rsymphony r-cran-rvest r-cran-s2 r-cran-s7 \
      r-cran-sandwich r-cran-sass r-cran-scales r-cran-scatterplot3d r-cran-segmented r-cran-selectr \
      r-cran-sessioninfo r-cran-setrng r-cran-sf r-cran-shape r-cran-shiny r-cran-shinydashboard \
      r-cran-sjlabelled r-cran-sjmisc r-cran-sjplot r-cran-sjstats r-cran-slam r-cran-slider r-cran-sm \
      r-cran-snakecase r-cran-sourcetools r-cran-sp r-cran-spam r-cran-sparsem r-cran-sparsevctrs \
      r-cran-spatial r-cran-spatialreg r-cran-spatstat r-cran-spatstat.data r-cran-spatstat.explore \
      r-cran-spatstat.geom r-cran-spatstat.linnet r-cran-spatstat.model r-cran-spatstat.random \
      r-cran-spatstat.sparse r-cran-spatstat.univar r-cran-spatstat.utils r-cran-spc r-cran-spdata \
      r-cran-spdep r-cran-splines2 r-cran-sqldf r-cran-squarem r-cran-stabledist r-cran-stanheaders \
      r-cran-stars r-cran-statmod r-cran-statnet.common r-cran-stringdist r-cran-stringi r-cran-strucchange \
      r-cran-suppdists r-cran-survey r-cran-survival r-cran-survminer r-cran-svglite r-cran-sys \
      r-cran-systemfit r-cran-systemfonts r-cran-teachingdemos r-cran-tensor r-cran-tensora r-cran-terra \
      r-cran-testthat r-cran-textshaping r-cran-th.data r-cran-tibble r-cran-tidyselect r-cran-tidyverse \
      r-cran-tikzdevice r-cran-timechange r-cran-timedate r-cran-timereg r-cran-timeseries r-cran-tinytex \
      r-cran-tmvnsim r-cran-triebeard r-cran-truncnorm r-cran-tseries r-cran-ttr r-cran-tzdb r-cran-ucminf \
      r-cran-units r-cran-urca r-cran-urltools r-cran-utf8 r-cran-uuid r-cran-vcd r-cran-vcdextra \
      r-cran-vctrs r-cran-vegan r-cran-vgam r-cran-viridis r-cran-viridislite r-cran-vroom r-cran-waldo \
      r-cran-warp r-cran-waveslim r-cran-wavethresh r-cran-withr r-cran-wk r-cran-writexl r-cran-xfun \
      r-cran-xml r-cran-xml2 r-cran-xts r-cran-yaml r-cran-zeallot r-cran-zip r-cran-zoo \
      fonts-liberation fonts-linuxlibertine fonts-freefont-ttf fonts-dejavu-core fonts-crosextra-carlito \
      fonts-crosextra-caladea fonts-noto-core fonts-noto-cjk fonts-noto-cjk-extra fonts-noto-color-emoji \
      fonts-wqy-zenhei culmus t1-cyrillic ttf-mscorefonts-installer && \
    for policy in /etc/ImageMagick-*/policy.xml; do \
      sed -i 's/<policy domain="coder" rights="none" pattern="PDF" \/>/<policy domain="coder" rights="read|write" pattern="PDF" \/>/' "$policy"; \
    done && \
    if [ -e "/usr/lib/$(uname -m)-linux-gnu/libglut.so.3.12" ] && [ ! -e "/usr/lib/$(uname -m)-linux-gnu/libglut.so.3" ]; then \
      ln -s libglut.so.3.12 "/usr/lib/$(uname -m)-linux-gnu/libglut.so.3"; \
    fi && \
    root=$(kpsewhich -var-value=TEXMFROOT) && \
    echo "shell_escape = t" >> "$root/texmf.cnf" && \
    # A cached base may predate the rolling mirror's annual release. Use its final archive in that case.
    year=$(basename "$root") && \
    curl -fsSL --retry 5 --retry-all-errors "${TEXLIVE_MIRROR%/}/tlpkg/texlive.tlpdb.xz" -o /tmp/texlive.tlpdb.xz && \
    remote=$(xz -dc /tmp/texlive.tlpdb.xz | awk -F/ '/^depend release\// {print $2}') && \
    rm /tmp/texlive.tlpdb.xz && \
    test -n "$remote" && \
    if [ "$year" != "$remote" ]; then \
      TEXLIVE_MIRROR="${TEXLIVE_HISTORIC_MIRROR%/}/$year/tlnet-final"; \
    fi && \
    tlmgr option repository "$TEXLIVE_MIRROR" && \
    tlmgr update --self && \
    tlmgr install --persistent-downloads scheme-full && \
    # TeX Live 2026 lacks asymptote for arm64. A program and its modules must match, so both are of 2025
    if [ "$year $(dpkg --print-architecture)" = "2026 arm64" ]; then \
      rm -r "$root/texmf-dist/asymptote" && \
      for package in \
        asymptote:bd5f0eb58c63108c18e70f51d873f9573f2ffb0e47fe0cff8bd9f5b92ef3dff9 \
        asymptote.aarch64-linux:e44f0773b19c34aceaa1cd112e7a41422ebaa309487bb125647d15814704a925; do \
        curl -fsSL --retry 5 --retry-all-errors "${TEXLIVE_HISTORIC_MIRROR%/}/2025/tlnet-final/archive/${package%:*}.tar.xz" -o /tmp/asymptote.tar.xz && \
        echo "${package#*:}  /tmp/asymptote.tar.xz" | sha256sum -c - && \
        tar -xJ -C "$root" --exclude=tlpkg -f /tmp/asymptote.tar.xz && \
        rm /tmp/asymptote.tar.xz || exit 1; \
      done && \
      "$root/bin/aarch64-linux/asy" --version; \
    fi && \
    tlmgr path add && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

RUN Rscript -e 'install.packages("V8", repos = "https://cloud.r-project.org"); library(V8); stopifnot(v8()$eval("1+1") == "2")'

# R packages from CRAN as in the TeX Live images
COPY server-ce/texlive/install-r-packages.R /tmp/install-r-packages.R
RUN Rscript /tmp/install-r-packages.R && rm /tmp/install-r-packages.R

# Google Fonts as in the TeX Live images. XeTeX cannot use variable fonts
# (09-texlive.conf hides them), so the variable ones that cover Vietnamese
# also get static Regular, Bold, Italic and Bold Italic copies
COPY server-ce/texlive/make-static-fonts.py /tmp/make-static-fonts.py
RUN mkdir -p /tmp/google-fonts /usr/share/fonts/truetype/google-fonts && \
    curl -fsSL --retry 5 --retry-all-errors https://github.com/google/fonts/archive/main.tar.gz -o /tmp/google-fonts.tar.gz && \
    tar -xz -C /tmp/google-fonts --wildcards --wildcards-match-slash -f /tmp/google-fonts.tar.gz '*.ttf' && \
    rm /tmp/google-fonts.tar.gz && \
    find /tmp/google-fonts -name '*.ttf' -exec install -m644 -t /usr/share/fonts/truetype/google-fonts {} + && \
    python3 /tmp/make-static-fonts.py /usr/share/fonts/truetype/google-fonts && \
    rm -rf /tmp/google-fonts /tmp/make-static-fonts.py

# TeX Live as in the TeX Live images: packages it lacks, XeTeX font names,
# system fonts for LuaTeX, and prebuilt formats and font caches. The LuaTeX
# cache leaves the data volume, which would hide the prebuilt names database
ENV TEXMFVAR=/var/cache/texmf-var
COPY server-ce/texlive/09-texlive.conf /etc/fonts/conf.d/09-texlive.conf
COPY server-ce/texlive/texmf-local/ /usr/local/texlive/texmf-local/
COPY server-ce/texlive/cache-fonts.sh /tmp/cache-fonts.sh
RUN root=$(kpsewhich -var-value=TEXMFROOT) && \
    echo "OSFONTDIR = /usr/share/fonts//" >> "$root/texmf.cnf" && \
    ln -sfn "$(basename "$root")" /usr/local/texlive/current && \
    mktexlsr /usr/local/texlive/texmf-local && \
    sh /tmp/cache-fonts.sh && \
    rm /tmp/cache-fonts.sh && \
    chown -R www-data:www-data "$TEXMFVAR"

# Install curl-impersonate v2.2.3 for Chrome TLS fingerprinting
ARG CURL_IMPERSONATE_VERSION=v2.2.3
RUN case "$(dpkg --print-architecture)" in \
      amd64) arch=x86_64; sha256=ca7c8aae49e33260d3a2400db16c7737aaf04692d606a843502056b42990f989 ;; \
      arm64) arch=aarch64; sha256=5e71795b971f32be8f3d7785895f4dceb232f04414f5a067db266432a5b08657 ;; \
      *) echo "Unsupported architecture" >&2; exit 1 ;; \
    esac && \
    mkdir -p /usr/local/lib/curl-impersonate && \
    curl -fsSL --retry 5 --retry-all-errors "https://github.com/lexiforest/curl-impersonate/releases/download/${CURL_IMPERSONATE_VERSION}/curl-impersonate-${CURL_IMPERSONATE_VERSION}.${arch}-linux-gnu.tar.gz" -o /tmp/curl-impersonate.tar.gz && \
    echo "${sha256}  /tmp/curl-impersonate.tar.gz" | sha256sum -c - && \
    tar -xzf /tmp/curl-impersonate.tar.gz -C /usr/local/lib/curl-impersonate && \
    rm -f /tmp/curl-impersonate.tar.gz && \
    chmod +x /usr/local/lib/curl-impersonate/curl-impersonate

WORKDIR /overleaf

# Node.js version argument (e.g. v24.20.0)
ARG NODE_VERSION=v24.20.0

# Ensure Node >= 24 is installed (Node.js 24 LTS with SHA256 verification)
RUN if ! /usr/bin/node -e "if (parseInt(process.versions.node) < 24) process.exit(1)" 2>/dev/null; then \
      NODE_TAG="v${NODE_VERSION#v}" && \
      NODE_TAR="node-${NODE_TAG}-linux-$(dpkg --print-architecture | sed s/amd64/x64/).tar.xz" && \
      curl -fsSL --retry 5 --retry-all-errors "https://nodejs.org/dist/${NODE_TAG}/${NODE_TAR}" -o "/tmp/${NODE_TAR}" && \
      curl -fsSL --retry 5 --retry-all-errors "https://nodejs.org/dist/${NODE_TAG}/SHASUMS256.txt" -o /tmp/SHASUMS256.txt && \
      grep "${NODE_TAR}" /tmp/SHASUMS256.txt | (cd /tmp && sha256sum -c -) && \
      tar -xJf "/tmp/${NODE_TAR}" -C /usr/local --strip-components=1 && \
      rm -f "/tmp/${NODE_TAR}" /tmp/SHASUMS256.txt && \
      ln -sf /usr/local/bin/node /usr/bin/node && \
      ln -sf /usr/local/bin/npm /usr/bin/npm && \
      ln -sf /usr/local/bin/npx /usr/bin/npx; \
    fi

# Add required source files for yarn install
# -------------------------------------------
COPY --parents libraries/*/package.json .yarn/patches/ services/*/package.json tools/migrations/package.json package.json yarn.lock .yarnrc.yml .pnp.register.mjs /overleaf/
COPY server-ce/genScript.js server-ce/services.js /overleaf/

# Pre-install yarn via corepack so it is available at runtime for all users
# -------------------------------------------------------------------------
# Corepack setup, shared between all the images.
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable && corepack install -g yarn@4.18.0
ENV COREPACK_ENABLE_NETWORK=0

# Install yarn dependencies
# -------------------------
RUN --mount=type=cache,target=/root/.cache,sharing=locked \
    --mount=type=cache,target=/root/.yarn/berry/cache,id=server-ce-yarn-cache-pnp,sharing=locked \
    --mount=type=cache,target=/usr/local/share/.cache/yarn,id=server-ce-yarn-fallback-cache,sharing=locked \
    --mount=type=tmpfs,target=/tmp node genScript install | bash

# Add the actual source files
# ---------------------------
COPY --parents libraries/ services/ tools/migrations/ /overleaf/
RUN --mount=type=cache,target=/root/.cache,sharing=locked \
    --mount=type=cache,target=/root/.yarn/berry/cache,id=server-ce-yarn-cache-pnp,sharing=locked \
    --mount=type=cache,target=/usr/local/share/.cache/yarn,id=server-ce-yarn-fallback-cache,sharing=locked \
    --mount=type=cache,target=/overleaf/services/web/.cache,id=server-ce-webpack-cache,sharing=locked \
    --mount=type=tmpfs,target=/tmp \
    node genScript compile | bash

# Enable Yarn PnP resolution for all Node.js processes
# -----------------------------------------------------
ENV NODE_OPTIONS="--require /overleaf/.pnp.cjs --import /overleaf/.pnp.register.mjs"

# Copy runit service startup scripts to its location
# --------------------------------------------------
ADD server-ce/runit /etc/service

# Copy runit global settings to its location
# ------------------------------------------
ADD server-ce/config/env.sh /etc/overleaf/env.sh

# Configure nginx
# ---------------
ADD server-ce/nginx/nginx.conf.template /etc/nginx/templates/nginx.conf.template
ADD server-ce/nginx/git-bridge.conf.template /etc/nginx/templates/git-bridge.conf.template
ADD server-ce/nginx/mcp.conf.template /etc/nginx/templates/mcp.conf.template
ADD server-ce/nginx/overleaf.conf /etc/nginx/sites-enabled/overleaf.conf
ADD server-ce/nginx/clsi-nginx.conf /etc/nginx/sites-enabled/clsi-nginx.conf


# Configure log rotation
# ----------------------
ADD server-ce/logrotate/overleaf /etc/logrotate.d/overleaf
RUN chmod 644 /etc/logrotate.d/overleaf

# Configure cron tasks
# ----------------------
ADD server-ce/cron /overleaf/cron
ADD server-ce/config/crontab-history /etc/cron.d/crontab-history
RUN chmod 600 /etc/cron.d/crontab-history
ADD server-ce/config/crontab-deletion /etc/cron.d/crontab-deletion
RUN chmod 600 /etc/cron.d/crontab-deletion

# Ensure legacy sharelatex paths are cleaned up from base image
RUN rm -rf /etc/sharelatex /var/lib/sharelatex /var/log/sharelatex && \
    mkdir -p /var/log/overleaf /var/lib/overleaf /etc/overleaf

# Copy Phusion Image startup and shutdown scripts to their locations
# ------------------------------------------------------------------
COPY server-ce/init_scripts/ /etc/my_init.d/
COPY server-ce/init_preshutdown_scripts/ /etc/my_init.pre_shutdown.d/

# Copy app settings files
# -----------------------
COPY server-ce/config/settings.js /etc/overleaf/settings.js

# Copy history-v1 files
# -----------------------
COPY server-ce/config/production.json /overleaf/services/history-v1/config/production.json
COPY server-ce/config/custom-environment-variables.json /overleaf/services/history-v1/config/custom-environment-variables.json

# Copy grunt thin wrapper
# -----------------------
ADD server-ce/bin/grunt /usr/local/bin/grunt
RUN chmod +x /usr/local/bin/grunt

# Copy history helper scripts
# ---------------------------
ADD server-ce/bin/flush-history-queues /overleaf/bin/flush-history-queues
RUN chmod +x /overleaf/bin/flush-history-queues
ADD server-ce/bin/force-history-resyncs /overleaf/bin/force-history-resyncs
RUN chmod +x /overleaf/bin/force-history-resyncs

# Copy Latexmkrc, chktex and knitr helpers, and minted config (read from the
# home of www-data, which runs compiles) as in the TeX Live images
# -----------------------
COPY server-ce/texlive/LatexMk /usr/local/share/latexmk/LatexMk
COPY server-ce/texlive/run-chktex.sh server-ce/texlive/patchSynctex.R /usr/local/bin/
COPY server-ce/texlive/.latexminted_config /var/www/.latexminted_config

# File that controls open|closed status of the site
# -------------------------------------------------
ENV SITE_MAINTENANCE_FILE="/etc/overleaf/site_status"
RUN touch $SITE_MAINTENANCE_FILE

# Set Environment Variables
# --------------------------------
ENV OVERLEAF_CONFIG=/etc/overleaf/settings.js

ENV WEB_API_USER="overleaf"
ENV ADMIN_PRIVILEGE_AVAILABLE="true"

ENV OVERLEAF_APP_NAME="Overleaf Community Edition"

ENV OPTIMISE_PDF="true"

ENV REQ_VALIDATION_MODE=enforce-log

# Phusion Image timeouts before sending SIGKILL to processes
# ----------------------------------------------------------
ENV KILL_PROCESS_TIMEOUT=55
ENV KILL_ALL_PROCESSES_TIMEOUT=55
ENV GRACEFUL_SHUTDOWN_DELAY_SECONDS=1

ENV NODE_ENV="production"
ENV LOG_LEVEL="info"


EXPOSE 80

ENTRYPOINT ["/sbin/my_init"]
