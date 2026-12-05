import sharp from "sharp";
import { parse } from "node-html-parser";
import { mkdir, writeFile } from "node:fs/promises";
import { fetchStockistGallery } from "../extension/src/background/stockists";
import { uniqueImages } from "../extension/src/shared/urls";
const sources = [
  [
    "supply-sachsenspiegel",
    "https://supplystore.com.au/products/sachsenspigel-l-s-black",
  ],
  [
    "hbx-black-spray-paint",
    "https://hbx.com/men/brands/gx1000/spray-paint-t-shirt-4-black",
  ],
];
await mkdir("eval/out/baseline/audit", { recursive: true });
for (const [id, url] of sources) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(20000) }),
      html = await response.text();
    await writeFile(`eval/out/baseline/audit/${id}.html`, html);
    const root = parse(html);
    const actual = await fetchStockistGallery(url).catch(() => []);
    const raw = root
      .querySelectorAll("img")
      .flatMap((img) =>
        [
          img.getAttribute("data-src"),
          img.getAttribute("src"),
          img.getAttribute("data-original"),
        ].filter((v): v is string => !!v),
      );
    const images = uniqueImages([...actual.map((i) => i.imageUrl), ...raw], url)
      .filter((u) => !/banner|logo|icon|facebook|payment|breadcrumb/i.test(u))
      .slice(0, 60);
    const loaded = await Promise.allSettled(
      images.map(async (u, i) => {
        const r = await fetch(u, { signal: AbortSignal.timeout(12000) });
        if (!r.ok) throw Error(String(r.status));
        const buf = Buffer.from(await r.arrayBuffer());
        const m = await sharp(buf).metadata();
        if ((m.width ?? 0) < 150 || (m.height ?? 0) < 150) throw Error("small");
        const input = await sharp(buf)
          .resize(160, 210, { fit: "contain", background: "white" })
          .extend({
            top: 24,
            bottom: 0,
            left: 0,
            right: 0,
            background: "white",
          })
          .composite([
            {
              input: Buffer.from(
                `<svg width="160" height="24"><text x="5" y="18" font-size="16">${i + 1}</text></svg>`,
              ),
              top: 0,
              left: 0,
            },
          ])
          .png()
          .toBuffer();
        return { input, left: (i % 8) * 160, top: Math.floor(i / 8) * 234 };
      }),
    );
    if (images.length)
      await sharp({
        create: {
          width: Math.min(8, images.length) * 160,
          height: Math.ceil(images.length / 8) * 234,
          channels: 3,
          background: "#ddd",
        },
      })
        .composite(
          loaded.flatMap((r) => (r.status === "fulfilled" ? [r.value] : [])),
        )
        .png()
        .toFile(`eval/out/baseline/audit/${id}.png`);
    await writeFile(
      `eval/out/baseline/audit/${id}.json`,
      JSON.stringify(
        {
          url,
          status: response.status,
          productionGalleryCount: actual.length,
          images,
        },
        null,
        2,
      ),
    );
    console.log(id, response.status, actual.length, images.length);
  } catch (e) {
    console.log(id, String(e));
  }
}
