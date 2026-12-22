import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Component, lazy, type ReactNode, StrictMode, Suspense, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { PublicDemo } from "./SalesDemo.tsx";
import { SalesHome } from "./SalesHome.tsx";
import { siteView } from "./site-routes.ts";
import "./styles.css";
import "./sales.css";

const StaffWorkspace = lazy(async () => {
  const { StaffWorkspace } = await import("./StaffWorkspace.tsx");
  return { default: StaffWorkspace };
});

class WorkspaceErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="auth-shell">
        <div className="auth-card">
          <h1>Workspace unavailable</h1>
          <p role="alert">The workspace couldn’t load. Reload the page to try again.</p>
          <button type="button" onClick={() => window.location.reload()}>
            Reload workspace
          </button>
        </div>
      </main>
    );
  }
}

function subscribeToLocation(onChange: () => void) {
  window.addEventListener("hashchange", onChange);
  window.addEventListener("popstate", onChange);
  return () => {
    window.removeEventListener("hashchange", onChange);
    window.removeEventListener("popstate", onChange);
  };
}

function readLocation() {
  return siteView(window.location.pathname, window.location.hash);
}

function Site() {
  const view = useSyncExternalStore(subscribeToLocation, readLocation);
  if (view === "workspace")
    return (
      <WorkspaceErrorBoundary>
        <Suspense
          fallback={
            <main className="auth-shell">
              <p role="status">Loading your workspace…</p>
            </main>
          }
        >
          <StaffWorkspace />
        </Suspense>
      </WorkspaceErrorBoundary>
    );
  return view === "demo" ? <PublicDemo /> : <SalesHome />;
}

const queryClient = new QueryClient();
const root = document.getElementById("root");
if (!root) throw new Error("Application root missing");

createRoot(root).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <Site />
    </QueryClientProvider>
  </StrictMode>,
);
