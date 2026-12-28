import type { viewRows as en } from "../en/viewRows";
import type { Translated } from "../../types";

export const viewRows: Translated<typeof en> = {
  home: "首页",

  "slot.moved": "{title}已移到第{at}位，共{total}个",
  "slot.allCount": "所有视图（{n}）",

  "screen.refreshing": "正在刷新",

  "list.suggested": "建议",
  "list.hidden": "已隐藏",

  "act.thatDidNotGoThroughTry": "操作未完成，请重试。",
  "act.couldNotPinItToThe": "未固定到侧边栏，请重试。",
  "act.couldNotUnpinItTryAgain": "未取消固定，请重试。",
  "act.couldNotPinThisFileTry": "此文件未固定，请重试。",

  "row.suggestedPin": "建议固定",
  "row.suggestedView": "建议的视图",
  "row.wikiDoc": "知识库文档",
  "row.deliverable": "交付物",
  "row.untitledView": "未命名视图",
  "row.view": "视图",
  "row.giveItAName": "请输入名称。",
  "row.noEmojiInANamePick": "名称中不能使用表情符号，请改选图标。",
  "row.via": "来自视图“{title}”",
  "row.viaOne": "来自视图",
  "row.refreshFailed": "刷新失败",
  "row.outOfDate": "已过时",
  "row.noDataYet": "暂无数据",
  "row.upToDate": "已是最新",
  "row.refreshWaiting": "机器恢复在线后会刷新",
  "row.refreshPart": "有数据未刷新，请重试。",
  "row.refreshed": "已刷新",

  "edited.now": "刚刚更新",
  "edited.minutes": "{n}分钟前更新",
  "edited.hours": "{n}小时前更新",
  "edited.yesterday": "昨天更新",
  "edited.days": "{n}天前更新",

  "when.now": "刚刚",
  "when.minutes": "{n}分钟前",
  "when.hours": "{n}小时前",
  "when.yesterday": "昨天",
  "when.days": "{n}天前",
};
