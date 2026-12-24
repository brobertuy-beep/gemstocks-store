/* Reads the CSV that Collectr PRO emails when you export a portfolio, and works out what it means for the shop.
   Collectr has no photos in its export and no way for a shop to write back to it. */
(function () {
  function parseCsv(text) {
    text = text.replace(/^\uFEFF/, '');
    const first = text.split(/\r?\n/, 1)[0], sep = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
    const rows = []; let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; }
      else if (c === '"' && !cell) quoted = true;
      else if (c === sep) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += c;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows.filter(r => r.some(x => x.trim()));
  }

  const num = s => { const n = parseFloat(String(s || '').replace(/[^0-9.\-]/g, '')); return isFinite(n) ? n : 0; };
  const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const SEALED = /booster|\bbox\b|bundle|elite trainer|\betb\b|\btin\b|\bpack\b|\bdeck\b|collection|blister|\bcase\b/i;

  function read(text) {
    const [head, ...lines] = parseCsv(text);
    const h = (head || []).map(x => x.trim().toLowerCase()), at = (...names) => h.findIndex(x => names.some(n => x === n || (n.endsWith('*') && x.startsWith(n.slice(0, -1)))));
    const col = { portfolio: at('portfolio name'), game: at('category', 'game'), set: at('set'), name: at('product name'), number: at('card number'), variance: at('variance'), grade: at('grade'), condition: at('card condition'), qty: at('quantity'), market: at('market price*'), override: at('price override') };
    if (col.name < 0 || col.qty < 0) throw new Error('That does not look like a Collectr export. It should have “Product Name” and “Quantity” columns.');
    return lines.map(l => {
      const v = k => col[k] < 0 ? '' : (l[col[k]] || '').trim();
      const number = v('number'), grade = /^(ungraded|raw|none|-)?$/i.test(v('grade')) ? '' : v('grade').replace(/(\d)\.0\b/, '$1');
      let name = v('name'); if (number) name = name.replace(new RegExp('\\s*\\(' + number.replace(/[^\w]/g, '\\$&') + '\\)$'), '');
      const kind = grade ? 'graded' : !number && SEALED.test(name) ? 'sealed' : 'singles';
      const g = norm(v('game')), game = /pokemon/.test(g) ? 'pokemon' : /one piece/.test(g) ? 'onepiece' : /lorcana/.test(g) ? 'lorcana' : '';
      const variant = /^(normal|holofoil|foil|)$/i.test(v('variance')) ? '' : v('variance');
      const set = v('set').replace(/^[A-Z0-9]{1,6}:\s*/, '');
      const has = x => norm(name).includes(norm(x));
      const parts = [grade, name, number && !has(number) ? number : '', set && !has(set) ? set : '', variant].filter(Boolean);
      while (parts.join(' ').length > 80 && parts.length > 2) parts.pop();
      return {
        key: [v('game'), v('set'), v('name'), number, v('variance'), v('grade'), v('condition')].map(norm).join('|').slice(0, 300),
        portfolio: v('portfolio'), name, number, kind, qty: Math.max(0, Math.floor(num(v('qty')))), price: num(v('override')) > 0 ? num(v('override')) : num(v('market')),
        title: parts.join(' ').slice(0, 80), categories: [kind, game].filter(Boolean),
        condition: grade || (kind === 'sealed' ? 'Sealed' : v('condition')), ship_class: kind === 'singles' ? 'letter' : 'parcel'
      };
    }).filter(r => r.name);
  }

  const words = s => norm(s).replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length > 2);
  function lookalike(r, products) {
    const w = words(r.name); if (!w.length) return null;
    return products.find(p => {
      if (p.categories.includes('graded') !== (r.kind === 'graded')) return false;
      const t = norm(p.title), tw = words(p.title), share = w.filter(x => tw.includes(x)).length / w.length;
      if (r.number) return new RegExp('(^|[^a-z0-9])' + norm(r.number).replace(/[^\w]/g, '\\$&') + '($|[^a-z0-9])').test(t) && share > 0;
      return p.categories.includes(r.kind) && share >= 0.75;
    }) || null;
  }

  // New stock added in Collectr is added here. Otherwise the lower number wins, so a sale is never undone by an old export.
  const target = (shop, last, now) => now > last ? shop + now - last : Math.min(shop, now);

  function plan(all, portfolio, products) {
    const merged = new Map();
    for (const r of all) if (!portfolio || r.portfolio === portfolio) { const m = merged.get(r.key); if (m) m.qty += r.qty; else merged.set(r.key, { ...r }); }
    const linked = new Map(products.filter(p => p.collectr_key).map(p => [p.collectr_key, p])), free = products.filter(p => !p.collectr_key), out = [];
    for (const r of merged.values()) {
      const p = linked.get(r.key);
      if (p) { const to = target(p.qty, p.collectr_qty, r.qty); out.push({ ...r, action: 'stock', product: p, to, change: to !== p.qty, behind: to < r.qty }); continue; }
      if (r.qty < 1) continue;
      const like = lookalike(r, free);
      if (like) { free.splice(free.indexOf(like), 1); out.push({ ...r, action: 'link', product: like }); }
      else out.push({ ...r, action: 'new' });
    }
    const keys = new Set(all.map(r => r.key));
    for (const p of linked.values()) if (p.qty > 0 && !keys.has(p.collectr_key)) out.push({ action: 'gone', key: p.collectr_key, product: p, title: p.title });
    return out;
  }
  window.Collectr = { read, plan, target };
})();
