# Typst for SANDBOXED_COMPILES=true, apart from the TeX Live images: every
# stable release from 0.8.0 on (versions.txt), the first that can download its
# packages through a proxy, and fonts. clsi connects its containers to the
# packages of Typst Universe: services/clsi/app/js/TypstProxy.js
#
#   docker build -t dangdoan2003/typst -f overleaf/server-ce/typst/Dockerfile overleaf/server-ce
#
# For a new release, add it to versions.txt and to typstVersions in web's
# config/settings.defaults.js. Keep the others: projects name them

# The init process of the container: texlive/compiler-init/README.md
FROM ubuntu:26.04 AS compiler-init
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates gcc libc6-dev
RUN --mount=type=bind,source=texlive/compiler-init/src,target=/src sh /src/build.sh

# Typst download: matches server-ce/Dockerfile typst-download stage for registry cache sharing
FROM ubuntu:26.04 AS typst-download
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates python3
COPY typst/install-typst.py typst/versions.txt /tmp/
RUN python3 /tmp/install-typst.py /tmp/versions.txt

FROM typst-download AS typst-split
RUN mkdir /typst-old && cd /usr/local/bin && \
    mv typst-0.[89].* typst-0.1[0-4].* /typst-old/

# Google Fonts that Typst templates and Vietnamese documents ask for, all with
# complete Vietnamese. Typst before 0.15 cannot use variable fonts, so those are
# replaced by static Regular, Bold, Italic and Bold Italic copies, as in the TeX
# Live images
FROM ubuntu:26.04 AS fonts
RUN apt-get update && \
    apt-get install -y --no-install-recommends ca-certificates git python3-fonttools
# The commit of texlive/data/fonts/Dockerfile. Only these folders are downloaded
ARG COMMIT=d50d12f162efc7bde4ce60f64b03949c56c9f317
RUN git init -q /tmp/google-fonts && cd /tmp/google-fonts && \
    git remote add origin https://github.com/google/fonts && \
    git sparse-checkout set \
      apache/robotoslab \
      ofl/arimo \
      ofl/barlow \
      ofl/bevietnampro \
      ofl/cascadiacode \
      ofl/crimsonpro \
      ofl/dancingscript \
      ofl/firasans \
      ofl/gentiumplus \
      ofl/ibmplexmono \
      ofl/ibmplexsans \
      ofl/ibmplexserif \
      ofl/lexend \
      ofl/literata \
      ofl/lora \
      ofl/manrope \
      ofl/merriweather \
      ofl/nunito \
      ofl/nunitosans \
      ofl/oswald \
      ofl/patrickhand \
      ofl/playfairdisplay \
      ofl/plusjakartasans \
      ofl/quicksand \
      ofl/raleway \
      ofl/robotomono \
      ofl/sourcecodepro \
      ofl/sourceserif4 \
      ofl/spectral \
      ofl/tinos \
      ofl/worksans && \
    git fetch -q --depth 1 --filter=blob:none origin "$COMMIT" && \
    git checkout -q FETCH_HEAD && \
    mkdir /fonts && \
    find apache ofl -name '*.ttf' -exec install -m644 -t /fonts {} +
RUN --mount=type=bind,source=texlive/data/fonts/make-static-fonts.py,target=/make-static-fonts.py \
    python3 /make-static-fonts.py /fonts && \
    find /fonts -name '*[[]*' -delete
# The math font that goes with Fira Sans, e.g. in slides
ADD --chmod=644 --checksum=sha256:2028cbd3dd4d8c0cf1608520eb4759956a83a67931d7b6d8e7c313520186e35b \
    https://github.com/firamath/firamath/releases/download/v0.3.4/FiraMath-Regular.otf /fonts/

FROM ubuntu:26.04

# clsi runs the container as tex, or as TEXLIVE_IMAGE_USER, as in the TeX Live
# images. The packages that all projects share are in a volume: a new one gets
# the owner of the folder here, and only tex writes to it
RUN userdel -r ubuntu && \
    useradd -u 1000 -d /tmp -s /bin/bash tex && \
    install -d -o tex -g tex /compile /tmp/.local/share/typst/packages

# Fonts that Typst templates ask for, and Noto for all scripts. Not all fonts of
# the TeX Live images: Typst reads every font at the start of a compile, which
# would take over a second. A project can bring its own. Typst before 0.14 finds
# them only with fontconfig-config
RUN export DEBIAN_FRONTEND=noninteractive && \
    echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections && \
    apt-get update && \
    apt-get upgrade -y && \
    apt-get install -y --no-install-recommends \
      fontconfig-config \
      fonts-adobe-sourcesans3 \
      fonts-crosextra-caladea \
      fonts-crosextra-carlito \
      fonts-dejavu-core \
      fonts-ebgaramond \
      fonts-firacode \
      fonts-font-awesome \
      fonts-inter \
      fonts-jetbrains-mono \
      fonts-lato \
      fonts-liberation \
      fonts-linuxlibertine \
      fonts-lmodern \
      fonts-montserrat \
      fonts-noto-cjk \
      fonts-noto-color-emoji \
      fonts-noto-core \
      fonts-oflb-asana-math \
      fonts-open-sans \
      fonts-roboto-unhinted \
      fonts-stix \
      fonts-texgyre \
      fonts-texgyre-math \
      ca-certificates \
      socat \
      ttf-mscorefonts-installer && \
    test -e /usr/share/fonts/truetype/msttcorefonts/Arial.ttf && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

COPY --link --from=fonts /fonts /usr/share/fonts/truetype/google-fonts
COPY --link --from=compiler-init /compiler-init/compiler-init /compiler-init/compiler-init
# The releases that stay as they are have a layer of their own, so an update of
# the image does not download them again. With --link, neither does one after a
# change of the layers above
COPY --link --from=typst-split /typst-old/ /usr/local/bin/
COPY --link --from=typst-split /usr/local/bin/ /usr/local/bin/

ENV HOME=/tmp

USER tex
WORKDIR /compile

# An image that cannot compile, or has not all versions, is not published
RUN --mount=type=bind,source=typst/test-compile.sh,target=/test-compile.sh \
    --mount=type=bind,source=typst/versions.txt,target=/versions.txt \
    sh /test-compile.sh /versions.txt
