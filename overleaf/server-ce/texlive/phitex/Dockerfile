ARG UBUNTU=26.04
FROM ubuntu:${UBUNTU} AS phitex
ADD https://github.com/accl-kaust/PhiTeX/releases/latest/download/SHA256SUMS /tmp/release
COPY phitex/build.sh /tmp/build.sh
RUN sh /tmp/build.sh
COPY --chmod=755 phitex/compile.sh phitex/build-formats.sh /opt/phitex/

FROM scratch
COPY --from=phitex /opt/phitex /opt/phitex
