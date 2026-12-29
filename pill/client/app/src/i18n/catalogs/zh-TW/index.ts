// Traditional Chinese, whole: one chunk, fetched once this language is asked for (`catalogs.ts`).

import type { English } from "../en/index";
import type { Translated } from "../../types";
import { common } from "./common";
import { boot } from "./boot";
import { shell } from "./shell";
import { home } from "./home";
import { onboarding } from "./onboarding";
import { search } from "./search";
import { secretForm } from "./secretForm";
import { vault } from "./vault";
import { panels } from "./panels";
import { inbox } from "./inbox";
import { asks } from "./asks";
import { assistant } from "./assistant";
import { chat } from "./chat";
import { outcomes } from "./outcomes";
import { board } from "./board";
import { wiki } from "./wiki";
import { roles } from "./roles";
import { project } from "./project";
import { thread } from "./thread";
import { threadBoot } from "./threadBoot";
import { composer } from "./composer";
import { actions } from "./actions";
import { voice } from "./voice";
import { terminal } from "./terminal";
import { jobs } from "./jobs";
import { settings } from "./settings";
import { settingsInline } from "./settingsInline";
import { appearance } from "./appearance";
import { usage } from "./usage";
import { fleet } from "./fleet";
import { memory } from "./memory";
import { review } from "./review";
import { deliverables } from "./deliverables";
import { files } from "./files";
import { filesScreen } from "./filesScreen";
import { views } from "./views";
import { viewRows } from "./viewRows";
import { viz } from "./viz";
import { platform } from "./platform";

export const words: { readonly [N in keyof English]: Translated<English[N]> } = {
  common,
  boot,
  shell,
  home,
  onboarding,
  search,
  secretForm,
  vault,
  panels,
  inbox,
  asks,
  assistant,
  chat,
  outcomes,
  board,
  wiki,
  roles,
  project,
  thread,
  threadBoot,
  composer,
  actions,
  voice,
  terminal,
  jobs,
  settings,
  settingsInline,
  appearance,
  usage,
  fleet,
  memory,
  review,
  deliverables,
  files,
  filesScreen,
  views,
  viewRows,
  viz,
  platform,
};
