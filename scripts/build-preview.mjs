// Builds the GitHub Pages preview into dist/: node scripts/build-preview.mjs
// Preview pages are marked noindex so a store with simulated checkout never competes with the real one in search.
import { readFileSync, writeFileSync, mkdirSync, rmSync, cpSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderHome, renderCard, llmsTxt, sitemap, feedCsv, cardPath } from '../src/render.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..'), dist = join(root, 'dist');
const base = process.env.PREVIEW_URL || 'https://brobertuy-beep.github.io/gemstocks-store/';
rmSync(dist, { recursive: true, force: true });
cpSync(join(root, 'public'), dist, { recursive: true });
const products = JSON.parse(readFileSync(join(dist, 'demo-products.json'), 'utf8')).products.map(p => ({ ...p, status: 'active', url: cardPath(p) }));
const opts = { base, preview: true, payments: ['debit or credit card', 'Afterpay', 'Zip', 'PayPal'], postage: { letter: 500, parcel: 1200, express_extra: 500, signature_threshold: 30000, signature_fee: 500 } };
const out = (path, text) => { const f = join(dist, path); mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
out('demo-products.json', JSON.stringify({ products }, null, 1));
out('index.html', renderHome(readFileSync(join(dist, 'index.html'), 'utf8'), products, opts));
for (const p of products) out(cardPath(p) + 'index.html', renderCard(p, products, opts));
out('llms.txt', llmsTxt(products, opts));
out('sitemap.xml', sitemap(products, opts));
out('feeds/products.csv', feedCsv(products, opts));
// GitHub Pages lets browsers keep files for 10 minutes, so give each script a new address whenever it changes.
for (const page of ['index.html', 'admin/index.html']) out(page, readFileSync(join(dist, page), 'utf8').replace(/<script src="([\w./-]+\.js)"/g, (_, src) =>
  `<script src="${src}?v=${createHash('sha256').update(readFileSync(join(dist, dirname(page), src))).digest('hex').slice(0, 8)}"`));
out('.nojekyll', '');
console.log(`Built ${products.length} card pages into dist/`);
