// The four gates every project has, in words: what an agent stops before. One set of names for every screen that
// shows a gate (a project's Ask before, a task's gates).

import "./i18n/catalogs/en/panels";
import { wordsBy } from "./kit/wordsBy";

export const GATES: Record<string, { readonly name: string; readonly what: string }> = {
  outside: wordsBy({ name: "panels.gate.outside", what: "panels.gate.outsideWhat" }),
  spends: wordsBy({ name: "panels.gate.spends", what: "panels.gate.spendsWhat" }),
  irreversible: wordsBy({ name: "panels.gate.irreversible", what: "panels.gate.irreversibleWhat" }),
  rules: wordsBy({ name: "panels.gate.rules", what: "panels.gate.rulesWhat" }),
};
export const BUILT_IN = Object.keys(GATES);
