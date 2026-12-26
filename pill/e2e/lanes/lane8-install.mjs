// Lane 8: the install scripts' supply chain (spec 19, 5.2). A release signed
// by the real pill-release with its test keys, on a file:// mirror in the
// sandbox, installed by the real pill/scripts/install.sh (and install.ps1
// under pwsh) into a stand-in home:
//
//   happy-path            installs, self-checks, records manifest_seq
//   tampered-tarball      a flipped or appended byte: refused, nothing written
//   wrong-key             signed by a key the root does not name: refused
//   edited-after-signing  one field changed after the signature: refused
//   missing-signature     no .sig: refused
//   downgrade             refused; taken with --allow-downgrade / PILL_ALLOW_DOWNGRADE=1
//   expired               past expires_at: refused
//   stale-seq             a lower manifest_seq, or another manifest under the same: refused
//   pinned-sha256         PILL_SHA256 mismatch refused, match taken
//   pinned-version        PILL_VERSION installs that release; a swapped manifest refused
//   lying-binary          a pill whose --version is not the manifest's: never moved in
//   insecure-mirror       an http:// mirror: refused
//   cli-only              --cli-only, --non-interactive: the programs alone (install.sh)
//   desktop               --desktop: the desktop app, held to the same manifest (install.sh)
//   no-desktop            a release with no desktop app: refused (install.sh)
//   real-pill             the real pill (crates/plugin) shipped, installed, self-checked
//   truncated             install.sh cut short anywhere runs nothing
//
// And the keys baked into both scripts are `pill-release allowed-signers`'.

import { CASES, SH_CASES, checkBakedKeys, findPwsh, locatePillBin, locateReleaseBin, realPillCase, truncatedInstallRunsNothing } from "../lib/install.mjs";

export const id = 8;
export const name = "Install";

export function plan(ctx, lane) {
  lane.plan("baked-keys", "install.sh and install.ps1 bake pill-release allowed-signers");
  for (const c of Object.keys(CASES)) lane.plan(`install.sh:${c}`, "a file:// mirror signed with the test keys");
  for (const c of Object.keys(SH_CASES)) lane.plan(`install.sh:${c}`, "what install.sh alone installs, from the same mirror");
  lane.plan("install.sh:real-pill", "the pill crates/plugin builds, installed and self-checked");
  lane.plan("install.sh:truncated", "install.sh cut short anywhere runs nothing");
  lane.plan("install.ps1", "the same cases under pwsh, when it is installed");
}

export async function run(ctx, lane) {
  const releaseBin = locateReleaseBin(ctx.env ?? process.env, ctx.bins?.dir ?? null);
  if (!releaseBin) {
    lane.skip("pill-release", "skipped_no_pill_release", "build it: cargo build --release -p pill-release (or set PILL_RELEASE_BIN)");
    return;
  }
  lane.metric("pillRelease", releaseBin);
  await lane.check("baked-keys", () => {
    const counts = checkBakedKeys(releaseBin);
    return `${Object.values(counts).join(" and ")} keys baked, the root's`;
  });
  for (const [c, fn] of Object.entries(CASES)) {
    if (ctx.isAborted?.()) return;
    await lane.check(`install.sh:${c}`, () => fn("sh", ctx.sandbox.dir("lane8", "sh", c), releaseBin));
  }
  for (const [c, fn] of Object.entries(SH_CASES)) {
    if (ctx.isAborted?.()) return;
    await lane.check(`install.sh:${c}`, () => fn(ctx.sandbox.dir("lane8", "sh", c), releaseBin));
  }
  const realPill = locatePillBin(ctx.env ?? process.env, ctx.bins?.dir ?? null);
  if (realPill.bin) {
    lane.metric("pill", realPill.bin);
    await lane.check("install.sh:real-pill", () => realPillCase("sh", ctx.sandbox.dir("lane8", "sh", "real-pill"), releaseBin, realPill.bin));
  } else {
    lane.skip("install.sh:real-pill", "skipped_no_pill", realPill.why);
  }
  await lane.check("install.sh:truncated", () => truncatedInstallRunsNothing(ctx.sandbox.dir("lane8", "sh", "truncated")));
  const pwsh = findPwsh();
  if (!pwsh) {
    lane.skip("install.ps1", "skipped_no_pwsh", "pwsh is not installed: offbox-verify.sh install sets one up (PILL_E2E_PWSH=1)");
    return;
  }
  lane.metric("pwsh", pwsh);
  for (const [c, fn] of Object.entries(CASES)) {
    if (ctx.isAborted?.()) return;
    await lane.check(`install.ps1:${c}`, () => fn("ps1", ctx.sandbox.dir("lane8", "ps1", c), releaseBin));
  }
}
