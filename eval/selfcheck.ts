import "./register";
import sharp from "sharp";
import { strict as assert } from "node:assert";
import { context, currentModelStage, type Context } from "./hooks";
const { runPipeline } = await import("../extension/src/background/pipeline");
const { callModel } = await import("../extension/src/shared/providers");

// A synthetic stockist on a reserved TLD: not a placeholder host, so production discovery parsing keeps it.
export const SELFCHECK_STOCKIST = "https://nordic-boutique.test/products/trouser";

/**
 * Runs the unmodified production pipeline against synthetic HTTP responses: no network, no API spend.
 * Provider responses are routed by the production stage name, not by prompt text.
 */
export async function selfcheck() {
  const image = await sharp({
    create: { width: 360, height: 480, channels: 3, background: "#c9c9c9" },
  })
    .jpeg()
    .toBuffer();
  const saved = globalThis.fetch;
  const providerStages: string[] = [];
  const fakeFetch: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = String(input);
      if (url.startsWith("https://fal.run/")) {
        const stage = currentModelStage() ?? "unknown";
        providerStages.push(stage);
        const output =
          stage === "Gallery check"
            ? { hasModelShot: false, modelImageIndices: [], reason: "flat" }
            : stage.startsWith("Stockist search")
              ? { urls: [{ url: SELFCHECK_STOCKIST }] }
              : stage.startsWith("Photo verification")
                ? {
                    matches: [
                      { index: 1, confidence: 0.95, view: "front", reason: "test" },
                    ],
                  }
                : null;
        if (!output) throw Error(`Selfcheck has no stub for stage ${stage}`);
        return Response.json({
          output: JSON.stringify(output),
          usage: { cost: 0.001 },
        });
      }
      if (url === `${SELFCHECK_STOCKIST}.json`)
        return Response.json({
          product: {
            title: "Trouser",
            images: [
              { src: "https://nordic-boutique.test/cdn/a.jpg" },
              { src: "https://nordic-boutique.test/cdn/b.jpg" },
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
    id: "selfcheck",
    started: performance.now(),
    models: [],
    stockists: [],
    pending: [],
    tier2: false,
  };
  try {
    return await context.run(c, async () => {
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
      assert.equal(r.status, "ready", `pipeline ended ${r.status}`);
      assert.deepEqual(providerStages.toSorted(), [
        "Gallery check",
        "Photo verification (wave 1)",
        "Stockist search",
      ]);
      assert.equal(c.models.length, 3);
      assert.equal(c.stockists[0]?.url, SELFCHECK_STOCKIST);
      assert.equal(c.stockists[0]?.imageCount, 2);
      // Discovery starts speculatively, before the gallery check.
      assert.equal(c.models[0]?.stage, "Stockist search");
      const wave1 = c.models.find(
        (m) => m.stage === "Photo verification (wave 1)",
      );
      assert(wave1?.request.image?.startsWith("data:image/jpeg;base64,"));
      // The eval names every tile: #0 target plus two sampled stockist candidates.
      assert.deepEqual(wave1?.tiles, [
        "https://source.com/a.jpg",
        "https://nordic-boutique.test/cdn/b.jpg",
        "https://nordic-boutique.test/cdn/a.jpg",
      ]);
      assert.equal(r.status === "ready" && r.matches[0]?.sourceDomain, "nordic-boutique.test");
      assert.equal(typeof callModel, "function");
      return { status: r.status, providerCalls: providerStages.length };
    });
  } finally {
    globalThis.fetch = saved;
  }
}

if (import.meta.main) {
  await selfcheck();
  console.log(
    "Selfcheck passed: actual pipeline, speculative discovery, actual stockist sampler, Sharp JPEG sheet, provider wrappers, ready result.",
  );
}
