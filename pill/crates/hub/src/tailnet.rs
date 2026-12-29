//! Whether a connection came over the tailnet, and so encrypted. Tailscale's
//! addresses (`100.64.0.0/10`) are carrier-grade NAT's too, which an internet
//! provider gives whole neighbourhoods on a plain network, and its IPv6 ones
//! (`fd7a:115c:a1e0::/48`) are private ones anyone may use: the address a peer
//! has proves nothing. What does is where it was taken in: on an address of
//! ours that Tailscale's own interface has.

use std::net::IpAddr;

/// Whether `ip` is in the ranges Tailscale gives its machines addresses
/// from.
pub fn in_its_ranges(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            a == 100 && (b & 0xc0) == 64
        }
        IpAddr::V6(v6) => v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
    }
}

/// Whether a connection taken in on `local` came over the tailnet: `local`
/// is one of its addresses, held by an interface of Tailscale's.
pub fn over_it(local: IpAddr) -> bool {
    let local = local.to_canonical();
    in_its_ranges(local) && interfaces_with(local).iter().any(|name| is_tailscales(name))
}

/// Whether an interface by this name is Tailscale's: its own name for it
/// (`tailscale0`; `Tailscale` on Windows), or, where it was given another, a
/// tunnel some program here runs. A carrier's network is never one: it comes
/// in on an Ethernet, Wi-Fi, mobile or PPP interface.
fn is_tailscales(name: &str) -> bool {
    if name.to_ascii_lowercase().starts_with("tailscale") {
        return true;
    }
    #[cfg(target_os = "linux")]
    if !name.contains(['/', '.']) && std::path::Path::new("/sys/class/net").join(name).join("tun_flags").exists() {
        return true;
    }
    // macOS names every program's tunnel so, and lets none choose.
    cfg!(any(target_os = "macos", target_os = "ios")) && name.starts_with("utun")
}

/// The names of the interfaces that have `ip`.
#[cfg(unix)]
fn interfaces_with(ip: IpAddr) -> Vec<String> {
    let mut first: *mut libc::ifaddrs = std::ptr::null_mut();
    // SAFETY: it writes one pointer, to a list that is freed below.
    if unsafe { libc::getifaddrs(&mut first) } != 0 {
        return Vec::new();
    }
    let mut names = Vec::new();
    let mut at = first;
    while !at.is_null() {
        // SAFETY: an entry of the list, which is freed only after the last of
        // them; its address, where it has one, is as long as its family says,
        // and its name is a C string.
        unsafe {
            let address = (*at).ifa_addr;
            if !address.is_null() {
                let has = match i32::from((*address).sa_family) {
                    libc::AF_INET => Some(IpAddr::from(std::ptr::read_unaligned(address.cast::<libc::sockaddr_in>()).sin_addr.s_addr.to_ne_bytes())),
                    libc::AF_INET6 => Some(IpAddr::from(std::ptr::read_unaligned(address.cast::<libc::sockaddr_in6>()).sin6_addr.s6_addr)),
                    _ => None,
                };
                if has == Some(ip) && !(*at).ifa_name.is_null() {
                    names.push(std::ffi::CStr::from_ptr((*at).ifa_name).to_string_lossy().into_owned());
                }
            }
            at = (*at).ifa_next;
        }
    }
    // SAFETY: what `getifaddrs` gave, once.
    unsafe { libc::freeifaddrs(first) };
    names
}

/// The names of the interfaces that have `ip`, as Windows shows them.
#[cfg(windows)]
fn interfaces_with(ip: IpAddr) -> Vec<String> {
    use windows_sys::Win32::Foundation::{ERROR_BUFFER_OVERFLOW, ERROR_SUCCESS};
    use windows_sys::Win32::NetworkManagement::IpHelper::{GetAdaptersAddresses, GAA_FLAG_SKIP_ANYCAST, GAA_FLAG_SKIP_DNS_SERVER, GAA_FLAG_SKIP_MULTICAST, IP_ADAPTER_ADDRESSES_LH};
    use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6, AF_UNSPEC, SOCKADDR_IN, SOCKADDR_IN6};

    let flags = GAA_FLAG_SKIP_ANYCAST | GAA_FLAG_SKIP_MULTICAST | GAA_FLAG_SKIP_DNS_SERVER;
    let mut size: u32 = 16 << 10;
    // Eight-byte words, so the list is aligned as its structures are.
    let mut held: Vec<u64> = Vec::new();
    let mut read = ERROR_BUFFER_OVERFLOW;
    // The list may grow between being measured and being read.
    for _ in 0..4 {
        held = vec![0u64; (size as usize).div_ceil(8)];
        // SAFETY: `held` is at least `size` bytes, aligned, and outlives it.
        read = unsafe { GetAdaptersAddresses(u32::from(AF_UNSPEC), flags, std::ptr::null(), held.as_mut_ptr().cast(), &mut size) };
        if read != ERROR_BUFFER_OVERFLOW {
            break;
        }
    }
    if read != ERROR_SUCCESS {
        return Vec::new();
    }
    let mut names = Vec::new();
    let mut at: *const IP_ADAPTER_ADDRESSES_LH = held.as_ptr().cast();
    while !at.is_null() {
        // SAFETY: an entry of the list `held` keeps; each address is as long
        // as its family says, and the name ends in a zero.
        unsafe {
            let mut unicast = (*at).FirstUnicastAddress;
            while !unicast.is_null() {
                let address = (*unicast).Address.lpSockaddr;
                if !address.is_null() {
                    let has = match (*address).sa_family {
                        AF_INET => Some(IpAddr::from(std::ptr::read_unaligned(address.cast::<SOCKADDR_IN>()).sin_addr.S_un.S_addr.to_ne_bytes())),
                        AF_INET6 => Some(IpAddr::from(std::ptr::read_unaligned(address.cast::<SOCKADDR_IN6>()).sin6_addr.u.Byte)),
                        _ => None,
                    };
                    let name = (*at).FriendlyName;
                    if has == Some(ip) && !name.is_null() {
                        let mut long = 0;
                        while *name.add(long) != 0 {
                            long += 1;
                        }
                        names.push(String::from_utf16_lossy(std::slice::from_raw_parts(name, long)));
                    }
                }
                unicast = (*unicast).Next;
            }
            at = (*at).Next;
        }
    }
    names
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_in_its_ranges_is_not_enough() {
        // No interface here has these: a peer that comes in on one of them is
        // on a carrier's network, or lies.
        for ip in ["100.64.0.1", "100.127.255.254", "fd7a:115c:a1e0::1", "::ffff:100.64.0.1"] {
            let ip: IpAddr = ip.parse().unwrap();
            assert!(in_its_ranges(ip), "{ip}");
            if interfaces_with(ip.to_canonical()).is_empty() {
                assert!(!over_it(ip), "{ip}");
            }
        }
        for ip in ["100.63.255.255", "100.128.0.0", "127.0.0.1", "192.168.1.2", "fd7a:115c:a1e1::1"] {
            assert!(!in_its_ranges(ip.parse().unwrap()) && !over_it(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn an_interface_is_found_by_its_address_and_told_by_its_name() {
        assert!(!interfaces_with("127.0.0.1".parse().unwrap()).is_empty(), "loopback's own");
        assert!(is_tailscales("tailscale0") && is_tailscales("Tailscale"));
        for carrier in ["eth0", "en0", "wlan0", "wwan0", "ppp0", "lo", "../tailscale", ""] {
            assert!(!is_tailscales(carrier), "{carrier}");
        }
    }
}
