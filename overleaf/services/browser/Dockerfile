# AI Browser: Google Chrome on Xvfb, driven by Patchright, for AI Assist web_fetch.
ARG NODE_VERSION=24.20.0
FROM node:${NODE_VERSION}-bookworm-slim

ENV NODE_ENV=production \
    HOME=/tmp/home

WORKDIR /app

# Xvfb gives headed Chrome a screen; tini reaps Chrome's child processes.
# uid 1001 owns profiles written by earlier images, so old volumes stay writable.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates xvfb tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --gid 1001 browser \
 && useradd --uid 1001 --gid 1001 --no-create-home --shell /usr/sbin/nologin browser \
 && mkdir -p /data/profile \
 && chown browser:browser /data/profile

# Patchright installs Chrome with curl; curl, npm and yarn are then removed so
# the image has no download tool. google-chrome --version checks Chrome survived.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts \
 && ./node_modules/.bin/patchright install --with-deps chrome \
 && apt-get purge -y curl \
 && google-chrome --version \
 && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /opt/yarn-* \
      /var/lib/apt/lists/* /tmp/* /root/.cache /root/.npm

COPY *.mjs ./

USER browser
VOLUME ["/data/profile"]
EXPOSE 3000
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "server.mjs"]
