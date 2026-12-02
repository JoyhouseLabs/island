/** The server's own message when it sent one; otherwise a short line of our own. */
export function errorText(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback;
}

const stamp = new Intl.DateTimeFormat("zh-CN", { hour12: false });

/** A moment as the console shows it everywhere: 2026/12/2 10:39:58. */
export function formatTime(iso: string) {
  return stamp.format(new Date(iso));
}
