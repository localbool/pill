// The icon a file's chip is drawn with, by its type where it is known, else by its name's ending: a picture, a PDF, a
// recording, a video, or any other file. Pure.

import { isCadImage } from "../deliverables/adapters/routing";

const EXT = (name: string) => /\.([a-z0-9]{1,8})$/i.exec(name.trim())?.[1]?.toLowerCase() ?? "";

const PICTURE = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "heic", "heif", "bmp", "tif", "tiff"]);
const AUDIO = new Set(["mp3", "m4a", "wav", "ogg", "oga", "opus", "aac", "flac", "weba", "caf", "aif", "aiff", "amr"]);
const VIDEO = new Set(["mp4", "m4v", "mov", "webm", "mkv", "mpg", "mpeg", "avi", "3gp", "3g2", "ogv"]);

export type FileKind = "picture" | "pdf" | "audio" | "video" | "file";

/** What a file is, for its chip: its type first (`image/…`, `audio/…`), else its name. A DXF or DWG is no picture. */
export function fileKind(name: string, mime = ""): FileKind {
  const m = mime.toLowerCase();
  if (isCadImage(m)) return "file";
  if (m.startsWith("image/")) return "picture";
  if (m === "application/pdf") return "pdf";
  if (m.startsWith("audio/")) return "audio";
  if (m.startsWith("video/")) return "video";
  const e = EXT(name);
  if (PICTURE.has(e)) return "picture";
  if (e === "pdf") return "pdf";
  if (AUDIO.has(e)) return "audio";
  if (VIDEO.has(e)) return "video";
  return "file";
}

const ICON: Record<FileKind, string> = { picture: "i-image", pdf: "i-doc", audio: "i-speak", video: "i-play", file: "i-clip" };

/** The icon a file's chip is drawn with. */
export function fileIcon(name: string, mime = ""): string {
  return ICON[fileKind(name, mime)];
}
