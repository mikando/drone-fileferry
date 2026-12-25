FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f AS base
COPY lib/ /opt/fileferry/lib/
USER node
WORKDIR /workspace

FROM base AS test
COPY tests/ /opt/fileferry/tests/
RUN node --test /opt/fileferry/tests/*.test.mjs

FROM base AS plugin
LABEL org.opencontainers.image.title="FileFerry for Drone and Harness CI" \
      org.opencontainers.image.source="https://github.com/mikando/drone-fileferry" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="1.0.0"
ENTRYPOINT ["node", "/opt/fileferry/lib/main.mjs"]
