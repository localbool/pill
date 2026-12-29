import type { platform as en } from "../en/platform";
import type { Translated } from "../../types";

export const platform: Translated<typeof en> = {
  "ship.shipped": "已完成",

  "capsule.moss": "苔绿胶囊",
  "capsule.porcelain": "瓷白胶囊",
  "capsule.cobalt": "钴蓝胶囊",
  "capsule.butter": "奶油黄胶囊",
  "capsule.ink": "墨黑胶囊",
  "capsule.lilac": "丁香紫胶囊",
  "capsule.plum": "梅红胶囊",
  "capsule.celadon": "青瓷胶囊",

  "notice.reply": "回复",
  "notice.message": "消息",
  "notice.fallback": "Pill 新通知",

  "lock.biometrics": "生物识别",
  "lock.unlock": "解锁 Pill",

  "widget.project": "项目",
  "widget.ask": "请求",
  "widget.home": "首页",
  "widget.newThread": "新会话",
  "widget.assistant": "助手",
};
