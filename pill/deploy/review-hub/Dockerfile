# syntax=docker/dockerfile:1.7
#
# The review hub: one pill-hub of made-up data for App Store and Google Play
# reviewers, run in Cloudflare Containers behind the Worker in this folder
# (README.md). Every name, address and number in it is made up
# (client/app/demo/realistic.mjs); no real workspace, key or account is in it.
#
# Built from pill/ (the context), for linux/amd64 (Cloudflare Containers'
# platform):
#
#   docker build --platform linux/amd64 -f deploy/review-hub/Dockerfile -t pill-review-hub .
#
# Stages:
#   rust   pill-hub and the stand-in node that tells the demo's turns
#   app    the web client the hub serves (client/app/dist)
#   seed   the realistic workspace, seeded once through the hub's own program
#          (deploy/review-hub/hub/seed.mjs), so a cold start seeds nothing
#   final  node + the two programs + the seeded folder; starts in review
#          mode (deploy/review-hub/hub/serve.mjs)
#
# The reviewer link's token is never in the image: the Worker passes it at
# start (PILL_HUB_REVIEW_TOKEN, a Worker secret), and serve.mjs moves it to a
# file of its owner's alone before the hub starts.

ARG RUST_VERSION=1.100.1
ARG NODE_VERSION=24.22.3

# ---------------------------------------------------------------- rust
FROM --platform=linux/amd64 rust:${RUST_VERSION}-bookworm AS rust
WORKDIR /src/pill
COPY . .
# No .git in the context: the commit, when the builder names it.
ARG PILL_GIT_SHA=""
# Cargo's jobs, held to the builder's memory (a release build of pill-hub at
# one job per CPU can exhaust 8 GiB): empty is cargo's own default.
ARG CARGO_BUILD_JOBS=""
# `release` for the image that is deployed; `dev` (no debug info) builds in
# about half the time, for a check of the image's other stages alone.
ARG CARGO_PROFILE=release
ENV PILL_GIT_SHA=${PILL_GIT_SHA} CARGO_TERM_COLOR=never CARGO_INCREMENTAL=0
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/pill/target,sharing=locked \
    if [ -n "$CARGO_BUILD_JOBS" ]; then export CARGO_BUILD_JOBS; else unset CARGO_BUILD_JOBS; fi \
 && case "$CARGO_PROFILE" in release) built=release ;; dev) built=debug ;; *) echo "CARGO_PROFILE is release or dev" >&2; exit 1 ;; esac \
 && CARGO_PROFILE_DEV_DEBUG=0 cargo build --profile "$CARGO_PROFILE" --locked -p pill-hub --bin pill-hub -p pill-sync --example stand_in_node \
 && mkdir -p /out/target/release/examples \
 && cp "target/$built/pill-hub" /out/target/release/pill-hub \
 && cp "target/$built/examples/stand_in_node" /out/target/release/examples/stand_in_node

# ----------------------------------------------------------------- app
FROM --platform=linux/amd64 node:${NODE_VERSION}-bookworm-slim AS app
WORKDIR /src/pill
COPY . .
RUN npm --prefix client/sync ci --ignore-scripts --no-audit --no-fund \
 && npm --prefix client/app ci --ignore-scripts --no-audit --no-fund \
 && npm --prefix client/app run build \
 && test -f client/app/dist/index.html

# ---------------------------------------------------------------- base
# What both the seed and the final image run: node, git (the demo's changes
# folder), the two programs, and the demo's own scripts and fixtures at the
# paths client/app/demo/run.mjs reads them from (/opt/pill is pill/).
FROM --platform=linux/amd64 node:${NODE_VERSION}-bookworm-slim AS base
RUN apt-get update -qq \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends git ca-certificates tini \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/pill
COPY --from=rust /out/target target
COPY client/app/package.json client/app/package.json
COPY client/app/demo client/app/demo
COPY client/app/src/design client/app/src/design
COPY crates/plugin/tests/fixtures/webhook-channel crates/plugin/tests/fixtures/webhook-channel
COPY --from=app /src/pill/client/app/dist /opt/pill/app
COPY deploy/review-hub/hub /opt/review-hub
# Readable by everyone, whatever modes the files had in the context: the final
# image runs as `node`, the seed as root.
RUN chmod -R a+rX /opt/pill /opt/review-hub
ENV PILL_REVIEW_DIR=/data PILL_REVIEW_APP=/opt/pill/app PILL_REVIEW_RUN=/opt/pill/client/app/demo/run.mjs

# ---------------------------------------------------------------- seed
FROM base AS seed
# The realistic workspace (client/app/demo/realistic.mjs) on the lean one, at
# production density: projects, threads, discussions, Inbox asks and
# notices, deliverables, wiki, routines. The same every build.
RUN node /opt/review-hub/seed.mjs

# --------------------------------------------------------------- final
FROM base AS final
COPY --from=seed --chown=node:node /data /data
USER node
# Screens reach the hub here (the Worker's port); nothing else is reachable.
EXPOSE 8080
ENV PILL_HUB_REVIEW_MODE=1
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "/opt/review-hub/serve.mjs"]
