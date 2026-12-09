# Peel It bench

End-to-end checks that run the real extension in Chrome against a local test shop.

```
npm run build
node bench/test-site.cjs &          # serves :8765 (shop) and :8766 (cross-origin iframe)
node bench/e2e-ui.mjs               # onboarding, settings, panel, Combined + peel, Design scan
node bench/e2e-debug.mjs debug      # Debug mode: causes, console, screenshots, bug report
```

Screenshots and downloaded files land in `/tmp/peel-shots`. Set `CHROME` to a Chrome for Testing binary
(branded Chrome no longer loads unpacked extensions from the command line).

The test shop is seeded with the bugs Debug mode must catch: a 500 on `POST /api/cart`, the
`TypeError` it causes, a cross-origin iframe call, a Bearer token from `/api/login`, a GraphQL
operation and polling.

## Real-site pass (before the Web Store)

Run each mode by hand on these and file what breaks: github.com, vercel.com, stripe.com, linear.app,
airbnb.com, youtube.com (shadow DOM), reddit.com, notion.so, figma.com (canvas), x.com, amazon.com,
shopify.com store, a Next.js app, a Vue app, an Angular app, a Webflow site, Google Docs (iframes),
Gmail, a WordPress blog, your own localhost app.
