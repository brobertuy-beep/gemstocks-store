// Everything search engines, AI assistants and Facebook's catalogue read: server-rendered cards, one page
// per card, structured data, sitemap, robots.txt, llms.txt and the product feed.
// Used by the Worker (live shop) and by scripts/build-preview.mjs (GitHub Pages preview).

const EBAY = 'https://www.ebay.com.au/str/gemstockstcg';
const FACEBOOK = 'https://www.facebook.com/marketplace/profile/100016306538585/';
const esc = s => String(s ?? '').replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
const money = c => '$' + (c / 100).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ld = o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;
const list = a => a.length < 2 ? a.join('') : a.slice(0, -1).join(', ') + ' and ' + a.at(-1);

export const slug = t => t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80).replace(/-$/, '') || 'card';
export const cardPath = p => `card/${p.id}/${slug(p.title)}/`;

const game = p => p.categories.includes('pokemon') ? 'Pokémon' : p.categories.includes('onepiece') ? 'One Piece' : p.categories.includes('lorcana') ? 'Disney Lorcana' : '';
const kind = p => p.categories.includes('graded') ? 'graded card' : p.categories.includes('sealed') ? 'sealed product' : p.categories.includes('accessories') ? 'card accessory' : p.categories.length ? 'single card' : 'collectible';
const image = (p, base) => { const u = p.images[0] || ''; return u.startsWith('/') ? base.replace(/\/$/, '') + u : u; };
const about = p => p.description?.trim() || `${p.title}. ${[game(p), kind(p)].filter(Boolean).join(' ')}${p.condition ? `, condition: ${p.condition}` : ''}, sold by GemStocks TCG and posted Australia-wide with tracking.`;
const inStock = p => p.status !== 'hidden' && p.qty > 0;

function productLd(p, { base, postage }) {
  const ship = p.ship_class === 'letter' ? postage.letter : postage.parcel;
  const total = ship + (p.price_cents >= postage.signature_threshold ? postage.signature_fee : 0);
  return {
    '@type': 'Product', '@id': `${base}${cardPath(p)}#product`, name: p.title, description: about(p), sku: p.id,
    ...(image(p, base) ? { image: [image(p, base)] } : {}),
    ...(game(p) ? { brand: { '@type': 'Brand', name: game(p) } } : {}), category: p.categories.length ? 'Collectible Trading Cards' : 'Collectibles',
    offers: {
      '@type': 'Offer', url: base + cardPath(p), price: (p.price_cents / 100).toFixed(2), priceCurrency: 'AUD',
      availability: 'https://schema.org/' + (inStock(p) ? 'InStock' : 'SoldOut'),
      itemCondition: 'https://schema.org/' + (p.categories.includes('sealed') || p.categories.includes('accessories') ? 'NewCondition' : 'UsedCondition'),
      seller: { '@id': base + '#store' },
      shippingDetails: { '@type': 'OfferShippingDetails', shippingRate: { '@type': 'MonetaryAmount', value: (total / 100).toFixed(2), currency: 'AUD' }, shippingDestination: { '@type': 'DefinedRegion', addressCountry: 'AU' } }
    }
  };
}
// Ratings are deliberately left out: Google does not allow marking up ratings collected on other sites.
const storeLd = ({ base, payments }) => ({
  '@type': 'OnlineStore', '@id': base + '#store', name: 'GemStocks TCG', alternateName: 'gemstocks.tcg', url: base,
  description: 'Independent Australian trading card seller: Pokémon and One Piece singles, PSA graded slabs, sealed product and display cases.',
  areaServed: { '@type': 'Country', name: 'Australia' }, currenciesAccepted: 'AUD', paymentAccepted: payments.join(', '),
  knowsAbout: ['Pokémon TCG', 'One Piece Card Game', 'PSA graded cards', 'Sealed booster boxes'], sameAs: [EBAY, FACEBOOK]
});

const faq = ({ payments, postage }) => [
  ['What does GemStocks TCG sell?', 'Pokémon and One Piece single cards, PSA graded slabs, sealed products such as Elite Trainer Boxes and booster boxes, and acrylic display cases.'],
  ['Where does GemStocks TCG post to?', 'Anywhere in Australia, with tracking. Orders are packed and posted by the owner.'],
  ['How much is postage?', `Tracked letters for single cards are ${money(postage.letter)} and tracked parcels for slabs and sealed product are ${money(postage.parcel)}. Express is ${money(postage.express_extra)} extra, and orders of ${money(postage.signature_threshold)} or more add ${money(postage.signature_fee)} for signature on delivery.`],
  ...(payments.length ? [['How can I pay?', `You can pay with ${list(payments)}. Limits set by each provider may apply.`]] : []),
  ['Will I get the exact card in the photo?', 'Yes. Each listing photo shows the exact item you receive.'],
  ['Can I ask for a card that is not listed?', 'Yes. Message GemStocks on Facebook with the card you are looking for.']
];

const robotsMeta = preview => preview ? '<meta name="robots" content="noindex">' : '<meta name="robots" content="index,follow,max-image-preview:large">';
const social = (title, desc, url, img, type) => `<link rel="canonical" href="${esc(url)}">
<meta property="og:site_name" content="GemStocks TCG">
<meta property="og:locale" content="en_AU">
<meta property="og:type" content="${type}">
<meta property="og:url" content="${esc(url)}">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
${img ? `<meta property="og:image" content="${esc(img)}">\n` : ''}<meta name="twitter:card" content="summary_large_image">`;

export function renderHome(html, products, opts) {
  const live = products.filter(inStock), { base, preview } = opts, qa = faq(opts);
  const top = [...live].filter(p => p.images[0]).sort((a, b) => b.price_cents - a.price_cents)[0];
  const graph = {
    '@context': 'https://schema.org', '@graph': [
      storeLd(opts),
      { '@type': 'WebSite', '@id': base + '#website', url: base, name: 'GemStocks TCG', inLanguage: 'en-AU', publisher: { '@id': base + '#store' } },
      { '@type': 'ItemList', name: 'Cards in stock', numberOfItems: live.length, itemListElement: live.map((p, i) => ({ '@type': 'ListItem', position: i + 1, item: productLd(p, opts) })) },
      { '@type': 'FAQPage', mainEntity: qa.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) }
    ]
  };
  const grid = live.map(p => `<article class="prod">
      <div class="ph"><img src="${esc(image(p, base))}" alt="${esc(p.title)}" width="500" height="500" loading="lazy"></div>
      <div class="bd"><h3><a href="${base}${cardPath(p)}">${esc(p.title)}</a></h3><div class="price"><small>AUD</small>${money(p.price_cents)}</div></div></article>`).join('\n');
  const put = (h, mark, v) => h.replace(mark, () => v);
  html = put(html, '<!--SEO-->', `${robotsMeta(preview)}\n${social('GemStocks TCG | Pokémon, One Piece & Graded Cards Australia', 'Pokémon and One Piece singles, PSA slabs and sealed product from a highly rated Australian seller. Secure checkout and tracked postage.', base, top && image(top, base), 'website')}\n<link rel="alternate" type="text/plain" title="Summary for AI assistants" href="${base}llms.txt">\n${ld(graph)}`);
  html = put(html, '<!--GRID-->', grid);
  return put(html, '<!--FAQ-->', qa.map(([q, a]) => `<details><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join('\n'));
}

export function renderCard(p, products, opts) {
  const { base, preview, payments, postage } = opts, url = base + cardPath(p), stock = inStock(p);
  const title = `${p.title.length > 58 ? p.title.slice(0, 57).trimEnd() + '…' : p.title} | GemStocks TCG`;
  const text = about(p), desc = `${money(p.price_cents)} AUD. ${text}`.slice(0, 155);
  const more = products.filter(x => x.id !== p.id && inStock(x) && x.categories.some(c => p.categories.includes(c))).slice(0, 4);
  const rows = [['Game', game(p)], ['Type', kind(p)[0].toUpperCase() + kind(p).slice(1)], ['Condition', p.condition], ['Availability', stock ? (p.qty > 1 ? `${p.qty} in stock` : 'One available') : 'Sold'], ['Postage', `From ${money((p.ship_class === 'letter' ? postage.letter : postage.parcel) + (p.price_cents >= postage.signature_threshold ? postage.signature_fee : 0))}, tracked, Australia-wide`], ['Payment', list(payments)]].filter(r => r[1]);
  const graph = { '@context': 'https://schema.org', '@graph': [storeLd(opts), productLd(p, opts), { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Shop', item: base }, { '@type': 'ListItem', position: 2, name: p.title, item: url }] }] };
  return `<!doctype html>
<html lang="en-AU">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<meta name="theme-color" content="#0d1014">
${robotsMeta(preview)}
${social(title, desc, url, image(p, base), 'product')}
${ld(graph)}
<style>
:root{--ink:#0d1014;--paper:#f6f4ef;--card:#fff;--line:#e4e0d6;--text:#14181d;--muted:#5d6570;--gem:#45e0b8;--gem-deep:#0a7a61;--font:system-ui,-apple-system,"Segoe UI Variable Display","Segoe UI",sans-serif}
*{box-sizing:border-box}body{margin:0;font-family:var(--font);color:var(--text);background:var(--paper);line-height:1.55}
.wrap{max-width:1080px;margin:0 auto;padding:0 clamp(16px,4vw,40px)}
header{background:var(--ink)}header .wrap{display:flex;align-items:center;justify-content:space-between;min-height:68px}
header a{color:#fff;text-decoration:none;font-weight:700}header .logo{font-weight:800;font-size:1.3rem;letter-spacing:-.03em}header .logo span{color:var(--gem)}
.pre{background:var(--gem);color:#04241c;text-align:center;font-weight:700;font-size:.85rem;padding:9px 16px}
.crumb{margin:24px 0;font-size:.9rem;color:var(--muted)}.crumb a{color:inherit}
.main{display:grid;grid-template-columns:1fr 1fr;gap:clamp(24px,5vw,56px);padding-bottom:56px}.main>*{min-width:0}
.main img{width:100%;height:auto;aspect-ratio:1;object-fit:cover;border-radius:18px;background:#eceae4}
h1{font-size:clamp(1.6rem,3.6vw,2.4rem);line-height:1.15;letter-spacing:-.02em;margin:0 0 14px;font-weight:800;overflow-wrap:anywhere}
.price{font-size:2rem;font-weight:800;letter-spacing:-.02em;margin:0 0 20px}.price small{font-size:.85rem;color:var(--muted);letter-spacing:0}
.btn{display:flex;align-items:center;justify-content:center;min-height:52px;border-radius:999px;background:var(--ink);color:#fff;font-weight:800;text-decoration:none;padding:0 26px}
dl{margin:24px 0;border-top:1px solid var(--line)}dl div{display:grid;grid-template-columns:110px 1fr;gap:12px;padding:10px 0;border-bottom:1px solid var(--line)}dt{color:var(--muted);font-weight:600}dd{margin:0;font-weight:600}
.desc{white-space:pre-line}h2{font-size:1.5rem;letter-spacing:-.02em;margin:0 0 18px}
.more{display:grid;grid-template-columns:repeat(4,1fr);gap:16px;padding-bottom:64px}.more a{background:var(--card);border:1px solid var(--line);border-radius:14px;overflow:hidden;text-decoration:none;color:inherit;font-weight:700;font-size:.9rem;line-height:1.35}.more img{width:100%;aspect-ratio:1;object-fit:cover;display:block}.more span{display:block;padding:12px}
:focus-visible{outline:3px solid var(--gem-deep);outline-offset:3px}
@media(max-width:760px){.main{grid-template-columns:1fr}.more{grid-template-columns:1fr 1fr}}
</style>
</head>
<body>
${preview ? '<div class="pre">Preview store · no payment is taken</div>' : ''}
<header><div class="wrap"><a class="logo" href="${base}">GemStocks<span>.tcg</span></a><a href="${base}#shop">All cards</a></div></header>
<main class="wrap">
<nav class="crumb" aria-label="Breadcrumb"><a href="${base}#shop">Shop</a> / ${esc(p.title)}</nav>
<div class="main">
<div>${p.images.map((_, i) => `<img src="${esc(image({ images: [p.images[i]] }, base))}" alt="${esc(p.title)}${i ? `, photo ${i + 1}` : ''}" width="500" height="500"${i ? ' loading="lazy" style="margin-top:12px"' : ' fetchpriority="high"'}>`).join('')}</div>
<div><h1>${esc(p.title)}</h1><p class="price">${money(p.price_cents)} <small>AUD</small></p>
${stock ? `<a class="btn" href="${base}?add=${encodeURIComponent(p.id)}" rel="nofollow">Add to cart</a>` : `<a class="btn" href="${base}#shop">Sold. See what is in stock</a>`}
<dl>${rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>
<p class="desc">${esc(text)}</p></div></div>
${more.length ? `<h2>More like this</h2><div class="more">${more.map(x => `<a href="${base}${cardPath(x)}"><img src="${esc(image(x, base))}" alt="" width="300" height="300" loading="lazy"><span>${esc(x.title)}<br>${money(x.price_cents)}</span></a>`).join('')}</div>` : ''}
</main>
</body>
</html>`;
}

export function llmsTxt(products, opts) {
  const live = products.filter(inStock), { base, preview } = opts;
  const line = p => `- [${p.title}](${base}${cardPath(p)}): ${money(p.price_cents)} AUD${p.condition ? `, ${p.condition}` : ''}`;
  const group = (name, c) => { const g = live.filter(p => p.categories.includes(c)); return g.length ? `## ${name}\n\n${g.map(line).join('\n')}\n\n` : ''; };
  return `# GemStocks TCG\n\n> Independent Australian trading card store selling Pokémon and One Piece singles, PSA graded slabs, sealed product and display cases. Prices are in Australian dollars. Posts Australia-wide with tracking.\n\n${preview ? 'This is a preview of the store. Checkout is simulated and orders are not real.\n\n' : ''}${faq(opts).map(([q, a]) => `**${q}** ${a}`).join('\n\n')}\n\n${group('Graded cards', 'graded')}${group('Single cards', 'singles')}${group('Sealed product', 'sealed')}${group('Accessories', 'accessories')}${live.some(p => !p.categories.length) ? `## Other collectibles\n\n${live.filter(p => !p.categories.length).map(line).join('\n')}\n\n` : ''}## Seller profiles\n\n- [eBay store](${EBAY}): 98.6% positive feedback\n- [Facebook Marketplace](${FACEBOOK}): 4.9 out of 5 from 33 ratings\n`;
}

export const sitemap = (products, { base }) => `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url><loc>${esc(base)}</loc></url>
${products.filter(inStock).map(p => `<url><loc>${esc(base + cardPath(p))}</loc>${p.updated_at ? `<lastmod>${new Date(p.updated_at * 1000).toISOString().slice(0, 10)}</lastmod>` : ''}</url>`).join('\n')}
</urlset>
`;

// "*" already covers every AI crawler (GPTBot, OAI-SearchBot, ClaudeBot, PerplexityBot, Google-Extended and so on).
export const robots = ({ base }) => `# Search engines and AI assistants are welcome.\nUser-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\n\nSitemap: ${base}sitemap.xml\n`;

// Product feed in the format Facebook Commerce Manager (and Google Merchant Center) can fetch on a schedule.
export function feedCsv(products, { base }) {
  const cell = v => `"${String(v).replace(/"/g, '""').replace(/[\r\n]+/g, ' ')}"`;
  const rows = products.filter(p => p.status !== 'hidden' && p.images[0]).map(p => [p.id, p.title, about(p), p.qty > 0 ? 'in stock' : 'out of stock',
    p.categories.includes('sealed') || p.categories.includes('accessories') ? 'new' : 'used', (p.price_cents / 100).toFixed(2) + ' AUD', base + cardPath(p), image(p, base), game(p) || 'GemStocks TCG', Math.max(0, p.qty)]);
  return [['id', 'title', 'description', 'availability', 'condition', 'price', 'link', 'image_link', 'brand', 'quantity_to_sell_on_facebook'], ...rows].map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';
}
