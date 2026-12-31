# System packages, fonts and R 4.6 on Ubuntu 26.04, for TeX Live 2026

FROM ubuntu:26.04

ENV DEBIAN_FRONTEND=noninteractive
ENV LANG=en_US.UTF-8 LANGUAGE=en_US:en LC_ALL=en_US.UTF-8
# LuaTeX writes its font caches here
ENV HOME=/tmp TEXMFVAR=/tmp/texmf-var

# The compile user is uid 1000, as in the Overleaf images
RUN userdel -r ubuntu && \
    useradd -u 1000 -d /tmp -s /bin/bash tex && \
    install -d -o tex -g tex /compile

# Ubuntu 26.04 has R 4.5. The packages of CRAN's own builds are signed with this key
ADD --chmod=644 --checksum=sha256:ffa734347fd95fd7393f575448ba5e52cf3137067db77224d4857863351e4e8f \
  https://cloud.r-project.org/bin/linux/ubuntu/marutter_pubkey.asc /etc/apt/keyrings/cran.asc

# 1. System packages
RUN --mount=type=bind,source=base/26.04/apt.txt,target=/apt.txt \
    apt-get update && \
    apt-get upgrade -y && \
    apt-get install -y --no-install-recommends $(sed 's/#.*//' /apt.txt) && \
    # Compiles are sandboxed: ImageMagick may read and write everything, such as PDF and EPS
    sed -i '/rights="none"/d' /etc/ImageMagick-*/policy.xml && \
    locale-gen en_US.UTF-8 && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# The plantuml package of TeX Live needs a newer PlantUML than Ubuntu's
ADD --chmod=644 --checksum=sha256:e9bc9e6b2eb715e8c0c929f3dcb5fc1923be13f37599b09c293c66d354e88686 \
  https://github.com/plantuml/plantuml/releases/download/v1.2026.10/plantuml-1.2026.10.jar /usr/share/plantuml/plantuml.jar

# 2. Fonts: every font package of Ubuntu, as Overleaf's list of supported fonts
# has them, and the Microsoft core fonts (Arial, Times New Roman, ...). Left out:
# those that download when installed, and YOzFont (1 GB of handwriting)
RUN echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections && \
    apt-get update && \
    fonts=$(apt-cache search --names-only '^fonts-' | awk '{ print $1 }' | \
      grep -vE '^fonts-(mathematica|ubuntu-classic|.*-docs?|yozvox-.*)$') && \
    apt-get install -y --no-install-recommends \
      $fonts culmus fonts-culmus-fancy gsfonts t1-cyrillic ttf-bitstream-vera ttf-mscorefonts-installer && \
    test -e /usr/share/fonts/truetype/msttcorefonts/Arial.ttf && \
    apt-get clean && rm -rf /var/lib/apt/lists/*
COPY --link --from=fonts /google-fonts /usr/share/fonts/truetype/google-fonts

# 3. R
RUN --mount=type=bind,source=common/install-r-packages.R,target=/install-r-packages.R \
    --mount=type=bind,source=base/26.04/r-packages.txt,target=/r-packages.txt \
    echo "deb [signed-by=/etc/apt/keyrings/cran.asc] https://cloud.r-project.org/bin/linux/ubuntu resolute-cran40/" \
      > /etc/apt/sources.list.d/cran.list && \
    printf 'Package: r-base-core r-base-dev r-recommended\nPin: version 4.6.2-3.2604.0\nPin-Priority: 1001\n' \
      > /etc/apt/preferences.d/cran && \
    apt-get update && \
    apt-get install -y --no-install-recommends r-base-core r-base-dev r-recommended && \
    apt-get clean && rm -rf /var/lib/apt/lists/* && \
    Rscript /install-r-packages.R /r-packages.txt
