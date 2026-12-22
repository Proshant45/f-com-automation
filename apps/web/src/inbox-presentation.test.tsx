import { expect, test } from "bun:test";
import type { ConversationSummary, TimelineItem } from "@fcom/contracts";
import { renderToStaticMarkup } from "react-dom/server";
import { ConversationTimeline } from "./ConversationTimeline.tsx";
import {
  BANGLADESH_QUICK_REPLIES,
  chronologicalTimeline,
  customerLabel,
  previewLabel,
  searchConversations,
  sendStatusLabel,
} from "./inbox-presentation.ts";

const at = "2026-11-02T01:00:00.123456Z";
function event(
  id: string,
  kind: TimelineItem["kind"],
  status: TimelineItem["status"],
): TimelineItem {
  return {
    id,
    kind,
    author: kind === "incoming" ? "customer" : "staff",
    text: "সাইজ L আছে? <script>untrusted()</script>",
    attachmentCount: 0,
    status,
    occurredAt: at,
    sentAt: at,
  };
}
test("timeline preserves server ordering across mixed-source identities and duplicate page boundaries", () => {
  const first = event("same-id", "incoming", "received"),
    second = event("same-id", "outgoing", "accepted"),
    older = event("older", "incoming", "received");
  const result = chronologicalTimeline([{ items: [second, first] }, { items: [first, older] }]);
  expect(result.map((item) => `${item.kind}:${item.id}`)).toEqual([
    "incoming:older",
    "incoming:same-id",
    "outgoing:same-id",
  ]);
  expect(sendStatusLabel.accepted).toBe("Accepted by Messenger");
  expect(sendStatusLabel.uncertain).toBe("Send outcome unknown");
});
test("timeline renders untrusted Bangla as text, labels failed sends, and keeps scroll history keyboard accessible", () => {
  const html = renderToStaticMarkup(
    <ConversationTimeline
      items={[
        event("one", "incoming", "received"),
        event("two", "outgoing", "uncertain"),
        { ...event("three", "incoming", "received"), text: null, attachmentCount: 1 },
      ]}
      loading={false}
      error={null}
      olderError={false}
      loadingOlder={false}
      hasOlder={false}
      refreshing={false}
      jumpRequested={0}
      onLoadOlder={async () => {}}
      onRetry={() => {}}
    />,
  );
  expect(html).toContain('aria-label="Conversation timeline"');
  expect(html).toContain('tabindex="0"');
  expect(html).toContain("সাইজ L আছে?");
  expect(html).not.toContain("<script>");
  expect(html).toContain("&lt;script&gt;");
  expect(html).toContain("Send outcome unknown");
  expect(html).toContain("Preview unavailable");
  expect(html).not.toContain("Delivered");
});
test("previews disclose their real author and use honest attachment placeholders", () => {
  const base: ConversationSummary = {
    id: "id",
    pageName: "Synthetic Page",
    customerId: "123456789012",
    lastMessageAt: at,
    lastActivityAt: at,
    previewText: null,
    previewAuthor: "customer",
    previewAttachmentCount: 1,
    mode: "human",
    assigneeName: null,
    assignedToMe: false,
    needsStaff: true,
  };
  expect(previewLabel(base)).toBe("Attachment received");
  expect(previewLabel({ ...base, previewText: "Reply", previewAuthor: "staff" })).toBe(
    "Staff: Reply",
  );
  expect(customerLabel(base.customerId)).toBe("Customer · 789012");
});

test("searchConversations filters by customer ID, customer label, preview text, or page name", () => {
  const conv1: ConversationSummary = {
    id: "1",
    pageName: "Dhaka Fashion",
    customerId: "111222333444",
    lastMessageAt: at,
    lastActivityAt: at,
    previewText: "সাইজ XL আছে?",
    previewAuthor: "customer",
    previewAttachmentCount: 0,
    mode: "human",
    assigneeName: null,
    assignedToMe: false,
    needsStaff: true,
  };
  const conv2: ConversationSummary = {
    id: "2",
    pageName: "Chittagong Shoes",
    customerId: "999888777666",
    lastMessageAt: at,
    lastActivityAt: at,
    previewText: "ক্যাশ অন ডেলিভারি হবে?",
    previewAuthor: "customer",
    previewAttachmentCount: 0,
    mode: "ai",
    assigneeName: null,
    assignedToMe: false,
    needsStaff: false,
  };
  const list = [conv1, conv2];

  expect(searchConversations(list, "")).toEqual(list);
  expect(searchConversations(list, "   ")).toEqual(list);
  expect(searchConversations(list, "333444")).toEqual([conv1]);
  expect(searchConversations(list, "Customer · 777666")).toEqual([conv2]);
  expect(searchConversations(list, "সাইজ")).toEqual([conv1]);
  expect(searchConversations(list, "ডেলিভারি")).toEqual([conv2]);
  expect(searchConversations(list, "dhaka")).toEqual([conv1]);
  expect(searchConversations(list, "shoes")).toEqual([conv2]);
  expect(searchConversations(list, "nonexistent")).toEqual([]);
});

test("BANGLADESH_QUICK_REPLIES contains expected Bangladeshi commerce snippets", () => {
  expect(BANGLADESH_QUICK_REPLIES.length).toBeGreaterThanOrEqual(4);
  expect(BANGLADESH_QUICK_REPLIES).toContain("সাইজ ও কালার কোনটি লাগবে?");
  expect(BANGLADESH_QUICK_REPLIES).toContain("ক্যাশ অন ডেলিভারি এভেলেবল (ঢাকা ৮০৳, বাইরে ১৫০৳)");
});
