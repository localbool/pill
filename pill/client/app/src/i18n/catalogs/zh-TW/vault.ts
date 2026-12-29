import type { vault as en } from "../en/vault";
import type { Translated } from "../../types";

export const vault: Translated<typeof en> = {
  // What the first screen may have to say of a vault or a card's share, before their screens come.
  "problem.atLeast": "至少{n}個字元",
  "problem.atMost": "最多{n}個字元",
  "problem.onlySpaces": "不能只有空格",
  "refusal.noTries": "嘗試次數已用完",
  "refusal.wrongKey": "復原金鑰錯誤",
  "refusal.wrongPassword": "密碼錯誤",
  "refusal.waitSeconds": "嘗試次數過多，請在{n}秒後再試一次。",
  "refusal.waitMinute": "嘗試次數過多，請在 1 分鐘後再試一次。",
  "refusal.inApp": "請在收件匣中解鎖",
  "refusal.off": "保險庫密碼未啟用",
  "refusal.changed": "此請求已變更",
  "card.website": "網站",
  "card.video": "影片",
  "card.image": "圖片",
  "card.report": "報告",
  "card.deliverable": "交付成果",
  "card.data": "資料",
  "card.price": "價格",
  "card.stat": "統計",
  "card.compare": "比較",
  "card.list": "清單",
  "card.timeline": "時間軸",
  "card.breakdown": "明細",
};
