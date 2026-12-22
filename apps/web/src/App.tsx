import { type MerchantAccess, readinessSchema, type StaffSession } from "@fcom/contracts";
import { useQuery } from "@tanstack/react-query";
import { Inbox, LogOut, Plus, UserPlus, Users } from "lucide-react";
import { Activity, useRef, useState } from "react";
import { VerificationRequest } from "./AccountAccess.tsx";
import { AgentWorkspace } from "./AgentWorkspace.tsx";
import agentShield from "./assets/agent-shield.svg";
import { InboxView } from "./InboxView.tsx";
import { FcomBrand } from "./SalesDemo.tsx";
import { TeamView } from "./TeamView.tsx";

async function fetchReadiness() {
  const response = await fetch("/health/ready", { signal: AbortSignal.timeout(5000) });
  if (!response.ok && response.status !== 503) throw new Error("API unavailable");
  return readinessSchema.parse(await response.json());
}

export function App({
  merchant,
  session,
  onSelectMerchant,
  onAcceptInvite,
  onCreateWorkspace,
  onSignOut,
  signOutPending,
  signOutError,
  initialView = "agent",
}: {
  merchant: MerchantAccess;
  session?: StaffSession | null;
  onSelectMerchant?: (id: string) => void;
  onAcceptInvite?: () => void;
  onCreateWorkspace?: () => void;
  onSignOut?: () => void;
  signOutPending?: boolean;
  signOutError?: string | null;
  initialView?: "agent" | "inbox";
}) {
  const [selectedView, setView] = useState<"agent" | "inbox" | "team">(initialView);
  const inboxNav = useRef<HTMLButtonElement>(null);
  const view = selectedView === "team" && merchant.role !== "owner" ? "agent" : selectedView;
  const health = useQuery({
    queryKey: ["readiness"],
    queryFn: fetchReadiness,
    retry: 1,
    refetchInterval: 30000,
  });
  const status = health.isPending
    ? "Checking connection"
    : health.isError
      ? "API unavailable"
      : health.data.status === "ready"
        ? "Workspace online"
        : "Database unavailable";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="sidebar-top">
          <FcomBrand className="brand" />
          {session && session.merchants.length > 1 ? (
            <div className="merchant-selector-wrap">
              <label htmlFor="merchant-switcher" className="sr-only">
                Switch workspace
              </label>
              <select
                id="merchant-switcher"
                className="merchant-switcher-select"
                value={merchant.id}
                onChange={(e) => onSelectMerchant?.(e.target.value)}
              >
                {session.merchants.map((access) => (
                  <option key={access.id} value={access.id}>
                    {access.name} ({access.role})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="current-merchant-badge">
              <strong className="merchant-badge-name">{merchant.name}</strong>
              <span className="workspace-role">{merchant.role}</span>
            </div>
          )}
        </div>
        <nav aria-label="Main navigation">
          <button
            type="button"
            className="nav-item"
            aria-current={view === "agent" ? "page" : undefined}
            onClick={() => setView("agent")}
          >
            <img src={agentShield} width={17} height={17} alt="" /> AI Sales Agent
          </button>
          <button
            type="button"
            className="nav-item"
            aria-current={view === "inbox" ? "page" : undefined}
            ref={inboxNav}
            onClick={() => setView("inbox")}
          >
            <Inbox size={18} /> Inbox
          </button>
          {merchant.role === "owner" ? (
            <button
              type="button"
              className="nav-item"
              aria-current={view === "team" ? "page" : undefined}
              onClick={() => setView("team")}
            >
              <Users size={18} /> Team
            </button>
          ) : null}
        </nav>
        <div className="sidebar-footer">
          <div className="status" role="status">
            <span
              className={`small-dot ${!health.isError && health.data?.status === "ready" ? "online" : ""}`}
            />
            {status}
          </div>
          {session ? (
            <div className="sidebar-user-card">
              <div className="user-info-row">
                <span className="user-initial" aria-hidden="true">
                  {session.user.name.slice(0, 1).toUpperCase()}
                </span>
                <div className="user-details">
                  <span className="user-name" title={session.user.name}>
                    {session.user.name}
                  </span>
                  <span className="user-role-label">{merchant.role}</span>
                </div>
              </div>
              <div className="user-actions-row">
                {session.user.emailVerified && merchant.role === "owner" && onCreateWorkspace ? (
                  <button
                    type="button"
                    className="sidebar-action-btn"
                    onClick={onCreateWorkspace}
                    title="Create another workspace"
                  >
                    <Plus size={13} aria-hidden="true" />
                    <span>Workspace</span>
                  </button>
                ) : null}
                {session.user.emailVerified ? null : <VerificationRequest />}
                {onAcceptInvite ? (
                  <button
                    type="button"
                    className="sidebar-action-btn"
                    onClick={onAcceptInvite}
                    title="Accept team invitation"
                  >
                    <UserPlus size={13} aria-hidden="true" />
                    <span>Invite</span>
                  </button>
                ) : null}
                {onSignOut ? (
                  <button
                    type="button"
                    className="sidebar-action-btn sign-out-btn"
                    disabled={signOutPending}
                    onClick={onSignOut}
                    title="Sign out"
                  >
                    <LogOut size={13} aria-hidden="true" />
                    <span>{signOutPending ? "…" : "Sign out"}</span>
                  </button>
                ) : null}
              </div>
              {signOutError ? (
                <p role="alert" className="sidebar-error">
                  {signOutError}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      </aside>
      <main className="workspace-main">
        <header className="topbar">
          <div className="topbar-title">
            <strong>
              {view === "agent" ? "AI Sales Agent" : view === "team" ? "Team" : "Inbox"}
            </strong>
            <span className="topbar-merchant-name">· {merchant.name}</span>
          </div>
          <span className="status" role="status">
            <span
              className={`small-dot ${!health.isError && health.data?.status === "ready" ? "online" : ""}`}
            />
            {status}
          </span>
        </header>
        {view === "agent" ? (
          <AgentWorkspace
            key={merchant.id}
            onOpenInbox={() => {
              setView("inbox");
              inboxNav.current?.focus();
            }}
          />
        ) : null}
        <Activity mode={view === "inbox" ? "visible" : "hidden"}>
          <InboxView key={merchant.id} merchant={merchant} />
        </Activity>
        {view === "team" ? <TeamView key={merchant.id} merchant={merchant} /> : null}
      </main>
    </div>
  );
}
