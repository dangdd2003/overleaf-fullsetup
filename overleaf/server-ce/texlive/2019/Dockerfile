# TeX Live 2019 on Ubuntu 20.04. Build with docker-bake.hcl, which gives it
# base (base.Dockerfile) and tlnet (the packages that tlnet.txt says)

# The Asymptote of 2019 for arm64 needs GLEW 2.0, which Ubuntu 20.04 lacks. A
# program and its modules must match, so both are of 2020
FROM scratch AS extra-amd64
FROM scratch AS extra-arm64
ADD --checksum=sha256:7f5fb1a8da90287378515083411e78b08b99202c3969398c8b8bdd4442db3349 \
  https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2020/tlnet-final/archive/asymptote.tar.xz /
ADD --checksum=sha256:5b8f26491e04c7e0e192342ad2e04060d2462a14373841a7349a7a01e927295b \
  https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2020/tlnet-final/archive/asymptote.aarch64-linux.tar.xz /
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

# 1. TeX Live. For arm64 it lacks biber, and its Asymptote was built with
# readline 7, which Ubuntu lacks
ARG TARGETARCH
RUN --mount=type=bind,from=tlnet,source=/tlnet,target=/tlnet \
    --mount=type=bind,from=extra,target=/extra \
    --mount=type=bind,source=common,target=/common \
    sh /common/install-texlive.sh 2019 scheme-full && \
    if [ "$TARGETARCH" = arm64 ]; then \
      sh /common/install-biber.sh && \
      ln -s libreadline.so.8 /lib/aarch64-linux-gnu/libreadline.so.7 && \
      rm -r /usr/local/texlive/2019/texmf-dist/asymptote && \
      for package in /extra/*.tar.xz; do \
        tar -xJf "$package" -C /usr/local/texlive/2019 --exclude=tlpkg || exit 1; \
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
# Vietnamese exam packages (tkz-tab-vn). ex_test needs LaTeX 2020-10 or later
COPY common/texmf-local/ /usr/local/texlive/texmf-local/
RUN rm -r /usr/local/texlive/texmf-local/tex/latex/ex_test && \
    mktexlsr /usr/local/texlive/texmf-local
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
RUN --mount=type=bind,source=test,target=/test sh /test/test-compile.sh && python3 /test/test-compiler-init.py full
