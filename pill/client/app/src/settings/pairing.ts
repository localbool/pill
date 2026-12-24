// Who may let a waiting screen in: the member who made the pairing link it
// showed (`device.approve_pairing` is that member's alone). Pure, so it is
// tested with no page.

type Row = Record<string, unknown>;
const s = (v: unknown) => (typeof v === "string" ? v : "");

/**
 * Whether `me` made the link a pairing request showed, and the maker's name when it is someone else. Not known
 * here (an older hub that keeps no maker, or the rows not in yet): taken as mine, and the hub decides.
 */
export function makerOf(request: Row, enrollments: Row[], me: string, members: Row[]): { mine: boolean; name: string } {
  const by = s(enrollments.find((e) => e.id === request.enrollment)?.by);
  if (!by || !me) return { mine: true, name: "" };
  return { mine: by === me, name: by === me ? "" : s(members.find((m) => m.id === by)?.name) };
}
