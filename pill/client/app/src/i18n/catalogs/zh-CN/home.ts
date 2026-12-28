import type { home as en } from "../en/home";
import type { Translated } from "../../types";

export const home: Translated<typeof en> = {
  // Pairing with a hub, and the relay's question before it.
  // Where a pairing link is made.
  // Scanning a pairing code.
  // The sign-in page.
  // Why a pairing link or an address did not work. A heading takes the first sentence, the line under it the rest.
  "fault.unreachable": "没有回应。请确认另一台设备已打开 Pill。",
  "fault.invalid": "这不是配对链接。",
  "fault.badLink": "链接不完整。请重新复制。",
  "fault.none": "这个地址没有 Pill。",
  "fault.notPaired": "已找到。现在粘贴那台设备上的配对链接。",
  "fault.unpaired": "此链接已用过或已过期。请复制新链接。",
  "fault.elsewhere": "此链接属于另一台设备。请复制新链接。",
  "fault.denied": "另一台设备已拒绝。",
  "fault.late": "未及时批准。请复制新链接。",
  "fault.throttled": "尝试次数过多。请等一分钟。",
  "fault.nearOnly": "此链接只能在创建它的电脑上使用。请在那台电脑上选择 pill.link，再复制新链接。",
  "fault.ownLink": "此链接来自{here}。请从另一台设备复制。",
  "fault.notSaved": "未能在{here}上保存登录信息。另一台设备已批准，无需新链接。",
  "fault.notLeft": "未能让此浏览器退出登录。它仍登录着这台电脑上的 Pill。",
  "fault.mixedContent": "浏览器不允许从此 https 页面访问 http 地址。请直接打开该 http 地址，改用它的 https 地址，或使用 Pill 应用。",
  // The links on pill.dev: whole in Settings, short at the sign-in page's foot.
  // Home's first steps.
  // An overview's parts: what waits, what is being worked on, the latest notices.
  "glance.waitingOnYou": "等你回复",
  "glance.workingNow": "正在工作",
  "glance.waitingOn": "{n}个任务在等这个回答",
  "glance.behind": "{n}个在等",
  "glance.review": "查看：{title}",
  "glance.stuck": "{n}个受阻",
  "glance.onYou": "{n}个等你",
};
