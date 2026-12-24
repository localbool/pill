//! Git accounts and the pull requests tied to items and threads.
//!
//! A Git account is on a forge (GitHub, GitLab, Forgejo, or another by its
//! address) and signs in one of two ways: a CLI already signed in on a node,
//! which keeps its own login (the record never sees a token), or through
//! pill.dev, naming the secret kept for it. A project lists its
//! repositories, each with the account that reaches it, and a pull request
//! tied to an item or a thread keeps its checks and reviews as the hub last
//! read them from the forge.

use pill_proto::command::*;
use pill_proto::*;
use serde_json::json;

use super::{created, named};
use crate::ctx::{self, conflict, invalid, Ctx, R};

/// `owner/name`, or a repository's address (`https://host/owner/name`,
/// `ssh://…`, or `git@host:name`), with no spaces, and no login, key or
/// password in it: an SSH address's plain user name alone
/// (`ssh://git@host/…`, `gitea@host:…`; [`plain_ssh_user`]), which is no
/// secret. Any other `@` is refused wherever it is, so a key with an
/// unencoded `/` in it (`https://u:pa/ss@host/x`) or one written before
/// the scheme (`ghp_KEY@https://host/x`) is never kept, nor sent on in the
/// change that lists the project's repositories. A query or a fragment is
/// refused too, whatever it names (`https://host/o/r?access_token=KEY`): no
/// repository's address has one, and none is cloned with one. No refusal
/// says what was given: a key alone (`ghp_KEY`) is no repository either.
pub(crate) fn repo_ok(repo: &str) -> R<()> {
    let repo = repo.trim();
    if repo.contains(['?', '#']) {
        return invalid("a repository's address has no query or fragment, and carries no login, key or password: its Git account signs in");
    }
    let ats = repo.matches('@').count();
    // `user@host:path`, its host's `:` before any `/`: `KEY@host/o/r` is none.
    let scp = !repo.contains("://")
        && ats == 1
        && repo.split_once('@').is_some_and(|(user, rest)| {
            plain_ssh_user(user) && rest.split_once(':').is_some_and(|(host, _)| !host.is_empty() && !host.contains('/'))
        });
    let path = repo.split('/').filter(|part| !part.is_empty()).count() >= 2;
    if repo.contains(char::is_whitespace) || !(scp || path) {
        // Never said back: it may be a key, whole (`ghp_…`) or before an `@`.
        return invalid("that is not a repository: give `owner/name`, or its address");
    }
    let signed_in = || {
        invalid("a repository's address carries no login, key or password: its Git account signs in")
    };
    match repo.split_once("://") {
        Some((scheme, rest)) => {
            // A scheme is letters, digits, `+`, `-` and `.`: never a token
            // or a user in front of it (`ghp_KEY@https://…`).
            if scheme.is_empty() || !scheme.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.')) {
                return if scheme.contains('@') {
                    signed_in()
                } else {
                    invalid("a repository's address begins with its scheme: `https://` or `ssh://`")
                };
            }
            let ssh = ["ssh", "git+ssh", "ssh+git"].iter().any(|s| scheme.eq_ignore_ascii_case(s));
            match rest.split_once('@') {
                None => Ok(()),
                Some((user, _)) if ssh && ats == 1 && plain_ssh_user(user) => Ok(()),
                Some(_) => signed_in(),
            }
        }
        None if scp => Ok(()),
        None if ats > 0 => signed_in(),
        None => Ok(()),
    }
}

/// The longest user name an SSH address may have: a Linux account's most.
/// A token with no prefix to know it by (a Gitea or Forgejo one, 40 hex) or
/// one of a kind [`crate::redact`] does not know (Bitbucket's `ATBB…`) is
/// longer.
const SSH_USER_MOST: usize = 32;

/// Whether an SSH address's user is a plain user name (`git`, `gitea`,
/// `org-1234`): letters, digits, `-`, `_` and `.`, at most
/// [`SSH_USER_MOST`], never starting with `-` (`-oX@host:o/r` would read as
/// an option of `ssh`'s), and not a token written in its place
/// (`ssh://ghp_…@host/x`), as [`crate::redact`] knows one.
fn plain_ssh_user(user: &str) -> bool {
    (1..=SSH_USER_MOST).contains(&user.len())
        && !user.starts_with('-')
        && user.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        && crate::redact::secrets(user) == user
}

/// An https address with a host: no login or password in it (no `@`
/// anywhere: a password may hold an unencoded `/`, `https://u:pa/ss@host`),
/// no query and no fragment.
pub(crate) fn base_url_ok(url: &str) -> R<String> {
    let Some(rest) = url.trim().strip_prefix("https://") else {
        return invalid("a forge's address starts with https://");
    };
    if rest.contains('@') {
        return invalid("a forge's address carries no login or password: sign in with `sign_in`");
    }
    let host = rest.split('/').next().unwrap_or("").to_lowercase();
    if host.is_empty() || host.contains(char::is_whitespace) {
        return invalid("a forge's address names its host");
    }
    if rest.contains(['?', '#']) || rest.contains(char::is_whitespace) {
        return invalid("a forge's address has no query, fragment or spaces: `https://git.example.com` or `https://example.com/git`");
    }
    Ok(host)
}

/// The sign-in as kept: a CLI's node is paired and not revoked, and its CLI
/// named or the forge's usual one; an app sign-in names a secret.
fn sign_in_ok(ctx: &Ctx, forge: Forge, sign_in: &GitSignIn) -> R<GitSignIn> {
    match sign_in {
        GitSignIn::Cli { node, program } => {
            let row: Node = ctx.need(node.as_str())?;
            if row.revoked {
                return conflict(format!("{} is revoked", row.name));
            }
            let program = match (program.trim(), forge.program()) {
                ("", Some(usual)) => usual.to_owned(),
                ("", None) => {
                    return invalid("name the CLI that is signed in to this forge (`program`)")
                }
                (given, _) => given.to_owned(),
            };
            Ok(GitSignIn::Cli {
                node: node.clone(),
                program,
            })
        }
        GitSignIn::App { secret_ref, how } => {
            named(
                secret_ref,
                "the name of the secret kept for it (`secret_ref`)",
            )?;
            Ok(GitSignIn::App {
                secret_ref: secret_ref.trim().to_owned(),
                how: *how,
            })
        }
    }
}

fn sign_in_kind(sign_in: &GitSignIn) -> &'static str {
    match sign_in {
        GitSignIn::Cli { .. } => "cli",
        GitSignIn::App { .. } => "app",
    }
}

pub(crate) fn add(ctx: &mut Ctx, a: &GitAccountAdd) -> R<Output> {
    named(&a.login, "a Git account's login")?;
    let from_url = match &a.base_url {
        Some(url) => Some(base_url_ok(url)?),
        None => None,
    };
    if a.forge == Forge::Other && from_url.is_none() {
        return invalid("another forge is reached at its address (`base_url`)");
    }
    // A host named beside an address is that address's: the account's
    // token is sent to its address, never checked for one host and sent to
    // another.
    if let (given, Some(url_host)) = (a.host.trim(), &from_url) {
        let bare = |h: &str| h.to_ascii_lowercase().split(':').next().unwrap_or_default().to_owned();
        let (g, u) = (given.to_ascii_lowercase(), url_host.to_ascii_lowercase());
        let same = g == u || ((!g.contains(':') || !u.contains(':')) && bare(&g) == bare(&u));
        if !given.is_empty() && !same {
            return invalid(format!("the host `{given}` is not the address's (`{url_host}`): name one, or the same in both"));
        }
    }
    let host = match (a.host.trim(), &from_url, a.forge.host()) {
        ("", Some(host), _) => host.clone(),
        ("", None, Some(own)) => own.to_owned(),
        ("", None, None) => return invalid("a Forgejo forge names its host"),
        (given, _, _) => given.to_lowercase(),
    };
    if host.contains(char::is_whitespace) || host.contains('/') {
        return invalid("a host is a name such as `git.example.com`");
    }
    let sign_in = sign_in_ok(ctx, a.forge, &a.sign_in)?;
    let login = a.login.trim().to_owned();
    if ctx
        .list::<GitAccount>("1", &[])?
        .iter()
        .any(|row| row.host == host && row.login.eq_ignore_ascii_case(&login))
    {
        return conflict(format!("{login} on {host} is added already"));
    }
    let id = ctx.new_id(RowKind::GitAccount, &a.id)?;
    let mut row = GitAccount {
        id,
        forge: a.forge,
        host,
        base_url: a
            .base_url
            .as_ref()
            .map(|url| url.trim().trim_end_matches('/').to_owned()),
        login,
        sign_in,
        state: GitAccountState::Unchecked,
        reason: None,
        moved_onto: None,
        reach: Reach::everywhere(),
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut row)?;
    let how = match &row.sign_in {
        GitSignIn::App { how, .. } => Some(how.as_str()),
        GitSignIn::Cli { .. } => None,
    };
    super::integrations::git_account_added(ctx, &row)?;
    ctx.emit(
        EventKind::GitAccountAdded,
        ctx::row_ref(&row),
        json!({ "forge": row.forge, "host": row.host, "login": row.login, "sign_in": sign_in_kind(&row.sign_in), "how": how }),
    );
    Ok(created(&row))
}

pub(crate) fn update(ctx: &mut Ctx, a: &GitAccountUpdate) -> R<Output> {
    let mut row: GitAccount = ctx.need(a.git_account.as_str())?;
    if a.login.is_none() && a.sign_in.is_none() {
        return Ok(Output::Skipped {
            reason: "nothing to change".into(),
        });
    }
    if let Some(login) = &a.login {
        named(login, "a Git account's login")?;
        row.login = login.trim().to_owned();
    }
    if let Some(sign_in) = &a.sign_in {
        row.sign_in = sign_in_ok(ctx, row.forge, sign_in)?;
    }
    // Changed, it is checked again.
    row.state = GitAccountState::Unchecked;
    row.reason = None;
    ctx.put(&mut row)?;
    super::integrations::git_account_changed(ctx, &row)?;
    ctx.emit(
        EventKind::GitAccountUpdated,
        ctx::row_ref(&row),
        json!({ "login": row.login, "sign_in": sign_in_kind(&row.sign_in) }),
    );
    Ok(Output::Done)
}

pub(crate) fn remove(ctx: &mut Ctx, a: &OnGitAccount) -> R<Output> {
    let row: GitAccount = ctx.need(a.git_account.as_str())?;
    let needs = Needs::GitAccount {
        git_account: a.git_account.clone(),
    };
    super::wait::not_needed(ctx, &needs, &format!("{}@{}", row.login, row.host))?;
    super::wait::forget(ctx, &needs)?;
    let mut using: Vec<String> = ctx
        .list::<Project>("1", &[])?
        .into_iter()
        .filter(|p| p.settings.repos.iter().any(|r| r.git_account.as_ref() == Some(&row.id)))
        .map(|p| p.name)
        .collect();
    if !using.is_empty() {
        using.sort();
        return conflict(format!(
            "{} reach repositories with it; change their repositories first",
            using.join(", ")
        ));
    }
    let open = ctx
        .list::<PrLink>("1", &[])?
        .into_iter()
        .filter(|pr| pr.git_account == row.id && pr.state.open())
        .count();
    if open > 0 {
        return conflict(format!("{open} open pull requests are tied with it"));
    }
    let gone = Integration::GitAccount {
        git_account: row.id.clone(),
    };
    super::scope::integration_gone(ctx, &gone, &format!("{}@{}", row.login, row.host))?;
    super::integrations::git_account_gone(ctx, &row)?;
    ctx.remove(RowKind::GitAccount, row.id.as_str())?;
    ctx.emit(
        EventKind::GitAccountRemoved,
        ctx::row_ref(&row),
        json!({ "host": row.host, "login": row.login }),
    );
    Ok(Output::Done)
}

pub(crate) fn checked(ctx: &mut Ctx, a: &GitAccountChecked) -> R<Output> {
    let mut row: GitAccount = ctx.need(a.git_account.as_str())?;
    if row.state == a.state && row.reason == a.reason {
        return Ok(Output::Skipped {
            reason: "it was found so already".into(),
        });
    }
    row.state = a.state;
    row.reason = a.reason.clone();
    ctx.put(&mut row)?;
    super::integrations::git_account_changed(ctx, &row)?;
    ctx.emit(
        EventKind::GitAccountChecked,
        ctx::row_ref(&row),
        json!({ "state": a.state, "reason": a.reason }),
    );
    Ok(Output::Done)
}

/// The account a project reaches a repository with: the Git account it
/// names, else the one its forge profile was moved from. A repository
/// reached through a profile alone has none: a pull request on it names
/// its account (`git_account`).
fn account_for(ctx: &Ctx, project: Option<&ProjectId>, repo: &str) -> R<Option<GitAccountId>> {
    let Some(project) = project else {
        return Ok(None);
    };
    let project: Project = ctx.need(project.as_str())?;
    let Some(link) = project
        .settings
        .repos
        .iter()
        .find(|link| link.repo.trim().eq_ignore_ascii_case(repo.trim()))
    else {
        return Ok(None);
    };
    if let Some(account) = &link.git_account {
        return Ok(Some(account.clone()));
    }
    let Some(profile) = &link.profile else {
        return Ok(None);
    };
    let Some(account) = ctx
        .get::<pill_proto::IntegrationProfileRow>(profile.as_str())?
        .and_then(|row| row.git_config)
        .and_then(|git| git.legacy_git_account)
    else {
        return Ok(None);
    };
    Ok(ctx.get::<GitAccount>(account.as_str())?.map(|row| row.id))
}

pub(crate) fn link(ctx: &mut Ctx, a: &PrLinkAdd) -> R<Output> {
    repo_ok(&a.repo)?;
    if a.number == 0 {
        return invalid("a pull request's number is one or more");
    }
    let url = a.url.trim();
    if !url.is_empty() && !url.starts_with("https://") && !url.starts_with("http://") {
        return invalid("a pull request's address starts with https://");
    }
    let item: Option<Item> = match &a.item {
        Some(item) => Some(ctx.need(item.as_str())?),
        None => None,
    };
    let thread = match (&a.thread, &item, &ctx.actor) {
        (Some(thread), _, _) => Some(ctx.need::<Thread>(thread.as_str())?),
        (None, None, Actor::Thread { thread }) => Some(ctx.need::<Thread>(thread.as_str())?),
        _ => None,
    };
    if item.is_none() && thread.is_none() {
        return invalid("a pull request is tied to an item or a thread");
    }
    let project = item
        .as_ref()
        .and_then(|i| i.project.clone())
        .or_else(|| thread.as_ref().and_then(|t| t.project.clone()));
    // A thread ties a pull request only with an account that reaches it.
    // Every item and thread it names was seen already (`setting::guard`),
    // and so was a sealed account it named; a straddler sees no project's
    // work, its own included, so it ties nothing into one.
    let caller = match &ctx.actor {
        Actor::Thread { thread } => {
            let me: Thread = ctx.need(thread.as_str())?;
            let mine = super::reach::reaching(ctx, &me)?;
            if let Some(p) = project.as_ref().filter(|_| super::setting::straddles(&mine)) {
                return ctx::no(Rejected::NotFound { row: RowRef::new(RowKind::Project, p.as_str()) });
            }
            Some((me, mine))
        }
        _ => None,
    };
    let git_account = match &a.git_account {
        Some(account) => {
            let id = ctx.need::<GitAccount>(account.as_str())?.id;
            if let Some((me, _)) = &caller {
                super::reach::used_by(ctx, &ReachTarget::GitAccount { git_account: id.clone() }, me)?;
            }
            id
        }
        None => match account_for(ctx, project.as_ref(), &a.repo)? {
            Some(account) => {
                if let Some((me, mine)) = &caller {
                    let target = ReachTarget::GitAccount { git_account: account.clone() };
                    let (_, reach) = super::reach::reach_of(ctx, &target)?;
                    if !mine.covers(&reach) {
                        // One the thread is not told of
                        // (`setting::reach_seen`: kept for a sealed
                        // compartment it is outside, or, from sealed work
                        // or a straddler, any it does not cover) is never
                        // named back to it (`reach::used_by` would).
                        if !super::setting::reach_seen(ctx, mine, &reach)? {
                            return invalid(
                                "name the Git account (`git_account`): no account the project links to this repository reaches this thread",
                            );
                        }
                        super::reach::used_by(ctx, &target, me)?;
                    }
                }
                account
            }
            None => {
                // The one account there is, among those that reach the
                // thread: one kept from it is neither taken nor counted.
                let mut all: Vec<GitAccount> = ctx
                    .list::<GitAccount>("1", &[])?
                    .into_iter()
                    .filter(|g| caller.as_ref().is_none_or(|(_, mine)| mine.covers(&g.reach)))
                    .collect();
                match (all.pop(), all.is_empty()) {
                    (Some(only), true) => only.id,
                    _ => {
                        return invalid(
                            "name the Git account (`git_account`): the project links no account to this repository",
                        )
                    }
                }
            }
        },
    };
    // In no project, the tie is pinned to the wall its item and thread are
    // on now (`PrLink.wall`), as one in a project is by its project: a
    // later move of either, or of a thread above them, across a sealed
    // wall never carries it across. Made across a wall, it straddles: seen
    // from no wall, only by the member and the straddler it was tied on
    // (which sees nothing but itself).
    let wall = match &project {
        Some(_) => None,
        None => {
            let mut walls = Vec::new();
            if let Some(item) = &item {
                walls.push(super::sight::item_wall(ctx, item)?);
            }
            if let Some(thread) = &thread {
                walls.push(wall_of(&super::reach::reaching(ctx, thread)?));
            }
            Some(WallPin::from(Wall::joined(walls)))
        }
    };
    let item_id = item.as_ref().map(|i| i.id.clone());
    let thread_id = thread.as_ref().map(|t| t.id.clone());
    let repo = a.repo.trim().to_owned();
    // The same tie made already, among those the thread sees: one it does
    // not see (`Viewer::sees_pr_link`: by the project the tie was made in,
    // its thread, its item, or an account kept for a sealed compartment
    // the thread is outside) is never told back to it as tied already,
    // even when its item has since moved across a sealed wall.
    let viewer = match &caller {
        Some((me, _)) => Some(super::sight::Viewer::thread(ctx, me)?),
        None => None,
    };
    for pr in ctx.list::<PrLink>("1", &[])? {
        if !(pr.repo.eq_ignore_ascii_case(&repo)
            && pr.number == a.number
            && pr.item == item_id
            && pr.thread == thread_id)
        {
            continue;
        }
        if let Some(viewer) = &viewer {
            if !viewer.sees_pr_link(ctx, &pr)? {
                continue;
            }
        }
        return Ok(Output::Skipped {
            reason: "it is tied already".into(),
        });
    }
    let id = ctx.new_id(RowKind::PrLink, &a.id)?;
    let mut row = PrLink {
        id,
        git_account,
        repo,
        number: a.number,
        url: url.to_owned(),
        item: item_id,
        thread: thread_id,
        project,
        wall,
        title: String::new(),
        branch: None,
        fork: None,
        state: PrState::Open,
        checks: Vec::new(),
        reviews: Vec::new(),
        checked_at: None,
        rev: Revision::ZERO,
        created_rev: Revision::ZERO,
    };
    ctx.put(&mut row)?;
    ctx.emit(
        EventKind::PrLinked,
        ctx::row_ref(&row),
        json!({ "repo": row.repo, "number": row.number, "item": row.item, "thread": row.thread, "project": row.project }),
    );
    Ok(created(&row))
}

pub(crate) fn unlink(ctx: &mut Ctx, a: &OnPrLink) -> R<Output> {
    let row: PrLink = ctx.need(a.pr_link.as_str())?;
    ctx.remove(RowKind::PrLink, row.id.as_str())?;
    ctx.emit(
        EventKind::PrUnlinked,
        ctx::row_ref(&row),
        json!({ "repo": row.repo, "number": row.number }),
    );
    Ok(Output::Done)
}

/// What the forge says of a pull request now: its state, its checks with
/// their failing lines, and its reviews, replacing what was kept.
pub(crate) fn pr_checked(ctx: &mut Ctx, a: &PrChecked) -> R<Output> {
    let mut row: PrLink = ctx.need(a.pr_link.as_str())?;
    for check in &a.checks {
        named(&check.name, "a check's name")?;
        for line in &check.lines {
            line_ok(line)?;
        }
    }
    for review in &a.reviews {
        if let Some(on) = &review.on {
            line_ok(on)?;
        }
    }
    let failing_before = failing(&row.checks);
    row.state = a.state;
    if let Some(title) = &a.title {
        row.title = title.clone();
    }
    if let Some(url) = &a.url {
        row.url = url.clone();
    }
    if a.branch.is_some() {
        row.branch = a.branch.clone();
    }
    if a.fork.is_some() {
        row.fork = a.fork;
    }
    row.checks = a.checks.clone();
    row.reviews = a.reviews.clone();
    row.checked_at = Some(ctx.now);
    ctx.put(&mut row)?;
    let failing_now = failing(&row.checks);
    ctx.emit(
        EventKind::PrChecked,
        ctx::row_ref(&row),
        json!({
            "state": row.state,
            "failing": failing_now,
            "newly_failing": failing_now.iter().filter(|name| !failing_before.contains(name)).collect::<Vec<_>>(),
            "reviews": row.reviews.len(),
        }),
    );
    Ok(Output::Done)
}

/// What moved to another project (none: outside projects), and from where:
/// the project it left and the wall it was on before it moved, read before
/// the row changed.
pub(crate) enum Moved<'a> {
    Item {
        item: &'a ItemId,
        from: Option<&'a ProjectId>,
        /// `sight::item_wall` before the move: its project's wall joined
        /// with that of the thread that owed it, so a sealed helper's item
        /// (in no project) is never read as open.
        from_wall: Wall,
        to: Option<&'a ProjectId>,
        /// [`owner_carried`] before the move (which lets go of the thread
        /// that owed it): its owner was carried into a project, or is
        /// gone, after it was filed, so a tie on it from before pins was
        /// carried with it from a wall that cannot be told.
        owner_carried: bool,
    },
    Thread {
        thread: &'a ThreadId,
        from: Option<&'a ProjectId>,
        /// The wall the thread was on before the move, its parents' sides
        /// with it.
        from_wall: Wall,
        to: Option<&'a ProjectId>,
        /// Ties from before walls were pinned under the thread
        /// ([`legacy_walls_under`]), each with the wall it was on.
        legacy: Vec<(PrLinkId, Wall)>,
    },
}

/// The ties of an item or a thread that moved, carried to the project it
/// is in now (`PrLink.project`), so readers judge each where its work is.
/// Only on one wall: across a sealed wall (either way, or from one sealed
/// compartment to another) every tie stays pinned to the side it was made
/// on, by its project or, in no project, by its pin (`PrLink.wall`), so
/// moving work never takes a tie, or its reviews, past the wall. A tie
/// follows only when every one of these holds; otherwise it stays:
/// - it is in the project left (one pinned there by an earlier move across
///   a wall is never carried on, however many same-wall moves follow);
/// - the work was wholly on one wall before the move and is on that same
///   wall after it (for a thread, with the parents it sits under), and a
///   project it left is there;
/// - a pin it keeps names that wall: one pinned behind a sealed wall is
///   never laundered onto an open one by moving work that has since come
///   out from behind it;
/// - for a thread's move, it names no item (an item's project comes first,
///   as `pr.link` reads it), and the thread is work (never one of the
///   assistant's conversations) whose own sides are on that wall;
/// - a thread it names is there, is work, and is on that wall;
/// - its Git account is there, and the work where it comes is told of it
///   (`setting::reach_seen`): it reaches that work, or names nothing
///   sealed and that work is open.
///
/// A tie that follows out of every project is pinned to the wall it moved
/// on; one that follows into a project drops its pin. A tie from before
/// walls were pinned (no project, no pin) that does not follow is pinned to
/// the wall it was on before the move.
pub(crate) fn follow_move(ctx: &mut Ctx, moved: Moved<'_>) -> R<()> {
    let (from, to, from_wall) = match &moved {
        Moved::Item { from, to, from_wall, .. } | Moved::Thread { from, to, from_wall, .. } => {
            (*from, *to, from_wall.clone())
        }
    };
    // Where the work is now, and the wall that is on.
    let (here, to_wall) = match &moved {
        Moved::Item { .. } => (super::reach::of_work(ctx, to)?, project_wall(ctx, to)?),
        Moved::Thread { thread, .. } => match ctx.get::<Thread>(thread.as_str())? {
            Some(row) => {
                let here = super::reach::reaching(ctx, &row)?;
                let wall = wall_of(&here);
                let on_one = (wall != Wall::Straddle).then_some(wall);
                (here, on_one)
            }
            None => (super::reach::of_work(ctx, to)?, None),
        },
    };
    let left_there = match from {
        Some(project) => ctx.get::<Project>(project.as_str())?.is_some(),
        None => true,
    };
    let one_wall = from != to && left_there && from_wall != Wall::Straddle && to_wall.as_ref() == Some(&from_wall);
    if one_wall {
        let wall = from_wall.clone();
        let ties: Vec<PrLink> = ctx
            .list::<PrLink>("1", &[])?
            .into_iter()
            .filter(|link| match &moved {
                Moved::Item { item, .. } => link.item.as_ref() == Some(*item),
                Moved::Thread { thread, .. } => link.thread.as_ref() == Some(*thread) && link.item.is_none(),
            })
            .filter(|link| link.project.as_ref() == from)
            .collect();
        let work = match &moved {
            Moved::Thread { thread, .. } if !ties.is_empty() => work_on(ctx, thread, &wall)?,
            _ => true,
        };
        for mut link in ties {
            if !(work && follows(ctx, &moved, &link, &wall, &here)?) {
                continue;
            }
            link.project = to.cloned();
            link.wall = to.is_none().then(|| WallPin::from(&wall));
            ctx.put(&mut link)?;
        }
    }
    // Ties from before walls were pinned that stayed: pinned where they
    // were, so the move never carries them across a wall.
    match &moved {
        Moved::Item { item, owner_carried, .. } => {
            let owner_carried = *owner_carried;
            let stayed: Vec<PrLink> = ctx
                .list::<PrLink>(UNPINNED, &[])?
                .into_iter()
                .filter(|link| link.item.as_ref() == Some(*item))
                .collect();
            for mut link in stayed {
                // Its item in a project, its item's owner, or its thread,
                // it was carried there before pins from a wall that cannot
                // be told: pinned across a wall (`WallPin::Straddle`), so
                // seen from no wall: the member's alone. `item.move` always
                // puts the item in a project, which no straddler sees, and
                // these are all item ties.
                let carried = from.is_some()
                    || owner_carried
                    || match &link.thread {
                        Some(thread) => in_a_project(ctx, thread)?,
                        None => false,
                    };
                link.wall = Some(if carried {
                    WallPin::Straddle
                } else {
                    let mut walls = vec![from_wall.clone()];
                    if let Some(thread) = &link.thread {
                        walls.push(thread_wall(ctx, thread)?);
                    }
                    WallPin::from(Wall::joined(walls))
                });
                ctx.put(&mut link)?;
            }
        }
        Moved::Thread { legacy, .. } => {
            // A tie pinned across a wall here (`tie_wall` gave
            // `Wall::Straddle`) is seen from no wall: only by the member
            // and by a thread it names, or that owes its item (in no
            // project), when that thread itself straddles (seeing nothing
            // but itself).
            for (id, was) in legacy {
                let Some(mut link) = ctx.get::<PrLink>(id.as_str())? else {
                    continue;
                };
                if link.project.is_none() && link.wall.is_none() {
                    link.wall = Some(WallPin::from(was));
                    ctx.put(&mut link)?;
                }
            }
        }
    }
    Ok(())
}

/// Whether one tie of work that moved on one wall (`wall`) follows it: its
/// pin, if any, names that wall; the thread it names, on an item's move, is
/// work on that wall; and its Git account is there and is one the work
/// where it comes (`here`) is told of (`setting::reach_seen`: it reaches
/// that work, or names nothing sealed and the work is open), so a tie is
/// never carried to work that would not see it (`Viewer::sees_pr_link`).
fn follows(ctx: &Ctx, moved: &Moved<'_>, link: &PrLink, wall: &Wall, here: &Reaching) -> R<bool> {
    if let Some(pin) = &link.wall {
        if pinned_wall(ctx, pin)?.as_ref() != Some(wall) {
            return Ok(false);
        }
    }
    // One from before pins naming a thread already in a project was
    // carried with that thread from a wall that cannot be told: never
    // carried on (it is pinned across a wall below).
    if let (true, Moved::Item { .. }, Some(thread)) = (unpinned(link), moved, &link.thread) {
        if in_a_project(ctx, thread)? {
            return Ok(false);
        }
    }
    // So is one from before pins on an item whose owner was carried into a
    // project (or is gone) since it was filed.
    if let (true, Moved::Item { owner_carried: true, .. }) = (unpinned(link), moved) {
        return Ok(false);
    }
    // On a thread's move, the thread each tie names is the moved one,
    // judged already.
    if let (Moved::Item { .. }, Some(thread)) = (moved, &link.thread) {
        if !work_on(ctx, thread, wall)? {
            return Ok(false);
        }
    }
    let Some(account) = ctx.get::<GitAccount>(link.git_account.as_str())? else {
        return Ok(false);
    };
    super::setting::reach_seen(ctx, here, &account.reach)
}

/// A tie in no project and with no pin: one made before walls were pinned.
const UNPINNED: &str = "json_extract(body, '$.project') IS NULL AND json_extract(body, '$.wall') IS NULL";

/// The wall a pin names as the record stands now: a compartment since
/// unsealed is open; one that is gone is on no wall (`None`: the member's
/// alone, failing closed). A tie made across a wall stays across one: it
/// never follows a move on one wall, and no thread on one sees it.
pub(crate) fn pinned_wall(ctx: &Ctx, pin: &WallPin) -> R<Option<Wall>> {
    Ok(match pin {
        WallPin::Open => Some(Wall::Open),
        WallPin::Sealed { compartment } => match ctx.get::<Compartment>(compartment.as_str())? {
            Some(row) if row.sealed => Some(Wall::Sealed(compartment.clone())),
            Some(_) => Some(Wall::Open),
            None => None,
        },
        WallPin::Straddle => Some(Wall::Straddle),
    })
}

/// The ties from before walls were pinned (no project, no pin) that a move
/// of `thread` may carry across a wall: those naming it or a thread under
/// it, and those on an item one of them owes, each with the wall it is on
/// before the move. None at all once every tie is pinned, read without
/// walking the threads.
pub(crate) fn legacy_walls_under(ctx: &Ctx, thread: &ThreadId) -> R<Vec<(PrLinkId, Wall)>> {
    let unpinned = ctx.list::<PrLink>(UNPINNED, &[])?;
    if unpinned.is_empty() {
        return Ok(Vec::new());
    }
    let under = super::reach::threads_under(ctx, thread)?;
    let mut out = Vec::new();
    for link in unpinned {
        let mut moves = link.thread.as_ref().is_some_and(|t| under.contains(t));
        if !moves {
            if let Some(item) = &link.item {
                moves = ctx
                    .get::<Item>(item.as_str())?
                    .and_then(|row| row.thread)
                    .is_some_and(|t| under.contains(&t));
            }
        }
        if moves {
            out.push((link.id.clone(), tie_wall(ctx, &link)?));
        }
    }
    Ok(out)
}

/// The wall a tie from before pins is on now: its item's and its
/// thread's, taken together. One whose item or thread is gone straddles,
/// and so does one whose item or thread is in a project now, or whose
/// item's owner is ([`owner_carried`]): carried there by a move, from a
/// wall that cannot be told, all fail closed. A tie pinned so is seen from
/// no wall: only by the member and by a thread it names, or that owes its
/// item (in no project), when that thread itself straddles (seeing nothing
/// but itself).
fn tie_wall(ctx: &Ctx, link: &PrLink) -> R<Wall> {
    let mut walls = Vec::new();
    if let Some(item) = &link.item {
        match ctx.get::<Item>(item.as_str())? {
            Some(row) if row.project.is_some() || owner_carried(ctx, &row)? => return Ok(Wall::Straddle),
            Some(row) => walls.push(super::sight::item_wall(ctx, &row)?),
            None => return Ok(Wall::Straddle),
        }
    }
    if let Some(thread) = &link.thread {
        if in_a_project(ctx, thread)? {
            return Ok(Wall::Straddle);
        }
        walls.push(thread_wall(ctx, thread)?);
    }
    Ok(Wall::joined(walls))
}

/// A tie in no project and with no pin: one made before walls were pinned.
fn unpinned(link: &PrLink) -> bool {
    link.project.is_none() && link.wall.is_none()
}

/// Whether an item in no project is owed by a thread that is in a project
/// now, or is gone (failing closed). `item.file` gives an owed item its
/// owner's project, so such an owner was moved into one after the item was
/// filed: a tie on the item from before pins was carried with it, from a
/// wall that cannot be told. An item in a project, or owed by no thread,
/// is not.
pub(crate) fn owner_carried(ctx: &Ctx, item: &Item) -> R<bool> {
    if item.project.is_some() {
        return Ok(false);
    }
    let Some(owner) = &item.thread else {
        return Ok(false);
    };
    Ok(ctx.get::<Thread>(owner.as_str())?.is_none_or(|row| row.project.is_some()))
}

/// Whether a thread is there and in a project of its own.
fn in_a_project(ctx: &Ctx, thread: &ThreadId) -> R<bool> {
    Ok(ctx.get::<Thread>(thread.as_str())?.is_some_and(|row| row.project.is_some()))
}

/// The wall a thread is on, its parents' sides with it; one that is gone
/// straddles (fails closed).
fn thread_wall(ctx: &Ctx, thread: &ThreadId) -> R<Wall> {
    Ok(match ctx.get::<Thread>(thread.as_str())? {
        Some(row) => wall_of(&super::reach::reaching(ctx, &row)?),
        None => Wall::Straddle,
    })
}

/// The wall a project's work is on (none: outside projects, the open
/// wall); `None` for a project that is not there, or work across a wall.
fn project_wall(ctx: &Ctx, project: Option<&ProjectId>) -> R<Option<Wall>> {
    if let Some(project) = project {
        if ctx.get::<Project>(project.as_str())?.is_none() {
            return Ok(None);
        }
    }
    let wall = wall_of(&super::reach::of_work(ctx, project)?);
    Ok((wall != Wall::Straddle).then_some(wall))
}

/// Whether a thread is there, is work (not one of the assistant's
/// conversations), and is wholly on `wall`.
fn work_on(ctx: &Ctx, thread: &ThreadId, wall: &Wall) -> R<bool> {
    let Some(row) = ctx.get::<Thread>(thread.as_str())? else {
        return Ok(false);
    };
    if super::assistant::Owners::of(ctx.conn)?.whose(&row)? != super::assistant::Whose::Work {
        return Ok(false);
    }
    Ok(wall_of(&super::reach::reaching(ctx, &row)?) == *wall)
}

fn line_ok(line: &LineNote) -> R<()> {
    named(&line.path, "a note's file")?;
    if line.line == 0 || line.end_line.is_some_and(|end| end < line.line) {
        return invalid("a note's lines count from one, and it ends at or after its first");
    }
    Ok(())
}

fn failing(checks: &[PrCheck]) -> Vec<String> {
    checks
        .iter()
        .filter(|check| check.state == CheckState::Failed)
        .map(|check| check.name.clone())
        .collect()
}
