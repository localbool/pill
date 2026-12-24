#!/usr/bin/env bash
# Fetches one commit of origin's wip/<slug> (as wip-push.sh put it there)
# into a checkout and checks it out, detached: in a Boat sandbox's warm
# source, a Home Sandbox thread or a reviewer's clone. An incremental (or,
# in a new repository, depth-1) fetch of one branch, about a second, where a
# tar pack of the worktree over the Mac's pill-node link took minutes and
# could be lost on the way.
#
#   pill/scripts/wip-fetch.sh [options] <slug | wip/slug> [<sha>]
#
# <sha> is the commit the handoff named (wip-push.sh's last line). It must be
# the branch's tip or a commit under it; that exact commit is checked out. With
# none, the tip is.
#
#   -C, --dir <dir>   The checkout (default: the current folder's).
#   --init            <dir> is a source without .git (a warm sandbox's ~/pill,
#                     put there by `git archive` or a sandbox upload): make it a
#                     repository where it is, then fetch at depth 1 and check
#                     out over it. Nothing is moved (a sandbox's home is a
#                     lazily filled file system, ascii-lazyfs, where moving
#                     the warm target/ is a slow copy of all of it); a file
#                     whose content is the commit's is not written again, so
#                     it keeps its time and cargo its build of it. Refused
#                     for / and $HOME, and for a folder that does not
#                     already hold most of the commit's top-level entries
#                     (then the new .git is removed and nothing changes).
#                     So is checking out into any repository with no commit
#                     checked out yet, such as one a killed --init left.
#   --clean           Then delete the untracked files git does not ignore
#                     (a warm copy's files the commit no longer has).
#                     Ignored ones (target/, node_modules/) stay.
#   --remote <name>   Default origin. Added with --url when missing.
#   --url <url>       Default https://github.com/pill-tech/pill.git.
#   --depth <n>       Fetch at depth <n>. Default: 1 in a new or shallow
#                     repository, else the whole missing history.
#   --no-checkout     Fetch and check the commit; leave HEAD and files alone.
#   --force           Check out over uncommitted changes to tracked files,
#                     discarding them.
#
# Credentials: with GITHUB_TOKEN (or GH_TOKEN) set and an https://github.com
# remote, the token goes to git through its environment (GIT_CONFIG_*), never
# on a command line or into .git/config.
#
# Only refs/remotes/<remote>/wip/<slug> and HEAD (detached) change; no local
# branch does. On success the last line on stdout is `wip/<slug> <sha>`.
# Exit 2 for a refused name or a commit not on the branch. Runs under macOS's
# /bin/bash 3.2 too.
set -euo pipefail
# shellcheck disable=SC2034 # read by wip-common.sh
wip_prog=wip-fetch
here="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=wip-common.sh
. "$here/wip-common.sh"

dir=. init=0 clean=0 remote=origin url=https://github.com/pill-tech/pill.git
depth="" checkout=1 force=0 name="" want=""
while [ $# -gt 0 ]; do
  case "$1" in
    -C | --dir) [ $# -ge 2 ] || wip_die "$1 needs a folder"; dir="$2"; shift ;;
    --init) init=1 ;;
    --clean) clean=1 ;;
    --remote) [ $# -ge 2 ] || wip_die "--remote needs a name"; remote="$2"; shift ;;
    --url) [ $# -ge 2 ] || wip_die "--url needs a url"; url="$2"; shift ;;
    --depth) [ $# -ge 2 ] || wip_die "--depth needs a number"; depth="$2"; shift ;;
    --no-checkout) checkout=0 ;;
    --force) force=1 ;;
    -h | --help) sed -n '2,/^set -euo/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    -*) wip_die "unknown option $1" ;;
    *)
      if [ -z "$name" ]; then name="$1"
      elif [ -z "$want" ]; then want="$1"
      else wip_die "too many arguments ($1)"; fi ;;
  esac
  shift
done
[ -n "$name" ] || wip_die "usage: wip-fetch.sh [options] <slug> [<sha>] (--help)"
slug="$(wip_slug "$name")" || exit 2
case "$depth" in "" | [1-9] | [1-9][0-9] | [1-9][0-9][0-9] | [1-9][0-9][0-9][0-9]) ;; *) wip_die "--depth '$depth' is not a number from 1 to 9999" ;; esac
if [ -n "$want" ] && ! printf '%s' "$want" | LC_ALL=C grep -Eq '^[0-9a-f]{7,40}$'; then
  wip_die "'$want' is not a commit sha (7 to 40 lowercase hex digits)"
fi
[ -d "$dir" ] || wip_die "no folder $dir"
dir="$(cd "$dir" && pwd -P)"
start=$SECONDS

# The repository: the folder's own, or (--init) a new one made where it is.
new=0
top="$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null || true)"
if [ -n "$top" ]; then
  top="$(cd "$top" && pwd -P)"
  [ "$init" = 0 ] || [ "$top" = "$dir" ] || wip_die "--init: $dir is inside the checkout $top"
  dir="$top"
elif [ "$init" = 1 ]; then
  home="$(cd "${HOME:-/}" 2>/dev/null && pwd -P || true)"
  if [ "$dir" = / ] || [ "$dir" = "$home" ]; then
    wip_die "--init refused for $dir: name the warm source itself (-C ~/pill)"
  fi
  [ ! -e "$dir/.git" ] || wip_die "--init: $dir/.git is there but is no repository; refusing to touch it"
  git init -q "$dir"
  new=1
  # Until the end, a failure takes the new repository away again.
  finished=0
  trap '[ "$finished" = 1 ] || rm -rf "$dir/.git"' EXIT
else
  wip_die "$dir is not a git checkout (--init makes it one where it is)"
fi
g() { git -C "$dir" "$@"; }
if ! g remote get-url "$remote" >/dev/null 2>&1; then
  g remote add "$remote" "$url"
  wip_say "added remote $remote $url"
fi

# A token for github.com, through the environment only.
token="${GITHUB_TOKEN:-${GH_TOKEN:-}}"
case "$(g remote get-url "$remote")" in
  https://github.com/*)
    if [ -n "$token" ]; then
      n="${GIT_CONFIG_COUNT:-0}"
      export "GIT_CONFIG_KEY_$n=http.https://github.com/.extraheader"
      export "GIT_CONFIG_VALUE_$n=AUTHORIZATION: basic $(printf 'x-access-token:%s' "$token" | base64 | tr -d '\n')"
      export GIT_CONFIG_COUNT=$((n + 1))
    fi ;;
esac
unset token

if [ -z "$depth" ] && { [ "$new" = 1 ] || [ "$(g rev-parse --is-shallow-repository)" = true ]; }; then depth=1; fi
dargs=()
[ -z "$depth" ] || dargs=("--depth=$depth")

# The branch, into its remote-tracking ref only.
track="refs/remotes/$remote/wip/$slug"
g fetch --quiet --no-tags --no-write-fetch-head ${dargs[@]+"${dargs[@]}"} "$remote" "+refs/heads/wip/$slug:$track" ||
  wip_die "fetching wip/$slug from $remote failed (pushed? pill/scripts/wip-push.sh)"
tip="$(g rev-parse --verify "$track^{commit}")"

# The commit: the tip, or one under it.
sha="$tip"
if [ -n "$want" ] && [ "${tip#"$want"}" = "$tip" ]; then
  sha="$(g rev-parse --verify --quiet "$want^{commit}" 2>/dev/null || true)"
  if [ -z "$sha" ] && [ "${#want}" = 40 ]; then
    g fetch --quiet --no-tags --no-write-fetch-head ${dargs[@]+"${dargs[@]}"} "$remote" "$want" 2>/dev/null || true
    sha="$(g rev-parse --verify --quiet "$want^{commit}" 2>/dev/null || true)"
  fi
  [ -n "$sha" ] || wip_die "$want is not on wip/$slug (tip $tip)$([ "${#want}" = 40 ] || echo '; give the full 40-digit sha')"
  if ! g merge-base --is-ancestor "$sha" "$tip" 2>/dev/null; then
    # In a shallow repository the history between them may not be here yet.
    [ "$(g rev-parse --is-shallow-repository)" = true ] &&
      g fetch --quiet --no-tags --no-write-fetch-head --deepen=200 "$remote" "+refs/heads/wip/$slug:$track" 2>/dev/null || true
    g merge-base --is-ancestor "$sha" "$tip" 2>/dev/null ||
      wip_die "$sha is not on wip/$slug (tip $tip): refusing a commit the branch does not hold"
  fi
  wip_say "wip/$slug has moved on to $(g rev-parse --short "$tip"); checking out $(g rev-parse --short "$sha") as asked"
fi

# A folder with no history, made a repository here or left one by a killed
# --init (its trap never ran), must already be a copy of the source, most
# of the commit's top-level entries there, before anything in it is written
# or cleaned: never a home folder or some other tree.
unborn=0
if [ "$new" = 1 ] || ! g rev-parse --verify --quiet HEAD >/dev/null; then unborn=1; fi
if [ "$new" = 1 ] || { [ "$unborn" = 1 ] && [ "$checkout" = 1 ]; }; then
  total=0 present=0
  while IFS= read -r e; do
    [ -n "$e" ] || continue
    total=$((total + 1))
    if [ -e "$dir/$e" ] || [ -L "$dir/$e" ]; then present=$((present + 1)); fi
  done <<EOF
$(git -C "$dir" -c core.quotePath=false ls-tree --name-only "$sha")
EOF
  if [ $((present * 2)) -le "$total" ]; then
    if [ "$new" = 1 ]; then
      wip_die "--init refused: $dir holds $present of the $total top-level entries of $(g rev-parse --short "$sha"); it is not a copy of this source (the new .git is removed, nothing else changed)"
    fi
    wip_die "refused: $dir has a repository with no commit checked out (a killed --init?) and holds $present of the $total top-level entries of $(g rev-parse --short "$sha"); it is not a copy of this source (nothing changed; remove $dir/.git if it was left there by mistake)"
  fi
fi

if [ "$checkout" = 1 ]; then
  if [ "$unborn" = 1 ]; then
    # A source with no history: take the commit's tree as the index, let git
    # find which files already hold its content (they are left as they are),
    # then write only the rest. Untracked files stay.
    g update-ref --no-deref HEAD "$sha"
    g read-tree "$sha"
    g update-index -q --refresh >/dev/null || true
    g reset -q --hard "$sha"
  else
    if [ "$force" = 0 ] && { ! g diff --quiet || ! g diff --cached --quiet; }; then
      wip_die "uncommitted changes to tracked files in $dir (--force discards them): $(g status --porcelain --untracked-files=no | wip_first5)"
    fi
    if [ "$force" = 1 ]; then g checkout -q -f --detach "$sha"; else g checkout -q --detach "$sha"; fi
  fi
  [ "$clean" = 0 ] || g clean -fdq
  [ "$(g rev-parse HEAD)" = "$sha" ] || wip_die "HEAD is $(g rev-parse HEAD) after the checkout, not $sha"
fi
finished=1
wip_say "wip/$slug at $(g rev-parse --short "$sha") in $dir ($((SECONDS - start))s$([ "$checkout" = 1 ] && echo ', checked out' || echo ', not checked out'))"
echo "wip/$slug $sha"
