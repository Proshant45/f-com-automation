import handoffInbox from "./assets/handoff-inbox.svg";
import { DemoMessage, FcomBrand, sampleAnswer, sampleFacts, sampleQuestion } from "./SalesDemo.tsx";
import { demoPath, registrationPath, workspacePath } from "./site-routes.ts";

const setupSteps = [
  ["Create a workspace", "Create your account, verify your email and name your shop’s workspace."],
  [
    "Connect Page and catalog",
    "Work with your operator to connect Messenger and configure your shop’s catalog for product lookups.",
  ],
  [
    "Test the agent",
    "Try product questions, check the catalog evidence and see how an order request reaches your team.",
  ],
] as const;

const questions = [
  [
    "Which channel can I connect?",
    "Fcom starts with Facebook Messenger. Your operator helps connect your pilot Page so new messages reach your workspace.",
  ],
  [
    "What can the agent answer?",
    "The pilot focuses on ready-stock T-shirt questions, including available products, sizes, prices and stock from the connected catalog.",
  ],
  [
    "What happens when someone wants to order?",
    "The demo shows the agent handing an order request to staff. In the live inbox, staff can take over and reply from the same conversation.",
  ],
  [
    "Are automatic replies available?",
    "Live AI replies are paused during evaluation. The interactive demo uses a sample catalog and conversations.",
  ],
] as const;

function HomepagePreview() {
  return (
    <figure className="sales-home-figure">
      <div className="sales-preview-frame">
        <div className="sales-preview">
          <header className="sales-preview-top">
            <FcomBrand />
            <span className="sales-badge sales-badge-blue">Messenger</span>
          </header>
          <div className="sales-preview-grid">
            <div className="sales-preview-list">
              <h2>Sales chats</h2>
              <ul>
                {[
                  ["058241", "M size · Price and stock"],
                  ["073192", "Do you have navy?"],
                  ["096403", "Thank you!"],
                ].map(([id, message]) => (
                  <li key={id}>
                    <strong>Customer · {id}</strong>
                    <span>{message}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="sales-preview-conversation">
              <header className="sales-preview-identity">
                <span className="sales-avatar" aria-hidden="true">
                  58
                </span>
                <div>
                  <strong>Customer · 058241</strong>
                  <p>Facebook Messenger</p>
                </div>
                <span className="sales-badge sales-badge-positive">AI reply</span>
              </header>
              <DemoMessage speaker="Shopper">{sampleQuestion}</DemoMessage>
              <DemoMessage speaker="Fcom AI · Catalog answer" agent lang="bn">
                {sampleAnswer}
              </DemoMessage>
              <p className="sales-preview-source">Catalog verified · {sampleFacts}</p>
            </div>
          </div>
        </div>
      </div>
      <figcaption>Illustrative AI conversation using a sample catalog.</figcaption>
    </figure>
  );
}

export function SalesHome() {
  return (
    <div className="sales-ui sales-home">
      <a className="sales-skip-link" href="#main-content">
        Skip to content
      </a>
      <header className="sales-container sales-nav">
        <FcomBrand />
        <nav aria-label="Site navigation">
          <a className="sales-section-link" href="#product">
            Product
          </a>
          <a className="sales-section-link" href="#setup">
            How it works
          </a>
          <a className="sales-section-link" href="#faq">
            FAQ
          </a>
          <a className="sales-button sales-button-quiet" href={workspacePath}>
            Sign in
          </a>
          <a className="sales-button sales-button-ink sales-nav-create" href={registrationPath}>
            Create workspace
          </a>
        </nav>
      </header>
      <main id="main-content">
        <section className="sales-container sales-hero" aria-labelledby="sales-home-title">
          <div className="sales-hero-copy">
            <h1 id="sales-home-title">Your AI sales agent for Messenger.</h1>
            <p>
              Answer questions about products, sizes, prices and stock from your shop’s catalog.
              Bring your team in when a shopper wants to order.
            </p>
            <div className="sales-home-actions">
              <a className="sales-button sales-button-primary" href={demoPath}>
                Try AI demo
              </a>
              <a className="sales-button sales-button-secondary" href={registrationPath}>
                Create workspace
              </a>
            </div>
            <p className="sales-market">
              For Facebook sellers in Bangladesh · Live AI replies paused
            </p>
          </div>
          <HomepagePreview />
        </section>
        <section id="product" className="sales-band sales-band-dark">
          <div className="sales-container sales-handoff-layout">
            <div>
              <h2>Hand off when it’s time to order.</h2>
              <p>
                In the demo, the agent answers product questions, then passes an order request to
                staff. Your team can take over from the live inbox with the conversation in view.
              </p>
            </div>
            <div className="sales-handoff-preview">
              <div className="sales-handoff-row">
                <span className="sales-avatar" aria-hidden="true">
                  AI
                </span>
                <div>
                  <strong>Shopper wants to order</strong>
                  <p>Handoff reason · Order request</p>
                </div>
                <span className="sales-badge sales-badge-warning">Needs staff</span>
              </div>
              <div className="sales-handoff-action">
                <img src={handoffInbox} width={17} height={17} alt="" />
                <strong>Take over conversation</strong>
                <span>History stays with the thread</span>
              </div>
            </div>
          </div>
        </section>
        <section id="setup" className="sales-band sales-band-white">
          <div className="sales-container">
            <h2>Set up your sales agent.</h2>
            <ol className="sales-steps">
              {setupSteps.map(([title, body], i) => (
                <li key={title}>
                  <span aria-hidden="true">0{i + 1}</span>
                  <h3>{title}</h3>
                  <p>{body}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>
        <section id="faq" className="sales-band">
          <div className="sales-container sales-faq-layout">
            <h2>Common questions</h2>
            <div className="sales-faq">
              {questions.map(([question, answer]) => (
                <article key={question}>
                  <h3>{question}</h3>
                  <p>{answer}</p>
                </article>
              ))}
            </div>
          </div>
        </section>
        <section className="sales-band sales-band-cta">
          <div className="sales-container sales-cta-layout">
            <div>
              <h2>See your sales agent in action.</h2>
              <p>Try a product question and see when the agent brings in your team.</p>
            </div>
            <a className="sales-button sales-button-white" href={demoPath}>
              Try AI demo
            </a>
          </div>
        </section>
      </main>
      <footer className="sales-footer">
        <div className="sales-container">
          <div className="sales-nav">
            <FcomBrand />
            <a className="sales-button sales-button-quiet" href={workspacePath}>
              Sign in
            </a>
          </div>
          <p>An AI sales agent for Facebook shops.</p>
        </div>
      </footer>
    </div>
  );
}
