//! The part of Modal's gRPC API this plugin speaks, as `prost` messages
//! written by hand (no `protoc`, no build script): every field number is
//! the one in Modal's Apache-2.0 protos, `modal-labs/modal-client`
//! `modal_proto/api.proto` (package `modal.client`) and
//! `modal_proto/task_command_router.proto` (`modal.task_command_router`).
//! Fields this plugin never sets or reads are left out: protobuf skips a
//! field it does not know, so an answer with more still decodes.

/// `modal.client.ModalClient`'s methods, as gRPC paths.
pub mod client {
    pub const SERVICE: &str = "modal.client.ModalClient";
    pub const APP_GET_OR_CREATE: &str = "AppGetOrCreate";
    pub const IMAGE_GET_OR_CREATE: &str = "ImageGetOrCreate";
    pub const IMAGE_JOIN_STREAMING: &str = "ImageJoinStreaming";
    pub const SANDBOX_CREATE: &str = "SandboxCreate";
    pub const SANDBOX_CREATE_CONNECT_TOKEN: &str = "SandboxCreateConnectToken";
    pub const SANDBOX_GET_TASK_ID: &str = "SandboxGetTaskId";
    pub const SANDBOX_LIST: &str = "SandboxList";
    pub const SANDBOX_TERMINATE: &str = "SandboxTerminate";
    pub const SANDBOX_WAIT: &str = "SandboxWait";
    pub const TASK_GET_COMMAND_ROUTER_ACCESS: &str = "TaskGetCommandRouterAccess";
}

/// `modal.task_command_router.TaskCommandRouter`'s methods: a sandbox's
/// commands, at the address and with the key `TaskGetCommandRouterAccess`
/// gives.
pub mod router {
    pub const SERVICE: &str = "modal.task_command_router.TaskCommandRouter";
    pub const TASK_EXEC_START: &str = "TaskExecStart";
    pub const TASK_EXEC_STDIN_WRITE: &str = "TaskExecStdinWrite";
    pub const TASK_EXEC_STDIO_READ: &str = "TaskExecStdioRead";
    pub const TASK_EXEC_WAIT: &str = "TaskExecWait";
}

/// `ObjectCreationType.OBJECT_CREATION_TYPE_CREATE_IF_MISSING`.
pub const CREATE_IF_MISSING: i32 = 1;

/// `GenericResult.GenericStatus`.
pub mod generic_status {
    pub const UNSPECIFIED: i32 = 0;
    pub const SUCCESS: i32 = 1;
    pub const FAILURE: i32 = 2;
    pub const TERMINATED: i32 = 3;
    pub const TIMEOUT: i32 = 4;
}

/// `TaskExecStdoutConfig` / `TaskExecStderrConfig`: `PIPE`, streamed back.
pub const EXEC_PIPE: i32 = 1;

/// `TaskExecStdioFileDescriptor`.
pub const FD_STDOUT: i32 = 0;
pub const FD_STDERR: i32 = 1;

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct AppGetOrCreateRequest {
    #[prost(string, tag = "1")]
    pub app_name: String,
    #[prost(string, tag = "2")]
    pub environment_name: String,
    #[prost(int32, tag = "3")]
    pub object_creation_type: i32,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct AppGetOrCreateResponse {
    #[prost(string, tag = "1")]
    pub app_id: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct GenericResult {
    #[prost(int32, tag = "1")]
    pub status: i32,
    #[prost(string, tag = "2")]
    pub exception: String,
    #[prost(int32, tag = "3")]
    pub exitcode: i32,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct Image {
    #[prost(string, repeated, tag = "6")]
    pub dockerfile_commands: Vec<String>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct ImageGetOrCreateRequest {
    #[prost(message, optional, tag = "2")]
    pub image: Option<Image>,
    #[prost(string, tag = "4")]
    pub app_id: String,
    #[prost(string, tag = "9")]
    pub builder_version: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct ImageGetOrCreateResponse {
    #[prost(string, tag = "1")]
    pub image_id: String,
    /// Set once the image is built, whether or not it worked.
    #[prost(message, optional, tag = "2")]
    pub result: Option<GenericResult>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct ImageJoinStreamingRequest {
    #[prost(string, tag = "1")]
    pub image_id: String,
    #[prost(float, tag = "2")]
    pub timeout: f32,
    #[prost(string, tag = "3")]
    pub last_entry_id: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct ImageJoinStreamingResponse {
    #[prost(message, optional, tag = "1")]
    pub result: Option<GenericResult>,
    #[prost(string, tag = "3")]
    pub entry_id: String,
    #[prost(bool, tag = "4")]
    pub eof: bool,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct GpuConfig {
    #[prost(uint32, tag = "2")]
    pub count: u32,
    /// The GPU's name as Modal says it (`T4`, `A100-80GB`, ...); field 1,
    /// the old `GPUType` enum, is never sent.
    #[prost(string, tag = "4")]
    pub gpu_type: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct Resources {
    /// MiB.
    #[prost(uint32, tag = "2")]
    pub memory_mb: u32,
    /// Thousandths of a core (one core is two vCPUs).
    #[prost(uint32, tag = "3")]
    pub milli_cpu: u32,
    #[prost(message, optional, tag = "4")]
    pub gpu_config: Option<GpuConfig>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct PortSpec {
    #[prost(uint32, tag = "1")]
    pub port: u32,
    #[prost(bool, tag = "2")]
    pub unencrypted: bool,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct PortSpecs {
    #[prost(message, repeated, tag = "1")]
    pub ports: Vec<PortSpec>,
}

/// `modal.client.Sandbox`, the definition `SandboxCreate` takes.
#[derive(Clone, PartialEq, ::prost::Message)]
pub struct Sandbox {
    #[prost(string, repeated, tag = "1")]
    pub entrypoint_args: Vec<String>,
    #[prost(string, tag = "3")]
    pub image_id: String,
    #[prost(message, optional, tag = "5")]
    pub resources: Option<Resources>,
    /// The most it lives, in seconds.
    #[prost(uint32, tag = "7")]
    pub timeout_secs: u32,
    #[prost(string, optional, tag = "8")]
    pub workdir: Option<String>,
    /// The only member of `oneof open_ports_oneof`: the same bytes on the
    /// wire as an optional message. Never set by this plugin: an open port
    /// is a tunnel to the public Internet, and a connect token needs none.
    #[prost(message, optional, tag = "20")]
    pub open_ports: Option<PortSpecs>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxTag {
    #[prost(string, tag = "1")]
    pub tag_name: String,
    #[prost(string, tag = "2")]
    pub tag_value: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxCreateRequest {
    #[prost(string, tag = "1")]
    pub app_id: String,
    #[prost(message, optional, tag = "2")]
    pub definition: Option<Sandbox>,
    #[prost(message, repeated, tag = "4")]
    pub tags: Vec<SandboxTag>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxCreateResponse {
    #[prost(string, tag = "1")]
    pub sandbox_id: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxGetTaskIdRequest {
    #[prost(string, tag = "1")]
    pub sandbox_id: String,
    /// Seconds to wait for a task; new clients always give one.
    #[prost(float, optional, tag = "2")]
    pub timeout: Option<f32>,
    #[prost(bool, tag = "3")]
    pub wait_until_ready: bool,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxGetTaskIdResponse {
    /// None when the sandbox ended before a task was scheduled.
    #[prost(string, optional, tag = "1")]
    pub task_id: Option<String>,
    /// Set when its task has already ended.
    #[prost(message, optional, tag = "2")]
    pub task_result: Option<GenericResult>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxWaitRequest {
    #[prost(string, tag = "1")]
    pub sandbox_id: String,
    #[prost(float, tag = "2")]
    pub timeout: f32,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxWaitResponse {
    #[prost(message, optional, tag = "1")]
    pub result: Option<GenericResult>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxTerminateRequest {
    #[prost(string, tag = "1")]
    pub sandbox_id: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxTerminateResponse {
    #[prost(message, optional, tag = "1")]
    pub existing_result: Option<GenericResult>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxListRequest {
    #[prost(string, tag = "1")]
    pub app_id: String,
    /// Sandboxes made before this time alone (seconds since 1970): the
    /// page after the one whose oldest was made then.
    #[prost(double, tag = "2")]
    pub before_timestamp: f64,
    #[prost(string, tag = "3")]
    pub environment_name: String,
    #[prost(bool, tag = "4")]
    pub include_finished: bool,
    #[prost(message, repeated, tag = "5")]
    pub tags: Vec<SandboxTag>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct ResourceValue {
    #[prost(uint32, tag = "1")]
    pub value: u32,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct ResourceInfo {
    #[prost(message, optional, tag = "1")]
    pub memory_mb: Option<ResourceValue>,
    #[prost(message, optional, tag = "2")]
    pub milli_cpu: Option<ResourceValue>,
    #[prost(string, tag = "3")]
    pub gpu_type: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxInfo {
    #[prost(string, tag = "1")]
    pub id: String,
    #[prost(double, tag = "3")]
    pub created_at: f64,
    #[prost(string, tag = "5")]
    pub app_id: String,
    #[prost(message, repeated, tag = "6")]
    pub tags: Vec<SandboxTag>,
    #[prost(string, tag = "7")]
    pub name: String,
    #[prost(message, optional, tag = "9")]
    pub resource_info: Option<ResourceInfo>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxListResponse {
    #[prost(message, repeated, tag = "1")]
    pub sandboxes: Vec<SandboxInfo>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxCreateConnectTokenRequest {
    #[prost(string, tag = "1")]
    pub sandbox_id: String,
    #[prost(string, tag = "2")]
    pub user_metadata: String,
    /// 8080 when left out.
    #[prost(uint32, optional, tag = "3")]
    pub port: Option<u32>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct SandboxCreateConnectTokenResponse {
    #[prost(string, tag = "1")]
    pub url: String,
    #[prost(string, tag = "2")]
    pub token: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskGetCommandRouterAccessRequest {
    #[prost(string, tag = "1")]
    pub task_id: String,
}

/// The command router's address and the key (a JWT) its calls carry as
/// `authorization: Bearer <jwt>`.
#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskGetCommandRouterAccessResponse {
    #[prost(string, tag = "1")]
    pub jwt: String,
    #[prost(string, tag = "2")]
    pub url: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskExecStartRequest {
    #[prost(string, tag = "1")]
    pub task_id: String,
    /// The client's own id for the command: asking twice runs it once.
    #[prost(string, tag = "2")]
    pub exec_id: String,
    #[prost(string, repeated, tag = "3")]
    pub command_args: Vec<String>,
    #[prost(int32, tag = "4")]
    pub stdout_config: i32,
    #[prost(int32, tag = "5")]
    pub stderr_config: i32,
    /// The command is killed past this.
    #[prost(uint32, optional, tag = "6")]
    pub timeout_secs: Option<u32>,
    #[prost(string, optional, tag = "7")]
    pub workdir: Option<String>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskExecStartResponse {}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskExecStdinWriteRequest {
    #[prost(string, tag = "1")]
    pub task_id: String,
    #[prost(string, tag = "2")]
    pub exec_id: String,
    #[prost(uint64, tag = "3")]
    pub offset: u64,
    #[prost(bytes = "vec", tag = "4")]
    pub data: Vec<u8>,
    #[prost(bool, tag = "5")]
    pub eof: bool,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskExecStdinWriteResponse {}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskExecStdioReadRequest {
    #[prost(string, tag = "1")]
    pub task_id: String,
    #[prost(string, tag = "2")]
    pub exec_id: String,
    #[prost(uint64, tag = "3")]
    pub offset: u64,
    #[prost(int32, tag = "4")]
    pub file_descriptor: i32,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskExecStdioReadResponse {
    #[prost(bytes = "vec", tag = "1")]
    pub data: Vec<u8>,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskExecWaitRequest {
    #[prost(string, tag = "1")]
    pub task_id: String,
    #[prost(string, tag = "2")]
    pub exec_id: String,
}

#[derive(Clone, PartialEq, ::prost::Message)]
pub struct TaskExecWaitResponse {
    #[prost(oneof = "ExitStatus", tags = "1, 2")]
    pub exit_status: Option<ExitStatus>,
    #[prost(int32, tag = "3")]
    pub stop_reason: i32,
}

/// How a command ended: its exit code, or the signal that ended it.
#[derive(Clone, Copy, PartialEq, Eq, ::prost::Oneof)]
pub enum ExitStatus {
    #[prost(int32, tag = "1")]
    Code(i32),
    #[prost(int32, tag = "2")]
    Signal(i32),
}

#[cfg(test)]
mod tests {
    //! Each message's bytes pinned by hand, so a field number that drifts
    //! from Modal's protos fails here, not against Modal.
    use super::*;
    use prost::Message;

    fn bytes(m: &impl Message) -> Vec<u8> {
        m.encode_to_vec()
    }

    #[test]
    fn app_get_or_create() {
        let m = AppGetOrCreateRequest { app_name: "pill".into(), environment_name: "main".into(), object_creation_type: CREATE_IF_MISSING };
        assert_eq!(bytes(&m), [&[0x0a, 4][..], b"pill", &[0x12, 4], b"main", &[0x18, 1]].concat());
        let back = AppGetOrCreateResponse::decode(&[&[0x0a, 5][..], b"ap-01"].concat()[..]).unwrap();
        assert_eq!(back.app_id, "ap-01");
    }

    #[test]
    fn sandbox_create_with_resources_gpu_and_tags_and_no_ports() {
        let m = SandboxCreateRequest {
            app_id: "ap".into(),
            definition: Some(Sandbox {
                image_id: "im".into(),
                resources: Some(Resources { memory_mb: 4096, milli_cpu: 1000, gpu_config: Some(GpuConfig { count: 1, gpu_type: "T4".into() }) }),
                timeout_secs: 3600,
                ..Default::default()
            }),
            tags: vec![SandboxTag { tag_name: "pill".into(), tag_value: "1".into() }],
        };
        let resources = [
            &[0x10, 0x80, 0x20][..],           // memory_mb = 2: 4096
            &[0x18, 0xe8, 0x07],               // milli_cpu = 3: 1000
            &[0x22, 6, 0x10, 1, 0x22, 2],      // gpu_config = 4 { count = 2: 1, gpu_type = 4: "T4" }
            b"T4",
        ]
        .concat();
        let sandbox = [
            &[0x1a, 2][..], b"im",                                     // image_id = 3
            &[0x2a, resources.len() as u8], &resources,               // resources = 5
            &[0x38, 0x90, 0x1c],                                       // timeout_secs = 7: 3600
        ]
        .concat();
        let tag = [&[0x0a, 4][..], b"pill", &[0x12, 1], b"1"].concat();
        let want = [&[0x0a, 2][..], b"ap", &[0x12, sandbox.len() as u8], &sandbox, &[0x22, tag.len() as u8], &tag].concat();
        assert_eq!(bytes(&m), want);
        assert_eq!(SandboxCreateRequest::decode(&want[..]).unwrap(), m);
        // `open_ports` (20) left out is no bytes: Modal opens no port.
        assert!(!want.windows(2).any(|w| w == [0xa2, 0x01]));
        // Set, it would be field 20 (`0xa2 0x01`): the tag pinned all the same.
        let open = Sandbox { open_ports: Some(PortSpecs { ports: vec![PortSpec { port: 41932, unencrypted: false }] }), ..Default::default() };
        assert_eq!(bytes(&open), [0xa2, 0x01, 6, 0x0a, 4, 0x08, 0xcc, 0xc7, 0x02]);
    }

    #[test]
    fn task_id_and_its_end() {
        let m = SandboxGetTaskIdRequest { sandbox_id: "sb".into(), timeout: Some(1.0), wait_until_ready: true };
        assert_eq!(bytes(&m), [&[0x0a, 2][..], b"sb", &[0x15, 0, 0, 0x80, 0x3f], &[0x18, 1]].concat());
        // A task that ended: no id, its result.
        let ended = [&[0x12, 4][..], &[0x08, 3, 0x18, 9]].concat();
        let back = SandboxGetTaskIdResponse::decode(&ended[..]).unwrap();
        assert_eq!((back.task_id, back.task_result.map(|r| (r.status, r.exitcode))), (None, Some((generic_status::TERMINATED, 9))));
    }

    #[test]
    fn connect_tokens_and_router_access() {
        let m = SandboxCreateConnectTokenRequest { sandbox_id: "sb".into(), user_metadata: String::new(), port: Some(41932) };
        assert_eq!(bytes(&m), [&[0x0a, 2][..], b"sb", &[0x18, 0xcc, 0xc7, 0x02]].concat());
        let back = SandboxCreateConnectTokenResponse::decode(&[&[0x0a, 3][..], b"u:1", &[0x12, 3], b"tok"].concat()[..]).unwrap();
        assert_eq!((back.url.as_str(), back.token.as_str()), ("u:1", "tok"));
        let access = TaskGetCommandRouterAccessResponse::decode(&[&[0x0a, 1][..], b"j", &[0x12, 1], b"u"].concat()[..]).unwrap();
        assert_eq!((access.jwt.as_str(), access.url.as_str()), ("j", "u"));
    }

    #[test]
    fn list_pages_by_time_and_tags() {
        let m = SandboxListRequest { app_id: "ap".into(), before_timestamp: 2.0, environment_name: String::new(), include_finished: false, tags: vec![SandboxTag { tag_name: "pill".into(), tag_value: "1".into() }] };
        let tag = [&[0x0a, 4][..], b"pill", &[0x12, 1], b"1"].concat();
        assert_eq!(bytes(&m), [&[0x0a, 2][..], b"ap", &[0x11, 0, 0, 0, 0, 0, 0, 0, 0x40], &[0x2a, tag.len() as u8], &tag].concat());
        // An item: id = 1, created_at = 3 (double), resource_info = 9 { milli_cpu = 2 { value = 1 } }.
        let item = [&[0x0a, 2][..], b"sb", &[0x19, 0, 0, 0, 0, 0, 0, 0xf0, 0x3f], &[0x4a, 4, 0x12, 2, 0x08, 0x64]].concat();
        let page = [&[0x0a, item.len() as u8][..], &item].concat();
        let back = SandboxListResponse::decode(&page[..]).unwrap();
        let s = &back.sandboxes[0];
        assert_eq!((s.id.as_str(), s.created_at, s.resource_info.as_ref().and_then(|r| r.milli_cpu.as_ref()).map(|v| v.value)), ("sb", 1.0, Some(100)));
    }

    #[test]
    fn router_exec_messages() {
        let m = TaskExecStartRequest {
            task_id: "ta".into(),
            exec_id: "ex".into(),
            command_args: vec!["sh".into()],
            stdout_config: EXEC_PIPE,
            stderr_config: EXEC_PIPE,
            timeout_secs: Some(115),
            workdir: None,
        };
        assert_eq!(bytes(&m), [&[0x0a, 2][..], b"ta", &[0x12, 2], b"ex", &[0x1a, 2], b"sh", &[0x20, 1, 0x28, 1, 0x30, 115]].concat());
        let w = TaskExecStdinWriteRequest { task_id: "ta".into(), exec_id: "ex".into(), offset: 3, data: b"hi".to_vec(), eof: true };
        assert_eq!(bytes(&w), [&[0x0a, 2][..], b"ta", &[0x12, 2], b"ex", &[0x18, 3, 0x22, 2], b"hi", &[0x28, 1]].concat());
        let r = TaskExecStdioReadRequest { task_id: "ta".into(), exec_id: "ex".into(), offset: 0, file_descriptor: FD_STDERR };
        assert_eq!(bytes(&r), [&[0x0a, 2][..], b"ta", &[0x12, 2], b"ex", &[0x20, 1]].concat());
        assert_eq!(TaskExecWaitResponse::decode(&[0x08, 7][..]).unwrap().exit_status, Some(ExitStatus::Code(7)));
        assert_eq!(TaskExecWaitResponse::decode(&[0x10, 9, 0x18, 1][..]).unwrap(), TaskExecWaitResponse { exit_status: Some(ExitStatus::Signal(9)), stop_reason: 1 });
        assert_eq!(TaskExecWaitResponse::decode(&[][..]).unwrap().exit_status, None);
    }

    #[test]
    fn images_and_unknown_fields() {
        let m = ImageGetOrCreateRequest { image: Some(Image { dockerfile_commands: vec!["FROM x".into()] }), app_id: "ap".into(), builder_version: "2025.06".into() };
        assert_eq!(bytes(&m), [&[0x12, 8, 0x32, 6][..], b"FROM x", &[0x22, 2], b"ap", &[0x4a, 7], b"2025.06"].concat());
        // A field this plugin does not know is skipped, never a failure.
        let more = [&[0x0a, 2][..], b"sb", &[0xa8, 0x02, 1]].concat(); // + an unknown varint field 37
        assert_eq!(SandboxCreateResponse::decode(&more[..]).unwrap().sandbox_id, "sb");
    }
}
