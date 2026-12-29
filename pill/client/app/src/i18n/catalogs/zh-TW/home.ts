import type { home as en } from "../en/home";
import type { Translated } from "../../types";

export const home: Translated<typeof en> = {
  // Pairing with a hub, and the relay's question before it.
  // Where a pairing link is made.
  // Scanning a pairing code.
  // The sign-in page.
  // Why a pairing link or an address did not work. A heading takes the first sentence, the line under it the rest.
  "fault.unreachable": "沒有回應。請確認另一台裝置已開啟 Pill。",
  "fault.invalid": "這不是配對連結。",
  "fault.badLink": "連結不完整。請重新複製。",
  "fault.none": "這個網址沒有 Pill。",
  "fault.notPaired": "已找到。現在貼上那台裝置上的配對連結。",
  "fault.unpaired": "此連結已用過或已過期。請複製新連結。",
  "fault.elsewhere": "此連結屬於另一台裝置。請複製新連結。",
  "fault.denied": "另一台裝置已拒絕。",
  "fault.late": "未及時核准。請複製新連結。",
  "fault.throttled": "嘗試次數過多。請等一分鐘。",
  "fault.nearOnly": "此連結只能在建立它的電腦上使用。請在那台電腦上選擇 pill.link，再複製新連結。",
  "fault.ownLink": "此連結來自{here}。請從另一台裝置複製。",
  "fault.notSaved": "無法在{here}上儲存登入資訊。另一台裝置已核准，無需新連結。",
  "fault.notLeft": "無法讓此瀏覽器登出。它仍登入這台電腦上的 Pill。",
  "fault.mixedContent": "瀏覽器不允許從此 https 頁面存取 http 網址。請直接開啟該 http 網址，改用它的 https 網址，或使用 Pill 應用程式。",
  // The links on pill.dev: whole in Settings, short at the sign-in page's foot.
  // Home's first steps.
  // An overview's parts: what waits, what is being worked on, the latest notices.
  "glance.waitingOnYou": "等你回覆",
  "glance.workingNow": "正在工作",
  "glance.waitingOn": "{n}項任務在等這個回答",
  "glance.behind": "{n}項在等",
  "glance.review": "查看：{title}",
  "glance.stuck": "{n}項受阻",
  "glance.onYou": "{n}項等你",
};
