# TeX Live 2026 on Ubuntu 26.04. Build with docker-bake.hcl, which gives it
# base (base.Dockerfile) and tlnet (the packages that tlnet.txt says)

# TeX Live 2026 has no Asymptote for arm64. A program and its modules must
# match, so both are of 2025
FROM scratch AS extra-amd64
FROM scratch AS extra-arm64
ADD --checksum=sha256:bd5f0eb58c63108c18e70f51d873f9573f2ffb0e47fe0cff8bd9f5b92ef3dff9 \
  https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final/archive/asymptote.tar.xz /
ADD --checksum=sha256:e44f0773b19c34aceaa1cd112e7a41422ebaa309487bb125647d15814704a925 \
  https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final/archive/asymptote.aarch64-linux.tar.xz /
FROM extra-${TARGETARCH} AS extra

# PhiTeX, compiled on the base of this year, with its libraries: phitex/README.md
FROM base AS phitex
# This file changes with each release, and so ends the cache of the build
ADD https://github.com/accl-kaust/PhiTeX/releases/latest/download/SHA256SUMS /tmp/release
COPY phitex/build.sh /tmp/build.sh
RUN sh /tmp/build.sh
COPY --chmod=755 phitex/compile.sh phitex/build-formats.sh /opt/phitex/

FROM base

# install-texlive.sh links the programs of this architecture here
ENV PATH=/usr/local/texlive/bin:$PATH

# 1. TeX Live
ARG TARGETARCH
RUN --mount=type=bind,from=tlnet,source=/tlnet,target=/tlnet \
    --mount=type=bind,from=extra,target=/extra \
    --mount=type=bind,source=common,target=/common \
    sh /common/install-texlive.sh 2026 scheme-full && \
    if [ "$TARGETARCH" = arm64 ]; then \
      rm -r /usr/local/texlive/2026/texmf-dist/asymptote && \
      for package in /extra/*.tar.xz; do \
        tar -xJf "$package" -C /usr/local/texlive/2026 --exclude=tlpkg || exit 1; \
      done; \
    fi && \
    asy --version

# 2. Formats and font caches, so a compile builds none of them
COPY common/09-texlive.conf /etc/fonts/conf.d/09-texlive.conf
RUN --mount=type=bind,source=common/cache-fonts.sh,target=/cache-fonts.sh \
    sh /cache-fonts.sh && \
    chown -R tex:tex "$TEXMFVAR"

# 3. Small files that change more often come last
# Packages TeX Live lacks: Vietnamese for biblatex and glossaries, and the
# Vietnamese exam packages (ex_test, tkz-tab-vn)
COPY common/texmf-local/ /usr/local/texlive/texmf-local/
RUN mktexlsr /usr/local/texlive/texmf-local
# Overleaf's latexmk setup: chktex, knitr, glossaries, qpdf post-processing
COPY common/LatexMk /usr/local/share/latexmk/LatexMk
COPY --chmod=755 common/run-chktex.sh common/patchSynctex.R /usr/local/bin/
# minted reads this from $HOME. It lets a project have a .latexminted_config of
# its own, e.g. for a lexer
COPY --chown=tex:tex common/.latexminted_config /tmp/.latexminted_config

# The init process of the container, which starts all compiles: compiler-init/README.md
RUN --mount=type=bind,source=compiler-init/src,target=/src sh /src/build.sh
# A fifth compiler: phitex/README.md
COPY --from=phitex --chown=tex:tex /opt/phitex /opt/phitex

USER tex
WORKDIR /compile
RUN /opt/phitex/build-formats.sh

# 4. An image that cannot compile is not published
RUN --mount=type=bind,source=test,target=/test sh /test/test-compile.sh && python3 /test/test-compiler-init.py
