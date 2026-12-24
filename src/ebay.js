// Two-way eBay sync, using eBay's Trading API because it also handles listings made by hand on the eBay site.
//   Pull: new eBay listings are added to the shop with all their photos; price changes are copied; cards sold or
//   ended on eBay come off the shop. Anything eBay does not file under trading cards waits for approval.
//   Push: a sale or stock change in the shop is queued as a job that lowers or ends the eBay listing.
// Quantities are applied as changes (deltas), so a sale on each side at the same time is counted twice, not lost.

const now = () => Math.floor(Date.now() / 1000);
const SCOPE = 'https://api.ebay.com/oauth/api_scope';
const SETTLE = 900; // eBay's lists can lag behind a change we just made, so ignore increases for 15 minutes
const MAX_ATTEMPTS = 8;
const DETAILS_PER_RUN = 8; // each new or not yet filled-in listing needs its own eBay call; the rest wait for the next run

const hosts = env => env.EBAY_ENV === 'sandbox'
  ? { api: 'https://api.sandbox.ebay.com', auth: 'https://auth.sandbox.ebay.com' }
  : { api: 'https://api.ebay.com', auth: 'https://auth.ebay.com' };
const apiBase = env => env.EBAY_API_BASE || hosts(env).api;

export const configured = env => !!(env.EBAY_CLIENT_ID && env.EBAY_CLIENT_SECRET && env.EBAY_RUNAME);

export async function getSetting(env, key, fallback) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key=?1').bind(key).first();
  try { return row ? JSON.parse(row.value) : fallback; } catch { return fallback; }
}
export const putSetting = (env, key, v) => env.DB.prepare('INSERT INTO settings (key,value) VALUES (?1,?2) ON CONFLICT(key) DO UPDATE SET value=?2').bind(key, JSON.stringify(v)).run();

export async function log(env, message) {
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sync_log (at,message) VALUES (?1,?2)').bind(now(), String(message).slice(0, 400)),
    env.DB.prepare('DELETE FROM sync_log WHERE id NOT IN (SELECT id FROM sync_log ORDER BY id DESC LIMIT 100)')
  ]);
}

/* ---------------- sign-in ---------------- */

export const connectUrl = (env, state) => `${hosts(env).auth}/oauth2/authorize?` + new URLSearchParams({ client_id: env.EBAY_CLIENT_ID, redirect_uri: env.EBAY_RUNAME, response_type: 'code', scope: SCOPE, state });

async function tokenCall(env, params) {
  const r = await fetch(apiBase(env) + '/identity/v1/oauth2/token', {
    method: 'POST', headers: { authorization: 'Basic ' + btoa(`${env.EBAY_CLIENT_ID}:${env.EBAY_CLIENT_SECRET}`), 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params)
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('eBay sign-in: ' + (d.error_description || r.status));
  return d;
}
export async function connect(env, code) {
  const d = await tokenCall(env, { grant_type: 'authorization_code', code, redirect_uri: env.EBAY_RUNAME });
  await putSetting(env, 'ebay_token', { refresh: d.refresh_token, access: d.access_token, exp: now() + d.expires_in - 120 });
}
async function accessToken(env) {
  const t = await getSetting(env, 'ebay_token', null);
  if (!t) throw new Error('eBay is not connected');
  if (t.access && t.exp > now()) return t.access;
  const d = await tokenCall(env, { grant_type: 'refresh_token', refresh_token: t.refresh, scope: SCOPE });
  await putSetting(env, 'ebay_token', { ...t, access: d.access_token, exp: now() + d.expires_in - 120 });
  return d.access_token;
}
export const connected = async env => configured(env) && !!(await getSetting(env, 'ebay_token', null));

/* ---------------- Trading API ---------------- */

const xe = s => String(s ?? '').replace(/[<>&"']/g, m => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[m]));
const xd = s => s.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1').replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
const blocks = (x, t) => [...x.matchAll(new RegExp(`<${t}(?:\\s[^>]*)?>([\\s\\S]*?)</${t}>`, 'g'))].map(m => m[1]);
const val = (x, t) => { const b = blocks(x, t)[0]; return b === undefined ? '' : xd(b.trim()); };

async function trading(env, call, inner) {
  const r = await fetch(apiBase(env) + '/ws/api.dll', {
    method: 'POST',
    headers: { 'content-type': 'text/xml', 'X-EBAY-API-CALL-NAME': call, 'X-EBAY-API-SITEID': '15', 'X-EBAY-API-COMPATIBILITY-LEVEL': '1395', 'X-EBAY-API-IAF-TOKEN': await accessToken(env) },
    body: `<?xml version="1.0" encoding="utf-8"?><${call}Request xmlns="urn:ebay:apis:eBLBaseComponents"><ErrorLanguage>en_AU</ErrorLanguage>${inner}</${call}Request>`
  });
  const x = await r.text(), ack = val(x, 'Ack');
  if (ack !== 'Success' && ack !== 'Warning') {
    const errs = blocks(x, 'Errors').filter(e => val(e, 'SeverityCode') !== 'Warning');
    throw Object.assign(new Error(`eBay ${call}: ` + (errs.map(e => val(e, 'LongMessage') || val(e, 'ShortMessage')).join(' ') || `HTTP ${r.status}`)), { codes: errs.map(e => val(e, 'ErrorCode')) });
  }
  return x;
}

async function itemStock(env, itemId) {
  const x = await trading(env, 'GetItem', `<ItemID>${xe(itemId)}</ItemID>`);
  const active = val(x, 'ListingStatus') === 'Active';
  return { active, qty: active ? Math.max(0, Number(val(x, 'Quantity')) - Number(val(x, 'QuantitySold') || 0)) : 0 };
}

// Photos, description and eBay category of one listing.
async function itemDetails(env, itemId) {
  const x = await trading(env, 'GetItem', `<ItemID>${xe(itemId)}</ItemID><DetailLevel>ReturnAll</DetailLevel>`);
  const photos = blocks(blocks(x, 'PictureDetails')[0] || '', 'PictureURL').map(u => bigPhoto(xd(u.trim()))).filter(u => u.startsWith('https://') && u.length < 500);
  return { photos: [...new Set(photos)].slice(0, 8), description: plainText(val(x, 'Description')), category: val(blocks(x, 'PrimaryCategory')[0] || '', 'CategoryName') };
}
export function plainText(html) {
  return xd(html.replace(/<(script|style|head|title)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, '').replace(/\s+/g, ' ').replace(/<(br|\/p|\/div|\/li|\/h\d|\/tr)\b[^>]*>/gi, '\n').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' '))
    .replace(/[ \t\u00a0]+/g, ' ').replace(/ ?\n ?/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, 4000);
}
const isCard = category => /collectible card|trading card|\bCCG\b/i.test(category);

async function activeListings(env) {
  const out = []; let page = 1, pages = 1;
  do {
    const x = await trading(env, 'GetMyeBaySelling', `<ActiveList><Include>true</Include><Pagination><EntriesPerPage>200</EntriesPerPage><PageNumber>${page}</PageNumber></Pagination></ActiveList><DetailLevel>ReturnAll</DetailLevel>`);
    const a = blocks(x, 'ActiveList')[0] || '';
    pages = Number(val(a, 'TotalNumberOfPages')) || 1;
    for (const i of blocks(a, 'Item')) {
      if (val(i, 'ListingType') === 'Chinese') continue; // auctions cannot be sold at a fixed price
      out.push({ id: val(i, 'ItemID'), title: val(i, 'Title'), price: Math.round(Number(val(i, 'CurrentPrice') || val(i, 'BuyItNowPrice')) * 100), qty: Number(val(i, 'QuantityAvailable') || val(i, 'Quantity') || 0), pic: bigPhoto(val(i, 'GalleryURL')), url: val(i, 'ViewItemURL') });
    }
  } while (page++ < pages);
  return out;
}
const bigPhoto = u => { const m = /\/(?:z|g)\/([^/]+)\//.exec(u); return m ? `https://i.ebayimg.com/images/g/${m[1]}/s-l500.jpg` : u.replace(/^http:/, 'https:'); };

export function guessCategories(t) {
  const c = [];
  if (/pok[eé]mon|\bpsa\b.*vstar|\bex\b.*\d+\/\d+/i.test(t)) c.push('pokemon');
  else if (/one piece|\b(OP|EB|ST)\d{2}-\d{3}\b/i.test(t)) c.push('onepiece');
  else if (/lorcana/i.test(t)) c.push('lorcana');
  if (/\b(PSA|BGS|CGC|SGC|TAG|CGA)\s*\d/i.test(t)) c.push('graded');
  else if (/acrylic case|sleeve|toploader|binder|playmat/i.test(t) && !/booster box/i.test(t)) return ['accessories'];
  else if (/\b(booster|elite trainer|etb|bundle|collection box|poster collection|tin|blister)\b/i.test(t)) c.push('sealed');
  else c.push('singles');
  return c;
}

/* ---------------- pull ---------------- */

export async function pull(env) {
  const { results: before } = await env.DB.prepare("SELECT id,title,price_cents,images,ebay_item_id,ebay_qty,ebay_price_cents,ebay_details,ebay_pushed_at,ebay_state FROM products WHERE ebay_item_id!=''").all();
  const listings = await activeListings(env);
  const { results: busy } = await env.DB.prepare("SELECT DISTINCT product_id FROM jobs WHERE status!='done'").all();
  const waiting = new Set(busy.map(b => b.product_id)), known = new Map(before.map(p => [p.ebay_item_id, p])), seen = new Set(listings.map(l => l.id));
  const linked = before.filter(p => p.ebay_state === 'listed');
  if (!listings.length && linked.length) throw new Error('eBay returned no active listings, so nothing was changed. If everything really has sold, mark the cards sold here.');
  const s = await getSetting(env, 'ebay_settings', {});
  const res = { added: 0, sold: 0, changed: 0, prices: 0, held: 0, later: 0 };
  let budget = DETAILS_PER_RUN;

  for (const l of listings) {
    const p = known.get(l.id);
    if (!p) {
      if (!(l.price > 0) || l.qty < 1) continue;
      if (budget < 1) { res.later++; continue; }
      budget--;
      let d;
      try { d = await itemDetails(env, l.id); } catch (e) { console.error('ebay details', l.id, e.message); res.later++; continue; }
      const card = isCard(d.category), hold = !card || !!s.import_hidden, cats = card ? guessCategories(l.title) : [], t = now();
      const photos = d.photos.length ? d.photos : l.pic ? [l.pic] : [];
      const r = await env.DB.prepare("INSERT OR IGNORE INTO products (id,title,price_cents,qty,categories,ship_class,images,status,ebay_url,ebay_item_id,ebay_qty,ebay_state,created_at,updated_at,description,ebay_price_cents,ebay_details,review) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?1,?4,'listed',?10,?10,?11,?3,1,?12)")
        .bind(l.id, l.title.slice(0, 200), l.price, l.qty, JSON.stringify(cats), cats.includes('singles') ? 'letter' : 'parcel', JSON.stringify(photos), hold ? 'hidden' : 'active', l.url.startsWith('https://') ? l.url : `https://www.ebay.com.au/itm/${l.id}`, t, d.description, hold ? 1 : 0).run();
      if (r.meta.changes) { res[hold ? 'held' : 'added']++; await log(env, `${hold ? 'New on eBay, waiting for your OK' : 'Added from eBay'}: ${l.title}`); }
      continue;
    }
    if (p.ebay_state === 'listed' && l.price >= 50 && l.price !== p.ebay_price_cents && await followPrice(env, p, l.price)) res.prices++;
    if (p.ebay_state !== 'listed' || waiting.has(p.id) || l.qty === p.ebay_qty) continue;
    if (l.qty > p.ebay_qty && now() - p.ebay_pushed_at < SETTLE) continue;
    if (await applyDelta(env, p, l.qty, 'listed')) res[l.qty < p.ebay_qty ? 'sold' : 'changed']++;
  }
  for (const p of linked) {
    if (seen.has(p.ebay_item_id) || waiting.has(p.id)) continue;
    if (await applyDelta(env, p, 0, 'ended')) res.sold++;
  }
  // Fill in photos and descriptions for cards that were linked before this was added. Anything he wrote himself is kept.
  for (const p of linked) {
    if (budget < 1) break;
    if (p.ebay_details || !seen.has(p.ebay_item_id)) continue;
    budget--;
    let d;
    try { d = await itemDetails(env, p.ebay_item_id); } catch (e) { console.error('ebay details', p.id, e.message); break; }
    let now1 = []; try { now1 = JSON.parse(p.images); } catch {}
    const swap = d.photos.length > 1 && (!now1.length || (now1.length === 1 && now1[0].startsWith('https://i.ebayimg.com/')));
    await env.DB.prepare("UPDATE products SET images=CASE WHEN images=?2 THEN ?3 ELSE images END, description=CASE WHEN description='' THEN ?4 ELSE description END, ebay_details=1 WHERE id=?1").bind(p.id, p.images, swap ? JSON.stringify(d.photos) : p.images, d.description).run();
  }
  await putSetting(env, 'ebay_last', { at: now(), ...res });
  return res;
}

// Copies an eBay price change, unless he has given the card its own price in the shop.
async function followPrice(env, p, price) {
  const r = await env.DB.prepare('UPDATE products SET price_cents=?2, ebay_price_cents=?2, updated_at=?4 WHERE id=?1 AND price_cents=?3 AND ebay_price_cents=?3').bind(p.id, price, p.ebay_price_cents, now()).run();
  const aud = c => '$' + (c / 100).toFixed(2);
  if (r.meta.changes) { await log(env, `Price changed on eBay, now ${aud(price)}: ${p.title}`); return true; }
  await env.DB.prepare('UPDATE products SET ebay_price_cents=?2 WHERE id=?1').bind(p.id, price).run();
  if (p.ebay_price_cents && p.price_cents !== price) await log(env, `eBay price is now ${aud(price)}, but the shop has its own price so it was left alone: ${p.title}`);
  return false;
}

// Records eBay's new quantity and applies the difference to the shop. Does nothing if another run got there first.
async function applyDelta(env, p, qty, state) {
  const delta = qty - p.ebay_qty;
  const row = await env.DB.prepare('SELECT qty FROM products WHERE id=?1').bind(p.id).first();
  const r = await env.DB.prepare('UPDATE products SET qty=MAX(0,qty+?1), ebay_qty=?2, ebay_state=?3, updated_at=?4 WHERE id=?5 AND ebay_qty=?6 AND ebay_state=\'listed\'').bind(delta, qty, state, now(), p.id, p.ebay_qty).run();
  if (!r.meta.changes) return false;
  if (delta < 0) await log(env, row.qty + delta < 0 ? `CHECK: "${p.title}" may have sold on eBay and in the shop at the same time.` : `Sold or ended on eBay, stock updated: ${p.title}`);
  else if (delta > 0) await log(env, `Stock raised to match eBay: ${p.title}`);
  return true;
}

/* ---------------- push ---------------- */

export async function queueDelta(env, productId, delta) {
  if (!delta) return;
  await env.DB.prepare("INSERT INTO jobs (product_id,delta,status,created_at,updated_at) SELECT id,?2,'queued',?3,?3 FROM products WHERE id=?1 AND ebay_state='listed'").bind(productId, delta, now()).run();
}

export async function runJobs(env) {
  if (!(await connected(env))) return;
  await env.DB.prepare("UPDATE jobs SET status='queued' WHERE status='running' AND updated_at<?1").bind(now() - 600).run();
  const { results } = await env.DB.prepare("SELECT * FROM jobs WHERE status='queued' ORDER BY id LIMIT 20").all();
  for (const j of results) {
    const claim = await env.DB.prepare("UPDATE jobs SET status='running',updated_at=?2 WHERE id=?1 AND status='queued'").bind(j.id, now()).run();
    if (!claim.meta.changes) continue;
    try {
      await pushDelta(env, j);
      await env.DB.prepare("UPDATE jobs SET status='done',error='',updated_at=?2 WHERE id=?1").bind(j.id, now()).run();
    } catch (e) {
      const n = j.attempts + 1;
      await env.DB.prepare('UPDATE jobs SET status=?2,attempts=?3,error=?4,updated_at=?5 WHERE id=?1').bind(j.id, n >= MAX_ATTEMPTS ? 'failed' : 'queued', n, String(e.message).slice(0, 300), now()).run();
      if (n === 1 || n >= MAX_ATTEMPTS) await log(env, `Could not update eBay${n >= MAX_ATTEMPTS ? ', please do it by hand' : ', will retry'}: ${e.message}`);
    }
  }
}

async function pushDelta(env, j) {
  const p = await env.DB.prepare('SELECT * FROM products WHERE id=?1').bind(j.product_id).first();
  if (!p || p.ebay_state !== 'listed') return;
  const live = await itemStock(env, p.ebay_item_id);
  // Count any eBay sale we had not seen yet before applying ours.
  if (live.qty < p.ebay_qty) { await applyDelta(env, p, live.qty, 'listed'); }
  const target = Math.max(0, live.qty + j.delta);
  if (live.active && target < 1) {
    try { await trading(env, 'EndFixedPriceItem', `<ItemID>${xe(p.ebay_item_id)}</ItemID><EndingReason>NotAvailable</EndingReason>`); }
    catch (e) { if (!e.codes?.includes('1047')) throw e; } // 1047: already ended
  } else if (live.active) {
    await trading(env, 'ReviseInventoryStatus', `<InventoryStatus><ItemID>${xe(p.ebay_item_id)}</ItemID><Quantity>${target}</Quantity></InventoryStatus>`);
  }
  const ended = !live.active || target < 1;
  await env.DB.prepare('UPDATE products SET ebay_qty=?2, ebay_state=?3, ebay_pushed_at=?4 WHERE id=?1').bind(p.id, ended ? 0 : target, ended ? 'ended' : 'listed', now()).run();
  await log(env, `${ended ? 'eBay listing ended' : `eBay stock set to ${target}`}: ${p.title}`);
}

// Last check before a buyer pays: has the card just sold on eBay? If eBay can't be reached, checkout carries on.
export async function refreshBeforeCheckout(env, ids) {
  if (!(await connected(env))) return;
  const { results } = await env.DB.prepare(`SELECT * FROM products WHERE ebay_state='listed' AND id IN (${ids.map((_, i) => '?' + (i + 1)).join(',')})`).bind(...ids).all();
  await Promise.all(results.map(async p => {
    try { const s = await itemStock(env, p.ebay_item_id); if (s.qty < p.ebay_qty) await applyDelta(env, p, s.qty, s.active ? 'listed' : 'ended'); }
    catch (e) { console.error('ebay pre-check', p.id, e.message); }
  }));
}

/* ---------------- create a listing ---------------- */

const GRADERS = { PSA: '275010', BGS: '275013', CGC: '275015', SGC: '275016', TAG: '2750115', CGA: '2750120' };
const GRADES = { 10: '275020', 9.5: '275021', 9: '275022', 8.5: '275023', 8: '275024', 7.5: '275025', 7: '275026', 6.5: '275027', 6: '275028', 5.5: '275029', 5: '2750210', 4.5: '2750211', 4: '2750212', 3.5: '2750213', 3: '2750214', 2.5: '2750215', 2: '2750216', 1.5: '2750217', 1: '2750218' };

export async function createListing(env, p, base) {
  const s = await getSetting(env, 'ebay_settings', {}), bad = m => { throw Object.assign(new Error(m), { user: true }); };
  if (p.ebay_state === 'listed') bad('This card is already on eBay');
  if (!s.payment_policy || !s.return_policy || !s.shipping_policy || !s.postcode) bad('Add your eBay policy numbers and postcode in the eBay settings first');
  if (p.qty < 1) bad('This card is out of stock');
  if (p.title.length > 80) bad(`eBay titles can be 80 characters at most. This one is ${p.title.length}.`);
  const pics = p.images.map(u => u.startsWith('/') ? base.replace(/\/$/, '') + u : u).filter(u => u.startsWith('https://'));
  if (!pics.length) bad('Add at least one photo first');
  const c = p.categories, desc = (n, v) => `<ConditionDescriptor><Name>${n}</Name><Value>${v}</Value></ConditionDescriptor>`;
  let category, condition;
  if (c.includes('accessories')) bad('List accessories on eBay by hand. They will link up here on the next sync.');
  if (c.includes('graded')) {
    const g = /\b(PSA|BGS|CGC|SGC|TAG|CGA)\s*(10|\d(?:\.5)?)\b/i.exec(`${p.condition} ${p.title}`);
    if (!g || !GRADES[g[2]]) bad('Put the grade in the condition box, for example "PSA 10"');
    category = '183454'; condition = `<ConditionID>2750</ConditionID><ConditionDescriptors>${desc(27501, GRADERS[g[1].toUpperCase()])}${desc(27502, GRADES[g[2]])}</ConditionDescriptors>`;
  } else if (c.includes('sealed')) { category = '261044'; condition = '<ConditionID>1000</ConditionID>'; }
  else {
    const t = p.condition, grade = /heavily|\bHP\b|poor/i.test(t) ? '400017' : /moderately|\bMP\b/i.test(t) ? '400016' : /lightly|\bLP\b|excellent/i.test(t) ? '400015' : /near mint|\bNM\b|\bmint\b/i.test(t) ? '400010' : '';
    if (!grade) bad('Put the card condition in the condition box: NM, LP, MP or HP');
    category = '183454'; condition = `<ConditionID>4000</ConditionID><ConditionDescriptors>${desc(40001, grade)}</ConditionDescriptors>`;
  }
  const game = c.includes('pokemon') ? 'Pokémon TCG' : c.includes('onepiece') ? 'One Piece CCG' : c.includes('lorcana') ? 'Disney Lorcana' : bad('Pick a game category first');
  // Claim the card so a double tap cannot create two listings.
  const claim = await env.DB.prepare("UPDATE products SET ebay_state='creating',updated_at=?2 WHERE id=?1 AND ebay_state NOT IN ('listed','creating')").bind(p.id, now()).run();
  if (!claim.meta.changes) bad('This card is already being listed');
  let itemId;
  try {
    const x = await trading(env, 'AddFixedPriceItem', `<Item><Title>${xe(p.title)}</Title><Description>${xe(p.description || p.title)}</Description><PrimaryCategory><CategoryID>${category}</CategoryID></PrimaryCategory><StartPrice currencyID="AUD">${(p.price_cents / 100).toFixed(2)}</StartPrice><Quantity>${p.qty}</Quantity>${condition}<ItemSpecifics><NameValueList><Name>Game</Name><Value>${xe(game)}</Value></NameValueList></ItemSpecifics><PictureDetails>${pics.map(u => `<PictureURL>${xe(u)}</PictureURL>`).join('')}</PictureDetails><Country>AU</Country><Currency>AUD</Currency><PostalCode>${xe(s.postcode)}</PostalCode><ListingType>FixedPriceItem</ListingType><ListingDuration>GTC</ListingDuration><SellerProfiles><SellerPaymentProfile><PaymentProfileID>${xe(s.payment_policy)}</PaymentProfileID></SellerPaymentProfile><SellerReturnProfile><ReturnProfileID>${xe(s.return_policy)}</ReturnProfileID></SellerReturnProfile><SellerShippingProfile><ShippingProfileID>${xe(s.shipping_policy)}</ShippingProfileID></SellerShippingProfile></SellerProfiles></Item>`);
    itemId = val(x, 'ItemID');
    if (!itemId) throw new Error('eBay did not return a listing number. Check eBay before trying again.');
  } catch (e) {
    await env.DB.prepare('UPDATE products SET ebay_state=?2 WHERE id=?1').bind(p.id, p.ebay_state).run();
    throw Object.assign(e, { user: true });
  }
  await env.DB.prepare("UPDATE products SET ebay_state='listed',ebay_item_id=?2,ebay_qty=?3,ebay_url=?4,ebay_pushed_at=?5,ebay_price_cents=price_cents,ebay_details=1 WHERE id=?1").bind(p.id, itemId, p.qty, `https://www.ebay.com.au/itm/${itemId}`, now()).run();
  await log(env, `Listed on eBay: ${p.title}`);
  return itemId;
}
