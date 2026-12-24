// Whether this workspace runs on Tailscale, read from what the device's copy already holds (no read of its own, no
// timer): the hub's connection (`workspace.connection.tailscale`, found or with a line to set it up), a Tailscale
// integration that is connected and on, or the line itself running over the tailnet (its way, or this page's own
// host). The release card offers its Tailscale relay helper on an iOS build only then.

import { createMemo, type Accessor } from "solid-js";
import { status, useRows } from "../../sync";

type Loose = Record<string, unknown> | null | undefined;

/** What the answer is read from: plain data, so the tests give it without a page. */
export interface TailscaleFacts {
  /** `workspace.connection`, as the record keeps it. */
  connection?: Loose;
  /** `integration_connection` rows. */
  integrations?: readonly Loose[];
  /** The line's way now (`Status.activeRouteKind`). */
  activeRouteKind?: string | null;
  /** The line's ways (`Status.routes`). */
  routes?: readonly { kind?: string; url?: string; state?: string }[] | null;
  /** This page's own host (`location.hostname`). */
  pageHost?: string | null;
}

/** The ids a Tailscale integration is kept under. */
const TAILSCALE_IDS = new Set(["tailscale", "dev.pill.tailscale"]);

/**
 * Whether a host name is on a tailnet: a MagicDNS name (`*.ts.net`), a `.tail` name (`hub.tail`), an address in
 * Tailscale's `100.64.0.0/10`, or its IPv6 range (`fd7a:115c:a1e0::/48`).
 */
export function isTailnetHost(hostname: string | null | undefined): boolean {
  const h = (hostname ?? "").toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h) return false;
  if (h.endsWith(".ts.net") || h.endsWith(".tail")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number) as [number, number, number, number];
    return a === 100 && b >= 64 && b <= 127 && c <= 255 && d <= 255;
  }
  return /^fd7a:115c:a1e0(?::|$)/.test(h);
}

/** An address's host, or "" when it is not one. */
function hostOf(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/** Whether these facts say Tailscale is connected. Pure. */
export function tailscaleConnectedFrom(f: TailscaleFacts): boolean {
  const ts = f.connection && typeof f.connection.tailscale === "object" ? (f.connection.tailscale as Record<string, unknown> | null) : null;
  const said = (v: unknown) => typeof v === "string" && v.trim() !== "";
  if (ts && ts.on !== false && (said(ts.found) || said(ts.setup))) return true;
  for (const c of f.integrations ?? []) {
    if (c && TAILSCALE_IDS.has(String(c.integration_id ?? "")) && c.enabled === true) return true;
  }
  if (f.activeRouteKind === "tailscale") return true;
  const live = (f.routes ?? []).filter((r) => r && r.state !== "failed" && r.state !== "mismatch");
  if (f.activeRouteKind && live.some((r) => r.kind === f.activeRouteKind && isTailnetHost(hostOf(r.url)))) return true;
  return isTailnetHost(f.pageHost);
}

/** Whether Tailscale is connected, kept current from the device's copy. False wherever the copy is not running. */
export function useTailscaleConnected(): Accessor<boolean> {
  let workspace: Accessor<Record<string, unknown>[]> = () => [];
  let integrations: Accessor<Record<string, unknown>[]> = () => [];
  try {
    workspace = useRows("workspace", () => ({ kind: "workspace" })) as unknown as Accessor<Record<string, unknown>[]>;
    integrations = useRows("integration_connection", () => ({ kind: "integration_connection" })) as unknown as Accessor<Record<string, unknown>[]>;
  } catch {
    // No copy here (a test page, a screen before sign-in): nothing says Tailscale.
  }
  return createMemo(() => {
    const s = (status() ?? null) as unknown as { activeRouteKind?: string | null; routes?: { kind?: string; url?: string; state?: string }[] } | null;
    return tailscaleConnectedFrom({
      connection: (workspace()[0]?.connection ?? null) as Loose,
      integrations: integrations(),
      activeRouteKind: s?.activeRouteKind ?? null,
      routes: s?.routes ?? null,
      pageHost: typeof location === "undefined" ? null : location.hostname,
    });
  });
}
