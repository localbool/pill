//! TLS for every connection pill.dev makes to an address it does not run:
//! rustls with the `ring` provider, never the system's OpenSSL, so a Linux
//! build links no `libssl` and runs where none is installed.
//!
//! A certificate is checked against the system's own (`rustls-native-certs`),
//! or where the system has none (a minimal container with no
//! `/etc/ssl/certs`), against the Mozilla roots built in (`webpki-roots`),
//! and against any file of certificates the caller is told to trust as well.
//! TLS 1.2 and 1.3 only. There is no setting that accepts a certificate
//! unchecked.
//!
//! The hub's own HTTPS client is made of the same settings
//! (`pill_hub::decisions::https`).

use std::path::PathBuf;
use std::sync::{Arc, OnceLock};

use rustls::pki_types::pem::PemObject;
use rustls::pki_types::CertificateDer;
use rustls::{ClientConfig, RootCertStore};

/// The roots every connection trusts: the system's, else the built-in ones.
/// Reading the system's takes long enough to matter, so it is done once.
pub fn system_roots() -> &'static RootCertStore {
    static ROOTS: OnceLock<RootCertStore> = OnceLock::new();
    ROOTS.get_or_init(|| {
        let mut roots = RootCertStore::empty();
        // A certificate of the system's that cannot be read is passed over,
        // as the system's own TLS library passes it over.
        let native = rustls_native_certs::load_native_certs();
        let (added, _ignored) = roots.add_parsable_certificates(native.certs);
        if added == 0 {
            // Said once, for whoever wonders why a CA the system was given
            // (a company's own) is not trusted.
            let why = native.errors.first().map(|e| format!(": {e}")).unwrap_or_default();
            eprintln!("pill TLS: no certificate of the system's could be read{why}; trusting the built-in Mozilla roots instead");
            roots.extend(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        }
        roots
    })
}

/// The settings of a TLS client that trusts the system's roots and each
/// certificate, in PEM, in the files `trusted` names: for an address whose
/// certificate the system does not know.
///
/// A file that cannot be read, that holds no certificate, or that holds one
/// that cannot be read (a `BEGIN CERTIFICATE` with no `END` among them) is
/// refused, and with it the whole of the settings.
///
/// A certificate trusted here is a root, never itself accepted as the
/// server's unless it is a server's: webpki refuses a CA's certificate
/// (`basicConstraints=CA:TRUE`, what `openssl req -x509` makes by default)
/// shown as the server's own, and takes only the `subjectAltName` as its
/// names, never the common name. A certificate that signs itself is made
/// with `CA:FALSE` and a SAN naming the address; or the server shows one
/// signed by a separate CA, and that CA is what is trusted.
/// [`handshake_failure`] says so in plain words when it happens.
pub fn client_config(trusted: &[PathBuf]) -> Result<Arc<ClientConfig>, String> {
    let mut roots = system_roots().clone();
    for path in trusted {
        let file = std::fs::read(path)
            .map_err(|e| format!("cannot read the certificates in {}: {e}", path.display()))?;
        let certificates = pem_certificates(&file).map_err(|()| {
            format!(
                "{} holds a certificate that cannot be read: a BEGIN CERTIFICATE line with no END CERTIFICATE after it",
                path.display()
            )
        })?;
        if certificates.is_empty() {
            return Err(format!("{} holds no certificate", path.display()));
        }
        for pem in certificates {
            let cannot =
                |e: &dyn std::fmt::Display| format!("{} holds a certificate that cannot be read: {e}", path.display());
            let der = CertificateDer::from_pem_slice(pem).map_err(|e| cannot(&e))?;
            roots.add(der).map_err(|e| cannot(&e))?;
        }
    }
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = ClientConfig::builder_with_provider(provider)
        .with_protocol_versions(&[&rustls::version::TLS13, &rustls::version::TLS12])
        .map_err(|e| format!("TLS cannot start: {e}"))?
        .with_root_certificates(roots)
        .with_no_client_auth();
    Ok(Arc::new(config))
}

/// Each certificate in a PEM file, markers included. A `BEGIN` with no `END`
/// before the next `BEGIN` or the end of the file is an error: a certificate
/// cut off is never passed over in silence.
pub(crate) fn pem_certificates(file: &[u8]) -> Result<Vec<&[u8]>, ()> {
    const BEGIN: &[u8] = b"-----BEGIN CERTIFICATE-----";
    const END: &[u8] = b"-----END CERTIFICATE-----";
    let find = |hay: &[u8], needle: &[u8]| hay.windows(needle.len()).position(|w| w == needle);
    let mut found = Vec::new();
    let mut rest = file;
    while let Some(begin) = find(rest, BEGIN) {
        let after = begin + BEGIN.len();
        let end = find(&rest[after..], END).ok_or(())?;
        if find(&rest[after..after + end], BEGIN).is_some() {
            return Err(());
        }
        let end = after + end + END.len();
        found.push(&rest[begin..end]);
        rest = &rest[end..];
    }
    Ok(found)
}

/// Why a connection could not be made, if it was the TLS handshake that
/// failed: the address showed a certificate that was not accepted, or did
/// not speak TLS. At most 300 bytes of it.
///
/// rustls's error reaches here inside an `io::Error` (tokio-rustls's),
/// itself inside another (hyper-rustls's). An `io::Error`'s `source()` skips
/// the error it holds, so each one on the way is opened with `get_ref()`.
pub fn handshake_failure(error: &(dyn std::error::Error + 'static)) -> Option<String> {
    let mut next = Some(error);
    while let Some(error) = next {
        if let Some(tls) = error.downcast_ref::<rustls::Error>() {
            let mut why = plain(tls);
            if why.len() > 300 {
                let cut = (0..=300).rev().find(|at| why.is_char_boundary(*at));
                why.truncate(cut.unwrap_or(0));
            }
            return Some(why);
        }
        next = match error.downcast_ref::<std::io::Error>().and_then(std::io::Error::get_ref) {
            Some(held) => Some(held as &(dyn std::error::Error + 'static)),
            None => error.source(),
        };
    }
    None
}

/// How [`handshake_failure`]'s words start for a certificate that does not
/// name the address (`NotValidForName`): whatever names it gives follow.
pub const NOT_FOR_THIS_ADDRESS: &str = "the address's certificate is not for this address";

/// rustls's reason, with what to do about it where a certificate is one the
/// person made: rustls (webpki) is stricter than OpenSSL was.
fn plain(error: &rustls::Error) -> String {
    use rustls::CertificateError;
    let rustls::Error::InvalidCertificate(certificate) = error else {
        return error.to_string();
    };
    match certificate {
        // webpki's own error, which rustls has no variant for.
        CertificateError::Other(other) if format!("{:?}", other.0) == "CaUsedAsEndEntity" => {
            "the address showed a CA's certificate (basicConstraints CA:TRUE) as its own; \
             a certificate that signs itself needs basicConstraints=CA:FALSE and a subjectAltName \
             naming the address, or the address shows one signed by a separate CA, which is what \
             is trusted (CaUsedAsEndEntity)"
                .to_owned()
        }
        // The class and what to do come before the names the certificate
        // gives, which can be long and many: cut at 300 bytes, the names are
        // what goes, never the class.
        CertificateError::NotValidForName | CertificateError::NotValidForNameContext { .. } => {
            let names = match certificate {
                CertificateError::NotValidForNameContext { presented, .. } if !presented.is_empty() => {
                    format!("it names {}", presented.join(", "))
                }
                _ => "it names nothing in a subjectAltName".to_owned(),
            };
            format!(
                "{NOT_FOR_THIS_ADDRESS} (NotValidForName): \
                 its subjectAltName must name it (DNS:<host> or IP:<address>), a common name alone \
                 is not taken; {names}"
            )
        }
        _ => error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_certificate_in_a_file_is_found() {
        let file = b"notes\n-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n\n-----BEGIN CERTIFICATE-----\nBBBB\n-----END CERTIFICATE-----\ntrailing";
        let found = pem_certificates(file).unwrap();
        assert_eq!(found.len(), 2);
        assert!(found[0].starts_with(b"-----BEGIN") && found[0].ends_with(b"-----"));
        assert!(found[1].windows(4).any(|w| w == b"BBBB"));
        assert!(pem_certificates(b"").unwrap().is_empty());
        assert!(pem_certificates(b"no certificate here").unwrap().is_empty());
        // Cut off at the end, or cut off before another.
        assert!(pem_certificates(b"-----BEGIN CERTIFICATE-----\ncut off").is_err());
        let cut_then_whole = b"-----BEGIN CERTIFICATE-----\ncut\n-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n";
        assert!(pem_certificates(cut_then_whole).is_err());
    }

    /// A certificate for another address that gives more names than 300
    /// bytes hold: the names are cut, the class and what to do are not.
    #[test]
    fn a_certificate_for_another_address_keeps_its_class_when_its_names_are_cut() {
        let presented = (0..8).map(|n| format!("DNS:expired-load-balancer-number-{n}.internal.example.com")).collect();
        let error = rustls::Error::InvalidCertificate(rustls::CertificateError::NotValidForNameContext {
            expected: rustls::pki_types::ServerName::try_from("router.example").unwrap(),
            presented,
        });
        let why = handshake_failure(&error).unwrap();
        assert!(why.len() <= 300 && why.starts_with(NOT_FOR_THIS_ADDRESS), "{why}");
        assert!(why.contains("(NotValidForName)") && why.contains("common name alone"), "{why}");
        assert!(why.contains("it names DNS:expired-load-balancer-number-0") && !why.contains("number-7"), "{why}");
    }

    #[test]
    fn a_file_that_holds_no_certificate_is_said_to() {
        let dir = std::env::temp_dir().join(format!("pill-gw-tls-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let empty = dir.join("empty.pem");
        std::fs::write(&empty, "nothing here").unwrap();
        let error = client_config(std::slice::from_ref(&empty)).unwrap_err();
        assert!(error.contains("holds no certificate"), "{error}");
        let missing = dir.join("missing.pem");
        let error = client_config(&[missing]).unwrap_err();
        assert!(error.contains("cannot read the certificates"), "{error}");
        // Not base64 at all, and base64 that is not a certificate.
        for (name, body) in [("bad.pem", "not a certificate"), ("junk.pem", "AAAA")] {
            let bad = dir.join(name);
            std::fs::write(&bad, format!("-----BEGIN CERTIFICATE-----\n{body}\n-----END CERTIFICATE-----\n")).unwrap();
            let error = client_config(&[bad]).unwrap_err();
            assert!(error.contains("cannot be read"), "{name}: {error}");
        }
        // A certificate cut off is refused, never passed over.
        let cut = dir.join("cut.pem");
        std::fs::write(&cut, "-----BEGIN CERTIFICATE-----\nMIIB\n").unwrap();
        let error = client_config(&[cut]).unwrap_err();
        assert!(error.contains("cannot be read") && error.contains("no END CERTIFICATE"), "{error}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_settings_trust_some_root_and_speak_nothing_older_than_tls_1_2() {
        let config = client_config(&[]).unwrap();
        assert!(!system_roots().is_empty(), "neither the system's roots nor the built-in ones");
        // rustls has no TLS 1.0 or 1.1 at all; every suite offered is 1.2 or 1.3.
        for suite in &config.crypto_provider().cipher_suites {
            let version = suite.version().version;
            assert!(
                matches!(version, rustls::ProtocolVersion::TLSv1_2 | rustls::ProtocolVersion::TLSv1_3),
                "{version:?}"
            );
        }
    }

    #[test]
    fn a_certificate_for_another_name_is_said_in_plain_words() {
        use rustls::pki_types::ServerName;
        let error = rustls::Error::InvalidCertificate(rustls::CertificateError::NotValidForNameContext {
            expected: ServerName::try_from("127.0.0.1").unwrap(),
            presented: vec!["DNS:elsewhere.test".into()],
        });
        let why = plain(&error);
        assert!(why.contains("it names DNS:elsewhere.test") && why.contains("subjectAltName"), "{why}");
        let bare = plain(&rustls::Error::InvalidCertificate(rustls::CertificateError::NotValidForName));
        assert!(bare.contains("names nothing in a subjectAltName"), "{bare}");
        // Anything else is rustls's own words.
        let other = rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer);
        assert_eq!(plain(&other), other.to_string());
    }

    #[test]
    fn a_handshake_failure_is_found_inside_an_io_error() {
        let rustls_error = rustls::Error::InvalidCertificate(rustls::CertificateError::UnknownIssuer);
        let io = std::io::Error::new(std::io::ErrorKind::InvalidData, rustls_error);
        let boxed: Box<dyn std::error::Error + Send + Sync> = Box::new(io);
        let why = handshake_failure(boxed.as_ref()).expect("found");
        assert!(why.contains("UnknownIssuer"), "{why}");
        // As hyper-rustls hands it on: tokio-rustls's io::Error inside its own.
        let rustls_error = rustls::Error::InvalidCertificate(rustls::CertificateError::NotValidForName);
        let inner = std::io::Error::new(std::io::ErrorKind::InvalidData, rustls_error);
        let outer: Box<dyn std::error::Error + Send + Sync> = Box::new(std::io::Error::other(inner));
        let why = handshake_failure(outer.as_ref()).expect("found two io::Errors down");
        assert!(why.contains("NotValidForName") && why.contains("subjectAltName"), "{why}");
        let refused = std::io::Error::new(std::io::ErrorKind::ConnectionRefused, "refused");
        assert_eq!(handshake_failure(&refused), None);
    }
}
