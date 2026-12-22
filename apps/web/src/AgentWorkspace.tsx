import { useEffect, useRef, useState } from "react";
import previewInbox from "./assets/agent-preview-inbox.svg";
import { DemoMessage, SalesDemo, sampleFacts, sampleQuestion } from "./SalesDemo.tsx";

export function AgentWorkspace({ onOpenInbox }: { onOpenInbox: () => void }) {
  const [demoOpen, setDemoOpen] = useState(false);
  const demoTrigger = useRef<HTMLButtonElement>(null);
  const startedDemo = useRef(false);

  useEffect(() => {
    if (!demoOpen && startedDemo.current) demoTrigger.current?.focus();
  }, [demoOpen]);

  if (demoOpen) {
    return <SalesDemo onBack={() => setDemoOpen(false)} onOpenInbox={onOpenInbox} />;
  }

  return (
    <section className="sales-ui sales-agent-content" aria-labelledby="agent-title">
      <header className="sales-agent-heading">
        <span className="sales-badge sales-badge-blue">Messenger sales</span>
        <h1 id="agent-title">AI Sales Agent</h1>
        <p>Answer shoppers with product, size, price and stock details from your catalog.</p>
      </header>
      <div className="sales-card sales-agent-preview">
        <div>
          <h2>Try a sales conversation</h2>
          <p>
            See a shopper ask about a T-shirt, get a catalog-backed answer and reach your team when
            they want to order.
          </p>
          <button
            className="sales-button sales-button-ink"
            type="button"
            ref={demoTrigger}
            onClick={() => {
              startedDemo.current = true;
              setDemoOpen(true);
            }}
          >
            Try AI demo
          </button>
        </div>
        <div className="sales-card sales-thread">
          <header className="sales-thread-header">
            <img src={previewInbox} alt="" width={16} height={16} />
            <strong>Sample Messenger conversation</strong>
            <span className="sales-badge sales-badge-positive">Catalog-backed</span>
          </header>
          <DemoMessage speaker="Shopper">{sampleQuestion}</DemoMessage>
          <DemoMessage speaker="Fcom AI" agent>
            {sampleFacts}
          </DemoMessage>
        </div>
      </div>
      <div className="sales-agent-status">
        <section className="sales-card">
          <span className="sales-badge sales-badge-warning">Live AI replies off</span>
          <h2>Controlled pilot</h2>
          <p>The demo uses sample data. Live automation is paused while the agent is evaluated.</p>
        </section>
        <section className="sales-card">
          <h2>Catalog questions → AI</h2>
          <p>Order requests or unverified details → staff</p>
          <p className="sales-caption">
            The team inbox is where staff take over live conversations.
          </p>
        </section>
      </div>
    </section>
  );
}
