import type { ConversationSummary, TimelineItem } from "@fcom/contracts";

export function customerLabel(id: string) {
  return `Customer · ${id.slice(-6)}`;
}
export function previewLabel(conversation: ConversationSummary) {
  const content =
    conversation.previewText?.trim() ||
    (conversation.previewAttachmentCount ? "Attachment received" : "Message content unavailable");
  return `${conversation.previewAuthor === "staff" ? "Staff: " : conversation.previewAuthor === "agent" ? "AI: " : ""}${content}`;
}
export function shortTime(value: string) {
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(
    new Date(value),
  );
}
export function activityTime(value: string) {
  const date = new Date(value);
  return date.toDateString() === new Date().toDateString()
    ? shortTime(value)
    : new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" }).format(date);
}
export function dayLabel(value: string) {
  const date = new Date(value);
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  return date.toDateString() === today.toDateString()
    ? "Today"
    : date.toDateString() === yesterday.toDateString()
      ? "Yesterday"
      : new Intl.DateTimeFormat(undefined, {
          month: "long",
          day: "numeric",
          year: "numeric",
        }).format(date);
}
export const sendStatusLabel: Record<TimelineItem["status"], string> = {
  received: "Received",
  sending: "Checking send",
  accepted: "Accepted by Messenger",
  rejected: "Not sent",
  uncertain: "Send outcome unknown",
};

// Server pages are newest-first. Keep each identity once, then present the
// accepted ordering oldest-first without re-sorting away sub-millisecond ties.
export function chronologicalTimeline(pages: readonly { items: TimelineItem[] }[]) {
  const seen = new Set<string>();
  const items: TimelineItem[] = [];
  for (const page of pages)
    for (const item of page.items) {
      const key = `${item.kind}:${item.id}`;
      if (!seen.has(key)) {
        seen.add(key);
        items.push(item);
      }
    }
  return items.reverse();
}

export function searchConversations(conversations: readonly ConversationSummary[], search: string) {
  const query = search.trim().toLowerCase();
  if (!query) return [...conversations];
  return conversations.filter(
    (c) =>
      customerLabel(c.customerId).toLowerCase().includes(query) ||
      previewLabel(c).toLowerCase().includes(query) ||
      c.pageName.toLowerCase().includes(query),
  );
}

export const BANGLADESH_QUICK_REPLIES = [
  "সাইজ ও কালার কোনটি লাগবে?",
  "ক্যাশ অন ডেলিভারি এভেলেবল (ঢাকা ৮০৳, বাইরে ১৫০৳)",
  "অর্ডার কনফার্ম করতে নাম, ঠিকানা ও ফোন নম্বর দিন",
  "স্টক চেক করে জানাচ্ছি",
] as const;
