import type { boot as en } from "../en/boot";
import type { Translated } from "../../types";

export const boot: Translated<typeof en> = {
  connecting: "正在連線…",
  failed: "Pill 未能啟動",
  reload: "重新載入",
};
