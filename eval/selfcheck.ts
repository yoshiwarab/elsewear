import "./register";
import sharp from "sharp";
import { strict as assert } from "node:assert";
import { context, type Context } from "./hooks";
const { runPipeline } = await import("../extension/src/background/pipeline");
const { callModel } = await import("../extension/src/shared/providers");
const image = await sharp({
  create: { width: 360, height: 480, channels: 3, background: "#c9c9c9" },
})
  .jpeg()
  .toBuffer();
const saved = globalThis.fetch;
let providerCalls = 0;
const fakeFetch: typeof fetch = Object.assign(
  async (
    input: Parameters<typeof fetch>[0],
    init?: Parameters<typeof fetch>[1],
  ) => {
    const url = String(input);
    if (url.startsWith("https://fal.run/")) {
      providerCalls++;
      const body = JSON.parse(String(init?.body));
      const output = body.prompt.startsWith("Inspect")
        ? { hasModelShot: false, modelImageIndices: [], reason: "flat" }
        : body.prompt.startsWith("Search")
          ? { urls: [{ url: "https://example.com/products/trouser" }] }
          : {
              matches: [
                { index: 1, confidence: 0.95, view: "front", reason: "test" },
              ],
            };
      return Response.json({
        output: JSON.stringify(output),
        usage: { cost: 0.001 },
      });
    }
    if (url.endsWith(".json"))
      return Response.json({
        product: {
          title: "Trouser",
          images: [
            { src: "https://example.com/a.jpg" },
            { src: "https://example.com/b.jpg" },
          ],
        },
      });
    return new Response(new Uint8Array(image), {
      headers: { "content-type": "image/jpeg" },
    });
  },
  { preconnect: saved.preconnect },
);
globalThis.fetch = fakeFetch;
const c: Context = {
  started: performance.now(),
  models: [],
  stockists: [],
  pending: [],
  tier2: false,
};
try {
  await context.run(c, async () => {
    const r = await runPipeline(
      {
        url: "https://source.com/products/trouser",
        canonicalUrl: "https://source.com/products/trouser",
        storeDomain: "source.com",
        brand: "mfpen",
        title: "Service Trouser",
        galleryImages: ["https://source.com/a.jpg"],
      },
      { provider: "fal", apiKey: "not-a-real-key", autoDetect: true },
      false,
      () => {},
    );
    await Promise.allSettled(c.pending);
    assert.equal(r.status, "ready");
    assert.equal(providerCalls, 3);
    assert.equal(c.models.length, 3);
    assert.equal(c.stockists[0]?.imageCount, 2);
    assert.equal(c.models[0]?.stage, "Stockist search");
    assert(
      c.models
        .find((m) => m.stage === "Photo verification (wave 1)")
        ?.request.image?.startsWith("data:image/jpeg;base64,"),
    );
    assert.equal(typeof callModel, "function");
    console.log(
      "Selfcheck passed: actual pipeline, speculative discovery, actual stockist sampler, Sharp JPEG sheet, provider wrappers, ready result.",
    );
  });
} finally {
  globalThis.fetch = saved;
}
