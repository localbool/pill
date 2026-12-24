//! The Windows Filtering Platform objects that hold a pool's package SIDs to
//! the broker's port (Phase 3B W1): one provider and one sublayer per
//! install, and the filters [`judge::filter_plan`] says, every one
//! persistent (kept over a restart by the Base Filtering Engine) and every
//! one naming a pool slot's package SID (`FWPM_CONDITION_ALE_PACKAGE_ID`):
//! no other program's traffic is ever matched.
//!
//! [`install`] and [`remove`] need an administrator and are one transaction
//! each: all of it or none. [`verify`] needs none: Windows lets everyone
//! open the filter engine, and each object made here lets signed-in users
//! read it (never change it), so the node checks the very filters before
//! each run rather than a note that they were once made. That includes
//! whether Windows has them in force: Microsoft's pages disagree on whether
//! a provider that names no service, as this one, has its filters disabled
//! when the engine starts, so a filter or provider marked disabled is
//! refused as one that is not there.
//!
//! Why a block here is final: Windows asks every sublayer, and a block in
//! any of them wins over every permit. The permit in this sublayer only
//! keeps this sublayer's own block off the broker's port; the firewall's
//! sublayers still have their say on it (the loopback exemption).

use std::io;
use std::ptr::{null, null_mut};

use windows_sys::core::GUID;
use windows_sys::Win32::Foundation::{
    ERROR_SUCCESS, FWP_E_FILTER_NOT_FOUND, FWP_E_PROVIDER_NOT_FOUND, FWP_E_SUBLAYER_NOT_FOUND, HANDLE,
};
use windows_sys::Win32::NetworkManagement::WindowsFilteringPlatform::{
    FwpmEngineClose0, FwpmEngineOpen0, FwpmFilterAdd0, FwpmFilterDeleteByKey0, FwpmFilterGetByKey0, FwpmFreeMemory0, FwpmProviderAdd0, FwpmProviderDeleteByKey0, FwpmProviderGetByKey0, FwpmSubLayerAdd0,
    FwpmSubLayerDeleteByKey0, FwpmSubLayerGetByKey0, FwpmTransactionAbort0, FwpmTransactionBegin0, FwpmTransactionCommit0, FWPM_ACTION0, FWPM_CONDITION_ALE_PACKAGE_ID, FWPM_CONDITION_IP_PROTOCOL,
    FWPM_CONDITION_IP_REMOTE_ADDRESS, FWPM_CONDITION_IP_REMOTE_PORT, FWPM_DISPLAY_DATA0, FWPM_FILTER0, FWPM_FILTER_CONDITION0, FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT, FWPM_FILTER_FLAG_DISABLED, FWPM_FILTER_FLAG_PERSISTENT,
    FWPM_LAYER_ALE_AUTH_CONNECT_V4, FWPM_LAYER_ALE_AUTH_CONNECT_V6, FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4, FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6, FWPM_PROVIDER0, FWPM_PROVIDER_FLAG_DISABLED, FWPM_PROVIDER_FLAG_PERSISTENT,
    FWPM_SUBLAYER0, FWPM_SUBLAYER_FLAG_PERSISTENT, FWP_ACTION_BLOCK, FWP_ACTION_PERMIT, FWP_CONDITION_VALUE0, FWP_CONDITION_VALUE0_0, FWP_MATCH_EQUAL, FWP_SID, FWP_UINT16, FWP_UINT32, FWP_UINT64,
    FWP_UINT8, FWP_VALUE0, FWP_VALUE0_0,
};
use windows_sys::Win32::Security::EqualSid;
use windows_sys::Win32::System::Rpc::RPC_C_AUTHN_DEFAULT;

use super::judge::{self, Filter, Layer};
use super::{wide_str, win32, Descriptor, Sid};

/// Who may touch the objects made here: administrators and the system
/// everything, signed-in users read alone ([`verify`]).
const ACCESS: &str = "O:BAG:BAD:(A;;GA;;;BA)(A;;GA;;;SY)(A;;GR;;;AU)";
/// `127.0.0.1` as a filter names it (host order).
const LOOPBACK: u32 = 0x7F00_0001;
/// `IPPROTO_TCP`.
const TCP: u8 = 6;
/// Pill's sublayer's own weight: asked before the others. (A block wins
/// from any weight; this only makes ours the one an audit names.)
const SUBLAYER_WEIGHT: u16 = u16::MAX;

fn guid(key: u128) -> GUID {
    GUID::from_u128(key)
}

fn same(a: &GUID, b: &GUID) -> bool {
    (a.data1, a.data2, a.data3, a.data4) == (b.data1, b.data2, b.data3, b.data4)
}

fn provider_key(hash: &str) -> GUID {
    guid(judge::wfp_key(hash, "provider"))
}

fn sublayer_key(hash: &str) -> GUID {
    guid(judge::wfp_key(hash, "sublayer"))
}

fn layer_key(layer: Layer) -> GUID {
    match layer {
        Layer::ConnectV4 => FWPM_LAYER_ALE_AUTH_CONNECT_V4,
        Layer::ConnectV6 => FWPM_LAYER_ALE_AUTH_CONNECT_V6,
        Layer::AcceptV4 => FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V4,
        Layer::AcceptV6 => FWPM_LAYER_ALE_AUTH_RECV_ACCEPT_V6,
    }
}

/// A call's outcome; the calls give Win32 errors and `FWP_E_*` codes alike.
fn check(what: &str, code: u32) -> io::Result<()> {
    if code == ERROR_SUCCESS {
        Ok(())
    } else if code & 0xFFFF_0000 == 0 {
        Err(win32(what, code))
    } else {
        Err(io::Error::other(format!("{what} failed ({code:#010x})")))
    }
}

/// [`check`], `gone` being no error: the object was not there to delete.
fn check_gone(what: &str, code: u32, gone: i32) -> io::Result<()> {
    if code == gone as u32 { Ok(()) } else { check(what, code) }
}

/// A session with the filter engine, closed once (which also undoes a
/// transaction left open).
struct Engine(HANDLE);

impl Drop for Engine {
    fn drop(&mut self) {
        // SAFETY: a session opened by `open`, closed once.
        unsafe { FwpmEngineClose0(self.0) };
    }
}

impl Engine {
    fn open() -> io::Result<Engine> {
        let mut handle: HANDLE = null_mut();
        // SAFETY: this machine's engine, as this process's user; a plain
        // out-parameter, closed by Drop.
        check("FwpmEngineOpen0", unsafe { FwpmEngineOpen0(null(), RPC_C_AUTHN_DEFAULT as u32, null(), null(), &mut handle) })?;
        Ok(Engine(handle))
    }

    /// `work`, whole or not at all.
    fn transaction(&self, work: impl FnOnce() -> io::Result<()>) -> io::Result<()> {
        // SAFETY: an open session with no transaction of its own yet.
        check("FwpmTransactionBegin0", unsafe { FwpmTransactionBegin0(self.0, 0) })?;
        let done = work().and_then(|()| {
            // SAFETY: the transaction begun above.
            check("FwpmTransactionCommit0", unsafe { FwpmTransactionCommit0(self.0) })
        });
        if done.is_err() {
            // SAFETY: as above; one already ended is no harm.
            unsafe { FwpmTransactionAbort0(self.0) };
        }
        done
    }

    /// Everything of the install's deleted, whatever size its pool had.
    fn clear(&self, hash: &str) -> io::Result<()> {
        for filter in judge::filter_plan(hash, *judge::POOL_SIZES.end(), 0) {
            // SAFETY: an open session and a key alive for the call.
            check_gone("FwpmFilterDeleteByKey0", unsafe { FwpmFilterDeleteByKey0(self.0, &guid(filter.key)) }, FWP_E_FILTER_NOT_FOUND)?;
        }
        // SAFETY: as above.
        check_gone("FwpmSubLayerDeleteByKey0", unsafe { FwpmSubLayerDeleteByKey0(self.0, &sublayer_key(hash)) }, FWP_E_SUBLAYER_NOT_FOUND)?;
        // SAFETY: as above.
        check_gone("FwpmProviderDeleteByKey0", unsafe { FwpmProviderDeleteByKey0(self.0, &provider_key(hash)) }, FWP_E_PROVIDER_NOT_FOUND)
    }

    fn add(&self, hash: &str, sids: &[Sid], port: u16) -> io::Result<()> {
        let access = Descriptor::from_sddl(ACCESS)?;
        let access = access.0 .0;
        let mut provider = provider_key(hash);
        let sublayer = sublayer_key(hash);
        let mut name = wide_str("Pill integrations");
        let mut about = wide_str(&format!("Holds Pill's integration runs to their broker (install {hash})"));
        let mut display = || FWPM_DISPLAY_DATA0 { name: name.as_mut_ptr(), description: about.as_mut_ptr() };

        // SAFETY: plain structures of numbers and pointers, for which all
        // zeroes is a value; every pointer set below outlives its call.
        let mut made: FWPM_PROVIDER0 = unsafe { std::mem::zeroed() };
        made.providerKey = provider;
        made.displayData = display();
        made.flags = FWPM_PROVIDER_FLAG_PERSISTENT;
        // SAFETY: as above.
        check("FwpmProviderAdd0", unsafe { FwpmProviderAdd0(self.0, &made, access) })?;

        // SAFETY: as above.
        let mut made: FWPM_SUBLAYER0 = unsafe { std::mem::zeroed() };
        made.subLayerKey = sublayer;
        made.displayData = display();
        made.flags = FWPM_SUBLAYER_FLAG_PERSISTENT;
        made.providerKey = &mut provider;
        made.weight = SUBLAYER_WEIGHT;
        // SAFETY: as above.
        check("FwpmSubLayerAdd0", unsafe { FwpmSubLayerAdd0(self.0, &made, access) })?;

        for filter in judge::filter_plan(hash, sids.len(), port) {
            let mut conditions = conditions(&filter, &sids[filter.slot]);
            // SAFETY: as above.
            let mut made: FWPM_FILTER0 = unsafe { std::mem::zeroed() };
            made.filterKey = guid(filter.key);
            made.displayData = display();
            // The block's right to be overridden taken off it: final.
            made.flags = FWPM_FILTER_FLAG_PERSISTENT | if filter.permit.is_none() { FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT } else { 0 };
            made.providerKey = &mut provider;
            made.layerKey = layer_key(filter.layer);
            made.subLayerKey = sublayer;
            made.weight = FWP_VALUE0 { r#type: FWP_UINT8, Anonymous: FWP_VALUE0_0 { uint8: filter.weight } };
            made.numFilterConditions = conditions.len() as u32;
            made.filterCondition = conditions.as_mut_ptr();
            made.action = FWPM_ACTION0 { r#type: action(&filter), ..made.action };
            // SAFETY: as above; the conditions and the SID they point at
            // outlive the call.
            check("FwpmFilterAdd0", unsafe { FwpmFilterAdd0(self.0, &made, access, null_mut()) })?;
        }
        Ok(())
    }
}

fn action(filter: &Filter) -> u32 {
    if filter.permit.is_some() { FWP_ACTION_PERMIT } else { FWP_ACTION_BLOCK }
}

/// What `filter` matches: the slot's package SID and, for the permit, TCP
/// to the broker's address and port, all of them together.
fn conditions(filter: &Filter, sid: &Sid) -> Vec<FWPM_FILTER_CONDITION0> {
    let equal = |field: GUID, kind: i32, value: FWP_CONDITION_VALUE0_0| FWPM_FILTER_CONDITION0 {
        fieldKey: field,
        matchType: FWP_MATCH_EQUAL,
        conditionValue: FWP_CONDITION_VALUE0 { r#type: kind, Anonymous: value },
    };
    let mut out = vec![equal(FWPM_CONDITION_ALE_PACKAGE_ID, FWP_SID, FWP_CONDITION_VALUE0_0 { sid: sid.as_psid().cast() })];
    if let Some(port) = filter.permit {
        out.push(equal(FWPM_CONDITION_IP_PROTOCOL, FWP_UINT8, FWP_CONDITION_VALUE0_0 { uint8: TCP }));
        out.push(equal(FWPM_CONDITION_IP_REMOTE_ADDRESS, FWP_UINT32, FWP_CONDITION_VALUE0_0 { uint32: LOOPBACK }));
        out.push(equal(FWPM_CONDITION_IP_REMOTE_PORT, FWP_UINT16, FWP_CONDITION_VALUE0_0 { uint16: port }));
    }
    out
}

/// Makes the install's filters for its pool's `sids` (slot by slot) and
/// broker's `port`, replacing whatever an earlier setup of it left. Needs
/// an administrator.
pub(super) fn install(hash: &str, sids: &[Sid], port: u16) -> io::Result<()> {
    let engine = Engine::open()?;
    engine.transaction(|| {
        engine.clear(hash)?;
        engine.add(hash, sids, port)
    })
}

/// Deletes every filter of the install's, its sublayer and its provider;
/// what is not there is no error. Needs an administrator.
pub(super) fn remove(hash: &str) -> io::Result<()> {
    let engine = Engine::open()?;
    engine.transaction(|| engine.clear(hash))
}

/// Whether the install's provider, sublayer and filters are there and in
/// force now, each exactly as [`install`] makes it for these `sids` and this
/// `port`: an error names the first that is not. Needs no administrator.
pub(super) fn verify(hash: &str, sids: &[Sid], port: u16) -> io::Result<()> {
    let engine = Engine::open()?;
    let sublayer = sublayer_key(hash);
    let provider = provider_key(hash);
    engine.standing(&provider, &sublayer)?;

    let plan = judge::filter_plan(hash, sids.len(), port);
    let mut weights: Vec<u64> = Vec::with_capacity(plan.len());
    for filter in &plan {
        weights.push(engine.matching(filter, &sids[filter.slot], &provider, &sublayer)?);
    }
    // Over the slot's block at the same layer, or nothing is let through.
    for (at, permit) in plan.iter().enumerate().filter(|(_, f)| f.permit.is_some()) {
        let under = plan.iter().enumerate().any(|(other, f)| f.permit.is_none() && f.slot == permit.slot && f.layer == permit.layer && weights[other] < weights[at]);
        if !under {
            return Err(io::Error::new(io::ErrorKind::InvalidData, format!("slot {}'s filters are not in order", permit.slot)));
        }
    }
    Ok(())
}

/// How many of the install's objects (every filter a pool of any size has,
/// the sublayer, the provider) are there. Needs no administrator.
pub(super) fn count(hash: &str) -> io::Result<usize> {
    let engine = Engine::open()?;
    let mut there = 0;
    let mut tally = |what: &str, code: u32, gone: i32| -> io::Result<()> {
        if code != gone as u32 {
            check(what, code)?;
            there += 1;
        }
        Ok(())
    };
    for filter in judge::filter_plan(hash, *judge::POOL_SIZES.end(), 0) {
        let mut found: *mut FWPM_FILTER0 = null_mut();
        // SAFETY: an open session, a key alive for the call, a plain
        // out-parameter freed once (null where nothing was found).
        let code = unsafe { FwpmFilterGetByKey0(engine.0, &guid(filter.key), &mut found) };
        if code == ERROR_SUCCESS {
            // SAFETY: as above.
            unsafe { FwpmFreeMemory0((&mut found as *mut *mut FWPM_FILTER0).cast()) };
        }
        tally("FwpmFilterGetByKey0", code, FWP_E_FILTER_NOT_FOUND)?;
    }
    let mut found: *mut FWPM_SUBLAYER0 = null_mut();
    // SAFETY: as above.
    let code = unsafe { FwpmSubLayerGetByKey0(engine.0, &sublayer_key(hash), &mut found) };
    if code == ERROR_SUCCESS {
        // SAFETY: as above.
        unsafe { FwpmFreeMemory0((&mut found as *mut *mut FWPM_SUBLAYER0).cast()) };
    }
    tally("FwpmSubLayerGetByKey0", code, FWP_E_SUBLAYER_NOT_FOUND)?;
    let mut found: *mut FWPM_PROVIDER0 = null_mut();
    // SAFETY: as above.
    let code = unsafe { FwpmProviderGetByKey0(engine.0, &provider_key(hash), &mut found) };
    if code == ERROR_SUCCESS {
        // SAFETY: as above.
        unsafe { FwpmFreeMemory0((&mut found as *mut *mut FWPM_PROVIDER0).cast()) };
    }
    tally("FwpmProviderGetByKey0", code, FWP_E_PROVIDER_NOT_FOUND)?;
    Ok(there)
}

/// An object read back that is not as [`install`] makes it.
fn wrong(what: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, what.into())
}

/// `there`, or null.
fn is(there: *const GUID, key: &GUID) -> bool {
    // SAFETY: a pointer the engine gave inside an object still held.
    !there.is_null() && same(unsafe { &*there }, key)
}

impl Engine {
    /// Reads back the install's provider and sublayer: there, kept over a
    /// restart, in force, and the sublayer the provider's.
    fn standing(&self, provider: &GUID, sublayer: &GUID) -> io::Result<()> {
        let mut found: *mut FWPM_PROVIDER0 = null_mut();
        // SAFETY: an open session, a key alive for the call, a plain
        // out-parameter freed below.
        check("FwpmProviderGetByKey0", unsafe { FwpmProviderGetByKey0(self.0, provider, &mut found) })?;
        if found.is_null() {
            return Err(wrong("the provider was not given"));
        }
        // SAFETY: the call gave a whole provider; its flags are copied, then
        // it is freed once.
        let flags = unsafe { (*found).flags };
        // SAFETY: as above.
        unsafe { FwpmFreeMemory0((&mut found as *mut *mut FWPM_PROVIDER0).cast()) };
        if flags & FWPM_PROVIDER_FLAG_PERSISTENT == 0 || flags & FWPM_PROVIDER_FLAG_DISABLED != 0 {
            return Err(wrong(format!("the provider is not persistent, or Windows has disabled it (flags {flags:#x})")));
        }

        let mut found: *mut FWPM_SUBLAYER0 = null_mut();
        // SAFETY: as above.
        check("FwpmSubLayerGetByKey0", unsafe { FwpmSubLayerGetByKey0(self.0, sublayer, &mut found) })?;
        if found.is_null() {
            return Err(wrong("the sublayer was not given"));
        }
        // SAFETY: as above; the provider's key is read while it is held.
        let (flags, ours) = unsafe { ((*found).flags, is((*found).providerKey, provider)) };
        // SAFETY: as above.
        unsafe { FwpmFreeMemory0((&mut found as *mut *mut FWPM_SUBLAYER0).cast()) };
        if flags & FWPM_SUBLAYER_FLAG_PERSISTENT == 0 || !ours {
            return Err(wrong(format!("the sublayer is not persistent, or not the provider's (flags {flags:#x})")));
        }
        Ok(())
    }

    /// Reads back `filter` and holds it to what [`Engine::add`] makes: its
    /// effective weight, or an error saying what differs.
    fn matching(&self, filter: &Filter, sid: &Sid, provider: &GUID, sublayer: &GUID) -> io::Result<u64> {
        let mut found: *mut FWPM_FILTER0 = null_mut();
        // SAFETY: an open session, a key alive for the call, a plain
        // out-parameter freed below.
        check("FwpmFilterGetByKey0", unsafe { FwpmFilterGetByKey0(self.0, &guid(filter.key), &mut found) })?;
        if found.is_null() {
            return Err(wrong(format!("slot {}'s {:?} filter was not given", filter.slot, filter.layer)));
        }
        // SAFETY: the call gave a whole filter, alive until freed below;
        // nothing read from it is kept past that but numbers.
        let read = unsafe { read_filter(&*found, filter, sid, provider, sublayer) };
        // SAFETY: what the call gave, freed once.
        unsafe { FwpmFreeMemory0((&mut found as *mut *mut FWPM_FILTER0).cast()) };
        read.map_err(|what| wrong(format!("slot {}'s {:?} filter is not as setup makes it: {what}", filter.slot, filter.layer)))
    }
}

/// # Safety
/// `found` and all it points at are as the filter engine gave them.
unsafe fn read_filter(found: &FWPM_FILTER0, filter: &Filter, sid: &Sid, provider: &GUID, sublayer: &GUID) -> Result<u64, &'static str> {
    if !same(&found.layerKey, &layer_key(filter.layer)) {
        return Err("its layer");
    }
    if !same(&found.subLayerKey, sublayer) {
        return Err("its sublayer");
    }
    if found.action.r#type != action(filter) {
        return Err("its action");
    }
    if found.flags & FWPM_FILTER_FLAG_DISABLED != 0 {
        return Err("Windows has disabled it");
    }
    if found.flags & FWPM_FILTER_FLAG_PERSISTENT == 0 {
        return Err("it is not persistent");
    }
    if filter.permit.is_none() && found.flags & FWPM_FILTER_FLAG_CLEAR_ACTION_RIGHT == 0 {
        return Err("its block may be overridden");
    }
    if !is(found.providerKey, provider) {
        return Err("its provider");
    }
    let expected = conditions(filter, sid);
    if found.numFilterConditions as usize != expected.len() || found.filterCondition.is_null() {
        return Err("its conditions");
    }
    // SAFETY: as many conditions as the filter says it has.
    let conditions = unsafe { std::slice::from_raw_parts(found.filterCondition, expected.len()) };
    for want in &expected {
        let matched = conditions.iter().any(|have| {
            let (a, b) = (&have.conditionValue, &want.conditionValue);
            if !same(&have.fieldKey, &want.fieldKey) || have.matchType != want.matchType || a.r#type != b.r#type {
                return false;
            }
            // SAFETY: the field each type says is the one set; a SID is a
            // valid pointer on both sides.
            unsafe {
                match a.r#type {
                    FWP_UINT8 => a.Anonymous.uint8 == b.Anonymous.uint8,
                    FWP_UINT16 => a.Anonymous.uint16 == b.Anonymous.uint16,
                    FWP_UINT32 => a.Anonymous.uint32 == b.Anonymous.uint32,
                    FWP_SID => !a.Anonymous.sid.is_null() && EqualSid(a.Anonymous.sid.cast(), b.Anonymous.sid.cast()) != 0,
                    _ => false,
                }
            }
        });
        if !matched {
            return Err("its conditions");
        }
    }
    // SAFETY: the field the type says; a pointer the engine set.
    unsafe {
        let weight = found.effectiveWeight.Anonymous.uint64;
        if found.effectiveWeight.r#type != FWP_UINT64 || weight.is_null() {
            return Err("its weight cannot be read");
        }
        Ok(*weight)
    }
}
