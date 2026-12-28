import type { search as en } from "../en/search";
import type { Translated } from "../../types";

export const search: Translated<typeof en> = {
  // The field and what narrows it.
  // Its groups and rows.
  // What can be done from it: a command's name, and the words it is found by.
  "cmd.pin": "置顶当前会话",
  "cmd.unpin": "取消置顶当前会话",
  "cmd.pin.words": "置顶 取消置顶 会话",
  "cmd.move": "移动会话到…",
  "cmd.move.words": "移动 会话 项目 首页",
  "cmd.panelOpen": "打开交付物面板",
  "cmd.panelClose": "关闭交付物面板",
  "cmd.panel.words": "交付物 面板 文件 打开 关闭",
  "cmd.nextAsk": "跳到下一个待处理的请求",
  "cmd.nextAsk.words": "请求 下一个 等待 回答 待处理",
  "cmd.new.words": "新建 讨论 会话 开始 撰写",
  "cmd.vaultAdd": "添加条目到保险库",
  "cmd.vaultAdd.words": "保险库 机密 密码 银行卡 密钥 添加 新建 凭据",
  "cmd.settleIdle": "归档空闲会话",
  "cmd.settleIdle.words": "归档 空闲 整理",
  "cmd.toLight": "切换到浅色主题",
  "cmd.toDark": "切换到深色主题",
  "cmd.themeToggle.words": "主题 外观",
  "cmd.themeDark": "主题切换为深色",
  "cmd.themeDark.words": "主题 外观 模式 颜色 深色 夜间",
  "cmd.themeLight": "主题切换为浅色",
  "cmd.themeLight.words": "主题 外观 模式 颜色 浅色 日间",
  "cmd.themeSystem": "主题切换为跟随系统",
  "cmd.themeSystem.words": "主题 外观 模式 颜色 系统 设备 自动",
  "cmd.settings": "打开设置",
  "cmd.settings.words": "设置 偏好 选项",
  "cmd.back": "返回",
  "cmd.back.words": "上一页 后退",
  "cmd.forward": "前进",
  "cmd.forward.words": "下一页",
  "meta.waiting": "{n}个待处理",
  "meta.inboxClear": "收件箱已清空",
  "meta.idle": "{n}个空闲",
  "meta.noneIdle": "没有空闲",
  "meta.idleIn": "{place}有{n}个",
  "meta.current": "当前",
  // What a command says as it is done.
};
