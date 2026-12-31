# syntax=docker/dockerfile:1-labs
# ---------------------------------------------
# Overleaf Community Edition (overleaf/overleaf)
# Targets: slim (sharelatex-slim), full (sharelatex, default)
# Build with: docker buildx bake -f server-ce/docker-bake.hcl (from overleaf/)
# ---------------------------------------------

ARG OVERLEAF_BASE_TAG=dangdoan2003/sharelatex-base:latest
ARG NODE_VERSION=v24.20.0
ARG CURL_IMPERSONATE_VERSION=v2.2.3

# Install curl-impersonate for Chrome TLS fingerprinting (isolated stage)
FROM $OVERLEAF_BASE_TAG AS curl-impersonate
ARG CURL_IMPERSONATE_VERSION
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

# Shared dependency setup for parallel prod & dev installs
FROM $OVERLEAF_BASE_TAG AS deps-base
WORKDIR /overleaf
ARG NODE_VERSION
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
ENV COREPACK_HOME=/opt/corepack
RUN corepack enable && corepack install -g yarn@4.18.0
ENV COREPACK_ENABLE_NETWORK=0
COPY --parents libraries/*/package.json .yarn/patches/ services/*/package.json tools/migrations/package.json package.json yarn.lock .yarnrc.yml .pnp.register.mjs /overleaf/
COPY server-ce/genScript.js server-ce/services.js /overleaf/

# Production dependencies (pruned .yarn/cache + .pnp.cjs)
FROM deps-base AS deps-prod
ARG TARGETARCH
RUN --mount=type=cache,target=/root/.cache,id=server-ce-root-cache-$TARGETARCH,sharing=locked \
    --mount=type=cache,target=/root/.yarn/berry/cache,id=server-ce-yarn-cache-pnp-$TARGETARCH,sharing=locked \
    --mount=type=cache,target=/usr/local/share/.cache/yarn,id=server-ce-yarn-fallback-cache-$TARGETARCH,sharing=locked \
    --mount=type=tmpfs,target=/tmp node genScript install | bash

# Dev dependencies (runs in parallel with deps-prod; rebuilt only on lockfile/package.json change)
FROM deps-base AS deps-dev
ARG TARGETARCH
RUN --mount=type=cache,target=/root/.cache,id=server-ce-root-cache-$TARGETARCH,sharing=locked \
    --mount=type=cache,target=/root/.yarn/berry/cache,id=server-ce-yarn-cache-pnp-$TARGETARCH,sharing=locked \
    --mount=type=cache,target=/usr/local/share/.cache/yarn,id=server-ce-yarn-fallback-cache-$TARGETARCH,sharing=locked \
    --mount=type=tmpfs,target=/tmp node genScript install-dev | bash

# Pyodide wheels (rebuilt only when Pyodide version or extra packages change)
FROM deps-dev AS pyodide
COPY services/web/scripts/fetch-pyodide-packages.mjs services/web/scripts/pyodide-extra-packages.json /overleaf/services/web/scripts/
RUN --mount=type=tmpfs,target=/tmp node genScript pyodide | bash

# Web frontend webpack + pug precompile (100% cache hit on non-web service edits)
FROM deps-dev AS web-compile
ARG TARGETARCH
COPY --parents libraries/ services/web/ /overleaf/
RUN --mount=type=cache,target=/overleaf/services/web/.cache,id=server-ce-webpack-cache-$TARGETARCH,sharing=locked \
    --mount=type=tmpfs,target=/tmp node genScript compile-web | bash

# PhiTeX, matches server-ce/texlive/phitex/Dockerfile (UBUNTU=26.04) for registry cache sharing
FROM ubuntu:26.04 AS phitex
ADD https://github.com/accl-kaust/PhiTeX/releases/latest/download/SHA256SUMS /tmp/release
COPY server-ce/texlive/phitex/build.sh /tmp/build.sh
RUN sh /tmp/build.sh
COPY --chmod=755 server-ce/texlive/phitex/compile.sh server-ce/texlive/phitex/build-formats.sh /opt/phitex/

# Google Fonts download: matches server-ce/texlive/data/fonts/Dockerfile for registry cache sharing
FROM ubuntu:26.04 AS google-fonts-download
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl python3-fonttools
# A commit of https://github.com/google/fonts
ARG COMMIT=d50d12f162efc7bde4ce60f64b03949c56c9f317
RUN mkdir /tmp/google-fonts /google-fonts && \
    curl -fsSL --retry 5 --retry-all-errors "https://github.com/google/fonts/archive/$COMMIT.tar.gz" -o /tmp/google-fonts.tar.gz && \
    tar -xz -C /tmp/google-fonts --wildcards --wildcards-match-slash -f /tmp/google-fonts.tar.gz '*.ttf' && \
    rm /tmp/google-fonts.tar.gz && \
    find /tmp/google-fonts -name '*.ttf' -exec install -m644 -t /google-fonts {} +
COPY server-ce/texlive/data/fonts/make-static-fonts.py /tmp/make-static-fonts.py
RUN python3 /tmp/make-static-fonts.py /google-fonts

FROM scratch AS google-fonts
COPY --from=google-fonts-download /google-fonts /google-fonts

# TeX Live tlnet download: matches server-ce/texlive/data/tlnet/Dockerfile for registry cache sharing
FROM ubuntu:26.04 AS tlnet-download
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg python3 && \
    curl -fsSL --retry 5 --retry-all-errors https://tug.org/texlive/files/texlive.asc | gpg --batch --import
ARG YEAR=2026 TARGETARCH TEXLIVE_MIRROR
COPY server-ce/texlive/data/tlnet/fetch-tlnet.py server-ce/texlive/${YEAR}/tlnet.txt /
RUN --mount=type=cache,target=/cache,id=tlnet-$TARGETARCH \
    python3 /fetch-tlnet.py /tlnet.txt /tlnet /cache

FROM scratch AS tlnet
COPY --from=tlnet-download /tlnet /tlnet

# Typst download: matches server-ce/typst/Dockerfile typst-download stage for registry cache sharing
FROM ubuntu:26.04 AS typst-download
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates python3
COPY server-ce/typst/install-typst.py server-ce/typst/versions.txt /tmp/
RUN python3 /tmp/install-typst.py /tmp/versions.txt

# -----------------------------------------------------------
# Target: slim (Overleaf Slim Control Plane)
# -----------------------------------------------------------
FROM $OVERLEAF_BASE_TAG AS slim
ARG TARGETARCH
ARG NODE_VERSION

# Essential runtime dependencies for control plane (without monolithic TeX Live)
RUN --mount=type=cache,target=/var/cache/apt,id=apt-cache-$TARGETARCH,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,id=apt-lists-$TARGETARCH,sharing=locked \
    apt-get update && apt-get upgrade -y && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      git fontconfig pandoc zip python3 python3-pygments imagemagick ghostscript \
      librsvg2-bin make chktex lacheck fonts-liberation fonts-linuxlibertine fonts-wqy-zenhei && \
    # ImageMagick may read and write everything, such as PDF and EPS
    sed -i '/rights="none"/d' /etc/ImageMagick-*/policy.xml && \
    fc-cache -f -v

WORKDIR /overleaf
ENV COREPACK_HOME=/opt/corepack
ENV COREPACK_ENABLE_NETWORK=0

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
    fi && \
    corepack enable && \
    rm -rf /etc/sharelatex /var/lib/sharelatex /var/log/sharelatex && \
    mkdir -p /var/log/overleaf /var/lib/overleaf /etc/overleaf && \
    touch /etc/overleaf/site_status

# Shared app layers (identical across slim and full for GHCR blob deduplication)
COPY --link --from=curl-impersonate /usr/local/lib/curl-impersonate /usr/local/lib/curl-impersonate
COPY --link --from=deps-prod /opt/corepack /opt/corepack
COPY --link --from=deps-prod /overleaf /overleaf
COPY --link --from=web-compile /overleaf/services/web /overleaf/services/web
COPY --link --from=pyodide /overleaf/services/web/public/js/libs/pyodide /overleaf/services/web/public/js/libs/pyodide
COPY --link --parents --exclude=services/web libraries/ services/ tools/migrations/ /overleaf/
COPY --link server-ce/runit /etc/service
COPY --link server-ce/config/env.sh /etc/overleaf/env.sh
COPY --link server-ce/nginx/nginx.conf.template server-ce/nginx/git-bridge.conf.template server-ce/nginx/mcp.conf.template /etc/nginx/templates/
COPY --link server-ce/nginx/overleaf.conf server-ce/nginx/clsi-nginx.conf /etc/nginx/sites-enabled/
COPY --link --chmod=644 server-ce/logrotate/overleaf /etc/logrotate.d/overleaf
COPY --link server-ce/cron /overleaf/cron
COPY --link --chmod=600 server-ce/config/crontab-history server-ce/config/crontab-deletion /etc/cron.d/
COPY --link server-ce/init_scripts/ /etc/my_init.d/
COPY --link server-ce/init_preshutdown_scripts/ /etc/my_init.pre_shutdown.d/
COPY --link server-ce/config/settings.js /etc/overleaf/settings.js
COPY --link server-ce/config/production.json server-ce/config/custom-environment-variables.json /overleaf/services/history-v1/config/
COPY --link --chmod=755 server-ce/bin/grunt /usr/local/bin/grunt
COPY --link --chmod=755 server-ce/bin/flush-history-queues server-ce/bin/force-history-resyncs /overleaf/bin/

# Slim-only latexmkrc
COPY --link server-ce/config/latexmkrc /usr/local/share/latexmk/LatexMk

ENV NODE_OPTIONS="--require /overleaf/.pnp.cjs --import /overleaf/.pnp.register.mjs"
ENV SITE_MAINTENANCE_FILE="/etc/overleaf/site_status"
ENV OVERLEAF_CONFIG=/etc/overleaf/settings.js
ENV WEB_API_USER="overleaf"
ENV ADMIN_PRIVILEGE_AVAILABLE="true"
ENV OVERLEAF_APP_NAME="Overleaf Community Edition"
ENV OPTIMISE_PDF="true"
ENV REQ_VALIDATION_MODE=enforce-log
ENV KILL_PROCESS_TIMEOUT=55
ENV KILL_ALL_PROCESSES_TIMEOUT=55
ENV GRACEFUL_SHUTDOWN_DELAY_SECONDS=1
ENV NODE_ENV="production"
ENV LOG_LEVEL="info"

EXPOSE 80

ENTRYPOINT ["/sbin/my_init"]

# -----------------------------------------------------------
# Target: full (Overleaf Full Application - default target)
# -----------------------------------------------------------
FROM $OVERLEAF_BASE_TAG AS full
ARG TARGETARCH
ARG NODE_VERSION

# For compiles inside this image (SANDBOXED_COMPILES=false): system packages, with
# Microsoft core fonts (Arial, Times New Roman, ...)
RUN --mount=type=cache,target=/var/cache/apt,id=apt-cache-$TARGETARCH,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,id=apt-lists-$TARGETARCH,sharing=locked \
    echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections && \
    apt-get update && apt-get upgrade -y && \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      # Installing and building
      build-essential ca-certificates cmake curl gettext-base git gnupg make unzip wget xz-utils \
      # Used by the compiler and its log
      fontconfig locales net-tools procps strace time \
      # Images and other formats
      abcm2ps dot2tex ghostscript gnuplot-nox graphviz imagemagick inkscape librsvg2-bin lilypond optipng \
      pandoc plantuml poppler-utils qpdf \
      # Checking LaTeX
      chktex lacheck \
      # Java programs of TeX Live
      default-jre-headless \
      # Libraries of Asymptote and xindy
      libgl1 libglut3.12 libncurses6 libosmesa6 \
      # Perl programs of TeX Live
      libfile-homedir-perl libfont-ttf-perl libio-string-perl liblog-dispatch-perl liblog-log4perl-perl \
      libpdf-api2-perl libpdf-api2-xs-perl libunicode-linebreak-perl libwww-perl libyaml-tiny-perl \
      # Python
      python-is-python3 python3 python3-fonttools python3-jinja2 python3-matplotlib python3-numpy \
      python3-openpyxl python3-pandas python3-pil python3-pygments python3-scipy python3-seaborn \
      python3-simpy python3-sympy python3-tabulate \
      # Libraries of R packages
      coinor-libsymphony-dev jags libblas-dev libcairo2-dev libcurl4-openssl-dev libfftw3-dev \
      libfontconfig1-dev libfreetype-dev libfribidi-dev libgdal-dev libgeos-dev libglpk-dev libglu1-mesa libgmp-dev \
      libgsl-dev libharfbuzz-dev liblapack-dev libmagick++-dev libmpfr-dev libpcre2-dev libproj-dev \
      librsvg2-dev libssl-dev libudunits2-dev libuv1-dev libxml2-dev libxt-dev zlib1g-dev \
      # Fonts
      culmus fonts-crosextra-caladea fonts-crosextra-carlito fonts-dejavu-core fonts-freefont-ttf \
      fonts-liberation fonts-linuxlibertine fonts-noto-cjk fonts-noto-cjk-extra fonts-noto-color-emoji \
      fonts-noto-core fonts-wqy-zenhei t1-cyrillic ttf-mscorefonts-installer && \
    # ImageMagick may read and write everything, such as PDF and EPS
    sed -i '/rights="none"/d' /etc/ImageMagick-*/policy.xml && \
    if [ -e "/usr/lib/$(uname -m)-linux-gnu/libglut.so.3.12" ] && [ ! -e "/usr/lib/$(uname -m)-linux-gnu/libglut.so.3" ]; then \
      ln -s libglut.so.3.12 "/usr/lib/$(uname -m)-linux-gnu/libglut.so.3"; \
    fi

# TeX Live's latest year in full, from the packages of the tlnet stage, which
# fetch-tlnet.py has checked
RUN --mount=type=bind,from=tlnet,source=/tlnet,target=/tlnet \
    root=$(kpsewhich -var-value=TEXMFROOT) && \
    echo "shell_escape = t" >> "$root/texmf.cnf" && \
    tlmgr --verify-repo=none --repository /tlnet update --self --all && \
    tlmgr --verify-repo=none --repository /tlnet install scheme-full && \
    tlmgr option repository "$(cat /tlnet/repository)" && \
    # TeX Live 2026 lacks asymptote for arm64. A program and its modules must match, so both are of 2025
    if [ "$(basename "$root") $(dpkg --print-architecture)" = "2026 arm64" ]; then \
      rm -r "$root/texmf-dist/asymptote" && \
      for package in \
        asymptote:bd5f0eb58c63108c18e70f51d873f9573f2ffb0e47fe0cff8bd9f5b92ef3dff9 \
        asymptote.aarch64-linux:e44f0773b19c34aceaa1cd112e7a41422ebaa309487bb125647d15814704a925; do \
        curl -fsSL --retry 5 --retry-all-errors "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final/archive/${package%:*}.tar.xz" -o /tmp/asymptote.tar.xz && \
        echo "${package#*:}  /tmp/asymptote.tar.xz" | sha256sum -c - && \
        tar -xJ -C "$root" --exclude=tlpkg -f /tmp/asymptote.tar.xz && \
        rm /tmp/asymptote.tar.xz || exit 1; \
      done && \
      "$root/bin/aarch64-linux/asy" --version; \
    fi && \
    tlmgr path add

# R 4.6 and its packages, as in the TeX Live 2026 image. Ubuntu 26.04 has R 4.5.
# The packages of CRAN's own builds are signed with this key
ADD --chmod=644 --checksum=sha256:ffa734347fd95fd7393f575448ba5e52cf3137067db77224d4857863351e4e8f \
  https://cloud.r-project.org/bin/linux/ubuntu/marutter_pubkey.asc /etc/apt/keyrings/cran.asc
COPY server-ce/texlive/common/install-r-packages.R server-ce/texlive/base/26.04/r-packages.txt /tmp/
RUN --mount=type=cache,target=/var/cache/apt,id=apt-cache-$TARGETARCH,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,id=apt-lists-$TARGETARCH,sharing=locked \
    echo "deb [signed-by=/etc/apt/keyrings/cran.asc] https://cloud.r-project.org/bin/linux/ubuntu resolute-cran40/" \
      > /etc/apt/sources.list.d/cran.list && \
    printf 'Package: r-base-core r-base-dev r-recommended\nPin: version 4.6.2-3.2604.0\nPin-Priority: 1001\n' \
      > /etc/apt/preferences.d/cran && \
    apt-get update && \
    apt-get install -y --no-install-recommends r-base-core r-base-dev r-recommended && \
    Rscript /tmp/install-r-packages.R /tmp/r-packages.txt && \
    rm /tmp/install-r-packages.R /tmp/r-packages.txt

# Google Fonts. XeTeX cannot use variable fonts (09-texlive.conf hides them),
# so the variable ones that cover Vietnamese also get static Regular, Bold,
# Italic and Bold Italic copies
COPY --link --from=google-fonts /google-fonts /usr/share/fonts/truetype/google-fonts

# XeTeX font names, system fonts for LuaTeX, and prebuilt formats and font
# caches. The LuaTeX cache leaves the data volume, which would hide the
# prebuilt names database
ENV TEXMFVAR=/var/cache/texmf-var
COPY --link server-ce/texlive/common/09-texlive.conf /etc/fonts/conf.d/09-texlive.conf
COPY --link server-ce/texlive/common/texmf-local/ /usr/local/texlive/texmf-local/
RUN --mount=type=bind,source=server-ce/texlive/common/cache-fonts.sh,target=/tmp/cache-fonts.sh \
    root=$(kpsewhich -var-value=TEXMFROOT) && \
    echo "OSFONTDIR = /usr/share/fonts//" >> "$root/texmf.cnf" && \
    ln -sfn "$(basename "$root")" /usr/local/texlive/current && \
    mktexlsr /usr/local/texlive/texmf-local && \
    sh /tmp/cache-fonts.sh && \
    chown -R www-data:www-data "$TEXMFVAR"

# PhiTeX, a fifth compiler, as in the TeX Live images: server-ce/texlive/phitex
COPY --link --from=phitex /opt/phitex /opt/phitex
RUN /opt/phitex/build-formats.sh && \
    chown -R www-data:www-data /opt/phitex/cache

# Typst, a sixth compiler, for compiles without the image of server-ce/typst. It
# downloads the packages that a document needs, through HTTPS_PROXY if it is set
COPY --link --from=typst-download /usr/local/bin/typst* /usr/local/bin/
RUN install -d -o www-data -g www-data /var/www/.cache /var/www/.cache/typst

# Latexmkrc, chktex and knitr helpers, and minted config (read from the home
# of www-data, which runs compiles)
COPY --link server-ce/texlive/common/LatexMk /usr/local/share/latexmk/LatexMk
COPY --link --chmod=755 server-ce/texlive/common/run-chktex.sh server-ce/texlive/common/patchSynctex.R /usr/local/bin/
COPY --link server-ce/texlive/common/.latexminted_config /var/www/.latexminted_config

WORKDIR /overleaf
ENV COREPACK_HOME=/opt/corepack
ENV COREPACK_ENABLE_NETWORK=0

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
    fi && \
    corepack enable && \
    rm -rf /etc/sharelatex /var/lib/sharelatex /var/log/sharelatex && \
    mkdir -p /var/log/overleaf /var/lib/overleaf /etc/overleaf && \
    touch /etc/overleaf/site_status

# Shared app layers (identical across slim and full for GHCR blob deduplication)
COPY --link --from=curl-impersonate /usr/local/lib/curl-impersonate /usr/local/lib/curl-impersonate
COPY --link --from=deps-prod /opt/corepack /opt/corepack
COPY --link --from=deps-prod /overleaf /overleaf
COPY --link --from=web-compile /overleaf/services/web /overleaf/services/web
COPY --link --from=pyodide /overleaf/services/web/public/js/libs/pyodide /overleaf/services/web/public/js/libs/pyodide
COPY --link --parents --exclude=services/web libraries/ services/ tools/migrations/ /overleaf/
COPY --link server-ce/runit /etc/service
COPY --link server-ce/config/env.sh /etc/overleaf/env.sh
COPY --link server-ce/nginx/nginx.conf.template server-ce/nginx/git-bridge.conf.template server-ce/nginx/mcp.conf.template /etc/nginx/templates/
COPY --link server-ce/nginx/overleaf.conf server-ce/nginx/clsi-nginx.conf /etc/nginx/sites-enabled/
COPY --link --chmod=644 server-ce/logrotate/overleaf /etc/logrotate.d/overleaf
COPY --link server-ce/cron /overleaf/cron
COPY --link --chmod=600 server-ce/config/crontab-history server-ce/config/crontab-deletion /etc/cron.d/
COPY --link server-ce/init_scripts/ /etc/my_init.d/
COPY --link server-ce/init_preshutdown_scripts/ /etc/my_init.pre_shutdown.d/
COPY --link server-ce/config/settings.js /etc/overleaf/settings.js
COPY --link server-ce/config/production.json server-ce/config/custom-environment-variables.json /overleaf/services/history-v1/config/
COPY --link --chmod=755 server-ce/bin/grunt /usr/local/bin/grunt
COPY --link --chmod=755 server-ce/bin/flush-history-queues server-ce/bin/force-history-resyncs /overleaf/bin/

ENV NODE_OPTIONS="--require /overleaf/.pnp.cjs --import /overleaf/.pnp.register.mjs"
ENV SITE_MAINTENANCE_FILE="/etc/overleaf/site_status"
ENV OVERLEAF_CONFIG=/etc/overleaf/settings.js
ENV WEB_API_USER="overleaf"
ENV ADMIN_PRIVILEGE_AVAILABLE="true"
ENV OVERLEAF_APP_NAME="Overleaf Community Edition"
ENV OPTIMISE_PDF="true"
ENV REQ_VALIDATION_MODE=enforce-log
ENV KILL_PROCESS_TIMEOUT=55
ENV KILL_ALL_PROCESSES_TIMEOUT=55
ENV GRACEFUL_SHUTDOWN_DELAY_SECONDS=1
ENV NODE_ENV="production"
ENV LOG_LEVEL="info"

EXPOSE 80

ENTRYPOINT ["/sbin/my_init"]
