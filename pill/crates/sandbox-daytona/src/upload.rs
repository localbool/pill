//! Daytona's Toolbox Files API: one file uploaded as `multipart/form-data`
//! (`POST <proxy>/{id}/files/upload?path=`), which the SDK's JSON client
//! does not send. The same TLS (rustls with `ring`, never OpenSSL) and the
//! same errors, the key hidden in them, as the SDK's.

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::Bytes;
use hyper::{Method, Request, Uri};
use hyper_util::client::legacy::Client;
use hyper_util::rt::TokioExecutor;
use pill_sandbox_sdk::http::{answer_hiding, check_base, tls, ApiError};
use pill_sandbox_sdk::Provider;
use std::time::Duration;

/// The most of an upload's answer read.
const ANSWER_MOST: usize = 1024 * 1024;

/// The body of a form with one file, `data`, as the field `file`.
pub fn form(boundary: &str, data: &[u8]) -> Vec<u8> {
    let mut body = Vec::with_capacity(data.len() + 256);
    body.extend_from_slice(format!("--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"stdin\"\r\nContent-Type: application/octet-stream\r\n\r\n").as_bytes());
    body.extend_from_slice(data);
    body.extend_from_slice(format!("\r\n--{boundary}--\r\n").as_bytes());
    body
}

/// Uploads `data` to `base` + `path` (`/{id}/files/upload?path=...`) with
/// `key` as `Authorization: Bearer`. `base` is checked as the SDK checks
/// one: `https://`, or plain `http://` to a loopback address alone.
pub fn upload(provider: &'static Provider, base: &str, key: &str, path: &str, data: &[u8], within: Duration) -> Result<(), ApiError> {
    let network = |why: String| ApiError::Network { provider, why };
    if !path.starts_with('/') {
        return Err(ApiError::Refused { provider, why: "a request's path starts with `/`".into() });
    }
    check_base(base).map_err(|why| ApiError::Refused { provider, why })?;
    let uri: Uri = format!("{}{}", base.trim_end_matches('/'), path).parse().map_err(|err| network(format!("not an address: {err}")))?;
    let runtime = tokio::runtime::Builder::new_current_thread().enable_all().build().map_err(|err| network(format!("could not start: {err}")))?;
    let connector = hyper_rustls::HttpsConnectorBuilder::new().with_tls_config(tls().map_err(network)?).https_or_http().enable_http1().build();
    let client: Client<_, Full<Bytes>> = {
        let _inside = runtime.enter();
        Client::builder(TokioExecutor::new()).build(connector)
    };
    let boundary = format!("pill-{}", pill_sandbox_sdk::util::idempotency_key(""));
    let req = Request::builder()
        .method(Method::POST)
        .uri(uri)
        .header("Authorization", format!("Bearer {key}"))
        .header("Content-Type", format!("multipart/form-data; boundary={boundary}"))
        .header("Accept", "application/json")
        .header("User-Agent", concat!("pill-sandbox-daytona/", env!("CARGO_PKG_VERSION")))
        .body(Full::new(Bytes::from(form(&boundary, data))))
        .map_err(|err| network(format!("the request could not be made: {err}")))?;
    let asked = async {
        let res = client.request(req).await.map_err(|err| network(err.to_string()))?;
        let status = res.status().as_u16();
        let body = Limited::new(res.into_body(), ANSWER_MOST).collect().await.map_err(|err| network(format!("the answer could not be read: {err}")))?.to_bytes();
        Ok::<_, ApiError>((status, body))
    };
    let (status, body) = runtime.block_on(async { tokio::time::timeout(within, asked).await }).map_err(|_| network(format!("no answer within {} s", within.as_secs())))??;
    // A success may answer nothing, or not JSON: it is a success.
    if (200..300).contains(&status) {
        return Ok(());
    }
    answer_hiding(provider, status, &body, &[key]).map(|_| ())
}

#[cfg(test)]
mod tests {
    use super::*;
    use pill_sandbox_sdk::testing::{MockApi, Reply};

    static ACME: Provider = Provider { name: "acme", passed_on: &[], v12_codes: true };

    #[test]
    fn a_file_goes_as_a_form_with_the_key_never_shown() {
        let mock = MockApi::start(|req| if req.path() == "/sb/files/upload" { Reply::raw(200, "") } else { Reply::error(500, "x", "tok_secret_k3y echoed") });
        upload(&ACME, &mock.url, "tok_secret_k3y", "/sb/files/upload?path=%2Ftmp%2Fx", b"\x00\xffbytes", Duration::from_secs(5)).unwrap();
        let seen = mock.seen().pop().unwrap();
        assert_eq!((seen.target.as_str(), seen.header("authorization")), ("/sb/files/upload?path=%2Ftmp%2Fx", Some("Bearer tok_secret_k3y")));
        let boundary = seen.header("content-type").unwrap().strip_prefix("multipart/form-data; boundary=").unwrap().to_owned();
        assert_eq!(seen.raw_body, form(&boundary, b"\x00\xffbytes"));
        let err = upload(&ACME, &mock.url, "tok_secret_k3y", "/other", b"x", Duration::from_secs(5)).unwrap_err();
        assert!(!err.to_string().contains("tok_secret_k3y") && err.status() == Some(500), "{err}");
        assert!(matches!(upload(&ACME, "http://evil.example", "k", "/x", b"", Duration::from_secs(5)), Err(ApiError::Refused { .. })));
        assert!(matches!(upload(&ACME, &mock.url, "k", "x", b"", Duration::from_secs(5)), Err(ApiError::Refused { .. })));
    }
}
