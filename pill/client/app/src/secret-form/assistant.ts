// Whom the secret form sends to, as the hub says it (`get_spec`): the assistant's name and picture. Both are a hub's own
// words, and anyone can run a hub: the name is made one line of plain text, and the picture is drawn only from the bytes
// themselves, one of the four kinds a hub keeps and that kind by its first bytes. Never an address, never an SVG.

/** The assistant a hub names, or nothing where it names none (an older hub) or none that can be shown. */
export interface FormAssistant {
  name: string | null;
  picture: string | null;
}

/** The longest name shown whole, in characters; the longest a button still names. */
const NAME_MOST = 80;
export const TARGET_MOST = 28;
/** A picture's address at most: 512 KiB of bytes (`SECRET_INTAKE_PICTURE_MOST`) in base64, and its head. */
const PICTURE_MOST = 750_000;
const PICTURE = /^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/]+={0,2})$/;

/** As much of a name as is read at all: a hub may send megabytes. */
const NAME_READ = 1024;
/** The scripts whose words are spelled with joiners: Arabic's (Persian, Urdu) and the Indic ones. */
const JOINING = ["Arabic", "Devanagari", "Bengali", "Gurmukhi", "Gujarati", "Oriya", "Tamil", "Telugu", "Kannada", "Malayalam", "Sinhala"].map((s) => `\\p{Script=${s}}`).join("");
/**
 * What is not seen in a name: format characters (zero widths, soft hyphens, bidi, tags), blank letters and half a
 * surrogate pair. Kept, as `$1`, are the ones that shape what is seen: within an emoji, and in a script that joins.
 */
const UNSEEN = new RegExp(
  `(\\p{Extended_Pictographic}[\\ufe0f\\u{1f3fb}-\\u{1f3ff}]?(?:\\u200d(?=\\p{Extended_Pictographic}))?|[\\d#*]\\ufe0f(?=\\u20e3)|[${JOINING}][\\u200c\\u200d](?=[${JOINING}]))|[\\p{Cf}\\p{Cs}\\p{Default_Ignorable_Code_Point}\\u2800]`,
  "gu",
);

/** Words as what is seen of them: nothing hidden in them, or that turns the text around them. */
export const seenOf = (text: string): string => text.replace(UNSEEN, "$1");

/** The name as one line of what is seen: nothing hidden in it, or that turns the text around it; null when nothing is left. */
export function assistantNameOf(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const line = seenOf(name.slice(0, NAME_READ)).replace(/[\s\p{Cc}]+/gu, " ").trim();
  if (!/[^\s\p{C}]/u.test(line)) return null;
  const chars = [...line];
  return chars.length > NAME_MOST ? `${chars.slice(0, NAME_MOST - 1).join("").replace(/[\s\u200c\u200d]+$/, "")}…` : line;
}

/** The kind a picture is, by its first bytes, as the hub tells it (`Pictures::kind_of`). */
function kindOfBytes(head: string): string | null {
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  if (head.startsWith("RIFF") && head.slice(8, 12) === "WEBP") return "image/webp";
  return null;
}

/** The picture's address when it is one this page draws, else null. */
export function safeAssistantPicture(src: unknown): string | null {
  if (typeof src !== "string" || src.length > PICTURE_MOST) return null;
  const m = PICTURE.exec(src);
  if (!m) return null;
  // Whole base64: no length leaves one character over, and padding fills its last four.
  const data = m[2]!;
  const over = data.length % 4;
  if (over === 1 || (over && data.endsWith("="))) return null;
  try {
    // Sixteen characters are twelve bytes: as many as the longest kind is told by.
    return kindOfBytes(atob(data.slice(0, 16))) === m[1] ? src : null;
  } catch {
    return null;
  }
}

/** Both, from what the hub said. */
export function assistantOf(said: { assistant_name?: unknown; assistant_picture?: unknown } | undefined): FormAssistant {
  return { name: assistantNameOf(said?.assistant_name), picture: safeAssistantPicture(said?.assistant_picture) };
}
