//! A provider reached over TLS: a stand-in that shows a certificate made
//! here, a turn in each format through it, and certificates that should be
//! refused, refused before anything is sent.
//!
//! The certificates are made in the test itself ([`self_signed`]), so no
//! program has to be on the machine. The gateway's TLS is rustls (src/tls.rs): a
//! trusted certificate is a root, and a `CA:TRUE` one is taken as a root but
//! refused when the server shows it as its own; names come from the
//! subjectAltName alone. So the provider's certificates are made as a
//! server's (`CA:FALSE`, a SAN), and two tests pin what a person is told
//! when theirs is not.

mod common;

use std::path::{Path, PathBuf};
use std::time::Duration;

use common::*;
use pill_gateway::hub::{AccountView, Ended, ModelState};

/// A directory of this test's own, empty.
fn room(name: &str) -> PathBuf {
    let dir =
        Path::new(env!("CARGO_TARGET_TMPDIR")).join(format!("tls-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

struct Made {
    /// The certificate and its key, in PEM.
    certificate: Vec<u8>,
    key: Vec<u8>,
    /// The file the certificate is in.
    file: PathBuf,
}

/// Makes a key and a server's certificate for these names that it signs
/// itself.
fn certificate(dir: &Path, file: &str, names: &[&str]) -> Made {
    certificate_with(dir, file, "a stand-in provider", names, CertificateFor::Server)
}

/// Makes a key and a certificate that signs itself, and writes the
/// certificate to its file.
fn certificate_with(
    dir: &Path,
    file: &str,
    name: &str,
    names: &[&str],
    made_for: CertificateFor,
) -> Made {
    let (certificate, key) = self_signed(name, names, made_for);
    let path = dir.join(format!("{file}.pem"));
    std::fs::write(&path, &certificate).unwrap();
    Made {
        certificate: certificate.into_bytes(),
        key: key.into_bytes(),
        file: path,
    }
}

/// An account whose address is the stand-in's, over TLS.
fn over_tls(name: &str, format: &str, provider: &Standin) -> AccountView {
    let mut account = account(name, format, provider.addr);
    account.address = format!("https://127.0.0.1:{}", provider.addr.port());
    account
}

#[test]
fn a_turn_in_each_format_goes_through_a_provider_reached_over_tls() {
    let dir = room("turn");
    let made = certificate(&dir, "provider", &["127.0.0.1", "localhost"]);
    let provider = Standin::start_tls(&made.certificate, &made.key, |seen, _| {
        match seen.path.as_str() {
            "/v1/messages" => messages_stream(),
            _ => responses_stream(),
        }
    });
    let world = World::start(
        vec![
            over_tls("a", "messages", &provider),
            over_tls("b", "responses", &provider),
        ],
        |config| config.trusted_certificates = vec![made.file.clone()],
    );
    let (one, two) = (world.thread(1), world.thread(2));
    run(async {
        // Two turns of each: the second on the connection the first made.
        for _ in 0..2 {
            let reply = ask_messages(world.addr, &one, true).await;
            assert_eq!(reply.status, 200, "{}", reply.text());
            assert_eq!(reply.header("x-pill-origin"), Some("provider"));
            assert!(!reply.broken);
            assert!(reply
                .text()
                .ends_with("event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"));
            let reply = ask_responses(world.addr, &two, true).await;
            assert_eq!(reply.status, 200, "{}", reply.text());
            assert!(!reply.broken);
            assert!(reply.text().contains("event: response.completed\n"));
        }
    });

    // What the provider received came through TLS: it takes nothing else.
    // The account's key and the model's name there were in it.
    let seen = provider.seen();
    assert_eq!(seen.len(), 4);
    let to_a: Vec<_> = seen.iter().filter(|s| s.path == "/v1/messages").collect();
    let to_b: Vec<_> = seen.iter().filter(|s| s.path == "/v1/responses").collect();
    assert_eq!((to_a.len(), to_b.len()), (2, 2));
    assert_eq!(to_a[0].header("x-api-key"), Some(key_of("a").as_str()));
    let bearer = format!("Bearer {}", key_of("b"));
    assert_eq!(to_b[0].header("authorization"), Some(bearer.as_str()));
    assert!(String::from_utf8_lossy(&to_a[0].body).contains("\"small-one-at-a\""));
    assert!(String::from_utf8_lossy(&to_b[0].body).contains("\"small-one-at-b\""));

    let records = world.records(4);
    assert_eq!(records.len(), 4);
    for record in &records {
        assert_eq!((record.status, record.ended), (200, Ended::Done));
        assert!(record.streamed && record.attempts == 1);
        assert!(record.sizes.output.is_some(), "{record:?}");
    }
    assert_eq!(world.hub.reports.state_of(MODEL), Some(ModelState::Up));
}

/// Asks once through an account whose certificate must be refused, and
/// checks that the caller is told so and that nothing reached the provider.
/// What the caller was told, the last time.
fn refused(world: &World, provider: &Standin, token: &str) -> String {
    let mut told = String::new();
    for _ in 0..3 {
        let reply = run(ask_messages(world.addr, token, true));
        assert_eq!(reply.status, 502, "{}", reply.text());
        assert_eq!(reply.header("x-pill-origin"), Some("provider"));
        assert_eq!(reply.json()["error"]["code"], "provider_unreachable");
        let said = reply.text();
        assert!(said.contains("the TLS handshake failed"), "{said}");
        assert!(said.contains("nothing was sent"), "{said}");
        // Neither the caller's token nor the account's key is in the answer.
        assert!(!said.contains(token) && !said.contains(&key_of("a")));
        told = said;
    }
    assert!(provider.seen().is_empty(), "a request reached the provider");
    let records = world.records(3);
    assert_eq!(records.len(), 3);
    for record in &records {
        assert_eq!((record.status, record.ended), (502, Ended::Unreachable));
        assert_eq!(record.bytes_out, 0);
    }
    // It is held against the address as any failure to reach it is, and
    // against the account not at all.
    assert!(world.hub.accounts.learnings().is_empty());
    world.gateway.flush();
    assert!(matches!(
        world.hub.reports.state_of(MODEL),
        Some(ModelState::Down { .. })
    ));
    told
}

#[test]
fn a_certificate_nobody_the_gateway_trusts_has_signed_is_refused() {
    let dir = room("unknown");
    let made = certificate(&dir, "provider", &["127.0.0.1", "localhost"]);
    let provider = Standin::start_tls(&made.certificate, &made.key, |_, _| messages_stream());
    // The gateway is not told to trust it.
    let world = World::start(vec![over_tls("a", "messages", &provider)], |_| {});
    let token = world.thread(1);
    refused(&world, &provider, &token);
}

#[test]
fn a_certificate_for_another_name_is_refused() {
    let dir = room("misnamed");
    // Trusted, and made for somewhere else.
    let made = certificate(&dir, "elsewhere", &["elsewhere.test", "192.0.2.7"]);
    let provider = Standin::start_tls(&made.certificate, &made.key, |_, _| messages_stream());
    let world = World::start(vec![over_tls("a", "messages", &provider)], |config| {
        config.trusted_certificates = vec![made.file.clone()]
    });
    let token = world.thread(1);
    refused(&world, &provider, &token);
}

/// What `openssl req -x509` makes by default (`v3_ca`): a CA's certificate,
/// here with the right names. Trusted, it is a root; shown by the server as
/// its own, webpki refuses it, and the person is told how to make one that
/// works.
#[test]
fn a_ca_certificate_shown_as_the_servers_own_is_refused_with_what_to_do() {
    let dir = room("ca-true");
    let made = certificate_with(
        &dir,
        "ca-true",
        "a stand-in provider",
        &["127.0.0.1", "localhost"],
        CertificateFor::Ca,
    );
    let provider = Standin::start_tls(&made.certificate, &made.key, |_, _| messages_stream());
    let world = World::start(vec![over_tls("a", "messages", &provider)], |config| {
        config.trusted_certificates = vec![made.file.clone()]
    });
    let token = world.thread(1);
    let said = refused(&world, &provider, &token);
    assert!(said.contains("CA:TRUE") && said.contains("CA:FALSE"), "{said}");
    assert!(said.contains("subjectAltName") && said.contains("CaUsedAsEndEntity"), "{said}");
}

/// A server's certificate that names the address only in its common name:
/// OpenSSL took the CN, webpki takes the subjectAltName alone.
#[test]
fn a_certificate_named_only_in_its_common_name_is_refused_with_what_to_do() {
    let dir = room("cn-only");
    let made = certificate_with(&dir, "cn-only", "127.0.0.1", &[], CertificateFor::Server);
    let provider = Standin::start_tls(&made.certificate, &made.key, |_, _| messages_stream());
    let world = World::start(vec![over_tls("a", "messages", &provider)], |config| {
        config.trusted_certificates = vec![made.file.clone()]
    });
    let token = world.thread(1);
    let said = refused(&world, &provider, &token);
    assert!(said.contains("subjectAltName") && said.contains("NotValidForName"), "{said}");
    assert!(said.contains("common name alone"), "{said}");
}

#[test]
fn an_address_that_does_not_speak_tls_is_not_spoken_to_in_the_clear() {
    // A plain provider, at an address the account says is reached over TLS.
    // It takes the connection and waits for a request that never comes: the
    // handshake gets no answer. A connection is given 500 ms to be made.
    let provider = Standin::start(|_, _| messages_stream());
    let world = World::start(vec![over_tls("a", "messages", &provider)], |config| {
        short_waits(config, 2_000)
    });
    let token = world.thread(1);
    let reply = run(ask_messages(world.addr, &token, true));
    assert_eq!(reply.status, 502, "{}", reply.text());
    assert_eq!(reply.json()["error"]["code"], "provider_unreachable");
    // The time a connection is given covers the handshake: the caller is
    // told then, and not when the wait for an answer would have run out.
    assert!(
        reply.ended_after >= Duration::from_millis(450)
            && reply.ended_after < Duration::from_millis(1_400),
        "{:?}",
        reply.ended_after
    );
    // The stand-in read the start of a handshake and no request: the key
    // never left.
    assert!(provider.seen().is_empty());
    let records = world.records(1);
    assert_eq!(records[0].ended, Ended::Unreachable);
}

#[test]
fn the_gateway_does_not_start_with_a_certificate_file_it_cannot_read() {
    let dir = room("unreadable");
    let missing = dir.join("no-such-file.pem");
    let hub = pill_gateway::memory::MemoryHub::default();
    let config = pill_gateway::Config {
        listen: vec!["127.0.0.1:0".parse().unwrap()],
        trusted_certificates: vec![missing],
        ..pill_gateway::Config::default()
    };
    let error = match pill_gateway::Gateway::start(config, hub.hub()) {
        Ok(_) => panic!("it started"),
        Err(error) => error,
    };
    assert!(error.contains("cannot read the certificates"), "{error}");
    assert!(error.contains("no-such-file.pem"), "{error}");
}
