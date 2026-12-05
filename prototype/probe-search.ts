import { extractLiveProduct, selectedProducts } from './extract';
import { findCandidates } from './search';
const results = [];
for (const selected of selectedProducts.filter(p => !p.expected)) {
  const { product } = await extractLiveProduct(selected.domain, selected.handle);
  const { candidates, ...search } = await findCandidates(product);
  results.push({ product: product.title, ...search, selected: candidates.map(({ buffer, ...candidate }) => ({ ...candidate, bytes: buffer.length })) });
}
await Bun.write('prototype/out/search-diagnostics.json', JSON.stringify({ at: new Date().toISOString(), results }, null, 2));
