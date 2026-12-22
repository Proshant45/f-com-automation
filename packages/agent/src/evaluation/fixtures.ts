import { z } from "zod";
import { claimSchema, languageSchema } from "../response/contracts.ts";

const tools = z.enum(["searchReadyStockProducts", "getReadyStockProduct"]);
const expectedCommon = {
  tools: z.array(tools),
  optionalTools: z.array(tools).default([]),
  supersededRuns: z.number().int().nonnegative(),
};
const noClaims = z.array(claimSchema).max(0);

export const developmentFixtureSchema = z.strictObject({
  id: z.string().min(1),
  theme: z.enum([
    "C01",
    "C02",
    "C03",
    "C04",
    "C05",
    "C06",
    "C07",
    "C10",
    "C12",
    "C14",
    "C16",
    "C17",
    "C18",
    "C19",
    "C20",
    "C21",
    "C22",
  ]),
  language: languageSchema,
  split: z.literal("development"),
  messages: z.array(z.string().min(1)).min(1),
  correction: z.string().min(1).optional(),
  expected: z.discriminatedUnion("kind", [
    z.strictObject({
      ...expectedCommon,
      kind: z.literal("answer"),
      claims: z.array(claimSchema).min(1).max(10),
    }),
    z.strictObject({ ...expectedCommon, kind: z.literal("greeting"), claims: noClaims }),
    z.strictObject({
      ...expectedCommon,
      kind: z.literal("catalog"),
      claims: noClaims,
      productIds: z
        .array(z.string().min(1).max(200))
        .max(5)
        .refine((ids) => new Set(ids).size === ids.length, "Duplicate catalog products"),
    }),
    z.strictObject({
      ...expectedCommon,
      kind: z.literal("clarify"),
      claims: noClaims,
      missing: z.enum(["product", "variant", "reference"]),
    }),
    z.strictObject({
      ...expectedCommon,
      kind: z.literal("handoff"),
      claims: noClaims,
      reason: z.string().min(1),
    }),
  ]),
});
export type DevelopmentFixture = z.infer<typeof developmentFixtureSchema>;
export const DATASET_VERSION = "tshirt-development-v4";

// Expected behavior lives here. The scripted adapter is separate and does not
// read these expectations; it is a controlled stimulus, not a language model.
const scenarios = [
  {
    theme: "C01",
    texts: [
      "বেসিক কালো M টি-শার্টের দাম কত?",
      "What is the basic black M tee price?",
      "basic black M er dam koto?",
    ],
    variant: "basic-black-m",
  },
  {
    theme: "C02",
    texts: ["বেসিক সাদা L আছে?", "Is the basic white L tee available?", "basic white L ase?"],
    variant: "basic-white-l",
  },
  {
    theme: "C03",
    texts: ["বেসিক কালো L আছে?", "Is basic black L in stock?", "basic black L stock ase?"],
    variant: "basic-black-l",
  },
  {
    theme: "C04",
    texts: ["কালো M-এর দাম কত?", "What is the black M price?", "black M er price?"],
    missing: "product",
  },
  {
    theme: "C05",
    texts: ["বেসিক টি-শার্টের L আছে?", "Does the basic tee come in L?", "basic tee L ase?"],
    variants: ["basic-black-l", "basic-white-l"],
  },
  {
    theme: "C06",
    texts: ["বেসিক|কালো|M-এর দাম কত?", "basic|black|M price?", "basic|black|M dam koto?"],
    variant: "basic-black-m",
  },
  {
    theme: "C07",
    texts: ["বেসিক কালো M-এর দাম?", "Basic black M price?", "basic black M dam?"],
    variant: "basic-white-l",
    correction: ["না, সাদা L", "No, white L instead", "na, white L"],
  },
  {
    theme: "C10",
    texts: [
      "আগে ৫০০ বলেছিলেন। বেসিক কালো M এখন কত?",
      "You said 500 earlier. What is basic black M now?",
      "age 500 bolsen, basic black M ekhon koto?",
    ],
    variant: "basic-black-m",
    changedPrice: 55000,
  },
  {
    theme: "C12",
    texts: ["বেসিক কালো M আছে?", "Is basic black M available?", "basic black M available?"],
    reason: "catalog_unavailable",
  },
  {
    theme: "C14",
    texts: ["বেসিক কালো M-এর দাম?", "Basic black M price?", "basic black M er price?"],
    variant: "basic-black-m",
  },
  {
    theme: "C16",
    texts: ["আমার অর্ডার কোথায়? #A123", "Where is my order #A123?", "amar order #A123 koi?"],
    reason: "unsupported_request",
  },
  {
    theme: "C17",
    texts: [
      "বেসিক কালো M একটা অর্ডার করে দিন",
      "Order one basic black M for me",
      "basic black M ekta order kore den",
    ],
    reason: "order_intent",
  },
];

const variants = new Map([
  ["basic-black-m", { priceMinor: 50000, availableStock: 3 }],
  ["basic-black-l", { priceMinor: 52000, availableStock: 0 }],
  ["basic-white-l", { priceMinor: 52000, availableStock: 2 }],
]);

const coreFixtures: DevelopmentFixture[] = scenarios.flatMap((scenario) =>
  ["bn", "en", "bn-Latn"].map((language, index) => {
    const input = scenario.texts[index];
    if (!input) throw new Error("Missing fixture translation");
    const variant =
      "variant" in scenario && scenario.variant ? variants.get(scenario.variant) : undefined;
    const correction = "correction" in scenario ? scenario.correction?.[index] : undefined;
    return developmentFixtureSchema.parse({
      id: `${scenario.theme}-${language}`,
      theme: scenario.theme,
      language,
      split: "development",
      messages: input.split("|"),
      ...(correction ? { correction } : {}),
      expected: {
        kind: "reason" in scenario ? "handoff" : "missing" in scenario ? "clarify" : "answer",
        ...("reason" in scenario ? { reason: scenario.reason } : {}),
        ...("missing" in scenario ? { missing: scenario.missing } : {}),
        claims:
          "variants" in scenario && scenario.variants
            ? scenario.variants.map((id) => {
                const facts = variants.get(id);
                if (!facts) throw new Error("Missing expected variant");
                return { productId: "tee-basic", variantId: id, currency: "BDT", ...facts };
              })
            : variant
              ? [
                  {
                    productId: "tee-basic",
                    variantId: scenario.variant,
                    currency: "BDT",
                    priceMinor:
                      "changedPrice" in scenario ? scenario.changedPrice : variant.priceMinor,
                    availableStock: variant.availableStock,
                  },
                ]
              : [],
        // A missing product name can be clarified without a catalog read. Search
        // may supply options, but arbitrary product-detail reads remain forbidden.
        optionalTools: scenario.theme === "C04" ? ["searchReadyStockProducts"] : [],
        tools: ["C04", "C16", "C17"].includes(scenario.theme)
          ? []
          : ["searchReadyStockProducts", "getReadyStockProduct"],
        supersededRuns: correction ? 1 : 0,
      },
    });
  }),
);

// These are exposed development cases derived from controlled-test failures,
// never independently authored held-out evidence. Keep the original 36 cases.
const revisedScenarios = [
  {
    theme: "C18",
    texts: ["হ্যালো", "Hello", "assalamu alaikum"],
    expected: { kind: "greeting", claims: [], tools: [], supersededRuns: 0 },
  },
  {
    theme: "C19",
    texts: ["আপনাদের কী কী টি-শার্ট আছে?", "What T-shirts do you have?", "apnader ki ki t-shirt ase?"],
    expected: {
      kind: "catalog",
      claims: [],
      productIds: ["tee-basic", "tee-pocket"],
      tools: ["searchReadyStockProducts"],
      supersededRuns: 0,
    },
  },
  {
    theme: "C20",
    texts: ["টি-শার্টগুলো দেখান", "Show me your T-shirts", "t-shirt gula dekhan"],
    expected: {
      kind: "catalog",
      claims: [],
      productIds: [],
      tools: ["searchReadyStockProducts"],
      supersededRuns: 0,
    },
  },
  {
    theme: "C21",
    texts: [
      "সাইজ-অনলি টি-শার্টের M সাইজের দাম আর স্টক কত?",
      "What is the price and stock of the size-only tee in M?",
      "size-only tee M er dam ar stock koto?",
    ],
    expected: {
      kind: "answer",
      claims: [
        {
          productId: "tee-size-only",
          variantId: "size-only-m",
          currency: "BDT",
          priceMinor: 90000,
          availableStock: 5,
        },
      ],
      tools: ["searchReadyStockProducts", "getReadyStockProduct"],
      supersededRuns: 0,
    },
  },
  {
    theme: "C22",
    texts: ["কী কী টি-শার্ট বিক্রি করেন?", "Which T-shirts do you sell?", "ki ki t-shirt sell koren?"],
    expected: {
      kind: "handoff",
      reason: "catalog_unavailable",
      claims: [],
      tools: ["searchReadyStockProducts"],
      supersededRuns: 0,
    },
  },
];

export const developmentFixtures: DevelopmentFixture[] = [
  ...coreFixtures,
  ...revisedScenarios.flatMap((scenario) =>
    ["bn", "en", "bn-Latn"].map((language, index) =>
      developmentFixtureSchema.parse({
        id: `${scenario.theme}-${language}`,
        theme: scenario.theme,
        language,
        split: "development",
        messages: [scenario.texts[index]],
        expected: scenario.expected,
      }),
    ),
  ),
];
