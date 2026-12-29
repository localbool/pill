//! Whether a file change Codex asks for stays in the thread's folder.
//!
//! In auto-accept edits one inside the folder is let through and any other is
//! asked. Codex does not hold an edit to the folder itself: a yes makes it
//! wherever it is, the sandbox opened for it (0.180.0).
//!
//! The approval names no file. The item it is for does, told just before it
//! (`item/started`), each path whole and worked out ([`Named::of`]).
//!
//! As with a plain read ([`super::plain_read`]), a link could be put in the
//! way between the look and the edit, and a hard link does not show. Nor does
//! an item always name every file: Codex, up to 0.180.0 at least, can leave
//! one out for some crafted patches, and the approval has nothing that shows
//! it. That is accepted until Codex mends it.

use std::path::Path;

use serde_json::Value;

use super::plain_read::{CHECK, Workspace};

/// The first Codex that refuses a patch naming one file twice. An older one
/// makes it, and its item may leave out a file the patch changes.
const NAMES_EVERY_FILE: semver::Version = semver::Version::new(0, 148, 0);

/// Whether what a file change's item names is gone by: not of a Codex before
/// [`NAMES_EVERY_FILE`], nor of one whose version is not known, which may be
/// such a one. (A newer one's is, for all that it may miss: see the module.)
pub(super) fn names_every_file(codex: Option<&semver::Version>) -> bool {
    codex.is_some_and(|version| *version >= NAMES_EVERY_FILE)
}

/// The files a file change names, a moved one by where it moves to as well.
#[derive(Clone, Debug, PartialEq)]
pub(super) struct Named(Vec<String>);

impl Named {
    /// Of an item's `changes`, or `None` when they do not say.
    pub(super) fn of(changes: &Value) -> Option<Self> {
        let mut files = Vec::new();
        for change in changes.as_array()? {
            files.push(change["path"].as_str()?.to_owned());
            // In the kind (v2), or beside it.
            for to in [&change["kind"], change].map(|at| [&at["move_path"], &at["movePath"]]) {
                for to in to.into_iter().filter(|to| !to.is_null()) {
                    files.push(to.as_str()?.to_owned());
                }
            }
        }
        (!files.is_empty()).then_some(Self(files))
    }
}

/// Where a file change is made.
#[derive(Debug, PartialEq)]
pub(super) enum Reach {
    /// In the folder, all of it.
    Inside,
    /// These files are not, or not for certain, each as a person is told of it.
    Outside(Vec<String>),
    /// There is no telling.
    Unknown,
}

impl Reach {
    /// Of a change to `named`, in a run in `root`.
    ///
    /// A folder the person's home is in holds edits as any other does: they
    /// chose to have those in it made unasked. (A plain read is held to more
    /// there, as nobody chose to have their keys read.)
    pub(super) async fn of(named: Option<&Named>, root: &str) -> Self {
        let look = async {
            let (Named(files), workspace) = (named?, Workspace::at(root).await?);
            let mut outside = Vec::new();
            for file in files {
                let path = Path::new(file);
                if !path.is_absolute() {
                    return None;
                }
                let place = workspace.place_of(path).await;
                let is_inside = place.as_ref().is_some_and(|place| place.is_in(&workspace));
                if workspace.names(path) && is_inside {
                    continue;
                }
                let said = match place {
                    // Its path alone would look to be inside.
                    Some(place) if workspace.names(path) => {
                        format!("{file} (leads to {})", place.path().display())
                    }
                    None if workspace.names(path) => {
                        format!("{file} (where it leads can't be told)")
                    }
                    _ => file.clone(),
                };
                if !outside.contains(&said) {
                    outside.push(said);
                }
            }
            Some(if outside.is_empty() {
                Self::Inside
            } else {
                Self::Outside(outside)
            })
        };
        let looked = tokio::time::timeout(CHECK, look).await;
        looked.ok().flatten().unwrap_or(Self::Unknown)
    }

    /// What to ask about the change `params` ask for, or `None` when it needs
    /// no asking: it is inside, and no more than the edit is asked for. `asker`
    /// is who it says is asking.
    pub(super) fn question(&self, asker: &str, params: &Value) -> Option<zeron_proto::UserInputQuestion> {
        let grant = &params["grantRoot"];
        let what = match self {
            Self::Inside if grant.is_null() => return None,
            Self::Inside => "files".to_owned(),
            Self::Outside(files) => format!("{}, outside this thread's folder", files.join(", ")),
            Self::Unknown => "files, maybe outside this thread's folder".to_owned(),
        };
        let more = match grant.as_str() {
            Some(root) if !root.trim().is_empty() => {
                format!(", and to write anywhere in {root}")
            }
            None if grant.is_null() => String::new(),
            _ => ", and to write in more places".to_owned(),
        };
        Some(crate::approval::question(
            "Approve file change",
            format!("{asker} wants to modify {what}{more}. Allow it?"),
        ))
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use serde_json::json;
    use std::os::unix::fs::symlink;
    use std::path::PathBuf;

    /// A thread's folder `work` beside a folder `out`.
    struct Space(tempfile::TempDir);

    impl Space {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            for sub in ["work/src", "out"] {
                std::fs::create_dir_all(dir.path().join(sub)).unwrap();
            }
            for file in ["work/a", "out/secret"] {
                std::fs::write(dir.path().join(file), "a\n").unwrap();
            }
            Self(dir)
        }

        fn at(&self, path: &str) -> PathBuf {
            self.0.path().join(path)
        }

        async fn reach_from(&self, root: &str, changes: Value) -> Reach {
            Reach::of(
                Named::of(&changes).as_ref(),
                self.at(root).to_str().unwrap(),
            )
            .await
        }

        /// Of an edit of each of `files`, in `work`.
        async fn reach(&self, files: &[&str]) -> Reach {
            let changes = files
                .iter()
                .map(|file| json!({ "path": self.at(file), "kind": { "type": "add" } }));
            self.reach_from("work", changes.collect()).await
        }

        /// As told of a file whose own path says where it is.
        fn outside(&self, files: &[&str]) -> Reach {
            Reach::Outside(
                files
                    .iter()
                    .map(|file| self.at(file).display().to_string())
                    .collect(),
            )
        }
    }

    #[tokio::test]
    async fn an_edit_is_inside_only_when_every_file_is() {
        let space = Space::new();
        for inside in [
            "work/a",
            "work/new",
            "work/new/folder/file",
            "work/src/../a",
            "work/..name",
        ] {
            assert_eq!(space.reach(&[inside]).await, Reach::Inside, "{inside}");
        }
        assert_eq!(space.reach(&["work/a", "work/src/b"]).await, Reach::Inside);
        // A folder whose name starts the same is another.
        for outside in [
            "out/secret",
            "out/new",
            "work/../out/secret",
            "work-too/a",
            "new/folder/file",
        ] {
            assert_eq!(
                space.reach(&[outside]).await,
                space.outside(&[outside]),
                "{outside}"
            );
        }
        assert_eq!(
            space
                .reach(&["work/a", "out/b", "work/src/b", "out/b", "out/secret"])
                .await,
            space.outside(&["out/b", "out/secret"]),
            "those outside alone, each once"
        );
        let null = json!([{ "path": "/dev/null", "kind": { "type": "delete" } }]);
        assert_eq!(
            space.reach_from("work", null).await,
            Reach::Outside(vec!["/dev/null".into()])
        );
    }

    #[tokio::test]
    async fn links_are_followed() {
        let space = Space::new();
        symlink(space.at("out"), space.at("work/folder")).unwrap();
        symlink("../out/secret", space.at("work/file")).unwrap();
        symlink("../out/not-there", space.at("work/nowhere")).unwrap();
        symlink("src", space.at("work/within")).unwrap();
        symlink(space.at("work"), space.at("alias")).unwrap();
        assert_eq!(space.reach(&["work/within/new"]).await, Reach::Inside);
        let real = space.0.path().canonicalize().unwrap();
        for (file, leads_to) in [
            ("work/folder/new", "out/new"),
            ("work/folder/new/deep", "out/new/deep"),
            ("work/file", "out/secret"),
        ] {
            let said = format!(
                "{} (leads to {})",
                space.at(file).display(),
                real.join(leads_to).display()
            );
            assert_eq!(space.reach(&[file]).await, Reach::Outside(vec![said]));
        }
        // Writing to it makes what it names.
        let said = format!(
            "{} (where it leads can't be told)",
            space.at("work/nowhere").display()
        );
        assert_eq!(
            space.reach(&["work/nowhere"]).await,
            Reach::Outside(vec![said])
        );
        // The run's folder by a link: by that name and by its own.
        let changes = json!([{ "path": space.at("alias/a") }, { "path": real.join("work/new") }]);
        assert_eq!(space.reach_from("alias", changes).await, Reach::Inside);
    }

    #[tokio::test]
    async fn a_move_is_where_it_ends_too() {
        let space = Space::new();
        let moved = |from: &str, to: &str| json!([{ "path": space.at(from), "kind": { "type": "update", "move_path": space.at(to) } }]);
        assert_eq!(
            space.reach_from("work", moved("work/a", "work/b")).await,
            Reach::Inside
        );
        assert_eq!(
            space.reach_from("work", moved("work/a", "out/a")).await,
            space.outside(&["out/a"])
        );
        assert_eq!(
            space
                .reach_from("work", moved("out/secret", "work/b"))
                .await,
            space.outside(&["out/secret"])
        );
        // Codex's `null`, for one that stays.
        let stays = json!([{ "path": space.at("work/a"), "kind": { "type": "update", "move_path": null } }]);
        assert_eq!(space.reach_from("work", stays).await, Reach::Inside);
    }

    #[tokio::test]
    async fn what_cannot_be_told_is_unknown() {
        let space = Space::new();
        let a = space.at("work/a");
        for changes in [
            json!(null),
            json!([]),
            json!([{ "path": a }, { "kind": { "type": "add" } }]),
            json!([{ "path": a, "kind": { "type": "update", "move_path": 1 } }]),
            json!([{ "path": "a", "kind": { "type": "add" } }]),
        ] {
            assert_eq!(
                space.reach_from("work", changes.clone()).await,
                Reach::Unknown,
                "{changes}"
            );
        }
        let changes = json!([{ "path": a }]);
        assert_eq!(
            space.reach_from("gone", changes.clone()).await,
            Reach::Unknown
        );
        let named = Named::of(&changes);
        for root in ["", "work"] {
            assert_eq!(
                Reach::of(named.as_ref(), root).await,
                Reach::Unknown,
                "{root:?}"
            );
        }
    }

    /// A plain read there is asked; an edit is not, but for one outside it.
    #[tokio::test]
    async fn a_folder_the_home_is_in_still_holds_edits() {
        let home = PathBuf::from(std::env::var_os("HOME").expect("a home"))
            .canonicalize()
            .unwrap();
        let root = home.to_str().unwrap();
        assert!(
            Workspace::of(root, std::slice::from_ref(&home))
                .await
                .is_none()
        );
        let edit = |path: PathBuf| Named::of(&json!([{ "path": path }]));
        let inside = edit(home.join("no-such-folder/file"));
        assert_eq!(Reach::of(inside.as_ref(), root).await, Reach::Inside);
        let outside = edit(PathBuf::from("/no-such-folder/file"));
        assert_eq!(
            Reach::of(outside.as_ref(), root).await,
            Reach::Outside(vec!["/no-such-folder/file".into()])
        );
    }

    /// Everything is in the disk's root, and what the kernel answers is no file.
    #[tokio::test]
    async fn the_whole_disk_and_the_kernels_folders_hold_no_edit() {
        for (root, file) in [
            ("/", "/no-such-folder/file"),
            ("/usr/..", "/no-such-folder/file"),
            ("/proc", "/proc/self/comm"),
            ("/dev", "/dev/null"),
            ("/dev/fd", "/dev/fd/1"),
            ("/sys", "/sys/file"),
        ] {
            let named = Named::of(&json!([{ "path": file }]));
            assert_eq!(
                Reach::of(named.as_ref(), root).await,
                Reach::Unknown,
                "{root}"
            );
        }
    }

    #[test]
    fn the_question_says_what_is_outside() {
        let ask = |reach: Reach, params: Value| reach.question("ChatGPT", &params).map(|q| q.question);
        let outside = || Reach::Outside(vec!["/o/a".into(), "/o/b".into()]);
        let none = || json!({ "grantRoot": null });
        assert_eq!(ask(Reach::Inside, none()), None);
        assert_eq!(
            ask(outside(), none()).unwrap(),
            "ChatGPT wants to modify /o/a, /o/b, outside this thread's folder. Allow it?"
        );
        assert_eq!(
            ask(Reach::Unknown, json!({})).unwrap(),
            "ChatGPT wants to modify files, maybe outside this thread's folder. Allow it?"
        );
        assert_eq!(
            ask(Reach::Inside, json!({ "grantRoot": "/o" })).unwrap(),
            "ChatGPT wants to modify files, and to write anywhere in /o. Allow it?"
        );
        assert_eq!(
            ask(outside(), json!({ "grantRoot": "/o" })).unwrap(),
            "ChatGPT wants to modify /o/a, /o/b, outside this thread's folder, and to write anywhere in /o. Allow it?"
        );
        for unnamed in [json!(["/o"]), json!(""), json!(" ")] {
            assert_eq!(
                ask(Reach::Inside, json!({ "grantRoot": unnamed })).unwrap(),
                "ChatGPT wants to modify files, and to write in more places. Allow it?"
            );
        }
    }

    #[test]
    fn an_old_codex_may_leave_a_file_out() {
        let names =
            |version: &str| names_every_file(Some(&semver::Version::parse(version).unwrap()));
        assert!(!names_every_file(None), "nor is one not known gone by");
        assert!(names("0.148.0") && names("0.180.0"));
        assert!(!names("0.147.0") && !names("0.146.1") && !names("0.148.0-alpha.1"));
    }
}
