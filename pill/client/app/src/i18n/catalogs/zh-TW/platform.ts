import type { platform as en } from "../en/platform";
import type { Translated } from "../../types";

export const platform: Translated<typeof en> = {
  "ship.shipped": "已完成",

  "capsule.moss": "苔綠膠囊",
  "capsule.porcelain": "瓷白膠囊",
  "capsule.cobalt": "鈷藍膠囊",
  "capsule.butter": "奶油黃膠囊",
  "capsule.ink": "墨黑膠囊",
  "capsule.lilac": "丁香紫膠囊",
  "capsule.plum": "梅紅膠囊",
  "capsule.celadon": "青瓷膠囊",

  "notice.reply": "回覆",
  "notice.message": "訊息",
  "notice.fallback": "Pill 新通知",

  "lock.biometrics": "生物辨識",
  "lock.unlock": "解鎖 Pill",

  "widget.project": "專案",
  "widget.ask": "請求",
  "widget.home": "首頁",
  "widget.newThread": "新對話串",
  "widget.assistant": "助理",
};
