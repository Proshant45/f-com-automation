import { readAccountHash } from "./AccountAccess.tsx";

export const workspacePath = "/workspace";
export const workspaceInboxPath = "/workspace?view=inbox";
export const registrationPath = "/workspace?mode=register";
export const demoPath = "/demo";

export function initialWorkspaceView(search: string) {
  return new URLSearchParams(search).get("view") === "inbox" ? "inbox" : "agent";
}

export function siteView(pathname: string, hash: string) {
  if (readAccountHash(hash)) return "workspace";
  const path = pathname.replace(/\/$/, "");
  if (path === workspacePath) return "workspace";
  if (path === demoPath) return "demo";
  return "home";
}
