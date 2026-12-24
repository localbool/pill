//! No test file is left out of its binary. A file in `tests/<group>/` is
//! built only when that folder's `main.rs` lists it: one dropped from the
//! list (a merge resolved wrongly, say) would stop running with nothing
//! said, `cargo test` and clippy still green.
//!
//! Run with `cargo test -p pill-record --test invariants test_inventory::`.

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

/// What is wrong between a group's files (their stems, `main` aside) and
/// what its `main.rs` lists, a line each; none when they agree. `common`
/// is listed by every group and lives beside them. Only a line that is
/// `mod <name>;` and nothing else lists a file, so one commented out does not.
fn problems(group: &str, files: &BTreeSet<String>, main: &str) -> Vec<String> {
    let mut listed: BTreeMap<&str, usize> = BTreeMap::new();
    for name in main.lines().filter_map(|line| line.trim().strip_prefix("mod ")?.strip_suffix(';')) {
        *listed.entry(name).or_default() += 1;
    }
    let mut out = Vec::new();
    for file in files.iter().filter(|file| !listed.contains_key(file.as_str())) {
        out.push(format!("+ tests/{group}/main.rs lacks `mod {file};`: the tests in tests/{group}/{file}.rs never run"));
    }
    for (name, times) in &listed {
        if *name != "common" && !files.contains(*name) {
            out.push(format!("- tests/{group}/main.rs lists `mod {name};`: there is no tests/{group}/{name}.rs"));
        }
        if *times > 1 {
            out.push(format!("- tests/{group}/main.rs lists `mod {name};` {times} times"));
        }
    }
    out
}

/// [`problems`] of every group in a `tests` folder, and how many groups.
fn problems_in(tests: &Path) -> (usize, Vec<String>) {
    let mut groups = 0;
    let mut out = Vec::new();
    for entry in std::fs::read_dir(tests).unwrap() {
        let dir = entry.unwrap().path();
        let group = dir.file_name().unwrap().to_str().unwrap().to_owned();
        if !dir.is_dir() || group == "common" {
            continue;
        }
        let mut files: BTreeSet<String> = std::fs::read_dir(&dir)
            .unwrap()
            .map(|file| file.unwrap().path())
            .filter(|file| file.extension().is_some_and(|ext| ext == "rs"))
            .map(|file| file.file_stem().unwrap().to_str().unwrap().to_owned())
            .collect();
        if files.is_empty() {
            continue;
        }
        groups += 1;
        if files.remove("main") {
            out.extend(problems(&group, &files, &std::fs::read_to_string(dir.join("main.rs")).unwrap()));
        } else {
            out.push(format!("+ tests/{group}/ has no main.rs: none of its tests run"));
        }
    }
    out.sort();
    (groups, out)
}

#[test]
fn every_test_file_is_listed_in_its_groups_main() {
    let (groups, wrong) = problems_in(&Path::new(env!("CARGO_MANIFEST_DIR")).join("tests"));
    assert!(groups > 0, "the premise: the groups were found");
    assert!(wrong.is_empty(), "test files and the lists that build them differ:\n{}", wrong.join("\n"));
}

/// The check above, on a folder that is wrong in each way it looks for.
#[test]
fn a_file_left_out_listed_twice_or_gone_is_told() {
    let tests = std::env::temp_dir().join(format!("pill-test-inventory-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tests);
    let write = |path: &str, body: &str| {
        let path = tests.join(path);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, body).unwrap();
    };
    let head = "//! A group.\n\n#[path = \"../common/mod.rs\"]\nmod common;\n\n";
    write("common/mod.rs", "");
    write("alone.rs", "");
    write("wiki/pages.rs", "");
    write("wiki/links.rs", "");
    write("wiki/main.rs", &format!("{head}mod links;\nmod pages;\n"));
    assert_eq!(problems_in(&tests), (1, Vec::new()), "the premise: a folder in order");

    write("wiki/main.rs", &format!("{head}mod gone;\nmod links;\nmod links;\n// mod pages;\n"));
    write("board/posts.rs", "");
    let (groups, wrong) = problems_in(&tests);
    let _ = std::fs::remove_dir_all(&tests);
    assert_eq!(groups, 2);
    assert_eq!(
        wrong,
        [
            "+ tests/board/ has no main.rs: none of its tests run",
            "+ tests/wiki/main.rs lacks `mod pages;`: the tests in tests/wiki/pages.rs never run",
            "- tests/wiki/main.rs lists `mod gone;`: there is no tests/wiki/gone.rs",
            "- tests/wiki/main.rs lists `mod links;` 2 times",
        ]
    );
}
