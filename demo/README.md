# Practice shop

A static page for trying Peel It safely: peel a card, record a search and a failing
"Add to cart" (a deliberate bug), or scan the page with Design.

It needs a web address, because browser extensions cannot run on local files by
default. Publish this folder with GitHub Pages (Settings > Pages > deploy from the
`demo` folder) or any static host, then put the URL in
`src/onboarding/main.ts` (`DEMO_URL`) so onboarding offers it.
