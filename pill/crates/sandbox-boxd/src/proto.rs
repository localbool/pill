//! The few messages of boxd's `boxd.api.v1.BoxdApi` this plugin speaks,
//! encoded and decoded by hand. Proto3's wire format is small (varints and
//! length-delimited fields are all these messages use), so the plugin needs
//! no `protoc`, no generated code and no build script, and cross-compiles
//! anywhere. Field numbers are those of `github.com/boxd-sh/sdk`
//! `proto/api.proto` (main at `8b5c4587`); a field this plugin does not
//! read is skipped, as proto3 says, so newer servers keep working.

use std::collections::BTreeMap;

/// Wire types.
const VARINT: u8 = 0;
const FIXED64: u8 = 1;
const LEN: u8 = 2;
const FIXED32: u8 = 5;

/// Why bytes are not a message.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WireError {
    Truncated,
    VarintTooLong,
    BadWireType(u8),
    FieldZero,
    NotUtf8(u32),
}

impl std::fmt::Display for WireError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            WireError::Truncated => f.write_str("a message cut short"),
            WireError::VarintTooLong => f.write_str("a number past 64 bits"),
            WireError::BadWireType(t) => write!(f, "a field of wire type {t}, which proto3 has not"),
            WireError::FieldZero => f.write_str("a field numbered 0"),
            WireError::NotUtf8(field) => write!(f, "field {field} is not UTF-8 text"),
        }
    }
}

fn varint(out: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        out.push((v as u8) | 0x80);
        v >>= 7;
    }
    out.push(v as u8);
}

/// A message being written, field by field. Proto3 leaves out what is
/// zero, empty or false, and so does every setter but the explicit ones.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Msg(Vec<u8>);

impl Msg {
    pub fn new() -> Msg {
        Msg::default()
    }

    fn key(&mut self, field: u32, wire: u8) {
        varint(&mut self.0, (u64::from(field) << 3) | u64::from(wire));
    }

    fn len_field(mut self, field: u32, bytes: &[u8]) -> Msg {
        self.key(field, LEN);
        varint(&mut self.0, bytes.len() as u64);
        self.0.extend_from_slice(bytes);
        self
    }

    pub fn string(self, field: u32, v: &str) -> Msg {
        if v.is_empty() {
            self
        } else {
            self.len_field(field, v.as_bytes())
        }
    }

    pub fn bytes(self, field: u32, v: &[u8]) -> Msg {
        if v.is_empty() {
            self
        } else {
            self.len_field(field, v)
        }
    }

    pub fn boolean(self, field: u32, v: bool) -> Msg {
        if v {
            self.uint(field, 1)
        } else {
            self
        }
    }

    pub fn uint(mut self, field: u32, v: u64) -> Msg {
        if v != 0 {
            self.key(field, VARINT);
            varint(&mut self.0, v);
        }
        self
    }

    /// An `optional` field: written when set, zero included.
    pub fn optional_uint(mut self, field: u32, v: Option<u64>) -> Msg {
        if let Some(v) = v {
            self.key(field, VARINT);
            varint(&mut self.0, v);
        }
        self
    }

    /// One element of a `repeated string`: written even when empty.
    pub fn repeated_string(self, field: u32, v: &str) -> Msg {
        self.len_field(field, v.as_bytes())
    }

    /// An embedded message, written whole.
    pub fn message(self, field: u32, m: Msg) -> Msg {
        self.len_field(field, &m.0)
    }

    /// One `map<string, string>` entry.
    pub fn entry(self, field: u32, key: &str, value: &str) -> Msg {
        self.message(field, Msg::new().string(1, key).string(2, value))
    }

    pub fn finish(self) -> Vec<u8> {
        self.0
    }
}

/// One field's value as it came.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Field<'a> {
    Varint(u64),
    Fixed64(u64),
    Fixed32(u32),
    Bytes(&'a [u8]),
}

fn read_varint(buf: &[u8], at: &mut usize) -> Result<u64, WireError> {
    let mut v = 0u64;
    for shift in (0..64).step_by(7) {
        let b = *buf.get(*at).ok_or(WireError::Truncated)?;
        *at += 1;
        v |= u64::from(b & 0x7F) << shift;
        if b & 0x80 == 0 {
            return Ok(v);
        }
    }
    Err(WireError::VarintTooLong)
}

fn take<'a>(buf: &'a [u8], at: &mut usize, n: usize) -> Result<&'a [u8], WireError> {
    let end = at.checked_add(n).filter(|e| *e <= buf.len()).ok_or(WireError::Truncated)?;
    let got = &buf[*at..end];
    *at = end;
    Ok(got)
}

/// Every field of a message, in order.
pub fn fields(buf: &[u8]) -> Result<Vec<(u32, Field<'_>)>, WireError> {
    let mut at = 0;
    let mut out = Vec::new();
    while at < buf.len() {
        let key = read_varint(buf, &mut at)?;
        let field = u32::try_from(key >> 3).map_err(|_| WireError::VarintTooLong)?;
        if field == 0 {
            return Err(WireError::FieldZero);
        }
        let value = match (key & 7) as u8 {
            VARINT => Field::Varint(read_varint(buf, &mut at)?),
            FIXED64 => Field::Fixed64(u64::from_le_bytes(take(buf, &mut at, 8)?.try_into().map_err(|_| WireError::Truncated)?)),
            LEN => {
                let n = usize::try_from(read_varint(buf, &mut at)?).map_err(|_| WireError::Truncated)?;
                Field::Bytes(take(buf, &mut at, n)?)
            }
            FIXED32 => Field::Fixed32(u32::from_le_bytes(take(buf, &mut at, 4)?.try_into().map_err(|_| WireError::Truncated)?)),
            other => return Err(WireError::BadWireType(other)),
        };
        out.push((field, value));
    }
    Ok(out)
}

fn text(field: u32, v: Field) -> Result<String, WireError> {
    match v {
        Field::Bytes(b) => String::from_utf8(b.to_vec()).map_err(|_| WireError::NotUtf8(field)),
        _ => Ok(String::new()),
    }
}

fn number(v: Field) -> u64 {
    match v {
        Field::Varint(n) | Field::Fixed64(n) => n,
        Field::Fixed32(n) => u64::from(n),
        Field::Bytes(_) => 0,
    }
}

fn map_entry(field: u32, v: Field) -> Result<(String, String), WireError> {
    let Field::Bytes(b) = v else {
        return Ok(Default::default());
    };
    let (mut key, mut value) = (String::new(), String::new());
    for (f, v) in fields(b)? {
        match f {
            1 => key = text(field, v)?,
            2 => value = text(field, v)?,
            _ => {}
        }
    }
    Ok((key, value))
}

/// A machine (`GetVmResponse`), the fields this plugin reads.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Vm {
    pub vm_id: String,
    pub name: String,
    /// One of [`crate::STATUSES`] (a server may add more).
    pub status: String,
    pub access_domain: String,
    pub vcpu: u32,
    pub memory_bytes: u64,
    /// Seconds since 1970; 0 when not known.
    pub created_at: i64,
    pub labels: BTreeMap<String, String>,
}

impl Vm {
    pub fn decode(buf: &[u8]) -> Result<Vm, WireError> {
        let mut vm = Vm::default();
        for (field, v) in fields(buf)? {
            match field {
                1 => vm.vm_id = text(field, v)?,
                2 => vm.name = text(field, v)?,
                5 => vm.status = text(field, v)?,
                12 => vm.access_domain = text(field, v)?,
                15 => vm.vcpu = number(v) as u32,
                16 => vm.memory_bytes = number(v),
                17 => vm.created_at = number(v) as i64,
                34 => {
                    let (k, val) = map_entry(field, v)?;
                    vm.labels.insert(k, val);
                }
                _ => {}
            }
        }
        Ok(vm)
    }
}

/// `CreateVmResponse`: the machine's id, name and status, and the machine
/// itself when the server could read it back.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Created {
    pub vm_id: String,
    pub name: String,
    pub status: String,
    pub machine: Option<Vm>,
}

impl Created {
    pub fn decode(buf: &[u8]) -> Result<Created, WireError> {
        let mut c = Created::default();
        for (field, v) in fields(buf)? {
            match (field, v) {
                (1, v) => c.vm_id = text(field, v)?,
                (2, v) => c.name = text(field, v)?,
                (6, v) => c.status = text(field, v)?,
                (9, Field::Bytes(b)) => c.machine = Some(Vm::decode(b)?),
                _ => {}
            }
        }
        Ok(c)
    }
}

/// `ListVmsResponse.vms`.
pub fn decode_vms(buf: &[u8]) -> Result<Vec<Vm>, WireError> {
    let mut vms = Vec::new();
    for (field, v) in fields(buf)? {
        if let (1, Field::Bytes(b)) = (field, v) {
            vms.push(Vm::decode(b)?);
        }
    }
    Ok(vms)
}

/// One `ExecChunk` from the server: output, or the exit code.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ExecChunk {
    pub data: Vec<u8>,
    pub is_stderr: bool,
    pub exit_code: i32,
}

impl ExecChunk {
    pub fn decode(buf: &[u8]) -> Result<ExecChunk, WireError> {
        let mut c = ExecChunk::default();
        for (field, v) in fields(buf)? {
            match (field, v) {
                (1, Field::Bytes(b)) => c.data = b.to_vec(),
                // `int32`: a negative one is ten bytes, two's complement.
                (6, v) => c.exit_code = number(v) as i64 as i32,
                (10, v) => c.is_stderr = number(v) != 0,
                _ => {}
            }
        }
        Ok(c)
    }
}

/// A machine's HTTPS route (`ProxyInfo`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Proxy {
    pub name: String,
    /// The route's full host: `<name>.<machine>.<zone>`.
    pub domain: String,
    pub port: u32,
    pub effective_port: u32,
}

/// `ListProxiesResponse.proxies`.
pub fn decode_proxies(buf: &[u8]) -> Result<Vec<Proxy>, WireError> {
    let mut out = Vec::new();
    for (field, v) in fields(buf)? {
        if let (1, Field::Bytes(b)) = (field, v) {
            let mut p = Proxy::default();
            for (f, v) in fields(b)? {
                match f {
                    1 => p.name = text(f, v)?,
                    3 => p.domain = text(f, v)?,
                    4 => p.port = number(v) as u32,
                    9 => p.effective_port = number(v) as u32,
                    _ => {}
                }
            }
            out.push(p);
        }
    }
    Ok(out)
}

/// `CreateVmRequest`: a machine named `name`, `isolated` (no peers, no
/// metadata adapter, no in-VM credentials), with `labels`, sized by
/// `config` (`VmConfig.vcpu`, `.memory_bytes`; none: the org's default), and
/// permanently deleted `delete_after_secs` after it is made.
pub fn create_vm(name: &str, labels: &BTreeMap<String, String>, isolated: bool, size: Option<(u32, u64)>, delete_after_secs: Option<u64>) -> Vec<u8> {
    let mut m = Msg::new().string(1, name);
    if let Some((vcpu, memory_bytes)) = size {
        m = m.message(8, Msg::new().uint(1, u64::from(vcpu)).uint(2, memory_bytes));
    }
    m = m.boolean(12, isolated);
    for (k, v) in labels {
        m = m.entry(14, k, v);
    }
    m.optional_uint(16, delete_after_secs).finish()
}

/// Every request that names one machine by `vm_id = 1`: `GetVm`, `DestroyVm`,
/// `StartVm`, `StopVm`, `SuspendVm`, `ResumeVm`, `HibernateVm`, `WakeVm`.
pub fn vm_request(vm_id: &str) -> Vec<u8> {
    Msg::new().string(1, vm_id).finish()
}

/// `ListVmsRequest` with a label selector (`key` or `key=value`, ANDed).
pub fn list_vms(selector: &[&str]) -> Vec<u8> {
    selector.iter().fold(Msg::new(), |m, s| m.repeated_string(3, s)).finish()
}

/// `Exec`'s first chunk: the machine and the line `/bin/sh -c` runs.
pub fn exec_start(vm_id: &str, command: &str) -> Vec<u8> {
    Msg::new().string(4, command).string(5, vm_id).finish()
}

/// `Exec`'s later chunks: stdin.
pub fn exec_stdin(data: &[u8]) -> Vec<u8> {
    Msg::new().bytes(1, data).boolean(2, true).finish()
}

/// `CreateProxyRequest`: the route `<name>.<machine>.<zone>` to `port`.
pub fn create_proxy(name: &str, vm: &str, port: u16) -> Vec<u8> {
    Msg::new().string(1, name).uint(3, u64::from(port)).string(4, vm).finish()
}

/// `ListProxiesRequest` for one machine.
pub fn list_proxies(vm: &str) -> Vec<u8> {
    Msg::new().string(2, vm).finish()
}

/// `SetProxyPortRequest`: a named route pointed at `port` again.
pub fn set_proxy_port(name: &str, vm: &str, port: u16) -> Vec<u8> {
    Msg::new().string(1, name).string(3, &port.to_string()).string(4, vm).finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn varints_are_little_endian_groups_of_seven() {
        for (v, bytes) in [(0u64, vec![0u8]), (1, vec![1]), (127, vec![0x7F]), (128, vec![0x80, 0x01]), (300, vec![0xAC, 0x02]), (u64::MAX, vec![0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x01])] {
            let mut out = Vec::new();
            varint(&mut out, v);
            assert_eq!(out, bytes, "{v}");
        }
    }

    #[test]
    fn requests_are_api_proto_s_field_numbers_byte_for_byte() {
        // GetVmRequest { vm_id = 1 }: key (1 << 3 | 2) = 0x0A.
        assert_eq!(vm_request("vm1"), [0x0A, 3, b'v', b'm', b'1']);
        // ExecChunk { command = 4, vm_id = 5 }: keys 0x22 and 0x2A.
        assert_eq!(exec_start("v", "ls"), [0x22, 2, b'l', b's', 0x2A, 1, b'v']);
        // ExecChunk { data = 1, stdin = 2 }: keys 0x0A and 0x10.
        assert_eq!(exec_stdin(b"hi"), [0x0A, 2, b'h', b'i', 0x10, 1]);
        // ListVmsRequest { label_selector = 3 } (repeated): key 0x1A each.
        assert_eq!(list_vms(&["pill", "a=b"]), [0x1A, 4, b'p', b'i', b'l', b'l', 0x1A, 3, b'a', b'=', b'b']);
        // CreateProxyRequest { name = 1, port = 3, vm = 4 }.
        assert_eq!(create_proxy("p", "v", 9487), [0x0A, 1, b'p', 0x18, 0x8F, 0x4A, 0x22, 1, b'v']);
        // ListProxiesRequest { vm = 2 }; SetProxyPortRequest { name = 1, port = 3 (string), vm = 4 }.
        assert_eq!(list_proxies("v"), [0x12, 1, b'v']);
        assert_eq!(set_proxy_port("p", "v", 80), [0x0A, 1, b'p', 0x1A, 2, b'8', b'0', 0x22, 1, b'v']);
    }

    #[test]
    fn a_create_request_is_api_proto_s_create_vm_request() {
        let labels: BTreeMap<String, String> = [("pill".to_owned(), "1".to_owned())].into();
        let bytes = create_vm("m", &labels, true, Some((2, 8 << 30)), Some(0));
        let got = fields(&bytes).unwrap();
        let numbers: Vec<u32> = got.iter().map(|(f, _)| *f).collect();
        // name = 1, config = 8, isolated = 12, labels = 14, delete_after_secs = 16.
        assert_eq!(numbers, [1, 8, 12, 14, 16]);
        assert_eq!(got[2].1, Field::Varint(1));
        // `optional`: 0 is written, unlike a plain proto3 field.
        assert_eq!(got[4].1, Field::Varint(0));
        let Field::Bytes(config) = got[1].1 else { panic!() };
        // VmConfig { vcpu = 1, memory_bytes = 2 }.
        assert_eq!(fields(config).unwrap(), [(1, Field::Varint(2)), (2, Field::Varint(8 << 30))]);
        let Field::Bytes(entry) = got[3].1 else { panic!() };
        assert_eq!(entry, [0x0A, 4, b'p', b'i', b'l', b'l', 0x12, 1, b'1']);
        // Nothing asked, nothing written: the org's default size, no timer.
        let plain = create_vm("m", &BTreeMap::new(), false, None, None);
        assert_eq!(plain, [0x0A, 1, b'm']);
    }

    #[test]
    fn a_machine_round_trips_and_unknown_fields_are_skipped() {
        let labels: Vec<(&str, &str)> = vec![("pill", "1"), ("pill.thread", "thr_1")];
        let mut m = Msg::new().string(1, "vm_1").string(2, "pill-abc").string(3, "ubuntu").string(5, "hibernated").string(12, "boxd.sh").uint(15, 2).uint(16, 8 << 30).uint(17, 1_700_000_000);
        for (k, v) in &labels {
            m = m.entry(34, k, v);
        }
        // Fields this plugin does not read, of every wire type: skipped.
        let mut bytes = m.uint(99, 5).string(100, "x").finish();
        // Fields 13 and 14 as fixed64 and fixed32: one-byte keys, not read here.
        bytes.extend([((13 << 3) | 1) as u8, 1, 2, 3, 4, 5, 6, 7, 8]);
        bytes.extend([((14 << 3) | 5) as u8, 1, 2, 3, 4]);
        let vm = Vm::decode(&bytes).unwrap();
        assert_eq!(
            vm,
            Vm { vm_id: "vm_1".into(), name: "pill-abc".into(), status: "hibernated".into(), access_domain: "boxd.sh".into(), vcpu: 2, memory_bytes: 8 << 30, created_at: 1_700_000_000, labels: labels.iter().map(|(k, v)| ((*k).to_owned(), (*v).to_owned())).collect() }
        );
        let list = Msg::new().message(1, Msg::new().string(1, "a")).message(1, Msg::new().string(1, "b")).string(2, "ssh-ed25519 AAAA").finish();
        assert_eq!(decode_vms(&list).unwrap().iter().map(|v| v.vm_id.as_str()).collect::<Vec<_>>(), ["a", "b"]);
        let created = Msg::new().string(1, "vm_9").string(2, "n").string(6, "starting").message(9, Msg::new().string(1, "vm_9").string(5, "running")).finish();
        let c = Created::decode(&created).unwrap();
        assert_eq!((c.vm_id.as_str(), c.status.as_str(), c.machine.unwrap().status.as_str()), ("vm_9", "starting", "running"));
    }

    #[test]
    fn exec_chunks_carry_output_or_a_negative_exit_code() {
        let out = Msg::new().bytes(1, b"err\n").boolean(10, true).finish();
        assert_eq!(ExecChunk::decode(&out).unwrap(), ExecChunk { data: b"err\n".to_vec(), is_stderr: true, exit_code: 0 });
        // int32 -1 on the wire: ten bytes.
        let mut neg = vec![0x30];
        varint(&mut neg, -1i64 as u64);
        assert_eq!(neg.len(), 11);
        assert_eq!(ExecChunk::decode(&neg).unwrap().exit_code, -1);
        assert_eq!(ExecChunk::decode(&Msg::new().uint(6, 3).finish()).unwrap().exit_code, 3);
    }

    #[test]
    fn proxies_are_read() {
        let p = Msg::new().message(1, Msg::new().string(1, "pill-9487").string(2, "m").string(3, "pill-9487.m.boxd.sh").uint(4, 9487).uint(9, 9487)).finish();
        assert_eq!(decode_proxies(&p).unwrap(), [Proxy { name: "pill-9487".into(), domain: "pill-9487.m.boxd.sh".into(), port: 9487, effective_port: 9487 }]);
    }

    #[test]
    fn broken_messages_are_refused() {
        assert_eq!(fields(&[0x0A, 5, b'a']), Err(WireError::Truncated));
        assert_eq!(fields(&[0x08]), Err(WireError::Truncated));
        assert_eq!(fields(&[0x08, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0x01]), Err(WireError::VarintTooLong));
        assert_eq!(fields(&[0x0B]), Err(WireError::BadWireType(3)));
        assert_eq!(fields(&[0x00, 0x00]), Err(WireError::FieldZero));
        assert_eq!(Vm::decode(&[0x0A, 1, 0xFF]), Err(WireError::NotUtf8(1)));
        // A length past the buffer, even a huge one, never panics.
        assert_eq!(fields(&[0x0A, 0xFF, 0xFF, 0xFF, 0xFF, 0x0F]), Err(WireError::Truncated));
    }
}
