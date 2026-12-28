import { english } from "../../english";

export const search = english("search", {
  // The field and what narrows it.
  // Its groups and rows.
  // What can be done from it: a command's name, and the words it is found by.
  "cmd.pin": "Pin current thread",
  "cmd.unpin": "Unpin current thread",
  "cmd.pin.words": "pin unpin thread keep top",
  "cmd.move": "Move thread to…",
  "cmd.move.words": "move thread project home place",
  "cmd.panelOpen": "Open Deliverable panel",
  "cmd.panelClose": "Close Deliverable panel",
  "cmd.panel.words": "deliverable panel beside file toggle open close",
  "cmd.nextAsk": "Jump to next waiting Ask",
  "cmd.nextAsk.words": "ask asks next waiting answer jump",
  "cmd.new.words": "new discussion thread start compose write",
  "cmd.vaultAdd": "Add item to vault",
  "cmd.vaultAdd.words": "vault secret password card api key totp otp add new credential",
  "cmd.settleIdle": "Settle idle threads",
  "cmd.settleIdle.words": "settle idle tidy sweep",
  "cmd.toLight": "Switch to Light theme",
  "cmd.toDark": "Switch to Dark theme",
  "cmd.themeToggle.words": "theme appearance",
  "cmd.themeDark": "Switch theme to Dark",
  "cmd.themeDark.words": "theme appearance mode colour color dark night",
  "cmd.themeLight": "Switch theme to Light",
  "cmd.themeLight.words": "theme appearance mode colour color light day",
  "cmd.themeSystem": "Switch theme to System",
  "cmd.themeSystem.words": "theme appearance mode colour color system device auto",
  "cmd.settings": "Open Settings",
  "cmd.settings.words": "settings preferences options configure",
  "cmd.back": "Back",
  "cmd.back.words": "previous return",
  "cmd.forward": "Forward",
  "cmd.forward.words": "ahead",
  "meta.waiting": "{n} waiting",
  "meta.inboxClear": "Inbox clear",
  "meta.idle": "{n} idle",
  "meta.noneIdle": "None idle",
  "meta.idleIn": "{n} in {place}",
  "meta.current": "Current",
  // What a command says as it is done.
});
