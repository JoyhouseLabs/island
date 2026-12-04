import { createContext, useContext } from "react";
import type { User } from "@island/contracts";
import type { ConsoleRole } from "./navigation";

export type Session = {
  user: User | null;
  ready: boolean;
  refresh: () => Promise<void>;
  signIn: (user: User) => void;
  signOut: () => Promise<void>;
};
export const SessionContext = createContext<Session | null>(null);
export function useSession() {
  const session = useContext(SessionContext);
  if (!session) throw new Error("缺少管理台会话。");
  return session;
}
/** What the signed-in account may do in the console: `admin`, `editor`, or
 *  null for an account that was not let in. Pages and buttons ask this
 *  rather than reading the role themselves. */
export function useConsoleRole(): ConsoleRole | null {
  const { user } = useSession();
  return user?.role === "admin" || user?.role === "editor" ? user.role : null;
}
