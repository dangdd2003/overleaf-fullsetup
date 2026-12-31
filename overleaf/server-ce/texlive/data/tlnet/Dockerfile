# The TeX Live packages of one year in one layer, for one architecture. An
# install mounts them, so it needs no TeX Live server and gives the same result
# each time. <year>/tlnet.txt says which packages
FROM ubuntu:26.04 AS download
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates curl gnupg python3 && \
    curl -fsSL --retry 5 --retry-all-errors https://tug.org/texlive/files/texlive.asc | gpg --batch --import
ARG YEAR TARGETARCH TEXLIVE_MIRROR
COPY data/tlnet/fetch-tlnet.py ${YEAR}/tlnet.txt /
RUN --mount=type=cache,target=/cache,id=tlnet-$TARGETARCH \
    python3 /fetch-tlnet.py /tlnet.txt /tlnet /cache

FROM scratch
COPY --from=download /tlnet /tlnet
