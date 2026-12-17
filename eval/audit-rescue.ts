import "./register";
import { context, currentModelStage, spend, type Context } from "./hooks";
import { extract } from "./extract";
import { contactSheet, loadImage } from "./images";
import { mkdir, writeFile } from "node:fs/promises";
import { loadDataset } from "./dataset";
const { runPipeline } = await import("../extension/src/background/pipeline");
if (!process.env.FAL_KEY) throw Error("Run with op injection");
const { dataset } = await loadDataset();
await mkdir("eval/out/baseline/audit", { recursive: true });
const rescues = [
  {
    id: "tres-bien-the-trilogy-tapes-sachsenspiegel-long-sleeve-t-shirt-black-ttt16ls003",
    url: "https://supplystore.com.au/products/sachsenspigel-l-s-black",
  },
  {
    id: "tres-bien-the-trilogy-tapes-memorial-post-t-shirt-white-ttt16ts003",
    url: "https://somewhereofficial.com/products/the-trilogy-tapes-memorial-post-t-shirt-white",
  },
  {
    id: "stuf-f-old-joe-brand-cable-pattern-windsor-sweater-fog-262oj-kn02",
    url: "https://tight.jp/products/detail/7062",
  },
];
const native = globalThis.fetch;
let injectedUrl = "";
const interceptor: typeof fetch = Object.assign(
  async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    if (
      String(input).startsWith("https://fal.run/") &&
      currentModelStage() === "Stockist search"
    )
      return Response.json({
        output: JSON.stringify({ urls: [{ url: injectedUrl }] }),
        usage: { cost: 0 },
      });
    return native(input, init);
  },
  { preconnect: native.preconnect },
);
globalThis.fetch = interceptor;
const results = [];
try {
  for (const rescue of rescues) {
    injectedUrl = rescue.url;
    const item = dataset.items.find((i) => i.id === rescue.id);
    if (!item) throw Error(`${rescue.id} is not in eval/dataset.json`);
    const { product } = await extract(item.url);
    const c: Context = {
      id: rescue.id,
      started: performance.now(),
      models: [],
      stockists: [],
      pending: [],
      tier2: false,
    };
    const result = await context.run(c, () =>
      runPipeline(
        product,
        { provider: "fal", apiKey: process.env.FAL_KEY!, autoDetect: true },
        true,
        () => {},
      ),
    );
    await Promise.allSettled(c.pending);
    results.push({
      id: rescue.id,
      injectedStockist: rescue.url,
      result,
      stockists: c.stockists,
      models: c.models.map(({ request, ...m }) => ({
        ...m,
        model: request.model,
      })),
    });
    if (result.status === "ready") {
      const loaded = await Promise.all(
        [
          product.galleryImages[0]!,
          ...result.matches.map((m) => m.imageUrl),
        ].map((u) => loadImage(u, 480)),
      );
      const data = await contactSheet(
        loaded.map((i, n) => ({
          bitmap: i.bitmap,
          label: n === 0 ? "#0 TARGET" : `#${n} RESCUE`,
          target: n === 0,
        })),
      );
      await writeFile(
        `eval/out/baseline/audit/${rescue.id}-rescue.jpg`,
        Buffer.from(data.split(",")[1]!, "base64"),
      );
    }
    console.log(
      rescue.id,
      result.status,
      result.status === "ready" ? result.matches.length : 0,
    );
  }
} finally {
  globalThis.fetch = native;
}
await writeFile(
  "eval/out/baseline/audit/rescue-results.json",
  JSON.stringify(
    {
      purpose:
        "Counterfactual audit only: inject one manually found Tier 1 stockist per missed product; run actual forced pipeline with original sampler and verifier. Not part of baseline score or latency.",
      costUsd: spend().spent,
      results,
    },
    null,
    2,
  ),
);
console.log("Audit API cost", spend().spent);
