// Ids made on the device: ULIDs, the form the record uses. A command's id is
// the workspace's, never used for another command; a row a command creates
// can take its id from here too (`thr_` and a ULID for a thread).

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

let lastTime = -1;
let lastRandom: number[] = [];

function random80(): number[] {
  const bytes = new Uint8Array(10);
  crypto.getRandomValues(bytes);
  // 80 bits as sixteen 5-bit digits.
  const out: number[] = [];
  let acc = 0;
  let bits = 0;
  for (const byte of bytes) {
    acc = (acc << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out.push((acc >> bits) & 31);
    }
    acc &= (1 << bits) - 1;
  }
  return out;
}

/** A ULID. Two made in the same millisecond on this device still sort in order. */
export function ulid(now = Date.now()): string {
  let digits: number[];
  if (now === lastTime) {
    digits = [...lastRandom];
    for (let i = digits.length - 1; i >= 0; i--) {
      if (digits[i]! < 31) {
        digits[i]!++;
        break;
      }
      digits[i] = 0;
    }
  } else {
    digits = random80();
  }
  lastTime = now;
  lastRandom = digits;
  let time = "";
  let t = now;
  for (let i = 0; i < 10; i++) {
    time = ALPHABET[t % 32] + time;
    t = Math.floor(t / 32);
  }
  return time + digits.map((d) => ALPHABET[d]).join("");
}

/** An id for a row of the kind whose prefix is given, as `thr_`. */
export function rowId(prefix: string): string {
  return prefix + ulid();
}

// A ULID as the hub reads one (`ulid::Ulid::from_string` behind each typed id
// in `crates/proto/src/ids.rs`): 26 Crockford characters, upper or lower case,
// the first at most `7` (128 bits in 130: a larger first character overflows
// and the hub refuses it).
const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/i;

/** Whether `value` is an id the hub reads with this prefix (`thr_` and a ULID). */
export function isTypedId(prefix: string, value: unknown): value is string {
  return typeof value === "string" && value.length === prefix.length + 26 && value.startsWith(prefix) && ULID.test(value.slice(prefix.length));
}

/** The prefix of each kind of id the hub reads as typed. */
export const ID_PREFIX = {
  project: "prj_",
  outcome: "out_",
  item: "itm_",
  thing: "thg_",
  ask: "ask_",
  notice: "ntc_",
  role: "rol_",
  thread: "thr_",
  place: "plc_",
  job: "job_",
  page: "pag_",
  member: "mem_",
  contact: "ctc_",
  device: "dev_",
  node: "nod_",
  routine: "rtn_",
  run: "run_",
  boardChannel: "bch_",
  boardPost: "bpo_",
  wikiPage: "wk_",
  sidebarPage: "spg_",
  attachment: "att_",
  deliverable: "del_",
  integrationSession: "ise_",
} as const;

export const isThreadId = (value: unknown): value is string => isTypedId(ID_PREFIX.thread, value);
export const isItemId = (value: unknown): value is string => isTypedId(ID_PREFIX.item, value);
export const isProjectId = (value: unknown): value is string => isTypedId(ID_PREFIX.project, value);
export const isOutcomeId = (value: unknown): value is string => isTypedId(ID_PREFIX.outcome, value);
export const isPageId = (value: unknown): value is string => isTypedId(ID_PREFIX.page, value);
export const isNodeId = (value: unknown): value is string => isTypedId(ID_PREFIX.node, value);
export const isPlaceId = (value: unknown): value is string => isTypedId(ID_PREFIX.place, value);
export const isContactId = (value: unknown): value is string => isTypedId(ID_PREFIX.contact, value);
export const isRoutineId = (value: unknown): value is string => isTypedId(ID_PREFIX.routine, value);
export const isMemberId = (value: unknown): value is string => isTypedId(ID_PREFIX.member, value);
export const isBoardChannelId = (value: unknown): value is string => isTypedId(ID_PREFIX.boardChannel, value);
export const isDeliverableId = (value: unknown): value is string => isTypedId(ID_PREFIX.deliverable, value);
