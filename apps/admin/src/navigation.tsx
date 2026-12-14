import AdultPractices from "./pages/AdultPractices";
import type { ReactNode } from "react";
import { Navigate } from "react-router";
import Agents from "./pages/Agents";
import Animals from "./pages/Animals";
import Assets from "./pages/Assets";
import Books from "./pages/Books";
import Cards from "./pages/Cards";
import Credits from "./pages/Credits";
import VoiceChat from "./pages/VoiceChat";
import Islands from "./pages/Islands";
import Packs from "./pages/Packs";
import Lessons from "./pages/Lessons";
import Overview from "./pages/Overview";
import Places from "./pages/Places";
import Society from "./pages/Society";
import Study from "./pages/Study";

/** Who the console lets in, least first. A role may open every page whose
 *  `access` is at or below it. */
export const consoleRoles = ["editor", "admin"] as const;
export type ConsoleRole = (typeof consoleRoles)[number];
const rank = (role: ConsoleRole) => consoleRoles.indexOf(role);

type Page = {
  /** The sidebar's wording. `scripts/check-admin-browser.mjs` matches some of them exactly. */
  label: string;
  element: ReactNode;
  /** Every path this page serves; the first one is where the sidebar links.
   *  Paths are part of the console's contract: `/island` is where the login
   *  callback lands, and `/assets` shares its name with the static folder Nginx
   *  serves separately. */
  paths: [string, ...string[]];
  /** The least role that may open the page. Content and its drafts are an
   *  editor's work; assets, agents, money and operations are an admin's. */
  access: ConsoleRole;
};

// The console's pages. The sidebar and the router are both generated from this
// table, so an entry cannot be linked without being routed or the other way round.
const PAGES = {
  overview: { label: "总览", element: <Overview />, paths: ["/"], access: "editor" },
  books: {
    label: "书籍",
    element: <Books />,
    paths: ["/books", "/books/:id"],
    access: "editor",
  },
  animals: {
    label: "动物",
    element: <Animals />,
    paths: ["/animals", "/animals/:id"],
    access: "editor",
  },
  places: {
    label: "场景",
    element: <Places />,
    paths: ["/places", "/places/:id"],
    access: "editor",
  },
  cards: {
    label: "图鉴卡片",
    element: <Cards />,
    paths: ["/cards", "/cards/:id"],
    access: "editor",
  },
  assets: { label: "素材库", element: <Assets />, paths: ["/assets"], access: "admin" },
  packs: { label: "扩展管理", element: <Packs />, paths: ["/packs"], access: "editor" },
  lessons: {
    label: "学习课程",
    element: <Lessons />,
    paths: ["/lessons", "/lessons/:id"],
    access: "editor",
  },
  adultPractices: { label: "成人练习室", element: <AdultPractices />, paths: ["/adult-practices", "/adult-practices/:id"], access: "editor" },
  study: {
    label: "学习题库",
    element: <Study />,
    paths: ["/study", "/study/:id"],
    access: "editor",
  },
  agents: { label: "AI 居民", element: <Agents />, paths: ["/agents"], access: "admin" },
  society: { label: "动物社会", element: <Society />, paths: ["/society"], access: "admin" },
  credits: {
    label: "积分与交易",
    element: <Credits />,
    paths: ["/credits"],
    access: "admin",
  },
  voiceChat: { label: "语音聊天", element: <VoiceChat />, paths: ["/voice-chat"], access: "admin" },
  islands: {
    label: "岛屿配置",
    element: <Islands />,
    paths: ["/islands"],
    access: "admin",
  },
} satisfies Record<string, Page>;

export type PageKey = keyof typeof PAGES;

/** Whether `role` may open `page`. */
export const mayOpen = (role: ConsoleRole, page: PageKey) =>
  rank(role) >= rank(PAGES[page].access);

/** The sidebar from top to bottom. The group without a title sits above the rest. */
const GROUPS: { title: string | null; pages: PageKey[] }[] = [
  { title: null, pages: ["overview"] },
  { title: "内容", pages: ["books", "animals", "places", "cards", "assets"] },
  { title: "学习", pages: ["lessons", "packs", "study", "adultPractices"] },
  { title: "居民智能", pages: ["agents", "society"] },
  { title: "用户与运营", pages: ["credits", "voiceChat", "islands"] },
];

/** The sidebar as `role` sees it: the groups that hold at least one page it may open. */
export function navGroups(role: ConsoleRole) {
  return GROUPS.map((group) => ({
    title: group.title,
    pages: group.pages.filter((key) => mayOpen(role, key)),
  })).filter((group) => group.pages.length > 0);
}

/** Every path the router must answer, with the page it belongs to; the
 *  shell decides what a role too low for the page sees there. The Joyhouse
 *  login comes back to /island; keep it as another name for the front page. */
export const ROUTES: { path: string; page: PageKey | null }[] = [
  { path: "/island", page: null },
  ...Object.entries(PAGES).flatMap(([key, page]) =>
    page.paths.map((path) => ({ path, page: key as PageKey })),
  ),
];

/** Where a role starts, and where it is sent from a page it may not open. */
export function homePath(role: ConsoleRole): string {
  return PAGES[Object.keys(PAGES).find((key) => mayOpen(role, key as PageKey)) as PageKey].paths[0];
}

export function pageLabel(key: PageKey) {
  return PAGES[key].label;
}

export function pagePath(key: PageKey) {
  return PAGES[key].paths[0];
}

export function pageElement(key: PageKey) {
  return PAGES[key].element;
}
