// Every namespace, by the name `t()` knows it by: types alone, so this brings no words with it (`english.ts` says why).
// Each is a file here and in each language's folder; words are added in those three files and nowhere else.

import type { common } from "./common";
import type { boot } from "./boot";
import type { shell } from "./shell";
import type { home } from "./home";
import type { onboarding } from "./onboarding";
import type { search } from "./search";
import type { secretForm } from "./secretForm";
import type { inbox } from "./inbox";
import type { assistant } from "./assistant";
import type { outcomes } from "./outcomes";
import type { board } from "./board";
import type { wiki } from "./wiki";
import type { roles } from "./roles";
import type { project } from "./project";
import type { thread } from "./thread";
import type { composer } from "./composer";
import type { actions } from "./actions";
import type { voice } from "./voice";
import type { terminal } from "./terminal";
import type { jobs } from "./jobs";
import type { settings } from "./settings";
import type { appearance } from "./appearance";
import type { usage } from "./usage";
import type { fleet } from "./fleet";
import type { memory } from "./memory";
import type { review } from "./review";
import type { deliverables } from "./deliverables";
import type { files } from "./files";
import type { views } from "./views";
import type { viz } from "./viz";
import type { platform } from "./platform";

export interface English {
  common: typeof common;
  boot: typeof boot;
  shell: typeof shell;
  home: typeof home;
  onboarding: typeof onboarding;
  search: typeof search;
  secretForm: typeof secretForm;
  inbox: typeof inbox;
  assistant: typeof assistant;
  outcomes: typeof outcomes;
  board: typeof board;
  wiki: typeof wiki;
  roles: typeof roles;
  project: typeof project;
  thread: typeof thread;
  composer: typeof composer;
  actions: typeof actions;
  voice: typeof voice;
  terminal: typeof terminal;
  jobs: typeof jobs;
  settings: typeof settings;
  appearance: typeof appearance;
  usage: typeof usage;
  fleet: typeof fleet;
  memory: typeof memory;
  review: typeof review;
  deliverables: typeof deliverables;
  files: typeof files;
  views: typeof views;
  viz: typeof viz;
  platform: typeof platform;
}
