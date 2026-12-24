//! Blaxel's two APIs: the Control Plane (`https://api.blaxel.ai/v0`:
//! sandboxes, previews, their tokens) and each sandbox's own Data Plane
//! (its `metadata.url`, `https://sbx-<id>-<workspace>.<region>.bl.run`:
//! processes). JSON calls go through `pill-sandbox-sdk`'s client; a
//! process's stdin, a raw body, through [`crate::raw`]. Every request
//! carries the key (`Authorization: Bearer`), the workspace
//! (`X-Blaxel-Workspace`) and the API version (`Blaxel-Version`).

use crate::raw::{Body, Raw};
pub use pill_sandbox_sdk::http::{query, segment, Api, ApiError, Method};
use pill_sandbox_sdk::{Auth, Fail, Provider};
use serde_json::Value;
use std::time::Duration;

/// Where the Control Plane answers, unless `BLAXEL_API_URL` says otherwise.
pub const DEFAULT_URL: &str = "https://api.blaxel.ai/v0";
/// The API version every request says it speaks: the paginated listing.
pub const API_VERSION: &str = "2026-04-28";
pub const VERSION_HEADER: &str = "Blaxel-Version";
pub const WORKSPACE_HEADER: &str = "X-Blaxel-Workspace";
/// The host every sandbox's Data Plane is under on Blaxel's own cloud.
pub const DATA_PLANE_DOMAIN: &str = ".bl.run";

/// Blaxel as its errors name it: 402 is `payment_required` and 429
/// `rate_limited` (Protocol v1.2).
/// Its quota code passed on as it is, whatever the status (a 403 or 429
/// that is not a bad key nor a rate): `create` tells it as
/// `capacity_exhausted`.
pub static BLAXEL: Provider = Provider { name: "blaxel.ai", passed_on: &[QUOTA_EXCEEDED], v12_codes: true };

/// Blaxel's code for a workspace whose quota is used up (`SandboxError`).
pub const QUOTA_EXCEEDED: &str = "QUOTA_EXCEEDED";

const USER_AGENT: &str = concat!("pill-sandbox-blaxel/", env!("CARGO_PKG_VERSION"));

/// A Blaxel credential: its API key, the workspace it acts in, and the
/// region new sandboxes go to (none: the one nearest).
#[derive(Clone, PartialEq, Eq)]
pub struct Credential {
    pub api_key: String,
    pub workspace: String,
    pub region: Option<String>,
}

impl std::fmt::Debug for Credential {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Credential").field("api_key", &"[redacted]").field("workspace", &self.workspace).field("region", &self.region).finish()
    }
}

/// Where the credential's parts come from, as the plugin's environment
/// gives them.
#[derive(Default, Clone)]
pub struct Given {
    /// `PILL_SANDBOX_CREDENTIAL`: a JSON object (`{"api_key", "workspace",
    /// "region"}`, what a multi-field setup packs) or the key alone.
    pub credential: Option<String>,
    /// `BL_API_KEY`, `BL_WORKSPACE`, `BL_REGION`.
    pub api_key: Option<String>,
    pub workspace: Option<String>,
    pub region: Option<String>,
}

impl Given {
    /// Every raw value that may hold the key, never to be printed.
    pub fn raw_secrets(&self) -> Vec<String> {
        self.credential.iter().chain(self.api_key.iter()).cloned().collect()
    }
}

fn bad_credential(why: &str) -> Fail {
    Fail::new(1, pill_sandbox_sdk::codes::NO_CREDENTIAL, why)
}

fn token_like(s: &str, most: usize) -> bool {
    !s.is_empty() && s.len() <= most && s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The credential from what the environment gives. Anything wrong with it
/// (no key, no workspace, a part Blaxel does not take, JSON that does not
/// read) is `no_credential`: never `invalid_input`, which would stop the
/// hub trying another provider. No message shows the key.
pub fn credential(given: &Given) -> Result<Credential, Fail> {
    let packed = [given.credential.as_deref(), given.api_key.as_deref()].into_iter().flatten().map(str::trim).find(|v| v.starts_with('{'));
    let api_key: Option<String>;
    let (mut workspace, mut region) = (given.workspace.clone(), given.region.clone());
    if let Some(packed) = packed {
        let fields: serde_json::Map<String, Value> = match serde_json::from_str::<Value>(packed) {
            Ok(Value::Object(fields)) => fields,
            _ => return Err(bad_credential("the Blaxel credential is not a JSON object with `api_key` and `workspace`")),
        };
        let field = |names: &[&str]| names.iter().find_map(|n| fields.get(*n).and_then(Value::as_str)).map(|v| v.trim().to_owned()).filter(|v| !v.is_empty());
        api_key = field(&["api_key", "apiKey", "BL_API_KEY"]);
        workspace = field(&["workspace", "BL_WORKSPACE"]).or(workspace);
        region = field(&["region", "BL_REGION"]).or(region);
    } else {
        api_key = given.api_key.clone().or_else(|| given.credential.clone());
    }
    let api_key = api_key.ok_or_else(|| Fail::new(1, pill_sandbox_sdk::codes::NO_CREDENTIAL, "no Blaxel API key: set it up again with its key and workspace (or set BL_API_KEY and BL_WORKSPACE)"))?;
    if api_key.contains(['\r', '\n', '\0']) {
        return Err(bad_credential("the Blaxel API key holds a line break"));
    }
    let workspace = workspace.ok_or_else(|| bad_credential("the Blaxel credential names no workspace: give `workspace` with the key (or set BL_WORKSPACE)"))?;
    if !token_like(&workspace, 64) {
        return Err(bad_credential("a Blaxel workspace is 1 to 64 letters, digits, `-` or `_`"));
    }
    let region = match region.as_deref() {
        None | Some("auto") => None,
        Some(r) if token_like(r, 32) => Some(r.to_ascii_lowercase()),
        Some(_) => return Err(bad_credential("a Blaxel region is `auto` or a name such as `us-pdx-1`")),
    };
    Ok(Credential { api_key, workspace, region })
}

/// An API's error as the spec's. Blaxel names its errors in words
/// (`{"code": 409, "error": "Resource already exists"}`): a code that is
/// not a token is told as `http_<status>`, its words kept in the message.
pub fn fail(err: ApiError) -> Fail {
    match err {
        ApiError::Status { provider, status, code, message, body } if !code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') => {
            let message = match (code.is_empty(), message.is_empty()) {
                (false, true) => code,
                (false, false) => format!("{code}: {message}"),
                (true, _) => message,
            };
            ApiError::Status { provider, status, code: format!("http_{status}"), message, body }.into()
        }
        err => err.into(),
    }
}

/// A sandbox's Data Plane address, checked before the key is sent to it:
/// `https://` under [`DATA_PLANE_DOMAIN`] on Blaxel's own Control Plane,
/// and on any other (a test's stand-in, a private deployment) an address
/// the SDK takes (`https://`, or `http://` to a loopback address).
pub fn data_plane_url(url: &str, own_cloud: bool) -> Result<String, Fail> {
    let url = url.trim().trim_end_matches('/');
    let bad = || Fail::bad_answer("blaxel.ai gave the sandbox no Data Plane address pill may send its key to");
    if url.contains(char::is_whitespace) || url.contains('@') || url.contains('?') || url.contains('#') {
        return Err(bad());
    }
    if own_cloud {
        let host = url.strip_prefix("https://").map(|rest| rest.split('/').next().unwrap_or("")).ok_or_else(bad)?;
        let ok = host.ends_with(DATA_PLANE_DOMAIN) && host.len() > DATA_PLANE_DOMAIN.len() && host.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.');
        if !ok {
            return Err(bad());
        }
    }
    pill_sandbox_sdk::http::check_base(url).map_err(|_| bad())?;
    Ok(url.to_owned())
}

fn headers(cred: &Credential) -> [(&'static str, String); 2] {
    [(WORKSPACE_HEADER, cred.workspace.clone()), (VERSION_HEADER, API_VERSION.to_owned())]
}

/// Every header a raw request sends: the key, who asks, the workspace and
/// the API version.
fn sent_headers(cred: &Credential) -> Vec<(String, String)> {
    let mut sent = vec![("Authorization".to_owned(), format!("Bearer {}", cred.api_key)), ("User-Agent".to_owned(), USER_AGENT.to_owned())];
    sent.extend(headers(cred).into_iter().map(|(n, v)| (n.to_owned(), v)));
    sent
}

/// A client of the Control Plane at `base`, with its credential.
pub struct Client {
    api: Api,
    /// The same Control Plane, for reads whose errors must hide a token
    /// just made before they are cut.
    raw: Raw,
    cred: Credential,
    /// Whether `base` is Blaxel's own: Data Planes must then be under `.bl.run`.
    own_cloud: bool,
}

impl Client {
    pub fn new(base: &str, cred: Credential) -> Result<Client, String> {
        let api = Api::new(&BLAXEL, base, Auth::Bearer(cred.api_key.clone()), USER_AGENT)?;
        let raw = Raw::new(&BLAXEL, base, sent_headers(&cred), vec![cred.api_key.clone()])?;
        let own_cloud = base.trim_end_matches('/') == DEFAULT_URL;
        Ok(Client { api, raw, cred, own_cloud })
    }

    /// A JSON request whose error hides `extra` too before it is cut.
    pub fn call_hiding(&self, method: Method, path: &str, extra: &[&str], within: Duration) -> Result<Value, ApiError> {
        self.raw.json_hiding(method, path, Body::None, extra, within)
    }

    pub fn region(&self) -> Option<&str> {
        self.cred.region.as_deref()
    }

    pub fn call(&self, method: Method, path: &str, body: Option<&Value>, within: Duration) -> Result<Value, ApiError> {
        let h = headers(&self.cred);
        let held: Vec<(&str, &str)> = h.iter().map(|(n, v)| (*n, v.as_str())).collect();
        self.api.call(method, path, body, &held, within)
    }

    /// A client of a sandbox's Data Plane at `url` (its `metadata.url`).
    pub fn data_plane(&self, url: &str) -> Result<DataPlane, Fail> {
        let url = data_plane_url(url, self.own_cloud)?;
        let api = Api::new(&BLAXEL, &url, Auth::Bearer(self.cred.api_key.clone()), USER_AGENT).map_err(|why| Fail::new(1, "internal", why))?;
        let raw = Raw::new(&BLAXEL, &url, sent_headers(&self.cred), vec![self.cred.api_key.clone()]).map_err(|why| Fail::new(1, "internal", why))?;
        Ok(DataPlane { api, raw, cred: self.cred.clone() })
    }
}

/// A client of one sandbox's Data Plane.
pub struct DataPlane {
    api: Api,
    raw: Raw,
    cred: Credential,
}

impl DataPlane {
    pub fn call(&self, method: Method, path: &str, body: Option<&Value>, within: Duration) -> Result<Value, ApiError> {
        let h = headers(&self.cred);
        let held: Vec<(&str, &str)> = h.iter().map(|(n, v)| (*n, v.as_str())).collect();
        self.api.call(method, path, body, &held, within)
    }

    /// Bytes written to a process's stdin as they are.
    pub fn write_stdin(&self, process: &str, bytes: &[u8], within: Duration) -> Result<Value, ApiError> {
        self.raw.json(Method::POST, &format!("/process/{}/stdin", segment(process)), Body::Bytes(bytes), within)
    }

    /// A file of the sandbox, read raw: its first `most` bytes exactly (the
    /// rest never read, see [`filesystem_path`]), and whether it was longer;
    /// `None` when it is not there.
    pub fn read_file_most(&self, path: &str, most: usize, within: Duration) -> Result<Option<(Vec<u8>, bool)>, ApiError> {
        self.raw.download_most(&filesystem_path(path), most, within)
    }

    /// A folder of the sandbox and all in it removed.
    pub fn remove_dir(&self, path: &str, within: Duration) -> Result<Value, ApiError> {
        self.call(Method::DELETE, &format!("{}?recursive=true", filesystem_path(path)), None, within)
    }
}

/// The Data Plane's address of an absolute path in the sandbox. The
/// filesystem API reads a path after `/filesystem/` as under the sandbox's
/// own folder (`/blaxel`) unless it starts with `/` itself:
/// `/filesystem//tmp/x` is `/tmp/x`. Each step escaped as a segment.
pub fn filesystem_path(absolute: &str) -> String {
    let steps: Vec<String> = absolute.trim_start_matches('/').split('/').filter(|s| !s.is_empty()).map(segment).collect();
    format!("/filesystem//{}", steps.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn given(credential: Option<&str>, key: Option<&str>, workspace: Option<&str>, region: Option<&str>) -> Given {
        Given { credential: credential.map(Into::into), api_key: key.map(Into::into), workspace: workspace.map(Into::into), region: region.map(Into::into) }
    }

    #[test]
    fn a_packed_credential_is_read_whole() {
        let c = credential(&given(Some(r#"{"api_key":"bl_k3y_0001","workspace":"acme","region":"eu-lon-1"}"#), None, None, None)).unwrap();
        assert_eq!((c.api_key.as_str(), c.workspace.as_str(), c.region.as_deref()), ("bl_k3y_0001", "acme", Some("eu-lon-1")));
        // `auto` is the nearest region: none sent.
        let c = credential(&given(Some(r#"{"api_key":"k","workspace":"acme","region":"auto"}"#), None, None, None)).unwrap();
        assert_eq!(c.region, None);
        // The JSON under the key's own name (a hub that gave it so) reads alike.
        let c = credential(&given(None, Some(r#" {"api_key":"bl_k","workspace":"w"} "#), None, None)).unwrap();
        assert_eq!((c.api_key.as_str(), c.workspace.as_str()), ("bl_k", "w"));
    }

    #[test]
    fn separate_variables_are_read_too() {
        let c = credential(&given(Some("bl_plain_key"), Some("bl_named_key"), Some("acme"), Some("us-pdx-1"))).unwrap();
        assert_eq!((c.api_key.as_str(), c.workspace.as_str(), c.region.as_deref()), ("bl_named_key", "acme", Some("us-pdx-1")));
        let c = credential(&given(Some("bl_plain_key"), None, Some("acme"), None)).unwrap();
        assert_eq!(c.api_key, "bl_plain_key");
    }

    #[test]
    fn what_is_missing_or_wrong_is_refused_without_the_key() {
        // Every one `no_credential` (exit 1): the hub then tries another provider.
        let no_ws = credential(&given(Some(r#"{"api_key":"bl_secret_9"}"#), None, None, None)).unwrap_err();
        assert_eq!((no_ws.exit, no_ws.code.as_str()), (1, "no_credential"));
        assert!(!no_ws.message.contains("bl_secret_9"));
        assert_eq!(credential(&given(Some("bl_k"), None, None, None)).unwrap_err().code, "no_credential");
        let broken = credential(&given(Some(r#"{"api_key":"bl_secret_9","#), None, None, None)).unwrap_err();
        assert_eq!((broken.exit, broken.code.as_str()), (1, "no_credential"));
        assert!(!broken.message.contains("bl_secret_9"));
        assert_eq!(credential(&given(None, None, Some("w"), None)).unwrap_err().code, "no_credential");
        assert_eq!(credential(&given(Some(r#"{"workspace":"w"}"#), None, None, None)).unwrap_err().code, "no_credential");
        for bad_ws in ["a b", "a\nX-Evil: 1", "", "é"] {
            assert_eq!(credential(&given(Some("k"), None, Some(bad_ws), None)).map(|_| ()).unwrap_err().code, "no_credential", "{bad_ws:?}");
        }
        assert_eq!(credential(&given(Some("k"), None, Some("w"), Some("us pdx"))).unwrap_err().code, "no_credential");
        assert_eq!(credential(&given(Some("k\nX: y"), None, Some("w"), None)).unwrap_err().code, "no_credential");
        assert!(!format!("{:?}", credential(&given(Some("bl_secret_9"), None, Some("w"), None)).unwrap()).contains("bl_secret_9"));
    }

    #[test]
    fn worded_errors_get_a_code() {
        let err = ApiError::Status { provider: &BLAXEL, status: 409, code: "Resource already exists".into(), message: "sandbox x".into(), body: Value::Null };
        let f = fail(err);
        assert_eq!((f.code.as_str(), f.message.as_str()), ("http_409", "blaxel.ai answered 409 (http_409): Resource already exists: sandbox x"));
        let err = ApiError::Status { provider: &BLAXEL, status: 404, code: "Not Found".into(), message: String::new(), body: Value::Null };
        assert_eq!(fail(err).code, "not_found");
        let err = ApiError::Status { provider: &BLAXEL, status: 400, code: "bad_thing".into(), message: String::new(), body: Value::Null };
        assert_eq!(fail(err).code, "bad_thing");
        // The quota is passed on as it is, a 403 included (not a bad key).
        for status in [400, 403, 429, 503] {
            let err = ApiError::Status { provider: &BLAXEL, status, code: QUOTA_EXCEEDED.into(), message: String::new(), body: Value::Null };
            assert_eq!(fail(err).code, QUOTA_EXCEEDED, "{status}");
        }
    }

    #[test]
    fn a_data_plane_is_blaxel_s_own_before_the_key_goes_to_it() {
        assert_eq!(data_plane_url("https://sbx-a1-acme.us-pdx-1.bl.run/", true).unwrap(), "https://sbx-a1-acme.us-pdx-1.bl.run");
        for bad in ["https://evil.example.com", "https://bl.run.evil.com", "http://sbx-a.bl.run", "https://user@sbx.bl.run", "https://.bl.run", "https://sbx.bl.run?x=1", "sbx.bl.run", ""] {
            assert!(data_plane_url(bad, true).is_err(), "{bad:?}");
        }
        // A stand-in Control Plane: any address the SDK takes.
        assert!(data_plane_url("http://127.0.0.1:4000", false).is_ok());
        assert!(data_plane_url("http://10.0.0.1:4000", false).is_err());
    }
}
