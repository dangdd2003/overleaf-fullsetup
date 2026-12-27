# Google Fonts in one layer, the same for every year. XeTeX cannot use variable
# fonts (common/09-texlive.conf hides them), so the variable ones that cover
# Vietnamese also get static Regular, Bold, Italic and Bold Italic copies
FROM ubuntu:26.04 AS download
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl python3-fonttools
# A commit of https://github.com/google/fonts
ARG COMMIT=d50d12f162efc7bde4ce60f64b03949c56c9f317
RUN mkdir /tmp/google-fonts /google-fonts && \
    curl -fsSL --retry 5 --retry-all-errors "https://github.com/google/fonts/archive/$COMMIT.tar.gz" -o /tmp/google-fonts.tar.gz && \
    tar -xz -C /tmp/google-fonts --wildcards --wildcards-match-slash -f /tmp/google-fonts.tar.gz '*.ttf' && \
    rm /tmp/google-fonts.tar.gz && \
    find /tmp/google-fonts -name '*.ttf' -exec install -m644 -t /google-fonts {} +
COPY data/fonts/make-static-fonts.py /tmp/make-static-fonts.py
RUN python3 /tmp/make-static-fonts.py /google-fonts

FROM scratch
COPY --from=download /google-fonts /google-fonts
