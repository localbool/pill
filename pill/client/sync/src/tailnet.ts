// The tailnet's addresses, as the hub reads them (`proto/src/api.rs` `near_host`, `hub/src/file_stream.rs`
// `allowed_peer`): Tailscale gives its machines addresses in `100.64.0.0/10` and `fd7a:115c:a1e0::/48`, and carries
// all traffic between them inside WireGuard. No imports, so the app's platform layer may read it by path.

/** A host as a URL's `hostname` or a person types it: lower case, no `[…]` around IPv6, no trailing dot. */
function bare(host: string): string {
  return host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
}

/**
 * Four decimal octets as a URL reads them: no leading zero (`077` is octal to WHATWG URL, so `100.077.0.1` is
 * `100.63.0.1`), else not an address here.
 */
export const IPV4 = /^(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})\.(0|[1-9]\d{0,2})$/;

/** Whether `host` is a Tailscale address: IPv4 in `100.64.0.0/10` (`100.64.0.0`–`100.127.255.255`), or IPv6 in `fd7a:115c:a1e0::/48`. */
export function isTailscaleIp(host: string): boolean {
  const h = bare(host);
  const v4 = IPV4.exec(h);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    return a === 100 && b >= 64 && b <= 127 && c <= 255 && d <= 255;
  }
  return /^fd7a:115c:a1e0(?::|$)/.test(h);
}

/** Whether `host` is on the tailnet: a Tailscale address, a MagicDNS name (`*.ts.net`) or a `.tail` name. */
export function isTailnetHost(host: string): boolean {
  const h = bare(host);
  return h.endsWith(".ts.net") || h.endsWith(".tail") || isTailscaleIp(h);
}
