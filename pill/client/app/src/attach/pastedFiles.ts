// Whether a paste is files to upload or words to type, the same in the composer's words, anywhere on a thread and in
// the Attach window; and the files a drop carries.

/**
 * Every file a paste or a drop carries, once each: from its `files` and from its `items` (`kind === "file"`). A
 * screenshot on the clipboard is often only an item (Chrome, Safari, iOS); where a browser lists a file in both, the
 * longer list is kept and the other adds only what it alone has. Each has a name: one the browser left empty is named
 * by its type (`pasted-image.png`).
 */
export function filesOf(data: DataTransfer | null | undefined): File[] {
  if (!data) return [];
  const listed = Array.from(data.files ?? []);
  const items: File[] = [];
  for (const item of Array.from(data.items ?? [])) {
    if (item.kind !== "file") continue;
    const f = item.getAsFile();
    if (f) items.push(f);
  }
  const [primary, secondary] = listed.length >= items.length ? [listed, items] : [items, listed];
  const out = [...primary];
  for (const f of secondary) if (!primary.some((p) => sameFile(p, f))) out.push(f);
  return out.map(named);
}

/** The same file, listed twice: its size and type, and its name where both have one. */
function sameFile(a: File, b: File): boolean {
  return a.size === b.size && a.type === b.type && (!a.name || !b.name || a.name === b.name);
}

const EXT: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/bmp": "bmp",
  "image/tiff": "tiff",
  "image/heic": "heic",
  "image/heif": "heif",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/json": "json",
  "text/plain": "txt",
  "text/html": "html",
  "text/csv": "csv",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
  "video/mpeg": "mpeg",
  "video/x-m4v": "m4v",
  "video/x-msvideo": "avi",
  "video/x-matroska": "mkv",
  "video/3gpp": "3gp",
  "video/3gpp2": "3g2",
  "video/ogg": "ogv",
  "audio/mpeg": "mp3",
  "audio/3gpp": "3gp",
  // An audio MP4 is `.m4a`: named `.mp4` it would read as a video.
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/vnd.wave": "wav",
  "audio/webm": "weba",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/aac": "aac",
  "audio/flac": "flac",
  "audio/x-flac": "flac",
  "audio/x-aiff": "aiff",
  "audio/x-caf": "caf",
};

/** A clean name for a file a browser gave none: by its type, `pasted-image.png`, `pasted-file.bin`. */
export function nameFor(mime: string): string {
  const type = mime.toLowerCase().split(";")[0]!.trim();
  const sub = type.split("/")[1] ?? "";
  const ext = EXT[type] ?? (/^[a-z0-9]{1,8}$/.test(sub) ? sub : "bin");
  const what = type.startsWith("image/") ? "image" : type.startsWith("video/") ? "video" : type.startsWith("audio/") ? "audio" : "file";
  return `pasted-${what}.${ext}`;
}

/** The file, named when the browser left its name empty. */
function named(f: File): File {
  return f.name ? f : rename(f, nameFor(f.type));
}

function rename(f: File, name: string): File {
  return new File([f], name, { type: f.type, lastModified: f.lastModified });
}

/** A raster picture a browser or an app made of the clipboard, not a file of the member's: `image.png`, or no name. */
function syntheticPicture(f: File): boolean {
  if (!f.type.startsWith("image/") || f.type === "image/svg+xml") return false;
  const n = f.name.trim();
  return n === "" || /^image\d*(\.[a-z0-9]+)?$/i.test(n) || /^pasted[ -](graphic|image)(-?\s?\d+)?(\.[a-z0-9]+)?$/i.test(n);
}

/** A line naming a file or a picture: a path, a `file://` or web address, or a name with an extension. */
function namesAFile(line: string): boolean {
  const l = line.trim();
  if (!l) return true;
  if (/^(\/|~\/|[A-Za-z]:[\\/]|\\\\|file:\/\/)/.test(l)) return true;
  if (/^(https?:\/\/|data:image\/|blob:)\S+$/i.test(l)) return true;
  return /^[^\\/\t\n]{1,255}\.[A-Za-z0-9]{1,10}$/.test(l);
}

/** Markup a spreadsheet or a document puts on the clipboard beside its picture of what was copied. */
const DOCUMENT_HTML = [/<table[\s>]/i, /urn:schemas-microsoft-com:office/i, /google-sheets-html-origin/i, /data-sheets-/i, /docs-internal-guid/i, /ProgId[^>]*(Excel|Word|PowerPoint)/i];

/** The words a paste carries are a table or a document's text: what was meant, not the picture of it. */
function documentWords(plain: string, html: string): boolean {
  if (html && DOCUMENT_HTML.some((r) => r.test(html))) return true;
  if (plain.includes("\t")) return true;
  const lines = plain.split("\n").filter((l) => l.trim() !== "");
  return lines.length > 1 && !lines.every(namesAFile);
}

/** A picture's name read from the words it came with (`Screenshot 2026-12-09 at 10.45.00 AM.png`), when they name one. */
function pictureName(plain: string): string | null {
  const l = plain.trim();
  if (!l || l.includes("\n") || /[\\/]/.test(l) || l.length > 255) return null;
  return /\.(png|jpe?g|gif|webp|bmp|tiff?|heic|heif|avif)$/i.test(l) ? l : null;
}

/**
 * The files a paste carries when they are what was meant; none when the words are. A file the member copied (in
 * Finder or Explorer, one or many, of any kind) is always the file, whatever words come with it: its name, its path,
 * its name with the extension hidden. A picture the clipboard made (a screenshot, an image copied from a page) is the
 * picture too, with its address or its alt text beside it; only when it is a spreadsheet's or a document's picture
 * of its own cells or words (a table in the markup, columns split by tabs, lines of text) are the words pasted.
 */
export function pastedFiles(data: DataTransfer | null | undefined): File[] {
  const files = filesOf(data);
  if (!files.length) return [];
  const plain = (data?.getData("text/plain") ?? "").replace(/\r\n?/g, "\n").trim();
  // Many files, a file of the member's, or no words to paste instead (a picture or a chart copied from an Office app
  // or Sheets comes with its markup and no words): the files.
  if (files.length > 1 || !syntheticPicture(files[0]!) || plain === "") return files;
  const html = data?.getData("text/html") ?? "";
  if (documentWords(plain, html)) return [];
  // A screenshot named by the words beside it keeps that name rather than `image.png`.
  const name = pictureName(plain);
  return name ? [rename(files[0]!, name)] : files;
}

/** Where a paste is someone else's: a field, an editable area, a window over the page, a menu or list open, or the composer's own words. */
const OWNED = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog, [role="menu"], [role="listbox"], .rte-w';

/**
 * Whether a paste landed outside every field and window (the thread, the composer's chrome, the page itself): files
 * on it then go to the composer, as they would on its words.
 */
export function strayPaste(target: EventTarget | null): boolean {
  const node = target as Node | null;
  const el = node?.nodeType === 1 ? (node as Element) : (node?.parentElement ?? null);
  if (!el) return true;
  return !el.closest(OWNED);
}
