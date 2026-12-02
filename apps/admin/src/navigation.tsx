import type { ReactNode } from "react";
import { Navigate } from "react-router";
import Agents from "./pages/Agents";
import Animals from "./pages/Animals";
import Assets from "./pages/Assets";
import Books from "./pages/Books";
import Cards from "./pages/Cards";
import Credits from "./pages/Credits";
import Islands from "./pages/Islands";
import Lessons from "./pages/Lessons";
import Overview from "./pages/Overview";
import Places from "./pages/Places";
import Society from "./pages/Society";
import Study from "./pages/Study";

type Page = {
  /** The sidebar's wording. `scripts/check-admin-browser.mjs` matches some of them exactly. */
  label: string;
  element: ReactNode;
  /** Every path this page serves; the first one is where the sidebar links.
   *  Paths are part of the console's contract: `/island` is where the login
   *  callback lands, and `/assets` shares its name with the static folder Nginx
   *  serves separately. */
  paths: [string, ...string[]];
};

// The console's pages. The sidebar and the router are both generated from this
// table, so an entry cannot be linked without being routed or the other way round.
const PAGES = {
  overview: { label: "总览", element: <Overview />, paths: ["/"] },
  books: { label: "书籍", element: <Books />, paths: ["/books", "/books/:id"] },
  animals: {
    label: "动物",
    element: <Animals />,
    paths: ["/animals", "/animals/:id"],
  },
  places: {
    label: "场景",
    element: <Places />,
    paths: ["/places", "/places/:id"],
  },
  cards: {
    label: "图鉴卡片",
    element: <Cards />,
    paths: ["/cards", "/cards/:id"],
  },
  assets: { label: "素材库", element: <Assets />, paths: ["/assets"] },
  lessons: {
    label: "学习课程",
    element: <Lessons />,
    paths: ["/lessons", "/lessons/:id"],
  },
  study: {
    label: "学习题库",
    element: <Study />,
    paths: ["/study", "/study/:id"],
  },
  agents: { label: "AI 居民", element: <Agents />, paths: ["/agents"] },
  society: { label: "动物社会", element: <Society />, paths: ["/society"] },
  credits: {
    label: "积分与交易",
    element: <Credits />,
    paths: ["/credits"],
  },
  islands: {
    label: "岛屿配置",
    element: <Islands />,
    paths: ["/islands"],
  },
} satisfies Record<string, Page>;

type PageKey = keyof typeof PAGES;

/** The sidebar from top to bottom. The group without a title sits above the rest. */
export const NAV_GROUPS: { title: string | null; pages: PageKey[] }[] = [
  { title: null, pages: ["overview"] },
  { title: "内容", pages: ["books", "animals", "places", "cards", "assets"] },
  { title: "学习", pages: ["lessons", "study"] },
  { title: "居民智能", pages: ["agents", "society"] },
  { title: "用户与运营", pages: ["credits", "islands"] },
];

export const ROUTES: { path: string; element: ReactNode }[] = [
  // The Joyhouse login comes back to /island; keep it as another name for the front page.
  { path: "/island", element: <Navigate to="/" replace /> },
  ...Object.values(PAGES).flatMap((page) =>
    page.paths.map((path) => ({ path, element: page.element })),
  ),
];

export function pageLabel(key: PageKey) {
  return PAGES[key].label;
}

export function pagePath(key: PageKey) {
  return PAGES[key].paths[0];
}
