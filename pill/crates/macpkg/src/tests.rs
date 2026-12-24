use std::io::Read;

use crate::fixtures::{cpio, cpio_entry, dir, file, gzip, pkg, pkg_with_payload, stored, symlink, xar, xar_with_toc, zlib, CpioEntry, XarFile};
use crate::{read_payload, EntryKind, Error};

/// Every entry read: its name, kind and body.
fn read(pkg: &[u8]) -> Result<Vec<(String, EntryKind, Vec<u8>)>, Error> {
    let mut out = Vec::new();
    read_payload(pkg, |name, kind, body: &mut dyn Read| -> Result<(), Error> {
        let mut bytes = Vec::new();
        body.read_to_end(&mut bytes).map_err(|err| crate::io_error("a file", err))?;
        out.push((name.to_string(), kind, bytes));
        Ok(())
    })?;
    Ok(out)
}

#[track_caller]
fn refused(what: &str, pkg: &[u8], says: &str) {
    let err = read(pkg).expect_err(what).to_string();
    assert!(err.starts_with("invalid macOS installer package: ") && err.contains(says), "{what}: {err}");
}

fn sample() -> Vec<CpioEntry> {
    vec![dir("."), dir("./aws-cli"), file("./aws-cli/aws", 0o755, b"\xca\xfe\xba\xbe-universal"), dir("./aws-cli/awscli/data"), file("./aws-cli/awscli/data/ac.index", 0o644, &[7u8; 70_000]), file("./aws-cli/Lorem ipsum.txt", 0o644, b"")]
}

#[test]
fn a_component_package_hands_over_its_payload_and_nothing_else() {
    let entries = read(&pkg(&sample())).unwrap();
    let names: Vec<&str> = entries.iter().map(|(name, ..)| name.as_str()).collect();
    assert_eq!(names, [".", "./aws-cli", "./aws-cli/aws", "./aws-cli/awscli/data", "./aws-cli/awscli/data/ac.index", "./aws-cli/Lorem ipsum.txt"]);
    assert_eq!(entries[2].1, EntryKind::File { executable: true });
    assert_eq!(entries[2].2, b"\xca\xfe\xba\xbe-universal");
    assert_eq!(entries[4].1, EntryKind::File { executable: false });
    assert_eq!(entries[4].2.len(), 70_000);
    assert_eq!(entries[1].1, EntryKind::Dir);
    assert!(entries.iter().all(|(name, ..)| !name.contains("postinstall")), "the package's scripts are never read");
}

#[test]
fn a_bare_cpio_payload_is_read_too() {
    let entries = read(&pkg_with_payload(&cpio(&sample()))).unwrap();
    assert_eq!(entries.len(), 6);
}

#[test]
fn links_and_special_files_are_named_for_the_extractor_to_judge() {
    let fifo = CpioEntry { name: "./pipe".into(), mode: 0o010_644, nlink: 1, body: Vec::new() };
    let device = CpioEntry { name: "./disk".into(), mode: 0o060_644, nlink: 1, body: Vec::new() };
    let entries = read(&pkg(&[symlink("./aws-cli/current", "../../etc"), fifo, device])).unwrap();
    assert_eq!(entries[0].1, EntryKind::Symlink("../../etc".into()));
    assert_eq!(entries[1].1, EntryKind::Special("FIFO"));
    assert_eq!(entries[2].1, EntryKind::Special("block device"));
}

#[test]
fn the_extractors_refusal_stops_the_reading() {
    let mut seen = 0;
    let err = read_payload(&pkg(&sample()), |name, _, _| -> Result<(), String> {
        seen += 1;
        if name.ends_with("/aws") { Err(format!("refused {name}")) } else { Ok(()) }
    })
    .unwrap_err();
    assert_eq!((err.as_str(), seen), ("refused ./aws-cli/aws", 3));
}

#[test]
fn an_extractor_that_reads_part_of_a_file_still_lands_on_the_next_entry() {
    let mut names = Vec::new();
    read_payload(&pkg(&sample()), |name, _, body| -> Result<(), Error> {
        let mut one = [0u8; 1];
        let _ = body.read(&mut one).unwrap();
        names.push(name.to_string());
        Ok(())
    })
    .unwrap();
    assert_eq!(names.len(), 6);
}

#[test]
fn what_is_not_a_well_formed_xar_is_refused() {
    let good = pkg(&sample());
    refused("not a XAR", b"PK\x03\x04 not a xar at all, but long enough", "not a XAR archive");
    refused("a header cut short", &good[..20], "XAR header is cut short");
    let mut v2 = good.clone();
    v2[7] = 2;
    refused("XAR version 2", &v2, "only version 1");
    let mut short_header = good.clone();
    short_header[5] = 20;
    refused("a header under 28 bytes", &short_header, "shorter than 28 bytes");
    let mut huge = good.clone();
    huge[16..24].copy_from_slice(&(64u64 << 20).to_be_bytes());
    refused("a table of contents over the limit", &huge, "at most");
    let mut past = good.clone();
    past[8..16].copy_from_slice(&(u64::MAX - 8).to_be_bytes());
    refused("a table of contents past the end", &past, "table of contents is cut short");
    let mut wrong_size = good.clone();
    let stated = u64::from_be_bytes(good[16..24].try_into().unwrap());
    wrong_size[16..24].copy_from_slice(&(stated - 1).to_be_bytes());
    refused("a table of contents of another size", &wrong_size, "not the size its header says");
}

#[test]
fn a_table_of_contents_it_cannot_trust_is_refused() {
    let toc = |inner: &str| xar_with_toc(inner);
    refused("not XML", &toc("<xar><toc>"), "not XML it reads");
    refused("a DTD", &toc("<!DOCTYPE xar [<!ENTITY a \"aaaa\">]><xar><toc/></xar>"), "not XML it reads");
    refused("another root", &toc("<zip><toc/></zip>"), "not a XAR one");
    refused("no toc", &toc("<xar/>"), "has no <toc>");
    refused("no payload", &xar(&[stored("Distribution", b"x")]), "holds no Payload");
    refused("a product of two components", &xar(&[stored("a.pkg/Payload", &gzip(&cpio(&[]))), stored("b.pkg/Payload", &gzip(&cpio(&[])))]), "holds 2 Payloads");
    let compressed = XarFile { path: "aws-cli.pkg/Payload".into(), encoding: "application/x-gzip".into(), stored: zlib(&gzip(&cpio(&[]))), size: Some(10) };
    refused("a payload compressed again", &xar(&[compressed]), "only a Payload stored as it is");
    let bzip = XarFile { encoding: "application/x-bzip2".into(), ..stored("aws-cli.pkg/Payload", b"BZh9") };
    refused("a bzip2 payload", &xar(&[bzip]), "stored as application/x-bzip2");
    let mut cut = pkg(&sample());
    cut.truncate(cut.len() - 100);
    refused("a heap cut short", &cut, "Payload is cut short");
    let renamed = "<xar><toc><file id=\"1\"><type>file</type><name>Payload</name><name>Scripts</name><data><offset>0</offset><length>0</length><size>0</size></data></file></toc></xar>";
    refused("a file of two names", &toc(renamed), "two different names");
    let nameless_number = "<xar><toc><file id=\"1\"><type>file</type><name>Payload</name><data><offset>-1</offset><length>0</length><size>0</size></data></file></toc></xar>";
    refused("a negative offset", &toc(nameless_number), "offset is not a number");
}

#[test]
fn only_a_gzip_odc_cpio_payload_is_read() {
    refused("a pbzx payload", &pkg_with_payload(b"pbzx\0\0\0\0\0\x10\0\0"), "pbzx");
    refused("something else", &pkg_with_payload(b"\x89PNG\r\n\x1a\n"), "not a gzip cpio archive");
    let mut newc = b"070701".to_vec();
    newc.extend_from_slice(&[b'0'; 104]);
    refused("a newc cpio", &pkg_with_payload(&gzip(&newc)), "other than odc");
    let mut not_octal = cpio(&sample());
    not_octal[20] = b'9';
    refused("a mode that is not octal", &pkg_with_payload(&gzip(&not_octal)), "mode is not octal");
    let gz = gzip(&cpio(&sample()));
    refused("a gzip cut short", &pkg_with_payload(&gz[..gz.len() / 2]), "cut short");
    let mut bad_crc = gz.clone();
    let at = bad_crc.len() - 8;
    bad_crc[at] ^= 0xff;
    refused("a gzip whose CRC does not match", &pkg_with_payload(&bad_crc), "invalid macOS installer package");
}

#[test]
fn a_cpio_that_hides_or_breaks_something_is_refused() {
    let hard = CpioEntry { nlink: 2, ..file("./aws-cli/aws", 0o755, b"x") };
    refused("a hard link", &pkg(&[hard]), "hard-linked file");
    let mut after = cpio(&sample());
    after.extend_from_slice(b"smuggled");
    refused("data after the trailer", &pkg_with_payload(&gzip(&after)), "after its cpio's end");
    let mut second = cpio(&sample());
    cpio_entry(&mut second, &file("./late", 0o755, b"x"));
    refused("an entry after the trailer", &pkg_with_payload(&gzip(&second)), "after its cpio's end");
    let long = "a/".repeat(2100);
    refused("a name over the limit", &pkg(&[file(&long, 0o644, b"")]), "longer than 4096 bytes");
    let folder_body = CpioEntry { body: b"x".to_vec(), ..dir("./aws-cli") };
    refused("a folder with a body", &pkg(&[folder_body]), "has a body");
    refused("a link to nothing", &pkg(&[symlink("./l", "")]), "links to no target");
    let mut short = Vec::new();
    cpio_entry(&mut short, &file("./aws-cli/aws", 0o755, &[1u8; 100]));
    short.truncate(short.len() - 10);
    refused("a file cut short", &pkg_with_payload(&gzip(&short)), "cut short");
    let mut unended = Vec::new();
    cpio_entry(&mut unended, &file("./aws-cli/aws", 0o755, b"x"));
    refused("no trailer", &pkg_with_payload(&gzip(&unended)), "cpio is cut short");
    let mut bad_name = Vec::new();
    cpio_entry(&mut bad_name, &CpioEntry { name: "a\0b".into(), mode: 0o100_644, nlink: 1, body: Vec::new() });
    refused("a name with a NUL", &pkg_with_payload(&gzip(&bad_name)), "NUL-ended");
}
