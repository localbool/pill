#!/usr/bin/env bash
# Deletes origin's wip/<slug> branches whose work is on main: the merge
# train runs it after each push to main; anyone may run it any time.
#
#   pill/scripts/wip-prune.sh [--dry-run] [--remote <name>] [--main <branch>] [<slug>...]
#
# A wip branch is merged when its tip is on main (a merge or a fast-forward),
# or when every commit of it not on main has a commit of the same change on
# main (`git cherry`: a rebase onto main, or a cherry-pick). A branch with
# anything else is kept, however old. With slugs, only those branches are
# looked at.
#
# Only refs/heads/wip/* are ever deleted, each with a lease on the commit
# that was judged merged: a branch pushed to again since is kept. Nothing is
# deleted when main cannot be fetched. Prints `deleted wip/<slug> <sha>`
# (or `would delete` with --dry-run) and `kept wip/<slug> <sha> <why>` on
# stdout. A branch that could not be judged (git merge-base or git cherry
# failed, or listed nothing) is kept and named on stderr too. Exit 0 when
# every branch was judged and every deletion asked for went through, 1 when
# the remote refused one, 2 for a usage error or a failed fetch, else 3 when
# a branch could not be judged (the rest are still deleted). Runs under
# macOS's /bin/bash 3.2 too.
#
# Deleted here, outside Pill: the hub's push ledger still holds a wip branch
# it pushed as live until it sees it gone. After a run that deleted any,
# stderr names the call that has it see them at once from a Pill thread
# (`git_remote_refs {"kind":"heads","prefix":"wip/","repo":"<owner>/<name>"}`,
# the repository read from the remote's address, never its credentials:
# a project with several repositories needs it named; the call keeps each
# branch it pushed and origin no longer has as deleted); otherwise its next
# branch listing or deletion does. Plain git alone: no hub tool needed.
set -euo pipefail
# shellcheck disable=SC2034 # read by wip-common.sh
wip_prog=wip-prune
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=wip-common.sh
. "$here/wip-common.sh"

remote=origin main=main dry=0 slugs=()
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run | -n) dry=1 ;;
    --remote) [ $# -ge 2 ] || wip_die "--remote needs a name"; remote="$2"; shift ;;
    --main) [ $# -ge 2 ] || wip_die "--main needs a branch"; main="$2"; shift ;;
    -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    -*) wip_die "unknown option $1" ;;
    *) s="$(wip_slug "$1")" || exit 2; slugs+=("$s") ;;
  esac
  shift
done
git rev-parse --git-dir >/dev/null 2>&1 || wip_die "not in a git checkout"
git remote get-url "$remote" >/dev/null 2>&1 || wip_die "no remote '$remote'"

# main and every wip branch, as the remote has them now, into a namespace
# of this run's own (the remote-tracking refs of the checkout are not
# touched, nor are another run's refs beside it).
ns="refs/wip-prune/$$"
drop_ns() { git for-each-ref --format='%(refname)' "$ns/" | while read -r r; do git update-ref -d "$r"; done; }
drop_ns
trap drop_ns EXIT
# A run killed before its trap left refs/wip-prune/<pid>/ behind: dropped
# once that process is gone (kill -0 says no such process; a live one, or
# one of another user, keeps its refs). Each ref only while it still points
# where it was seen, so a ref a new run has just written stays.
git for-each-ref --format='%(refname) %(objectname)' refs/wip-prune/ | while read -r r v; do
  pid="${r#refs/wip-prune/}" pid="${pid%%/*}"
  case "$pid" in "" | *[!0-9]*) continue ;; esac
  [ "refs/wip-prune/$pid" != "$ns" ] || continue
  case "$(LC_ALL=C kill -0 "$pid" 2>&1)" in
    *"No such process"* | *"no such process"*) git update-ref -d "$r" "$v" 2>/dev/null || true ;;
  esac
done
git fetch --quiet --no-tags --no-write-fetch-head "$remote" "+refs/heads/$main:$ns/main" "+refs/heads/wip/*:$ns/wip/*" ||
  wip_die "fetching $remote $main and wip/* failed; nothing deleted"
mainsha="$(git rev-parse --verify "$ns/main^{commit}")" || wip_die "$remote has no $main"

leases=() dels=() names=() unjudged=()
while read -r ref sha; do
  [ -n "$ref" ] || continue
  slug="${ref#"$ns/wip/"}"
  if [ "${#slugs[@]}" -gt 0 ]; then
    hit=0
    for s in "${slugs[@]}"; do [ "$s" = "$slug" ] && hit=1; done
    [ "$hit" = 1 ] || continue
  fi
  why="" left=""
  set +e
  git merge-base --is-ancestor "$sha" "$mainsha"
  rc=$?
  set -e
  if [ "$rc" = 0 ]; then
    why="on $main"
  elif [ "$rc" != 1 ]; then
    echo "kept wip/$slug $sha (git merge-base failed)"
    unjudged+=("wip/$slug")
    continue
  else
    # Its own statement: a failed cherry must keep the branch, never read
    # as nothing left to merge.
    if ! cherry="$(git cherry "$mainsha" "$sha")"; then
      echo "kept wip/$slug $sha (git cherry failed)"
      unjudged+=("wip/$slug")
      continue
    fi
    left="$(printf '%s\n' "$cherry" | awk '/^\+ / { n++ } END { print n + 0 }')"
    if [ "$left" = 0 ]; then
      if [ -z "$cherry" ]; then
        echo "kept wip/$slug $sha (git cherry listed no commits)"
        unjudged+=("wip/$slug")
        continue
      fi
      why="rebased onto $main"
    fi
  fi
  if [ -z "$why" ]; then
    echo "kept wip/$slug $sha not merged ($left commit(s) not on $main)"
    continue
  fi
  leases+=("--force-with-lease=refs/heads/wip/$slug:$sha")
  dels+=(":refs/heads/wip/$slug")
  names+=("wip/$slug $sha ($why)")
done <<EOF
$(git for-each-ref --format='%(refname) %(objectname)' "$ns/wip/")
EOF

# 3 when a branch could not be judged: the merge train must see a git that
# keeps failing, not read it as nothing merged.
judged=0
if [ "${#unjudged[@]}" -gt 0 ]; then
  wip_say "${#unjudged[@]} wip branch(es) on $remote could not be judged and were kept: $(printf '%s\n' "${unjudged[@]}" | wip_first5)"
  judged=3
fi
if [ "${#dels[@]}" = 0 ]; then
  wip_say "no merged wip branches on $remote"
  exit "$judged"
fi
if [ "$dry" = 1 ]; then
  for n in "${names[@]}"; do echo "would delete $n"; done
  exit "$judged"
fi
set +e
out="$(git push --porcelain "${leases[@]}" "$remote" "${dels[@]}" 2>&1)"
code=$?
set -e
failed=0 gone=0
for n in "${names[@]}"; do
  ref="refs/heads/${n%% *}"
  # Exact fields of the porcelain line (flag TAB from:to TAB summary): a slug
  # with a dot, or one another starts with, matches only itself.
  if printf '%s\n' "$out" | awk -F '\t' -v r=":$ref" '$1 == "-" && $2 == r { f = 1 } END { exit !f }'; then
    echo "deleted $n"
    gone=$((gone + 1))
    git update-ref -d "refs/remotes/$remote/${n%% *}" 2>/dev/null || true
  else
    echo "kept ${n%% (*} refused: $(printf '%s\n' "$out" | awk -F '\t' -v r=":$ref" '$2 == r && !p { print; p = 1 }')"
    failed=1
  fi
done
[ "$code" = 0 ] || [ "$failed" = 1 ] || wip_say "git push exited $code: $out"
# Pill's push ledger sees them gone on its next branch listing: named here so
# the merge train has it now.
if [ "$gone" != 0 ]; then
  repo="$(wip_repo_of "$(git remote get-url "$remote" 2>/dev/null)")"
  call='{"kind":"heads","prefix":"wip/"}'
  [ -z "$repo" ] || call='{"kind":"heads","prefix":"wip/","repo":"'"$repo"'"}'
  wip_say "$gone wip branch(es) deleted outside Pill: from a Pill thread, run git_remote_refs $call so the hub's push ledger keeps them as deleted now"
fi
[ "$failed" = 1 ] || failed="$judged"
exit "$failed"
