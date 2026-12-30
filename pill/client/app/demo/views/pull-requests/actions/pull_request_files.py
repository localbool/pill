# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""One pull request's files: their paths, figures and patches, for the View's Diff: 300 files and 900 KB at most.

Asked for as `{ "repo", "number" }` on stdin. Reads GitHub alone, with a read-only token (`GITHUB_TOKEN`), and only for a
repository the token was given. What it leaves out it says (`left_out`). What GitHub says is data: never run.
"""
import http.client
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

API = os.environ.get("GITHUB_API_URL", "https://api.github.com").rstrip("/")
READ_MOST = 32 * 1024 * 1024
REPO = re.compile(r"[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}")


def stop(why):
    """Ends the run with why, in words of ours: never the token, a header, or what GitHub sent back."""
    sys.exit(why)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect is never followed: the token would go with it."""

    def redirect_request(self, *_):
        return None


OPENER = urllib.request.build_opener(NoRedirect)


def api_url():
    at = urllib.parse.urlsplit(API)
    here = at.scheme == "http" and at.hostname in ("127.0.0.1", "localhost")
    if not (at.scheme == "https" or here) or not at.hostname or at.username or at.query or at.fragment:
        stop("GITHUB_API_URL is not an https address")
    return API


def github(path, body=None):
    token = os.environ.get("GITHUB_TOKEN", "")
    if not token or re.search(r"[^\x21-\x7e]", token):
        stop("no usable GITHUB_TOKEN was given")
    base = api_url()
    # An Enterprise Server keeps GraphQL beside its REST folder (/api/graphql, /api/v3).
    if path == "/graphql" and base.endswith("/api/v3"):
        base = base[: -len("/v3")]
    headers = {"Authorization": "Bearer " + token, "Accept": "application/vnd.github+json", "User-Agent": "pull-requests-view", "X-GitHub-Api-Version": "2022-11-28"}
    data = None if body is None else json.dumps(body).encode()
    if data is not None:
        headers["Content-Type"] = "application/json"
    try:
        with OPENER.open(urllib.request.Request(base + path, data=data, headers=headers), timeout=25) as got:
            raw = got.read(READ_MOST + 1)
    except urllib.error.HTTPError as err:
        said = {401: "GitHub refused the token", 403: "GitHub refused: the token may not read this, or its limit is spent", 404: "GitHub has no such thing for this token", 429: "GitHub's limit is spent"}
        why = said.get(err.code, "GitHub answered %d" % err.code)
    except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError):
        # Out of reach, or an answer cut off half way.
        why = "GitHub could not be reached"
    else:
        why = None
    if why:
        stop(why)
    if len(raw) > READ_MOST:
        stop("GitHub's answer is too large")
    try:
        return json.loads(raw)
    except ValueError:
        stop("GitHub's answer is not JSON")


def graphql(query, **variables):
    """What GitHub answers; a part the token may not read is null, and only an answer with nothing in it ends the run."""
    got = github("/graphql", {"query": query, "variables": variables})
    data = got.get("data") if isinstance(got, dict) else None
    if not isinstance(data, dict) or all(v is None for v in data.values()):
        kinds = sorted({str(e.get("type", "")) for e in (got.get("errors") or []) if isinstance(e, dict)}) if isinstance(got, dict) else []
        stop("GitHub answered no data" + (": " + ", ".join(k for k in kinds if re.fullmatch(r"[A-Z_]{1,40}", k)) if kinds else ""))
    return data


def nodes(of):
    return [n for n in ((of or {}).get("nodes") or []) if isinstance(n, dict)]


def named():
    """The repositories GITHUB_REPOS narrows this to (`owner/name`, commas between), or none: every one the token reads."""
    return {r.strip().lower() for r in os.environ.get("GITHUB_REPOS", "").split(",") if r.strip()}


REPOS = """query($after: String) { viewer { repositories(first: 100, after: $after, isArchived: false, orderBy: {field: PUSHED_AT, direction: DESC},
  affiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER], ownerAffiliations: [OWNER, COLLABORATOR, ORGANIZATION_MEMBER]) {
  pageInfo { hasNextPage endCursor } nodes { nameWithOwner isArchived %s } } } }"""


def repositories(more=""):
    """The repositories this token was given, newest push first, 300 at most: the only ones anything here is asked about."""
    out, after, only = [], None, named()
    for _ in range(3):
        page = ((graphql(REPOS % more, after=after).get("viewer") or {}).get("repositories")) or {}
        out += [r for r in nodes(page) if not r.get("isArchived") and REPO.fullmatch(str(r.get("nameWithOwner"))) and (not only or r["nameWithOwner"].lower() in only)]
        info = page.get("pageInfo") or {}
        after = info.get("endCursor")
        if not info.get("hasNextPage") or not after:
            break
    return out


def asked():
    """The pull request asked for: its repository only as the list of those the token was given has it."""
    try:
        args = json.load(sys.stdin)
    except ValueError:
        stop("the arguments are not JSON")
    repo, number = (args.get("repo"), args.get("number")) if isinstance(args, dict) else (None, None)
    if not isinstance(repo, str) or not REPO.fullmatch(repo) or isinstance(number, bool) or not isinstance(number, int) or not 0 < number < 2**31:
        stop("name a repository and a pull request's number")
    known = next((r["nameWithOwner"] for r in repositories() if r["nameWithOwner"].lower() == repo.lower()), None)
    if known is None:
        stop("that repository is not one this token was given")
    owner, name = known.split("/")
    return known, owner, name, number


FILES_MOST = 300
BYTES_MOST = 900_000
PAGE = 100

HEAD = "query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid changedFiles } } }"
STATUS = {"added": "added", "copied": "added", "removed": "removed", "renamed": "renamed"}


def main():
    repo, owner, name, number = asked()
    pr = (graphql(HEAD, owner=owner, name=name, number=number).get("repository") or {}).get("pullRequest")
    if not pr:
        stop("GitHub has no such pull request for this token")
    got = []
    for page in range(1, FILES_MOST // PAGE + 1):
        # Each part is one the token's own list gave, or a whole number.
        some = github("/repos/%s/%s/pulls/%d/files?per_page=%d&page=%d" % (urllib.parse.quote(owner, safe=""), urllib.parse.quote(name, safe=""), number, PAGE, page))
        if not isinstance(some, list):
            stop("GitHub's answer is not a list of files")
        got += [f for f in some if isinstance(f, dict)]
        if len(some) < PAGE:
            break
    total = max(len(got), pr.get("changedFiles") or 0)
    files, patches, room = [], 0, BYTES_MOST
    for f in got[:FILES_MOST]:
        one = {"path": str(f.get("filename") or "")[:1000], "status": STATUS.get(f.get("status"), "modified"), "additions": f.get("additions") or 0, "deletions": f.get("deletions") or 0}
        if one["status"] == "renamed" and f.get("previous_filename"):
            one["from"] = str(f["previous_filename"])[:1000]
        room -= len(json.dumps(one)) + 2
        if room < 0:
            break
        patch = f.get("patch")
        if isinstance(patch, str) and patch:
            size = len(json.dumps(patch)) + 11
            if size <= room:
                one["patch"] = patch
                room -= size
            else:
                patches += 1
        files.append(one)
    print(json.dumps({"repo": repo, "number": number, "head": pr.get("headRefOid"), "total": total, "files": files, "left_out": {"files": max(0, total - len(files)), "patches": patches}}))


if __name__ == "__main__":
    main()
