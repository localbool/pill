import type { boot as en } from "../en/boot";
import type { Translated } from "../../types";

export const boot: Translated<typeof en> = {
  connecting: "正在连接…",
  failed: "Pill 未能启动",
  reload: "重新加载",
};
