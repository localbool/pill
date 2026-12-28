import type { settings as en } from "../en/settings";
import type { Translated } from "../../types";

export const settings: Translated<typeof en> = {
  "language.name": "语言",
  "language.system": "跟随系统",
  "language.said": "语言：{language}",
  "language.unchanged": "语言未更改，请重试。",
};
