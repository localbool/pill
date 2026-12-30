# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""One pull request's words: its description, checks, reviews, comments and commits, for the View's detail.

Asked for as `{ "repo", "number" }` on stdin. Reads GitHub's GraphQL alone, with a read-only token (`GITHUB_TOKEN`), and
only for a repository the token was given. What GitHub says is data: passed on as JSON text, never run.
"""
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


BODY_MOST = 60_000
WORDS_MOST = 4_000
CHECKS_MOST = 300
# All of it together, as it is printed: well under the 1 MiB a View's action may say. Each part has a share it is sure of,
# so none of them, long as a stranger makes it, takes the others' away.
BYTES_MOST = 900_000
BODY_BYTES = 300_000
CHECKS_BYTES = 250_000
COMMITS_BYTES = 100_000

ONE = """query($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
  headRefOid body
  reviews(last: 50) { totalCount nodes { state body submittedAt author { __typename login } } }
  comments(last: 50) { totalCount nodes { body createdAt author { __typename login } } }
  commits(last: 50) { totalCount nodes { commit { oid messageHeadline committedDate author { name user { login } } } } } } } }"""
CHECKS = """query($owner: String!, $name: String!, $number: Int!, $after: String) { repository(owner: $owner, name: $name) { pullRequest(number: $number) {
  last: commits(last: 1) { nodes { commit { statusCheckRollup { contexts(first: 100, after: $after) { totalCount pageInfo { hasNextPage endCursor } nodes { __typename
    ... on CheckRun { name status conclusion startedAt completedAt detailsUrl }
    ... on StatusContext { context state targetUrl } } } } } } } } } }"""


def ms(when):
    if not when:
        return None
    return int(datetime.datetime.fromisoformat(str(when).replace("Z", "+00:00")).timestamp() * 1000)


def link(url):
    """An address a person may copy: https alone, with no name or password in it."""
    try:
        at = urllib.parse.urlsplit(str(url or ""))
        return at.geturl() if at.scheme == "https" and at.hostname and not at.username and not at.password and len(at.geturl()) <= 2000 else None
    except ValueError:
        return None


def check(c):
    if c.get("__typename") == "StatusContext":
        name, url, took = c.get("context"), c.get("targetUrl"), None
        state = {"SUCCESS": "passed", "PENDING": "queued", "EXPECTED": "queued"}.get(c.get("state"), "failed")
    else:
        name, url = c.get("name"), c.get("detailsUrl")
        began, ended = ms(c.get("startedAt")), ms(c.get("completedAt"))
        if c.get("status") == "COMPLETED":
            state = {"SUCCESS": "passed", "NEUTRAL": "passed", "SKIPPED": "skipped", "STALE": "skipped", "CANCELLED": "cancelled"}.get(c.get("conclusion"), "failed")
            took = ended - began if began and ended and ended >= began else None
        else:
            state = "running" if c.get("status") == "IN_PROGRESS" else "queued"
            took = max(0, int(time.time() * 1000) - began) if state == "running" and began else None
        if state == "skipped":
            took = None
    out = {"name": str(name or "Check")[:200], "state": state}
    if took is not None:
        out["ms"] = took
    if link(url):
        out["url"] = link(url)
    return out


def who(author):
    author = author or {}
    return {"author": str(author.get("login") or "ghost"), "bot": author.get("__typename") == "Bot"}


def size(v):
    return len(json.dumps(v))


def cut(text, room):
    """As much of the start of these words as `room` bytes of the answer hold."""
    while text and size(text) > room:
        text = text[: min(len(text) - 1, len(text) * max(0, room) // size(text))]
    return text


def fit(items, room):
    """The items there is room for, in their order, and the room left."""
    out = []
    for one in items:
        took = size(one) + 2
        if took > room:
            break
        out.append(one)
        room -= took
    return out, room


def main():
    repo, owner, name, number = asked()
    pr = (graphql(ONE, owner=owner, name=name, number=number).get("repository") or {}).get("pullRequest")
    if not pr:
        stop("GitHub has no such pull request for this token")
    found, after, total = [], None, 0
    while len(found) < CHECKS_MOST:
        of = ((graphql(CHECKS, owner=owner, name=name, number=number, after=after).get("repository") or {}).get("pullRequest") or {}).get("last")
        page = next(((((n.get("commit") or {}).get("statusCheckRollup") or {}).get("contexts")) or {} for n in nodes(of)), {})
        total = page.get("totalCount") or 0
        found += [check(c) for c in nodes(page)]
        info = page.get("pageInfo") or {}
        after = info.get("endCursor")
        if not info.get("hasNextPage") or not after:
            break
    said = {"APPROVED": "approved", "CHANGES_REQUESTED": "changes", "DISMISSED": "dismissed"}
    count = lambda part: (pr.get(part) or {}).get("totalCount") or 0
    body = str(pr.get("body") or "")
    reviews = [{**who(r.get("author")), "state": said.get(r.get("state"), "commented"), "body": str(r.get("body") or "")[:WORDS_MOST], "at": ms(r.get("submittedAt"))} for r in nodes(pr.get("reviews")) if r.get("submittedAt")]
    comments = [{**who(c.get("author")), "body": str(c.get("body") or "")[:WORDS_MOST], "at": ms(c.get("createdAt"))} for c in nodes(pr.get("comments"))]
    commits = [{"sha": c.get("oid"), "title": str(c.get("messageHeadline") or "")[:300], "author": str(((c.get("author") or {}).get("user") or {}).get("login") or (c.get("author") or {}).get("name") or "ghost")[:80], "at": ms(c.get("committedDate"))} for c in (n.get("commit") or {} for n in nodes(pr.get("commits")))]
    out = {"repo": repo, "number": number, "head": pr.get("headRefOid"), "body": cut(body[:BODY_MOST], BODY_BYTES)}
    # A failed check is the last to go; of the rest, the newest is the last.
    if size(found) > CHECKS_BYTES:
        found.sort(key=lambda c: c["state"] != "failed")
    out["checks"], _ = fit(found, CHECKS_BYTES)
    kept, _ = fit(reversed(commits), COMMITS_BYTES)
    out["commits"] = kept[::-1]
    room = BYTES_MOST - size(out) - 1_000
    words = sorted([("reviews", r) for r in reviews] + [("comments", c) for c in comments], key=lambda w: -(w[1]["at"] or 0))
    out["reviews"], out["comments"] = [], []
    for part, one in words:
        took = size(one) + 2
        if took > room:
            break
        out[part].insert(0, one)
        room -= took
    pending = len(nodes(pr.get("reviews"))) - len(reviews)
    out["left_out"] = {
        "body": len(body) - len(out["body"]), "checks": max(0, total - len(out["checks"])), "commits": max(0, count("commits") - len(out["commits"])),
        "reviews": max(0, count("reviews") - pending - len(out["reviews"])), "comments": max(0, count("comments") - len(out["comments"])),
    }
    print(json.dumps(out))


if __name__ == "__main__":
    main()
