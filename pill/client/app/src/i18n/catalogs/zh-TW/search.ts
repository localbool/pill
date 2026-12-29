import type { search as en } from "../en/search";
import type { Translated } from "../../types";

export const search: Translated<typeof en> = {
  // The field and what narrows it.
  // Its groups and rows.
  // What can be done from it: a command's name, and the words it is found by.
  "cmd.pin": "釘選目前的對話串",
  "cmd.unpin": "取消釘選目前的對話串",
  "cmd.pin.words": "釘選 取消釘選 對話串 置頂",
  "cmd.move": "移動對話串到…",
  "cmd.move.words": "移動 對話串 專案 首頁",
  "cmd.panelOpen": "開啟交付成果面板",
  "cmd.panelClose": "關閉交付成果面板",
  "cmd.panel.words": "交付成果 面板 檔案 開啟 關閉",
  "cmd.nextAsk": "跳到下一個待處理的請求",
  "cmd.nextAsk.words": "請求 下一個 等待 回答 待處理",
  "cmd.new.words": "新增 討論 對話串 開始 撰寫",
  "cmd.vaultAdd": "加入項目到保險庫",
  "cmd.vaultAdd.words": "保險庫 機密 密碼 卡片 付款卡 金鑰 加入 新增 憑證",
  "cmd.settleIdle": "封存閒置的對話串",
  "cmd.settleIdle.words": "封存 閒置 整理",
  "cmd.toLight": "切換到淺色主題",
  "cmd.toDark": "切換到深色主題",
  "cmd.themeToggle.words": "主題 外觀",
  "cmd.themeDark": "主題切換為深色",
  "cmd.themeDark.words": "主題 外觀 模式 顏色 深色 夜間",
  "cmd.themeLight": "主題切換為淺色",
  "cmd.themeLight.words": "主題 外觀 模式 顏色 淺色 日間",
  "cmd.themeSystem": "主題切換為跟隨系統",
  "cmd.themeSystem.words": "主題 外觀 模式 顏色 系統 裝置 自動",
  "cmd.settings": "開啟設定",
  "cmd.settings.words": "設定 偏好 選項",
  "cmd.back": "返回",
  "cmd.back.words": "上一頁 後退",
  "cmd.forward": "前進",
  "cmd.forward.words": "下一頁",
  "meta.waiting": "{n}個待處理",
  "meta.inboxClear": "收件匣已清空",
  "meta.idle": "{n}個閒置",
  "meta.noneIdle": "沒有閒置",
  "meta.idleIn": "{place}有{n}個",
  "meta.current": "目前",
  // What a command says as it is done.
};
