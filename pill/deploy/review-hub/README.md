# Review hub (App Store & Google Play review)

One `pill-hub` of made-up data that Apple and Google reviewers pair the Pill app with, run in Cloudflare
Containers behind a Worker. Reviewers open one link (or scan its QR code) on each device, hours or days apart,
and are in at once: no live approval, no empty screens.

**Not deployed by anything here.** Deploying is the owner's call (the steps below).

## What it is

| Part | File | What it does |
| --- | --- | --- |
| Hub review mode | `crates/hub/src/config.rs`, `crates/record/src/reduce/places.rs` | `PILL_HUB_REVIEW_MODE=1` (exactly `1`/`true`/`yes`/`on`) gives the hub one **reviewer link**: multi-use, 1–90 days, revocable, each screen paired at once as **App Review**, a member who is no owner. Off on every other hub, where that link is refused, and revoked at start with every device it paired. Ending the link (rotation, an owner's revoke, review mode off) revokes the devices it paired too. Reference: the project wiki's places spec, "Reviewer links". |
| Image | `Dockerfile` | `linux/amd64`. Builds `pill-hub`, the stand-in node and the web app, then seeds the realistic workspace at build (`hub/seed.mjs`): projects, threads, discussions, Inbox asks and notices, deliverables, wiki, routines. All of it is made up (`client/app/demo/realistic.mjs`). |
| Container start | `hub/serve.mjs` | Moves the token to `<hub>/review-token` (0600) and out of the environment. Starts the hub in review mode on `0.0.0.0:8080`, with the stand-in node that answers each turn a reviewer starts (`client/app/demo/run.mjs` in its container mode: **no owner device, no page server of its own, no demo seats**). Sets the hub's address. |
| Worker | `src/index.ts`, `wrangler.toml` | One Durable Object (`ctx.container`) starts the container on the first request and waits for `/healthz`. It passes HTTP through and the hub's WebSocket feed both ways. It tells Cloudflare `SLEEP_AFTER_MINUTES` (`setInactivityTimeout`, at most 360) at every start, and stops the container after that long with no request and no screen connected (scale to zero). Each address (`CF-Connecting-IP`) may open 20 feed lines a minute; the hub counts pairing tries per token. The container has no internet. Nothing starts until `REVIEW_HUB_URL` is set. |
| Link helper | `pair-link.mjs` | Prints the reviewer link and its QR code on the owner's machine. |

The consumer app is unchanged: there is no Demo button. Reviewers use the same pairing link flow as everyone.

## Two ways to reach it

**A. Direct (recommended, used here).** The hub's own https address (`https://review-hub.pill.dev`, a Worker
custom domain). The link is `https://review-hub.pill.dev/#k=hpk_…&t=pd_…`; the app's pairing accepts it as
pasted text or as a QR code. Nothing to keep running: a cold start begins at the first request, and the
container sleeps again when idle. No egress, no relay.

**B. Through pill.link.** `workspace.set_connection {"relay": true}` makes `https://pill.link/pair/<hub>#k=…&t=…`
links. That needs `enableInternet: true` and a container that never sleeps: nothing wakes a sleeping container
when a screen dials pill.link. It costs more and adds a dependency, so it is not set up here.

## Deploy (owner)

1. Pick the address and set it in `wrangler.toml`: `routes = [{ pattern = "review-hub.pill.dev", custom_domain = true }]`
   and `REVIEW_HUB_URL = "https://review-hub.pill.dev"` (required: until it is set, the Worker starts nothing).
2. Make the token and keep it (it is the link):
   `printf 'pd_%s' "$(openssl rand -hex 24)" > ~/.config/pill/review-token`
3. `npm ci`, then `npx wrangler secret put PILL_HUB_REVIEW_TOKEN < ~/.config/pill/review-token`
4. `npx wrangler deploy` (Docker must be running: wrangler builds the image from `pill/`).
5. `node pair-link.mjs https://review-hub.pill.dev --token-file ~/.config/pill/review-token` prints the link
   and its QR code (`review-link.png` beside `pair-link.mjs`, with `qrencode` installed). Put both in App Store Connect's and Play
   Console's review notes.

Settings in `wrangler.toml` `[vars]`: `PILL_HUB_REVIEW_DAYS` (90), `PILL_HUB_REVIEW_MAX_USES` (50),
`PILL_HUB_REVIEW_MEMBER` (`App Review`), `SLEEP_AFTER_MINUTES` (30, at most 360; raise it to 360 while a review is
under way).

Optional, at the zone: a Cloudflare rate-limiting rule on the hub's address (for example 60 requests a minute per
IP) adds a bound before the Worker runs at all. The Worker's own per-address limit applies either way.

**Rotate or revoke:** put a new token (step 3) and redeploy. The old link is revoked at the hub's next start.
Taking the Worker down ends it too.

## What a reviewer sees after the container sleeps

Each cold start begins from the image: the seeded workspace as built, with no devices paired before. So a
device paired earlier is signed out after the container has slept. Opening the same link again pairs it at
once, because the token comes from the Worker secret and does not change. Write that in the review notes, and
raise `SLEEP_AFTER_MINUTES` (up to 360, six hours) while a review is under way. Anything a reviewer changed is gone at the next cold
start, which keeps the hub clean.

## Checks

From this folder: `npm ci && npm run check && npm test`. From `pill/`:
`docker build --platform linux/amd64 -f deploy/review-hub/Dockerfile -t pill-review-hub .`, then
`docker run --rm -p 8080:8080 -e PILL_HUB_REVIEW_TOKEN=pd_… pill-review-hub` and open `http://localhost:8080`.
Rust: `cargo nextest run -p pill-record --test places -E 'test(/^places::/)'` and `cargo nextest run -p pill-hub --test nodes -E 'test(/^places::/)'`.
