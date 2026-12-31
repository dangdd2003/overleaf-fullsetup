# System packages, fonts and R 4.3 on Ubuntu 24.04, for TeX Live 2024 and 2025

FROM ubuntu:24.04

ENV DEBIAN_FRONTEND=noninteractive
ENV LANG=en_US.UTF-8 LANGUAGE=en_US:en LC_ALL=en_US.UTF-8
# LuaTeX writes its font caches here
ENV HOME=/tmp TEXMFVAR=/tmp/texmf-var

# The compile user is uid 1000, as in the Overleaf images
RUN userdel -r ubuntu && \
    useradd -u 1000 -d /tmp -s /bin/bash tex && \
    install -d -o tex -g tex /compile

# 1. System packages
RUN --mount=type=bind,source=base/24.04/apt.txt,target=/apt.txt \
    apt-get update && \
    apt-get upgrade -y && \
    apt-get install -y --no-install-recommends $(sed 's/#.*//' /apt.txt) && \
    locale-gen en_US.UTF-8 && \
    # Asymptote loads libglut.so.3, which Ubuntu 24.04 names libglut.so.3.12
    ln -s libglut.so.3.12 "/usr/lib/$(uname -m)-linux-gnu/libglut.so.3" && \
    # Compiles are sandboxed: ImageMagick may read and write everything, such as PDF and EPS
    sed -i '/rights="none"/d' /etc/ImageMagick-*/policy.xml && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# The plantuml package of TeX Live needs a newer PlantUML than Ubuntu's
ADD --chmod=644 --checksum=sha256:b88519d2f37c089a470ee7044ec011a72d130e70a61f7fcaa424179f1c1f4641 \
  https://github.com/plantuml/plantuml/releases/download/v1.2024.8/plantuml-1.2024.8.jar /usr/share/plantuml/plantuml.jar

# 2. Fonts: every font package of Ubuntu, as Overleaf's list of supported fonts
# has them, and the Microsoft core fonts (Arial, Times New Roman, ...). Left out:
# those that download when installed, and YOzFont (1 GB of handwriting)
RUN echo "ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true" | debconf-set-selections && \
    apt-get update && \
    fonts=$(apt-cache search --names-only '^fonts-' | awk '{ print $1 }' | \
      grep -vE '^fonts-(mathematica|ubuntu-classic|.*-docs?|yozvox-.*)$') && \
    apt-get install -y --no-install-recommends \
      $fonts culmus culmus-fancy gsfonts t1-cyrillic ttf-bitstream-vera ttf-mscorefonts-installer && \
    test -e /usr/share/fonts/truetype/msttcorefonts/Arial.ttf && \
    apt-get clean && rm -rf /var/lib/apt/lists/*
COPY --link --from=fonts /google-fonts /usr/share/fonts/truetype/google-fonts

# 3. R
RUN --mount=type=bind,source=common/install-r-packages.R,target=/install-r-packages.R \
    --mount=type=bind,source=base/24.04/r-packages.txt,target=/r-packages.txt \
    apt-get update && \
    apt-get install -y --no-install-recommends r-base-core r-base-dev r-recommended && \
    apt-get clean && rm -rf /var/lib/apt/lists/* && \
    Rscript /install-r-packages.R /r-packages.txt
