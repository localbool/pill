import type { settings as en } from "../en/settings";
import type { Translated } from "../../types";

export const settings: Translated<typeof en> = {
  "language.name": "語言",
  "language.system": "跟隨系統",
  "language.said": "語言：{language}",
  "language.unchanged": "語言未變更，請再試一次。",
};
