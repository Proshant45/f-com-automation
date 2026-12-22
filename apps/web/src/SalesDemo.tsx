import { useEffect, useRef, useState } from "react";
import conversationInbox from "./assets/conversation-inbox.svg";
import mark from "./assets/fcom-mark.svg";
import { workspaceInboxPath, workspacePath } from "./site-routes.ts";

const sample = { product: "Classic Cotton Tee", size: "M", price: 900, stock: 5 } as const;
const bn = new Intl.NumberFormat("bn-BD");
export const sampleQuestion = `${sample.product}, ${sample.size} size ache? Price koto?`;
export const sampleAnswer = `হ্যাঁ, ${sample.product}-এর ${sample.size} সাইজ আছে। দাম ৳${bn.format(sample.price)}, স্টকে ${bn.format(sample.stock)}টি।`;
export const sampleFacts = `${sample.size} size available · BDT ${sample.price} · ${sample.stock} in stock`;

export function FcomBrand({ className = "sales-brand" }: { className?: string }) {
  return (
    <a className={className} href="/" aria-label="Fcom home">
      <img src={mark} alt="" width={28} height={28} />
      fcom
    </a>
  );
}

export function DemoMessage({
  speaker,
  children,
  agent = false,
  lang,
}: {
  speaker: string;
  children: string;
  agent?: boolean;
  lang?: string;
}) {
  return (
    <div className={agent ? "sales-message sales-message-agent" : "sales-message"}>
      <p className="sales-message-role">{speaker}</p>
      <p lang={lang}>{children}</p>
    </div>
  );
}

type Stage = "answer" | "handoff" | "staff";

const stages = {
  answer: "The AI answers",
  handoff: "The AI hands off",
  staff: "Staff take over",
} satisfies Record<Stage, string>;

export function SalesDemo({
  onBack,
  onOpenInbox,
}: {
  onBack?: () => void;
  onOpenInbox?: () => void;
}) {
  const [stage, setStage] = useState<Stage>("answer");
  const heading = useRef<HTMLHeadingElement>(null);
  const openedFromAgent = onBack !== undefined;

  useEffect(() => {
    if (stage !== "answer" || openedFromAgent) heading.current?.focus();
  }, [stage, openedFromAgent]);

  return (
    <section className="sales-ui sales-agent-content" aria-labelledby="sales-demo-title">
      <header className="sales-agent-heading sales-demo-heading">
        <span className="sales-badge sales-badge-blue">Interactive demo · Sample data</span>
        <h1 id="sales-demo-title" tabIndex={-1} ref={heading}>
          {stages[stage]}
        </h1>
        <p>Follow a Messenger sales conversation from catalog lookup to staff takeover.</p>
      </header>
      <div className="sales-demo-grid" data-stage={stage}>
        <article className="sales-card sales-thread" aria-label="Sample Messenger conversation">
          <header className="sales-thread-header">
            <img src={conversationInbox} width={15} height={15} alt="" />
            <strong>Customer · 058241</strong>
            <span>Messenger</span>
          </header>
          <DemoMessage speaker="Shopper">{sampleQuestion}</DemoMessage>
          <DemoMessage speaker="Fcom AI · Catalog answer" agent lang="bn">
            {sampleAnswer}
          </DemoMessage>
          {stage !== "answer" ? (
            <>
              <DemoMessage speaker="Shopper" lang="bn">
                একটা অর্ডার করতে চাই।
              </DemoMessage>
              <DemoMessage speaker="Fcom AI · Handoff" agent lang="bn">
                অর্ডার নিতে আমাদের টিমের একজনকে কথোপকথনে আনছি।
              </DemoMessage>
            </>
          ) : null}
        </article>
        <div className="sales-demo-evidence">
          <section className="sales-card sales-demo-catalog" aria-label="Catalog evidence">
            <h2>Catalog evidence</h2>
            <p>
              {sample.product} · Size {sample.size}
            </p>
            <div className="sales-catalog-facts">
              <strong lang="bn">৳{sample.price}</strong>
              <span>{sample.stock} in stock</span>
            </div>
            <p className="sales-caption">TrendMerch · Sample catalog · Read-only lookup</p>
          </section>
          {stage !== "answer" ? (
            <section
              className={`sales-card ${stage === "handoff" ? "sales-warning" : "sales-tint"}`}
            >
              <h2>
                {stage === "handoff"
                  ? "Needs staff · Order request"
                  : "Assigned to Maya · Staff control"}
              </h2>
              <p>
                {stage === "handoff"
                  ? "The shopper wants to place an order. The agent routes this to staff."
                  : "The team can review the same thread and reply as staff."}
              </p>
            </section>
          ) : null}
          {stage === "staff" ? (
            <div className="sales-card sales-preview-composer">
              <label htmlFor="sample-reply">Reply as staff</label>
              <textarea
                id="sample-reply"
                rows={2}
                maxLength={1500}
                placeholder="Write a sample reply…"
                aria-describedby="sample-reply-hint"
              />
              <p className="sales-caption" id="sample-reply-hint">
                This draft stays in the demo.
              </p>
            </div>
          ) : null}
        </div>
      </div>
      <div className="sales-demo-actions">
        {onBack ? (
          <button className="sales-button sales-button-secondary" type="button" onClick={onBack}>
            Back to agent
          </button>
        ) : (
          <a className="sales-button sales-button-secondary" href="/">
            Back to homepage
          </a>
        )}
        {stage === "staff" ? (
          onOpenInbox ? (
            <button className="sales-button sales-button-ink" type="button" onClick={onOpenInbox}>
              Open team inbox
            </button>
          ) : (
            <a className="sales-button sales-button-ink" href={workspaceInboxPath}>
              Sign in to open the inbox
            </a>
          )
        ) : (
          <button
            className="sales-button sales-button-ink"
            type="button"
            onClick={() => setStage(stage === "answer" ? "handoff" : "staff")}
          >
            {stage === "answer" ? "Ask to place an order" : "Take over"}
          </button>
        )}
      </div>
    </section>
  );
}

export function PublicDemo() {
  return (
    <div className="sales-ui sales-public-demo">
      <header className="sales-container sales-nav">
        <FcomBrand />
        <a className="sales-button sales-button-quiet" href={workspacePath}>
          Sign in
        </a>
      </header>
      <main className="sales-container sales-demo-surface">
        <SalesDemo />
      </main>
    </div>
  );
}
