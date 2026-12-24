// Payment options. Card, Afterpay and Zip run through Stripe. PayPal connects directly, because Stripe only
// offers PayPal to businesses in Europe. Limits are in cents and cover the whole order including postage.
const METHODS = {
  card: { label: 'Card', name: 'debit or credit card', stripe: 'card' },
  afterpay: { label: 'Afterpay', name: 'Afterpay', stripe: 'afterpay_clearpay', min: 100, max: 400000 },
  zip: { label: 'Zip', name: 'Zip', stripe: 'zip', min: 100, max: 5000000 },
  paypal: { label: 'PayPal', name: 'PayPal' }
};
export const fakePay = env => env.DEV_FAKE_PAY === '1' && !env.STRIPE_SECRET_KEY && !env.PAYPAL_CLIENT_ID;

export function methods(env) {
  const on = [];
  if (env.STRIPE_SECRET_KEY || fakePay(env)) on.push(...(env.STRIPE_METHODS || 'card,afterpay,zip').split(',').map(s => s.trim()).filter(m => METHODS[m]?.stripe));
  if ((env.PAYPAL_CLIENT_ID && env.PAYPAL_SECRET) || fakePay(env)) on.push('paypal');
  return on.map(id => ({ id, ...METHODS[id] }));
}
export const publicMethods = env => methods(env).map(({ id, label, min, max }) => ({ id, label, min: min || 0, max: max || 0 }));
export const methodNames = env => methods(env).map(m => m.name);

/* ---------------- PayPal Orders v2 ---------------- */

const base = env => env.PAYPAL_API_BASE || (env.PAYPAL_ENV === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com');

async function call(env, method, path, data, requestId) {
  const t = await fetch(base(env) + '/v1/oauth2/token', { method: 'POST', headers: { authorization: 'Basic ' + btoa(`${env.PAYPAL_CLIENT_ID}:${env.PAYPAL_SECRET}`), 'content-type': 'application/x-www-form-urlencoded' }, body: 'grant_type=client_credentials' });
  if (!t.ok) throw new Error('PayPal sign-in failed: ' + t.status);
  const r = await fetch(base(env) + path, { method, headers: { authorization: 'Bearer ' + (await t.json()).access_token, 'content-type': 'application/json', ...(requestId ? { 'paypal-request-id': requestId } : {}) }, body: data ? JSON.stringify(data) : undefined });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error('PayPal: ' + (d.details?.[0]?.description || d.message || r.status)), { issue: d.details?.[0]?.issue });
  return d;
}

export async function paypalCreate(env, { id, lines, subtotal, shipping, returnUrl, cancelUrl }) {
  const amt = c => ({ currency_code: 'AUD', value: (c / 100).toFixed(2) });
  const o = await call(env, 'POST', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{
      reference_id: id, custom_id: id, description: 'GemStocks TCG order ' + id,
      amount: { ...amt(subtotal + shipping), breakdown: { item_total: amt(subtotal), shipping: amt(shipping) } },
      items: lines.map(l => ({ name: l.title.slice(0, 120), sku: l.id, quantity: String(l.qty), category: 'PHYSICAL_GOODS', unit_amount: amt(l.price_cents) }))
    }],
    payment_source: { paypal: { experience_context: { brand_name: 'GemStocks TCG', locale: 'en-AU', shipping_preference: 'GET_FROM_FILE', user_action: 'PAY_NOW', return_url: returnUrl, cancel_url: cancelUrl } } }
  }, id);
  const url = o.links?.find(l => l.rel === 'payer-action' || l.rel === 'approve')?.href;
  if (!url) throw new Error('PayPal did not return a payment page');
  return { ref: o.id, url };
}
export const paypalGet = (env, ref) => call(env, 'GET', '/v2/checkout/orders/' + encodeURIComponent(ref));
export const paypalCapture = (env, ref) => call(env, 'POST', `/v2/checkout/orders/${encodeURIComponent(ref)}/capture`, {}, 'cap-' + ref);
export const paypalState = o => o.purchase_units?.[0]?.payments?.captures?.[0]?.status || o.status;
// Reshapes a PayPal order into the fields the shop already reads from Stripe.
export function paypalBuyer(o) {
  const s = o.purchase_units?.[0]?.shipping, a = s?.address, n = o.payer?.name;
  return {
    customer_details: { email: o.payer?.email_address, name: [n?.given_name, n?.surname].filter(Boolean).join(' ') },
    shipping_details: a ? { name: s.name?.full_name, address: { line1: a.address_line_1, line2: a.address_line_2 || null, city: a.admin_area_2, state: a.admin_area_1, postal_code: a.postal_code, country: a.country_code } } : null
  };
}
