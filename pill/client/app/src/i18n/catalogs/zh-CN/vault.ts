import type { vault as en } from "../en/vault";
import type { Translated } from "../../types";

export const vault: Translated<typeof en> = {
  // What the first screen may have to say of a vault or a card's share, before their screens come.
  "problem.atLeast": "至少{n}个字符",
  "problem.atMost": "最多{n}个字符",
  "problem.onlySpaces": "不能只有空格",
  "refusal.noTries": "尝试次数已用完",
  "refusal.wrongKey": "恢复密钥错误",
  "refusal.wrongPassword": "密码错误",
  "refusal.waitSeconds": "尝试次数过多，请在{n}秒后重试。",
  "refusal.waitMinute": "尝试次数过多，请在 1 分钟后重试。",
  "refusal.inApp": "请在收件箱中解锁",
  "refusal.off": "保险库密码未启用",
  "refusal.changed": "此请求已变更",
  "card.website": "网站",
  "card.video": "视频",
  "card.image": "图片",
  "card.report": "报告",
  "card.deliverable": "交付物",
  "card.data": "数据",
  "card.price": "价格",
  "card.stat": "统计",
  "card.compare": "对比",
  "card.list": "列表",
  "card.timeline": "时间线",
  "card.breakdown": "明细",
};
