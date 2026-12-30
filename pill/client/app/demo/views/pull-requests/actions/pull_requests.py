# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Every open pull request the token can read, and those merged or closed in the last 7 days: the `pull_requests` dataset.

Reads GitHub's GraphQL alone, with a read-only token (`GITHUB_TOKEN`), and writes nothing anywhere. `GITHUB_REPOS`
narrows it to some repositories; `GITHUB_API_URL` names an Enterprise Server. What GitHub says is data: it is passed on
as JSON text, never run, and never a path or an address asked next.
"""
import base64
import concurrent.futures
import datetime
import http.client
import json
import os
import re
import sys
import time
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
  totalCount pageInfo { hasNextPage endCursor } nodes { nameWithOwner isArchived %s } } } }"""


def repositories(more=""):
    """The repositories this token was given, newest push first, 300 at most, and how many more there are."""
    out, after, only, seen, total = [], None, named(), 0, 0
    for _ in range(3):
        page = ((graphql(REPOS % more, after=after).get("viewer") or {}).get("repositories")) or {}
        seen += len(nodes(page))
        total = page.get("totalCount") or 0
        out += [r for r in nodes(page) if not r.get("isArchived") and REPO.fullmatch(str(r.get("nameWithOwner"))) and (not only or r["nameWithOwner"].lower() in only)]
        info = page.get("pageInfo") or {}
        after = info.get("endCursor")
        if not info.get("hasNextPage") or not after:
            break
    return out, max(0, total - seen)


WEEK = 7 * 24 * 3600
ENDED_MOST = 30
FACES_MOST = 24
FACE_BYTES = 16 * 1024
OUT_MOST = 1000 * 1000

PULL = """number title isDraft state url headRefName baseRefName headRefOid additions deletions changedFiles updatedAt mergedAt closedAt
  reviewDecision mergeable mergeStateStatus reviewRequests(first: 1) { totalCount } latestOpinionatedReviews(first: 20) { nodes { state } }
  author { __typename login avatarUrl(size: 40) ... on User { name } }
  commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 1) {
    checkRunCountsByState { count state } statusContextCountsByState { count state } } } } } }"""
OPEN = "query($owner: String!, $name: String!, $after: String) { repository(owner: $owner, name: $name) { pullRequests(states: OPEN, first: 50, after: $after, orderBy: {field: UPDATED_AT, direction: DESC}) { totalCount pageInfo { hasNextPage endCursor } nodes { " + PULL + " } } } }"
ENDED = "query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { pullRequests(states: [MERGED, CLOSED], first: 30, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { " + PULL + " } } } }"

CHECK = {
    "SUCCESS": "passed", "NEUTRAL": "passed", "COMPLETED": "passed", "SKIPPED": "skipped", "STALE": "skipped", "CANCELLED": "cancelled",
    "IN_PROGRESS": "running", "PENDING": "queued", "QUEUED": "queued", "WAITING": "queued", "EXPECTED": "queued",
}


def ms(when):
    if not when:
        return None
    return int(datetime.datetime.fromisoformat(str(when).replace("Z", "+00:00")).timestamp() * 1000)


def checks(pr):
    out = dict.fromkeys(["failed", "running", "queued", "passed", "cancelled", "skipped"], 0)
    for commit in nodes(pr.get("commits")):
        contexts = (((commit.get("commit") or {}).get("statusCheckRollup") or {}).get("contexts")) or {}
        for one in (contexts.get("checkRunCountsByState") or []) + (contexts.get("statusContextCountsByState") or []):
            # A commit status that is out is at work, where a check run says which it is; any state not named here failed.
            state = CHECK.get(one.get("state"), "failed")
            out[state] += int(one.get("count") or 0)
    return out


def review(pr):
    said = {"APPROVED": "approved", "CHANGES_REQUESTED": "changes", "REVIEW_REQUIRED": "waiting"}.get(pr.get("reviewDecision"))
    if said:
        return said
    states = {r.get("state") for r in nodes(pr.get("latestOpinionatedReviews"))}
    if "CHANGES_REQUESTED" in states:
        return "changes"
    if ((pr.get("reviewRequests") or {}).get("totalCount") or 0) > 0:
        return "waiting"
    return "approved" if "APPROVED" in states else "none"


def merge(pr):
    if pr.get("mergeable") == "CONFLICTING" or pr.get("mergeStateStatus") == "DIRTY":
        return "conflict"
    if pr.get("mergeStateStatus") == "BEHIND":
        return "behind"
    # Kept from merging by a rule of the repository's: a check it requires is missing, or a review.
    if pr.get("mergeStateStatus") == "BLOCKED":
        return "blocked"
    return "clean" if pr.get("mergeable") == "MERGEABLE" else "unknown"


def row(repo, pr, people):
    author = pr.get("author") or {}
    login = str(author.get("login") or "ghost")
    people.setdefault(login, {"name": str(author.get("name") or login)[:80], "bot": author.get("__typename") == "Bot", "face": author.get("avatarUrl")})
    state = {"MERGED": "merged", "CLOSED": "closed"}.get(pr.get("state")) or ("draft" if pr.get("isDraft") else "open")
    return {
        "repo": repo, "number": pr["number"], "title": str(pr.get("title") or "")[:300], "author": login,
        "branch": str(pr.get("headRefName") or "")[:255], "base": str(pr.get("baseRefName") or "")[:255], "head": pr.get("headRefOid"),
        "state": state, "at": ms(pr.get("mergedAt") or pr.get("closedAt") or pr.get("updatedAt")),
        "additions": pr.get("additions") or 0, "deletions": pr.get("deletions") or 0, "files": pr.get("changedFiles") or 0,
        "checks": checks(pr), "review": review(pr), "merge": merge(pr), "url": pr.get("url"),
    }


def face(url):
    """A person's picture as a `data:` address, fetched without the token and only from where GitHub keeps them."""
    at = urllib.parse.urlsplit(str(url or ""))
    if at.scheme != "https" or at.netloc != "avatars.githubusercontent.com":
        return None
    try:
        with OPENER.open(urllib.request.Request(at.geturl(), headers={"User-Agent": "pull-requests-view"}), timeout=5) as got:
            raw = got.read(FACE_BYTES + 1)
    except (urllib.error.URLError, http.client.HTTPException, OSError, ValueError):
        return None
    kind = "png" if raw.startswith(b"\x89PNG\r\n\x1a\n") else "jpeg" if raw.startswith(b"\xff\xd8\xff") else None
    return "data:image/%s;base64,%s" % (kind, base64.b64encode(raw).decode()) if kind and len(raw) <= FACE_BYTES else None


def open_ones(repo):
    """A repository's open pull requests, 500 at most, and how many more there are."""
    owner, name = repo.split("/")
    out, after, total = [], None, 0
    while len(out) < 500:
        page = ((graphql(OPEN, owner=owner, name=name, after=after).get("repository") or {}).get("pullRequests")) or {}
        out += nodes(page)
        total = page.get("totalCount") or 0
        info = page.get("pageInfo") or {}
        after = info.get("endCursor")
        if not info.get("hasNextPage") or not after:
            break
    return out, max(0, total - len(out))


def ended_ones(repo):
    owner, name = repo.split("/")
    return nodes((graphql(ENDED, owner=owner, name=name).get("repository") or {}).get("pullRequests"))


def main():
    now = int(time.time() * 1000)
    since = now - WEEK * 1000
    listed, repos_left = repositories("open: pullRequests(states: OPEN) { totalCount } ended: pullRequests(states: [MERGED, CLOSED], first: 1, orderBy: {field: UPDATED_AT, direction: DESC}) { nodes { updatedAt } }")
    names = [r["nameWithOwner"] for r in listed]
    with_open = [r["nameWithOwner"] for r in listed if ((r.get("open") or {}).get("totalCount") or 0) > 0]
    with_ended = [r["nameWithOwner"] for r in listed if any((ms(n.get("updatedAt")) or 0) >= since for n in nodes(r.get("ended")))]
    people = {}
    with concurrent.futures.ThreadPoolExecutor(6) as pool:
        found = list(zip(with_open, pool.map(open_ones, with_open)))
        opened = [row(repo, pr, people) for repo, (prs, _) in found for pr in prs]
        prs_left = sum(more for _, (_, more) in found)
        ended = [row(repo, pr, people) for repo, prs in zip(with_ended, pool.map(ended_ones, with_ended)) for pr in prs]
        ended = sorted((p for p in ended if (p["at"] or 0) >= since), key=lambda p: -p["at"])[:ENDED_MOST]
        prs = sorted(opened, key=lambda p: -(p["at"] or 0)) + ended
        shown = list(dict.fromkeys(p["author"] for p in prs))
        faces = dict(zip(shown[:FACES_MOST], pool.map(lambda login: face(people[login]["face"]), shown[:FACES_MOST])))
    tails = [n.split("/")[1].lower() for n in names]
    out = {
        "at": now,
        "repos": [{"name": n, "short": n if tails.count(t) > 1 else n.split("/")[1]} for n, t in zip(names, tails)],
        "people": {login: {"name": people[login]["name"], "bot": people[login]["bot"], **({"image": faces[login]} if faces.get(login) else {})} for login in shown},
        "prs": prs,
        # What is there and not here: the View says so under its list.
        "left_out": {"repos": repos_left, "prs": prs_left},
    }
    # Held to a dataset's 1 MiB: the pictures go first, then what ended longest ago.
    said = json.dumps(out)
    if len(said) > OUT_MOST:
        for person in out["people"].values():
            person.pop("image", None)
        said = json.dumps(out)
    while len(said) > OUT_MOST and out["prs"]:
        going = max(1, len(out["prs"]) // 10)
        del out["prs"][-going:]
        out["left_out"]["prs"] += going
        said = json.dumps(out)
    print(said)


if __name__ == "__main__":
    main()
