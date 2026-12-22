import { z } from "zod";
import {
  CatalogReadError,
  catalogSearchSchema,
  productSchema,
  type ReadyStockCatalog,
} from "../response/contracts.ts";

const label = z.string().trim().min(1).max(200);
const categorySchema = z.object({
  slug: label,
  ancestors: z
    .array(z.object({ slug: label }))
    .max(30)
    .optional(),
});
const summarySchema = z.object({
  slug: label,
  name: z.string().min(1).max(300),
  selling_mode: z.literal("ready_stock"),
  category: categorySchema,
});
const integer = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const detailSchema = summarySchema.extend({
  options: z
    .array(z.object({ id: label, name: label }))
    .min(1)
    .max(10),
  variants: z
    .array(
      z.object({
        id: label,
        offer: z.object({ price: integer }),
        available_stock: integer,
        option_values: z
          .array(z.object({ product_option_id: label, label, option_name: label.optional() }))
          .min(1)
          .max(10),
      }),
    )
    .min(1)
    .max(40),
});

export const trendMerchCatalogConfigSchema = z.strictObject({
  baseUrl: z.url().refine((value) => {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash &&
      url.pathname === "/" &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
    );
  }),
  categorySlug: label,
  sizeOptionName: label.default("Size"),
  colorOptionName: label.default("Color"),
});

export function createTrendMerchCatalog(
  input: unknown,
  fetcher: (request: Request) => Promise<Response> = fetch,
): ReadyStockCatalog {
  const config = trendMerchCatalogConfigSchema.parse(input);
  const sizeName = config.sizeOptionName.toLowerCase();
  const colorName = config.colorOptionName.toLowerCase();
  if (sizeName === colorName) throw new CatalogReadError(false);
  const inCategory = (product: z.infer<typeof summarySchema>) =>
    [product.category.slug, ...(product.category.ancestors?.map((c) => c.slug) ?? [])].includes(
      config.categorySlug,
    );

  async function read(path: string, outerSignal: AbortSignal) {
    const signal = AbortSignal.any([outerSignal, AbortSignal.timeout(5000)]);
    try {
      if (signal.aborted) throw new CatalogReadError(false);
      const response = await fetcher(
        new Request(new URL(path, config.baseUrl).href, {
          redirect: "error",
          signal,
          headers: { Accept: "application/json" },
        }),
      );
      if (response.status === 404) {
        await response.body?.cancel();
        return null;
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw new CatalogReadError(response.status === 429 || response.status >= 500);
      }
      const reader = response.body?.getReader();
      if (!reader) throw new CatalogReadError(false);
      const chunks: Uint8Array[] = [];
      let length = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.byteLength;
          if (length > 524288) throw new CatalogReadError(false);
          chunks.push(value);
        }
        const result: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        return result;
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
    } catch (error) {
      if (error instanceof CatalogReadError) throw error;
      if (error instanceof SyntaxError) throw new CatalogReadError(false);
      throw new CatalogReadError(!outerSignal.aborted);
    }
  }

  return {
    async search(query, { signal }) {
      z.string().trim().min(1).max(200).parse(query);
      const params = new URLSearchParams({
        search: query,
        selling_mode: "ready_stock",
        category_slug: config.categorySlug,
        page: "1",
        limit: "10",
        sort: "relevance",
      });
      const parsed = z
        .object({
          total: integer,
          page: z.literal(1),
          limit: z.literal(10),
          data: z.array(summarySchema).max(10),
        })
        .safeParse(await read(`/v1/products?${params}`, signal));
      if (!parsed.success || parsed.data.data.some((p) => !inCategory(p)))
        throw new CatalogReadError(false);
      const items = parsed.data.data.map((p) => ({ id: p.slug, name: p.name }));
      if (new Set(items.map((p) => p.id)).size !== items.length) throw new CatalogReadError(false);
      return catalogSearchSchema.parse(items);
    },
    async getProduct(productId, { signal }) {
      label.parse(productId);
      if (productId === "." || productId === "..") throw new CatalogReadError(false);
      const raw = await read(`/v1/products/${encodeURIComponent(productId)}`, signal);
      if (raw === null) return null; // Missing product is not evidence of zero stock.
      const parsed = detailSchema.safeParse(raw);
      if (!parsed.success || parsed.data.slug !== productId || !inCategory(parsed.data))
        throw new CatalogReadError(false);
      const product = parsed.data;
      if (new Set(product.options.map((o) => o.id)).size !== product.options.length)
        throw new CatalogReadError(false);
      const axis = (name: string) => {
        const options = product.options.filter((o) => o.name.toLowerCase() === name);
        if (options.length !== 1) throw new CatalogReadError(false);
        const option = options[0];
        if (!option) throw new CatalogReadError(false);
        return option;
      };
      const size = axis(sizeName);
      const colors = product.options.filter((o) => o.name.toLowerCase() === colorName);
      if (colors.length > 1) throw new CatalogReadError(false);
      const color = colors[0] ?? null;
      // The merchant may define sizes without a color axis. Preserve that absence;
      // undeclared/orphan values and other axes remain unsupported.
      const axisCount = color ? 2 : 1;
      if (product.options.length !== axisCount) throw new CatalogReadError(false);
      const variants = product.variants.map((variant) => {
        if (variant.option_values.length !== axisCount) throw new CatalogReadError(false);
        const value = (option: { id: string; name: string }) => {
          const values = variant.option_values.filter((v) => v.product_option_id === option.id);
          const item = values[0];
          if (
            values.length !== 1 ||
            !item ||
            (item.option_name && item.option_name.toLowerCase() !== option.name.toLowerCase())
          ) {
            throw new CatalogReadError(false);
          }
          return item.label;
        };
        return {
          id: variant.id,
          size: value(size),
          color: color ? value(color) : null,
          priceMinor: variant.offer.price,
          availableStock: variant.available_stock,
        };
      });
      const normalized = productSchema.safeParse({
        id: product.slug,
        name: product.name,
        sellingMode: "ready_stock",
        currency: "BDT",
        variants,
      });
      if (!normalized.success) throw new CatalogReadError(false);
      return normalized.data;
    },
  };
}
