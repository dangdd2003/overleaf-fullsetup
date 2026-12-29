# A small TeX Live 2026 for tests: the basic scheme and a few packages, without
# R and most fonts. Build with docker-bake.hcl

# The init process of the container, which starts all compiles: compiler-init/README.md
FROM ubuntu:26.04 AS compiler-init
RUN apt-get update && apt-get install -y --no-install-recommends gcc libc6-dev
RUN --mount=type=bind,source=compiler-init/src,target=/src sh /src/build.sh

# PhiTeX, compiled on the Ubuntu of this image: phitex/README.md
FROM ubuntu:26.04 AS phitex
# This file changes with each release, and so ends the cache of the build
ADD https://github.com/accl-kaust/PhiTeX/releases/latest/download/SHA256SUMS /tmp/release
COPY phitex/build.sh /tmp/build.sh
RUN sh /tmp/build.sh
COPY --chmod=755 phitex/compile.sh phitex/build-formats.sh /opt/phitex/

FROM ubuntu:26.04

ENV DEBIAN_FRONTEND=noninteractive
ENV LANG=en_US.UTF-8 LANGUAGE=en_US:en LC_ALL=en_US.UTF-8
ENV HOME=/tmp TEXMFVAR=/tmp/texmf-var
# install-texlive.sh links the programs of this architecture here
ENV PATH=/usr/local/texlive/bin:$PATH

RUN userdel -r ubuntu && \
    useradd -u 1000 -d /tmp -s /bin/bash tex && \
    install -d -o tex -g tex /compile

RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      ca-certificates \
      chktex \
      curl \
      fontconfig \
      fonts-liberation \
      ghostscript \
      locales \
      perl \
      python-is-python3 \
      python3 \
      python3-pygments \
      qpdf \
      time \
      xz-utils \
      zip && \
    locale-gen en_US.UTF-8 && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

RUN --mount=type=bind,from=tlnet,source=/tlnet,target=/tlnet \
    --mount=type=bind,source=common,target=/common \
    sh /common/install-texlive.sh 2026 scheme-basic \
      biber \
      biblatex \
      dvisvgm \
      etoolbox \
      fontspec \
      kastrup \
      latexmk \
      luacode \
      luatexbase \
      luaxml \
      make4ht \
      minted \
      pygmentex \
      synctex \
      tex4ebook \
      tex4ht \
      texcount \
      unicode-math \
      xetex && \
    kpsewhich article.cls amsmath.sty graphicx.sty hyperref.sty \
      fontspec.sty unicode-math.sty minted.sty biblatex.sty

COPY common/09-texlive.conf /etc/fonts/conf.d/09-texlive.conf
RUN fc-cache -f && \
    TEXMFCACHE=$TEXMFVAR luaotfload-tool --update && \
    chown -R tex:tex "$TEXMFVAR"

# Overleaf's latexmk setup: chktex, glossaries, qpdf post-processing
COPY common/LatexMk /usr/local/share/latexmk/LatexMk
COPY --chmod=755 common/run-chktex.sh common/patchSynctex.R /usr/local/bin/
COPY --chown=tex:tex common/.latexminted_config /tmp/.latexminted_config
COPY --from=compiler-init /compiler-init /compiler-init
COPY --from=phitex --chown=tex:tex /opt/phitex /opt/phitex

USER tex
WORKDIR /compile
RUN /opt/phitex/build-formats.sh

# An image that cannot compile is not published
RUN --mount=type=bind,source=test,target=/test sh /test/test-slim.sh && python3 /test/test-compiler-init.py
