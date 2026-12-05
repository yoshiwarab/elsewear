import { plugin } from "bun";
const root = import.meta.dir;
await plugin({
  name: "eval-production-observers",
  setup(build) {
    build.onLoad(
      { filter: /extension\/src\/background\/contact-sheet\.ts$/ },
      () => ({
        contents: `export * from ${JSON.stringify(root + "/images.ts")};`,
        loader: "ts",
      }),
    );
    build.onLoad(
      { filter: /extension\/src\/shared\/providers\.ts$/ },
      async (args) => ({
        contents:
          (await Bun.file(args.path).text()).replace(
            "export async function callModel(",
            "async function originalCallModel(",
          ) +
          `\nimport {modelHook} from ${JSON.stringify(root + "/hooks.ts")};\nexport async function callModel(settings:Settings,request:ModelRequest){return modelHook(request,r=>originalCallModel(settings,r));}`,
        loader: "ts",
      }),
    );
    build.onLoad(
      { filter: /extension\/src\/background\/stockists\.ts$/ },
      async (args) => ({
        contents:
          (await Bun.file(args.path).text()).replace(
            "export async function fetchStockistGallery(",
            "async function originalFetchStockistGallery(",
          ) +
          `\nimport {stockistHook} from ${JSON.stringify(root + "/hooks.ts")};\nexport async function fetchStockistGallery(url:string,options: {broad?:boolean} = {},signal=AbortSignal.timeout(5000)){return stockistHook(url,()=>originalFetchStockistGallery(url,options,signal));}`,
        loader: "ts",
      }),
    );
  },
});
