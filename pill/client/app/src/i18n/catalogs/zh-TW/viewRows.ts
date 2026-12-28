import type { viewRows as en } from "../en/viewRows";
import type { Translated } from "../../types";

export const viewRows: Translated<typeof en> = {
  home: "首頁",

  "slot.moved": "{title}已移到第{at}位，共{total}個",
  "slot.allCount": "所有檢視（{n}）",

  "screen.refreshing": "正在重新整理",

  "list.suggested": "建議",
  "list.hidden": "已隱藏",

  "act.thatDidNotGoThroughTry": "動作未完成，請再試一次。",
  "act.couldNotPinItToThe": "未釘選到側邊欄，請再試一次。",
  "act.couldNotUnpinItTryAgain": "未取消釘選，請再試一次。",
  "act.couldNotPinThisFileTry": "此檔案未釘選，請再試一次。",

  "row.suggestedPin": "建議釘選",
  "row.suggestedView": "建議的檢視",
  "row.wikiDoc": "知識庫文件",
  "row.deliverable": "交付成果",
  "row.untitledView": "未命名檢視",
  "row.view": "檢視",
  "row.giveItAName": "請輸入名稱。",
  "row.noEmojiInANamePick": "名稱中不能使用表情符號，請改選圖示。",
  "row.via": "來自檢視「{title}」",
  "row.viaOne": "來自檢視",
  "row.refreshFailed": "重新整理失敗",
  "row.outOfDate": "已過時",
  "row.noDataYet": "尚無資料",
  "row.upToDate": "已是最新",
  "row.refreshWaiting": "機器恢復連線後會重新整理",
  "row.refreshPart": "有資料未重新整理，請再試一次。",
  "row.refreshed": "已重新整理",

  "edited.now": "剛剛更新",
  "edited.minutes": "{n}分鐘前更新",
  "edited.hours": "{n}小時前更新",
  "edited.yesterday": "昨天更新",
  "edited.days": "{n}天前更新",

  "when.now": "剛剛",
  "when.minutes": "{n}分鐘前",
  "when.hours": "{n}小時前",
  "when.yesterday": "昨天",
  "when.days": "{n}天前",
};
