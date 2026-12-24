# GemStocks TCG shop

Storefront, checkout (card, Afterpay, Zip and PayPal), eBay sync and an admin panel, running on Cloudflare Workers (free tier).

- `public/index.html`: the shop buyers see
- `public/admin/index.html`: the admin panel at `/admin` (add cards, orders, postage)
- `src/worker.js`: the API (products, postage, checkout, orders, photo uploads)
- `src/payments.js`: payment options and PayPal
- `src/ebay.js`: the two-way eBay sync
- `src/render.js`: what search engines and AI assistants read (card pages, structured data, sitemap, llms.txt, product feed)
- `scripts/build-preview.mjs`: builds the GitHub Pages preview into `dist/`
- `schema.sql`, `seed.sql`: database tables and the starting 20 cards

## Run it locally

```bash
npm install
```

```bash
npm run db:local
```

```bash
npm run dev
```

Shop: http://localhost:8787 · Admin: http://localhost:8787/admin

The admin password is `ADMIN_PASSWORD` in `.dev.vars` (copy `.dev.vars.example` if it is missing).
With `DEV_FAKE_PAY=1` and no Stripe or PayPal keys, checkout pretends the buyer paid so the flow can be tested.

## Go live

Needs a Cloudflare account and a Stripe account, both in the shop owner's name.

1. Log in: `npx wrangler login`
2. Create the database: `npx wrangler d1 create gemstocks`, then paste the `database_id` it prints into `wrangler.toml`.
3. Create photo storage: `npx wrangler r2 bucket create gemstocks-images` (R2 must be enabled in the Cloudflare dashboard first).
4. Load the tables and starting cards: `npm run db:remote`
5. Set the secrets, one at a time:
   - `npx wrangler secret put ADMIN_PASSWORD` (long and unique)
   - `npx wrangler secret put SESSION_SECRET` (any long random string)
   - `npx wrangler secret put STRIPE_SECRET_KEY` (start with the `sk_test_...` key)
6. Deploy: `npm run deploy`. It prints the live address.
7. In Stripe, add a webhook pointing at `https://YOUR-ADDRESS/api/stripe/webhook` for the events
   `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`
   and `checkout.session.expired`. Then `npx wrangler secret put STRIPE_WEBHOOK_SECRET` with the `whsec_...` value.
8. Test a purchase with Stripe's test card, then swap `STRIPE_SECRET_KEY` and the webhook for the live ones.

Do not set `DEV_FAKE_PAY` in production. It is ignored anyway once a Stripe or PayPal key is set.

If a database was made before the eBay sync was added, delete it and load it again, or add the new columns in `schema.sql` by hand.

## Payment options

**Card, Afterpay and Zip** all run through Stripe. In Stripe, open Settings > Payment methods and switch on Afterpay and Zip;
Stripe decides whether the account is eligible. If one is not available, set `STRIPE_METHODS` in `wrangler.toml` to leave it out,
for example `"card,zip"`.

**PayPal** is separate, because Stripe only offers PayPal to businesses in Europe. Create an app at
https://developer.paypal.com/dashboard/ with a PayPal business account, then set `PAYPAL_CLIENT_ID` and `PAYPAL_SECRET` with
`npx wrangler secret put`. It uses PayPal's test system until `PAYPAL_ENV = "live"` is set in `wrangler.toml`.

## eBay sync

1. Join https://developer.ebay.com with the seller's eBay account and create a Production key set. eBay asks how the app handles
   account deletion notices before it switches the keys on.
2. Under User Tokens, add a redirect (RuName) whose accepted address is `https://YOUR-ADDRESS/api/ebay/callback`.
3. Set `EBAY_CLIENT_ID`, `EBAY_CLIENT_SECRET` and `EBAY_RUNAME` with `npx wrangler secret put`.
4. In the admin, open eBay & Facebook and tap Connect eBay.

Every 10 minutes: new fixed-price eBay listings are added to the shop with all their photos and the description, price changes are
copied, cards sold or ended on eBay come off the shop, and shop sales
lower or end the eBay listing. eBay is also checked just before each checkout. Auctions are skipped. Titles are not synced
after the first import. If a card is given its own price in the shop, eBay price changes leave it alone. Listings that eBay does not file
under trading cards wait in the admin for approval. Up to 8 new listings come in per check, so a big store fills up over a few checks. To list cards on eBay from the admin, fill in the business policy numbers on the same page.

## Collectr

Collectr has no public way for a shop to connect to it, so cards come across as a file. It needs Collectr PRO.

1. Keep cards for sale in their own Collectr portfolio, for example "For sale", with the currency set to AUD.
2. In Collectr: Portfolio > menu > Export. Collectr emails a CSV.
3. In the admin, open Collectr and choose the file. New cards arrive hidden, because the file has no photos.
4. Add a photo and tap Publish everywhere: it goes in the shop and on eBay, and the Facebook text is ready to paste.

Import again whenever stock changes; cards are matched, not duplicated. Stock added in Collectr is added here, and otherwise the
lower number wins, so an old export cannot bring back a sold card. The shop cannot write to Collectr, so the import lists what to
lower there. List each card on eBay from one place only, or it could be listed twice.

## Facebook Marketplace

Facebook has no public way for a website to manage a personal Marketplace profile. The admin has a checklist of what to post and what to
take down. For an automatic option, set up a Facebook business page with a Commerce Manager catalogue and give it the feed at
`https://YOUR-ADDRESS/feeds/products.csv`.

## Search engines and AI assistants

Every card gets its own page, and the shop publishes `/sitemap.xml`, `/robots.txt` and `/llms.txt`. Once it is live on its own domain, set
`SITE_URL` in `wrangler.toml` and submit the sitemap in Google Search Console and Bing Webmaster Tools.
The GitHub Pages preview is marked noindex on purpose.

## Update the preview

`npm run build:preview`, then copy `dist/` to the `gh-pages` branch.

## How stock works

When a buyer starts checkout, their cards are held for about 30 minutes. If they pay, the order appears under
Orders. If they back out or the time runs out, the cards go back on sale. Cards sold on Facebook, or on
eBay before it is connected, still need "Mark sold" pressed in the admin.
