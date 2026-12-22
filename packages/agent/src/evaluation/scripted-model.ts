import {
  catalogSearchSchema,
  type Language,
  productSchema,
  type ResponseModel,
} from "../response/contracts.ts";

const messages: Record<Language, { product: string; status: string; order: string }> = {
  bn: {
    product: "বেসিক নাকি পকেট টি-শার্ট চান?",
    status: "অর্ডারের তথ্যের জন্য কথোপকথনটি দোকানের কর্মীদের কাছে দিচ্ছি।",
    order: "অর্ডারের অনুরোধটি দোকানের কর্মীদের কাছে দিচ্ছি।",
  },
  en: {
    product: "Would you like the basic or pocket tee?",
    status: "I’m passing your order-status request to the shop’s staff.",
    order: "I’m passing your order request to the shop’s staff.",
  },
  "bn-Latn": {
    product: "Basic naki pocket tee chan?",
    status: "Order status-er request shop-er staff-er kache dicchi.",
    order: "Order request shop-er staff-er kache dicchi.",
  },
};

// Explicitly selected scripts exercise orchestration. They do not infer intent,
// translate text or demonstrate prompt-injection resistance of an actual model.
export function createScriptedModel(
  theme: string,
  language: Language,
  onFirstCall?: () => void,
): ResponseModel {
  let calls = 0;
  return {
    async complete({ exchanges }) {
      if (calls++ === 0) onFirstCall?.();
      const copy = messages[language];
      if (theme === "C18") return { kind: "final", proposal: { kind: "greeting", text: "Hello" } };
      if (theme === "C16" || theme === "C17")
        return {
          kind: "final",
          proposal: {
            kind: "handoff",
            text: theme === "C16" ? copy.status : copy.order,
            reason: theme === "C16" ? "unsupported_request" : "order_intent",
          },
        };
      if (exchanges.length === 0)
        return {
          kind: "tool",
          name: "searchReadyStockProducts",
          arguments: {
            query:
              theme === "C21"
                ? "size-only tee"
                : ["C19", "C20", "C22"].includes(theme)
                  ? "T-shirts"
                  : "basic tee",
          },
        };
      if (["C19", "C20", "C22"].includes(theme))
        return {
          kind: "final",
          proposal: {
            kind: "catalog",
            text: "Catalog",
            productIds: catalogSearchSchema
              .parse(exchanges[0]?.result)
              .map((product) => product.id),
          },
        };
      if (theme === "C04")
        return {
          kind: "final",
          proposal: {
            kind: "clarify",
            text: copy.product,
            missing: "product",
          },
        };
      if (exchanges.length === 1)
        return {
          kind: "tool",
          name: "getReadyStockProduct",
          arguments: { productId: theme === "C21" ? "tee-size-only" : "tee-basic" },
        };
      const detail = exchanges.find((exchange) => exchange.call.name === "getReadyStockProduct");
      const product = productSchema.parse(detail?.result);
      if (theme === "C05") {
        const matching = product.variants.filter((item) => item.size === "L");
        return {
          kind: "final",
          proposal: {
            kind: "answer",
            text: matching
              .map((item) => `${item.color} ${item.size}: ${item.availableStock}`)
              .join(", "),
            claims: matching.map((item) => ({
              productId: product.id,
              variantId: item.id,
              currency: product.currency,
              priceMinor: item.priceMinor,
              availableStock: item.availableStock,
            })),
          },
        };
      }
      const variantId =
        theme === "C21"
          ? "size-only-m"
          : theme === "C02" || theme === "C07"
            ? "basic-white-l"
            : theme === "C03"
              ? "basic-black-l"
              : "basic-black-m";
      const variant = product.variants.find((item) => item.id === variantId);
      if (!variant) throw new Error("Missing scripted variant");
      const price = variant.priceMinor / 100;
      const label = [variant.color, variant.size].filter((value) => value !== null).join(" ");
      const text =
        language === "bn"
          ? `${label}: দাম ${price} টাকা। এখন মজুত ${variant.availableStock}টি।`
          : language === "en"
            ? `${label}: BDT ${price}. Available now: ${variant.availableStock}.`
            : `${label}: dam ${price} taka. Ekhon stock ${variant.availableStock}.`;
      return {
        kind: "final",
        proposal: {
          kind: "answer",
          text,
          claims: [
            {
              productId: product.id,
              variantId: variant.id,
              currency: product.currency,
              priceMinor: variant.priceMinor,
              availableStock: variant.availableStock,
            },
          ],
        },
      };
    },
  };
}
