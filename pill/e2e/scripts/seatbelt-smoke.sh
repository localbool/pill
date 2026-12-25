# shellcheck shell=bash
# Sourced by the two Mac routes of the integration connect matrix
# (release-connect-matrix-gate.sh, integration-matrix-macos.sh), never run by
# itself. The live Seatbelt smoke: the node's own test that a proxied
# ImageMagick run, held by the real /usr/bin/sandbox-exec, reads its strict
# policy.xml and nothing beside it.
#
#   seatbelt_smoke PILL_DIR TARGET_DIR LOG
#
# Runs it in release, building into TARGET_DIR (the matrix's own build, so
# little is compiled twice), its output in LOG. Returns 0 only when the test
# says it ran confined: a test that was skipped, renamed or never started fails.
# Off a Mac it fails at once: the same test passes on Linux, held by Landlock,
# which says nothing of Seatbelt.

SEATBELT_SMOKE_TEST=integrations::tests::a_confined_imagemagick_run_reads_its_policy_and_nothing_beside_it

# Whether a log says the one test ran, held in the OS's sandbox: the test
# itself passes, saying so, on a machine that cannot hold a run.
seatbelt_smoke_ok() {
  grep -qF 'a_confined_imagemagick_run: confinable() = true' "$1" &&
    grep -qF 'a_confined_imagemagick_run: ran confined, exit Some(0)' "$1" &&
    grep -q '^test result: ok\. 1 passed' "$1"
}

seatbelt_smoke() {
  if [ "$(uname -s)" != Darwin ]; then
    echo "the Seatbelt smoke runs on a Mac alone; uname says $(uname -s)" >"$3"
    return 1
  fi
  (
    cd "$1" &&
      PATH="${CARGO_HOME:-$HOME/.cargo}/bin:$PATH" CARGO_TARGET_DIR="$2" cargo test --release --locked --manifest-path crates/node/Cargo.toml --lib \
        "$SEATBELT_SMOKE_TEST" -- --exact --nocapture
  ) >"$3" 2>&1 && seatbelt_smoke_ok "$3"
}
