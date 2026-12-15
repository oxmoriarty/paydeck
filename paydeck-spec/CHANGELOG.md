# Changelog

## Unreleased - Direct NGN and EUR token prices from CoinGecko

- Token prices in NGN and EUR now come straight from CoinGecko's `/simple/token_price/solana` instead of being converted from USD, where CoinGecko has the token. The portfolio, token search and mint search use them for the value of a holding and the price text. The USD price, payments, quotes, invoices and eligibility are unchanged.
- Fallback per token: USD price times the `/exchange_rates` rate (also CoinGecko). A failed direct call never hides a token or fails a load. If `/exchange_rates` is down, tokens with a direct price still load.
- New client method `fiatTokenPrices` and `tokenPriceIn` in `src/lib/market/fx.ts`. Decision D-51. Tests in `tests/unit/coingecko-fiat-prices.test.ts`.
- Not verified with the project's key: plan limits, credit cost and cache cadence of this endpoint. The keyless tier accepts one address per call, so there it falls back.

## Unreleased - Press effect on every button

- One shared press effect in `src/app/globals.css`: every `button` and `[role="button"]` scales to 0.98 while pressed, with a 150 ms ease-out transition. Disabled buttons (and `aria-disabled="true"`) do not move. With `prefers-reduced-motion` there is no scale, only a small opacity change.
- Button-styled links opt in with the `press` utility class (same rule): landing page CTAs and nav, Home rows, receipt actions and Solscan icon, back arrows, token list Pay and Receive pills, sales and invoice icon links, wallet rows in login and the picker, nav and tab links, the account link, the logo link, the QR download link, and the sign in links in checkout. Plain inline text links are unchanged.
- `Button` in `src/components/ui.tsx` no longer carries its own `active:scale`, the global rule covers it. No colours, sizes or behaviour changed.

## Unreleased - Faster taps and page changes

- The `/app` layout and each page both called `requireAccount()`, so one navigation made two Supabase Auth `getUser` calls and two rounds of onboarding queries (plus the proxy's own check). `currentUser()` and the onboarding lookup are now wrapped in React `cache`, so they run once per request. Redirects and checks are unchanged.
- The profile and wallet queries in `onboardingState` run in parallel. The result is the same.
- `src/app/app/loading.tsx` shows a skeleton inside the shell right after a tap, instead of nothing until the server render finishes.
- Nav links show a pressed state and a small pulsing dot while the next page loads (`useLinkStatus`). Buttons get a pressed state, and links and buttons use `touch-action: manipulation` to avoid the mobile tap delay.
- The Pay page loads its independent account lookups in parallel.
- Tests in `tests/unit/onboarding-parallel.test.ts`.

## Unreleased - Paydeck logo
- The generic lime square and "Paydeck" text are replaced by the real logo. `public/brand/paydeck-logo.svg` (wallet and word, background removed) and `paydeck-mark.svg` (wallet only) are traced from the uploaded `PaydeckLogo.png`, which stays as the source. Colors are the logo's own (green `#6EA30F`, white letters).
- `src/components/brand-logo.tsx` now exports `BrandImage`, `BrandMarkImage` and `BrandLogo` (`BrandGlyph` and `BrandMark` are gone). Used on the landing page, auth pages, app sidebar (wallet only when collapsed) and the QR badge on Receive. The link keeps `aria-label="Paydeck"` and the 44px tap target.
- Receipt page, PNG and PDF show the logo on a charcoal chip, since the letters are white and the paper is light.

## Unreleased - Scanner is an icon

- The "Scan QR code" button is now a scan icon button (`aria-label="Scan QR code"`, 44px tap target) wherever the scanner appears: the Pay page and Home. On Home it sits in the top right corner of the balance card and opens the same scanner sheet.
- The Scan quick action is removed from the Home action row. Merchants see Pay, Receive, Invoice and Activity (four columns), personal accounts see Pay, Receive and Activity (three columns).
- Scanner behavior (camera, sheet, parsing, paste fallback) is unchanged.

## Unreleased - Remove Openfort, Paydeck wallets and the passkey check (D-50)

- Openfort embedded wallets and the Paydeck passkey check are removed from the app. Openfort live mode requires payment, it was off in production and nobody has a Paydeck wallet. Wallets are connected wallets only.
- Removed: `@openfort/react` and the packages added for it, the `ws` override, the Create a wallet and Connect my wallet choice in onboarding, the Deposit page and its nav, Home and Tokens entries, Export key and the embedded panel in Settings, embedded branches in checkout, refunds and wallet replace, `/api/wallet/embedded/*`, `/api/passkey/**`, `POST /api/refunds/[reference]/submit-signed`, passkey enforcement in payment execute, the passkey reset sweep step, the `embedded` routing hint and wallet platform value, passkey rate limits, audit types and emails, the Openfort CSP hosts and `NEXT_PUBLIC_OPENFORT_*` (env schema, config check, both `.env.example`).
- Kept: all migrations unchanged, no new migration. `wallet_kind` and the passkey tables are unused in the schema. The 48 hour recovery sweep for external wallets is unchanged.
- Docs: D-50 added, D-36 and D-39 to D-43 marked superseded, the other spec files updated.
- Checks: `npm run typecheck` exit 0; `npm run lint` exit 0; `npm test` 131 files passed and 4 skipped, 2031 tests passed and 42 skipped; `npm run build` exit 0; `npm run pg:test` 5 files, 52 tests passed; `npm audit --omit=dev` found 0 vulnerabilities (was 10 low, all through `@openfort/react`). The production build output has no Openfort chunk.

## Unreleased - Invoice card full width in the app shell

- For signed in completed accounts, the invoice card on `/i/<reference>` now spans the full shared page width like Home, Tokens, Activity, Sales and Settings. The invoice details and checkout stay centered inside the card at the same `max-w-xl` width as the Pay page. Transaction details was already full width. The guest standalone page is unchanged.
- Test in `tests/unit/public-pages-shell.test.ts`. Not checked in a browser.

## Unreleased - App shell on the invoice page and Transaction details

- The invoice payment page (`/i/<reference>`) and Transaction details (`/receipt/<reference>`) now render inside the app shell (sidebar, top bar with title and account chip, bottom tab bar, shared page width) when the visitor is signed in with a completed account. Guests and unfinished accounts keep the standalone pages. URLs, checkout, refund and access logic are unchanged. The paper receipt view is not wrapped.
- Extracted the shell data loading into `src/features/shell/account-shell.tsx` (`AccountShell`, `completedAccount`, `SHELL_VIEWPORT`), used by the /app layout and both pages. `pageTitle` returns "Pay invoice" and "Transaction details" for them.
- Tests in `tests/unit/public-pages-shell.test.ts`. Not checked in a browser.

## Unreleased - Refunds for invoice payments only

- Refunds exist only for merchant invoice payments. The Refund button and dialog on Transaction details show only for the recipient, with a merchant account, on a payment that has an invoice, is confirmed and verified, and has a refundable amount (`canOfferRefund` in `src/lib/refunds/eligibility.ts`). Personal accounts never see them. A Normal Pay payment is never refundable, even for a merchant. The Refunds history list still shows for any payment that already has refund records.
- `createRefund` returns 409 `refund_not_allowed` ("Only invoice payments can be refunded.") for a payment with no invoice, so `POST /api/refunds` refuses it. Personal accounts still get 403 `forbidden`.
- New migration `20261231050000_refund_invoice_only.sql` (additive, idempotent, apply after `20261231040000`): `create_refund` raises `refund_not_allowed` when `invoice_id` is null. The app works before it is applied because the server check runs first.
- Tests in `tests/unit/refund-eligibility.test.ts`, `tests/integration/refunds.test.ts` and `tests/integration/refund-invoice-only.test.ts`.

## Unreleased - Wallet picker matches log in buttons

- The guest invoice checkout (`/i/<reference>`, no wallet found) and every other `WalletPicker` use (Pay checkout fallback at Send, refund, Change wallet and recovery in Settings) now show the log in page wallet buttons: full width outlined, order Phantom, Solflare, Backpack, Jupiter Wallet, Trust Wallet, official logo, "Last used" badge, 48px on phones and 44px from 768px.
- Extracted the shared button, logo and label into `src/features/wallet/wallet-buttons.tsx`, used by `LoginWallets` and `WalletPicker`.
- Labels: "Continue with <Wallet>" (deeplink), "Open in <Wallet> app", "Get <Wallet>" (desktop install). Each wallet is one button. Removed the secondary "Open Paydeck inside <Wallet> app instead" link, the per wallet notes and the explanation paragraph. Deeplink, install, catalog and return logic are unchanged.
- Tests in `tests/unit/wallet-picker-style.test.ts`. Not checked in a browser.

## Unreleased - Landing invoice copy

- Invoices section point now reads "Share a link or a QR code. Paydeck users pay with any eligible token. Guests pay in USDC." (was "Payers check out as a guest, with no account."). Assertion added in `tests/unit/landing-page.test.ts`.

## Unreleased - Landing hero fixes

- Fixed the clipped descenders of "y" and "g" in "They get USDC.". Cause: `background-clip: text` paints only the element box, and the headline's `leading-[1.05]` made that box shorter than the glyphs. `.lp-gradient-text` now has `padding-bottom: 0.15em` with a matching negative margin, so line spacing is unchanged. The same class on the step numbers gets the fix too.
- Replaced the hero line "Paying an invoice? Open the link or scan its QR code with your camera." with the `DataAttribution` line. The landing page now shows it in the hero and in the footer (landing page only; other pages keep one).
- Tests in `tests/unit/landing-page.test.ts` and `tests/unit/data-attribution.test.ts`. Not checked in a browser.

## Unreleased - CoinGecko attribution

- One `DataAttribution` component (`src/components/data-attribution.tsx`): official CoinGecko logo plus "Powered by CoinGecko API", linked to coingecko.com/en/api with UTM. The guide lists that wording for price data and for on-chain data, so one line covers both.
- Shown once on the landing footer, Home, Tokens, Activity, Sales, the Pay token picker, Transaction details (only with the estimate) and the receipt page. Receipt PNG and PDF get the text only in small print when a logo is drawn.
- Removed "Values from CoinGecko." in the token picker and "Estimated with CoinGecko rates." on the pay form (now "Estimated with current exchange rates.").
- Tests in `tests/unit/data-attribution.test.ts`. Not checked in a browser.

## Unreleased - Landing page redesign

- New landing page layout in `src/app/page.tsx`: sticky blurred header, hero with gradient headline and example balance card (`HeroMockup`), "Simple by design." cards, "Four steps. That's it." (`#how-it-works`), invoices section, "Built to be trusted with your money." band (`#security`), final call to action and a footer. Brand colors only (lime to sky cyan). Layout follows a reference page the owner supplied; no text, logo or claims were taken from it.
- CSS only motion (`lp-*` in `globals.css`), disabled by `prefers-reduced-motion`. No new dependency, no external fonts or images, still server rendered, still no scanner or camera code.
- Removed the old capabilities and "You stay in control" sections and the Review payment mockup from the page (`PaymentReviewMockup` stays exported but unused). No Terms or Privacy links.
- Tests in `tests/unit/landing-page.test.ts`. Not checked in a browser.

## Unreleased - Home: merchant cards above Tokens, simpler Received line

- For merchant accounts, the Invoices and Sales cards now sit between the balance card (with its action buttons) and the Tokens card, on desktop and phones. Order: balance, Invoices and Sales, Tokens, Recent activity. `HomeTop` takes them as `children`, rendered just before the Tokens card. Personal accounts are unchanged.
- The muted line under the balance now reads "Received 2.28 USDC": two decimals, nearest cent, half up (`usdcTwoDecimals`, the same rule as the Sales Received card). The "(about ..., estimate)" part is gone. It is still hidden by the balance eye toggle.
- Tests in `tests/unit/app-shell.test.ts`. No change to data or other pages. Not checked in a browser.

## Unreleased - One content width on every signed in page

- New `PageContainer` (`src/components/page-container.tsx`, class `mx-auto w-full max-w-6xl px-4 py-4 md:px-8 md:pb-8`) is the single content width. Home, Pay, Receive, Activity, Invoices, Invoice detail, Sales, Tokens, Settings, Deposit and Transaction details (`/receipt/<reference>`) use it, so on desktop they all match the Home cards. Invoices, Invoice detail, Pay and Deposit moved off the narrow `PageShell`; Receive and Settings dropped `max-w-3xl`; Transaction details dropped `max-w-[480px]`.
- Kept narrow inside the container: the Receive QR card (420px, centered), the Pay form (`max-w-xl`, centered in a full width card) and the paper receipt at `/receipt/<reference>/view` (480px). Phones, auth pages, sheets and dialogs are unchanged. `PageShell` is unchanged for the other pages.
- Test: `tests/unit/page-width.test.ts`. Widths only, no change to content or behavior. Not checked in a browser.

## Unreleased - Token logo in the receipt PNG and PDF

- The downloaded receipt PNG and PDF now show the token logo (for example USDC) instead of the letter badge. The file routes resolve the logo URL the same way the receipt page does (`resolveReceiptTokens` with the logo on), then `src/server/receipt/logo.ts` fetches the bytes on the server and passes them to `ImageResponse` as a data URL. The PDF embeds that PNG, so it gets the logo too.
- Limits: https only, hosts from `TOKEN_IMAGE_HOSTS` (CoinGecko), redirects followed by hand (up to 3) with every hop checked again against the allowlist, 2 second timeout, 256 KB cap, only PNG or JPEG (content type and file signature must agree; WebP and SVG are skipped). The request asks for PNG or JPEG. Results are cached in process, 6 hours for a logo and 1 minute for a miss (200 entries at most). On any failure the file keeps the letter badge, so it always renders.
- No change to access rules, rate limits, `Cache-Control` headers or data. No new dependency. Tests added in `tests/unit/receipt-logo.test.ts` and `tests/unit/receipt-files.test.ts`. Not checked against live CoinGecko images, only with a stubbed fetch.

## Unreleased - Receipt redesign: transaction details, paper receipt, image and PDF

- `/receipt/<reference>` is now "Transaction details": back arrow (to Activity when signed in, otherwise browser back or home) and a centered title, a dark hero card with a lime to cyan strip, a type pill (Payment, Invoice payment, Send as is), the main amount, the date and time in the viewer's time zone and a status pill (Successful, Pending, Failed, Expired, Needs review, Underpaid). A rows card shows only what applies: From, To, Paid with, Received, Invoice, Invoice number, Invoice amount, Extra received, Date, Reference and Transaction (copy buttons, middle truncation, Solscan link). Short notices for underpaid invoices and Send as is replace the old long text. A Refunds card appears only when refunds exist. Buttons: View receipt, and Refund (the unchanged RefundPanel in a bottom sheet on phones, a dialog on desktop) or View on Solscan.
- New `/receipt/<reference>/view`: a paper receipt (lime and cyan strip, zigzag edge, wordmark, token and symbol, dashed rows) with Share as image and Share as PDF. Devices that can share files share them, others download `paydeck-receipt-<reference>.png` or `.pdf`.
- New routes `/receipt/<reference>/image` (PNG, `next/og` ImageResponse) and `/receipt/<reference>/pdf` (PDF, `pdf-lib` embedding the PNG). They use the same access function as the page, are rate limited (new `receiptFile` policy, 20 per minute), and send `Cache-Control: private, no-store`. Inter (OFL) is bundled in `src/assets/fonts` for the naira, euro and dollar signs. Times in the files are UTC.
- Added dependency `pdf-lib` 1.17.1. No network fee row: the fee is not part of the stored receipt data. No change to payments, refunds, verification, access rules or data. Not checked in a browser.

## Unreleased - Sales Received card in the preferred currency

- On `/app/sales` the Received card now shows the received total in the account's preferred currency as the main value (symbol, comma grouping, exactly two decimals, for example "₦1,415.11" or "$12.40"), using the same CoinGecko rates as before. A muted second line shows the USDC amount with two decimals ("12.40 USDC"); "+N paid in other tokens" stays. The value never wraps (`whitespace-nowrap`, tabular numbers) and the font size steps down on narrow cards. If rates are missing or stale the main value is the USDC amount with two decimals and the second line says "Rates unavailable".
- Rounding is to the nearest cent, half up (12.345 shows 12.35, 12.344 shows 12.34), not always up, so a merchant is never shown more than was received. The old "About ..." estimate line (which truncated) is replaced. The received USDC under paid invoices in the desktop table also shows two decimals. No change to data, rates logic, invoice totals or other pages. Not checked in a browser.

## Unreleased - Sales stat cards fill the row

- On `/app/sales` the stat cards (Received, Paid, Awaiting Payment, Needs review when shown) now divide the full row equally (`md:grid-flow-col md:auto-cols-fr`), so with the gaps they span exactly the same width as the items card below. The desktop grid was fixed at 4 columns, which left an empty fourth column when only 3 cards showed. On phones the grid stays 2 columns and a lone last card spans both, matching the width of the invoice cards. CSS only, no data or behavior change. Not checked in a browser.

## Unreleased - Sales page redesign (branch redesign-sales)

- `/app/sales` is redesigned: stat cards (Received with estimate and "+N paid in other tokens", Paid, Awaiting Payment, Needs review when above zero), status tabs with counts, a date range select and a search field, a desktop table with status pills and Open and Receipt icon links, and phone cards. Refresh button and New invoice link in the header; phones get a back arrow header. The long note and the definition list are removed. The desktop top bar shows "Sales". Filtering is client side on the 100 loaded invoices. No change to the data query, invoices, payments, auth or APIs. Not checked in a browser.

## Unreleased - Receive page redesign

- `/app/receive` is redesigned: QR card with a center Paydeck badge (QR now error correction level H, still the `/u/<username>` link only), "@username", one short line, a link pill with a copy button, a Share button (Web Share API, copy fallback) and a Download QR link. The long paragraph is removed. Phones get a back arrow header, desktop gets the title "Receive" in the top bar and a centered card. `qrDataUrl` takes an optional error correction level (default M, unchanged for invoices). No payment, auth or API change.

## Unreleased - Settings page redesign (branch redesign-settings)
- `/app/settings` is one page with three cards: Account (Username, Email, Account type with "Switch to Merchant" for personal accounts), Preferences (Currency, Recipient gets as selects) and Wallet (Linked wallet with copy, Change wallet). Phones get a back arrow header and a Log out row. The desktop top bar shows "Settings".
- The two always visible wallet lists (replace and lost wallet recovery) are replaced by one Change wallet button. Its dialog (bottom sheet on phones) asks "Do you still have your current wallet?": "Yes, I have it" runs the existing replace, "No, I lost it" runs the existing recovery. A pending recovery shows "Wallet change pending. Completes on <date>." with Cancel instead. Complete is shown once the wait is over.
- Removed the long explanatory texts on the page. No change to replace, recovery, signatures, email codes, waits, rate limits, deeplink flows, upgrade, preferences or any API. Not checked in a browser.

## Unreleased - Activity counterparty address and token names (branch activity-counterparty-tokens)
- Guest wallets: Activity details show "From: 7xKX...AbCd" or "To: FyqY...EGsR" (first and last 4 characters) when the other side has no Paydeck username, with a "Copy address" button that copies the full address. The button sits outside the row link (desktop: in the Details cell above the row's link overlay; phones: a line under the row link). A username still wins and then no address is shown. Home's Recent activity uses the same name (short address instead of "Guest wallet").
- Other tokens: a Convert to USDC payment from BONK shows "BONK -> USDC", "-546,000 BONK" with the BONK logo, and "<n> USDC received". Symbol, name and decimals of the paying token are now saved with each new payment (Convert to USDC, Send as is and direct USDC). For older payments they are looked up at page load: one CoinGecko token info batch (name, symbol, logo, cached) and one Solana RPC mint inspection (decimals). Saved details win. Jupiter is not used. A failed lookup keeps today's short mint and the USDC amount.
- New migration `20261231040000_activity_counterparty_tokens.sql` (additive, idempotent, apply after `20261231030000`): nullable `payments.input_symbol`, `input_name`, `input_decimals`; `create_payment` stores them; `list_user_payments` returns `counterparty_address` plus the three token fields at the end of each item; trigger `guard_payment_input_token` allows a one time fill and then blocks changes. The existing payment immutability trigger is unchanged. The app works before the migration is applied (the new fields are simply absent). Tested on PGlite and local PostgreSQL only.

## Unreleased - Activity page redesign (branch redesign-activity)
- `/app/activity` is now one "Transactions" card. Desktop: table with DATE, TYPE, DETAILS and RESULT (right aligned, tiny token logo after the amount). Phones: back arrow to Home and centered "Activity" title, rows grouped under TODAY, YESTERDAY and short date headers ("25 MAR"), a round token logo (two overlapping logos for Convert to USDC), title, muted subtitle and right aligned amount. Every row is a full row link to `/receipt/<reference>`. The desktop top bar shows the title "Activity" (`pageTitle`). Empty state "No activity yet.".
- Same records as before (`invoiceStore().activity(user.id, 100)`), no new query and no change to what is included. No "Load more": the data source takes a limit only, so the most recent 100 are shown.
- Type is Sent or Received. Details read "To: @name" or "From: @name", "Guest wallet" when the other side has no username (the row has no address), with " · Invoice <ref>" for invoice payments. Incoming amounts are green, outgoing white. Convert to USDC shows the route (for example "SOL -> USDC"), the token out, and "<n> USDC received" as a muted line; the token out is shown only for SOL and USDC because the row stores no decimals for other paying tokens (then the USDC amount is shown).
- A muted status label appears only when the payment is not confirmed (Pending, Failed, Expired, Needs review, Underpaid), and those amounts are muted.
- Dates are formatted in the browser's time zone: the time (24 hour) for today, a short date otherwise. Logos come from the existing cached CoinGecko resolver, at most 12 distinct mints per page load, with the letter fallback.
- No payment, security, data or API change. Not checked in a browser.

## Unreleased - Pay button on the Tokens page (branch tokens-pay-button)
- Each held, active row on `/app/tokens` has a Pay button linking to `/app/pay?token=<mint>`. Desktop: shown on row hover and keyboard focus within the row, always focusable, always visible where there is no hover. Phones: tap a row to show its Pay button, tap another row to move it, tap again to hide it. No Pay button on inactive rows or "Other tokens" rows.
- Pay reads `token` (strict base58, 32 bytes, else ignored) and, after the usual recipient step, selects that token in the Amount box when it is held and active and passes the existing eligibility check. Otherwise USDC stays and a note says why ("<symbol> can't be used to pay: <reason>."). New pure rules in `src/lib/payments/preselect.ts`.
- Changed: a chosen token that cannot cover the amount now stays chosen with "Not enough <token>. Choose another token." and Review payment disabled. It no longer switches back to USDC (`tokenAfterAmountChange` and its notice removed). Opening the token modal reloads the portfolio so a top up shows.
- Normal Pay only. No change to payments, eligibility rules, verification, providers or APIs. Not checked in a browser.

## Unreleased - Tokens not showing after the Tokens page redesign (branch fix-portfolio-empty)
- Symptom: Home and Tokens showed "No tokens yet." for wallets that hold tokens. Cause (not reproduced against live CoinGecko): the price batch treated a refused request (400, 404, 422 or an unparsable body) as "these addresses are unknown" and split it down to single addresses. If CoinGecko refused every price request, for example because of the added `include_24hr_price_change` parameter, every mint became unknown and the list came back empty without an error.
- Fix: `tokenPrices` asks again without `include_24hr_price_change` when the request carrying it is refused, so the change can never hide a token. If CoinGecko refuses every price request and answers none, `batchSnapshots` now marks all mints failed and the portfolio raises the pricing error (Retry state), not the empty state. `priceText` is optional and left out when it cannot be computed. A change that does not parse is already left out.
- Only a wallet with no spendable tokens shows "No tokens yet.". No payment, wallet or database change.

## Unreleased - Tokens page redesign (branch redesign-tokens-page)
- `/app/tokens` is now a summary card (TOTAL VALUE, amount, value weighted 24 hour change, Pay and Receive pills from 768px, Deposit only where Home shows it) above a card with a "Search your tokens" field and a table (desktop) or list (phones). Phones get a back arrow header with "Tokens". The desktop top bar shows the title "Tokens" and the account chip (`pageTitle` in `src/features/shell/nav.ts`). Home is unchanged.
- 24 hour change per token from CoinGecko only: `include_24hr_price_change=true` on the existing `token_price` batch call, field `data.attributes.h24_price_change_percentage`. No extra call. `/api/tokens` rows gain optional `change24hPct` and `priceText`. The total change is shown only when every listed token has one. Nothing is estimated.
- The search filters the list by name or symbol as you type. When nothing matches (2 or more characters, or a mint), "Other tokens" shows the existing CoinGecko search results as inactive rows. The old "Pay with" selector layout on this page is gone. The token selector in the Pay modal is unchanged.
- No payment, wallet, security or database change. Not checked in a browser or against live CoinGecko.

## Unreleased - Home layout and one way Merchant upgrade (branch home-layout-upgrade)
- Home is one full width column (`max-w-6xl`): balance card, Tokens card, Merchant Invoices and Sales links, then Recent activity (last 4, newest first, same empty state) at the bottom. The right hand Recent activity column is gone.
- Removed the "Accept invoices" card from Home for every account.
- Settings is now the only place to switch Personal to Merchant, shown only for Personal accounts. Business name, then "Switch to Merchant", then a confirmation, "Switch to Merchant? This can't be undone.", with Confirm and Cancel. The request is sent only on Confirm. Merchant accounts see the type and no switch. The upgrade route is unchanged.
- New migration `20261231030000_merchant_one_way.sql` (additive, idempotent, apply after `20261231020000`): trigger `profiles_account_type_one_way` refuses a change of `profiles.account_type` from merchant to personal. The app works before it is applied. Tested on PGlite and local PostgreSQL only.

## Unreleased - Account home and app shell redesign (branch redesign-app-home)
- New shell for every `/app` page (`src/app/app/layout.tsx`, `src/features/shell/`). From 768px: left sidebar (13rem, collapses to a 3.5rem icon rail, choice kept in localStorage) with the logo, Home, Pay, Receive, Activity, Invoices and Sales (merchants), Deposit (only when it was shown before), Settings, and Log out at the bottom; top bar with the page title on Home and an account chip (initials, @username, short wallet address, copy button, links to Settings). Below 768px: fixed bottom tab bar with Home, Pay, Activity, Settings, safe area padding, and `viewport-fit=cover`. Active item uses `aria-current="page"`.
- Logo is one component, `src/components/brand-logo.tsx` (`BrandMark` draws it). The auth pages use it too. Replace the mark there when the real logo arrives.
- Home: balance card (CSS texture in the brand colors, uppercase BALANCE, total of the wallet tokens in the preferred currency from the existing `/api/tokens` portfolio loaded on the client with a skeleton, eye toggle remembered in localStorage, "Received ..." line from the existing received total), four actions (Pay, Receive, Scan, then Deposit, Invoice for merchants or Activity), Tokens card (top 5, links to `/app/tokens`), Recent activity card (last 4). A failed balance shows a dash, "Couldn't load balance" and Retry. Merchants get Invoices and Sales links on Home. Personal accounts keep the Merchant upgrade as a compact card at the bottom.
- Scan opens the existing scanner as a sheet (bottom sheet on phones, centered card from 768px, Escape closes) instead of the inline panel. The scanner logic is unchanged. Pay still uses the inline scanner.
- Removed from Home: the account details list (type, wallet, currency), the text link list, the inline scanner, the Log out button. Settings now shows Account type and has Log out.
- Other `/app` pages are unchanged inside the shell (page height and vertical padding adjusted by `.app-content` CSS).
- No payment, wallet, auth, API or database change. Not checked in a browser.

## Unreleased - Verify email across devices and resume onboarding (branch fix-verify-cross-device)
- Opening the confirmation link on any device now only verifies the email and shows `/auth/verified` ("Email verified", "Go back to Paydeck and tap I've verified.", "Continue here" link to /login). `/auth/confirm` uses a cookie free Supabase client for `signup` and `email` types and revokes the session it creates, so the opening browser is not signed in. Recovery links are unchanged.
- A reused or expired confirmation link shows "This link was already used. If you've verified, go back to Paydeck and tap I've verified, or log in." instead of the login page error. It does not claim the email is verified, so nothing is revealed about any account.
- "I've verified" signs in with the email and the password held in memory since sign up (never stored). "Not verified yet. Open the link in your email first." when Supabase says the email is not confirmed. After a reload the card shows email and password fields and "Continue". The email alone is kept in `sessionStorage`.
- Every login now goes through `/signup?next=`, which opens the step the account stopped at or forwards to the destination. `/login` for a signed in visitor does the same, and `/app` and `/app/tokens` use `requireAccount` so unfinished accounts are redirected server side.
- Not verified with a real mailbox and two devices.

## Unreleased - Redesigned onboarding steps (branch redesign-onboarding-steps)
- Sign up steps 1 to 4 now use the card and bottom sheet frame with a new four-step `OnboardingStepper` (Verify Email, Choose a Username, Account type, Connect wallet) above it. The sign up step has no stepper.
- Verify email: envelope tile, "Check your email", "We sent a link to <email>.", "I've verified", "Resend mail" (new, uses Supabase `auth.resend` with a 60 second wait) and "Cancel" (existing logout). Removed "You cannot connect a wallet until your email is verified.", "Open it to confirm your address." and "Log in instead".
- Choose a username: card style with an @ icon. Removed "People pay you by username. Your wallet address stays out of sight." and the idle hint. Validation and the availability check are unchanged.
- Account type: radio group cards with icons and a selected dot, a short subtitle and a Continue button with a chevron. Card text shortened.
- Connect wallet: reuses the log in wallet buttons (`LoginWallets`, new `purpose` prop, `link` here). Removed both explanatory paragraphs. The embedded wallet choice is unchanged and still off unless enabled.
- `CardShell` gained `header` and `wide` props, `IconTile` was added, `LogoutButton` gained a `label` prop. No onboarding, auth, wallet linking or API logic changed.

## Unreleased - Reset password pages as a card and bottom sheet (branch redesign-reset-pages)
- `/reset-password` and `/reset-password/update` now use a card (centered from 768px, bottom sheet on phones) over the dimmed, blurred page, with the shared auth field and primary button. Added `CardShell`, `IconCircle` and `EmailRow` to `auth-shell.tsx` and a `link` style for `LogoutButton`.
- Removed the success notice and the password hint; the request page shows "Check your email" with the address after sending. Heading is now "Set a new password" and the button "Save password".
- No auth logic or API changed.

## Unreleased - Password reset protections (branch reset-password-protections)
- After a successful password reset the form calls `auth.signOut({ scope: "others" })` right after `updateUser`, which signs out every other session and keeps the current device signed in. A failure is logged and does not block the redirect to `/app`.
- New `POST /api/account/password-changed` emails the signed-in user "Your Paydeck password was changed" with a link to `/reset-password`. Rate limited to 3 per hour per account. The form calls it without waiting for it. When SMTP is not configured the route answers `not_configured`, never "sent".
- No other auth, wallet or payment logic changed.

## Unreleased - Reset and confirmation links work on any device (branch fix-reset-cross-device)
- Cause: reset and sign up emails used the PKCE code flow. The code verifier lives in the browser that requested the email, so a reset requested on a PC and opened on a phone failed with "This link was opened in a different browser."
- New `GET /auth/confirm` verifies `token_hash` and `type` on the server with `verifyOtp` and sets the session on the opening device. Recovery goes to `/reset-password/update`, other types to `/signup` (validated `next`). Type allowlist, token hash shape check, failures go to `/login?error=link`.
- Sign up now sends `emailRedirectTo=/auth/confirm?next=...`. `/auth/callback` is unchanged and still handles links already sent. `/auth/confirm` also exchanges a `code` for emails sent with the old template.
- Needs Supabase dashboard changes (Reset Password and Confirm signup templates, redirect allow-list, Site URL) described in SUPABASE_RUNBOOK.md section 4. The Magic Link template keeps `{{ .Token }}` for the wallet recovery and passkey reset codes.
- Without the template change nothing breaks; links stay same-device only.

## Unreleased - Simpler log in and sign up pages (branch redesign-auth-pages)
- Log in and the first sign up step are redesigned as plain pages: Paydeck wordmark at the top, one narrow centered column, 48px controls on phones and 44px from 768px, visually hidden input labels with placeholders, visible focus rings, dark theme with the existing palette.
- Log in: heading, "Email or username", "Password", "Forgot password?", "Log in", an OR divider, one "Continue with <wallet>" button per wallet (Phantom, Solflare, Backpack, Jupiter Wallet, Trust Wallet) and "New to Paydeck? Create an account". A "Last used" badge marks the wallet remembered on this device.
- Sign up (account step): heading, Email, Password (10+ characters), "Create account", "Already have an account? Log in". The stepper, hint text and other copy are gone from this step.
- Removed text: the wallet sign in sentence, the wallet picker explanations and notes on the log in page, the "At least 10 characters." hint and the stepper on the sign up account step.
- Wallet logos: official files from each wallet's brand kit in `public/brand/wallets/` (Phantom, Solflare, Backpack, Jupiter), or the icon the detected wallet provides. Trust Wallet has no file yet (see the README there).
- No Terms or Privacy line: Paydeck has no such pages.
- Unchanged: Supabase sign in, username sign in, sign up and email verification, password reset, wallet sign in (SIWS), deeplink login, return destinations, rate limits, wallet catalog.
- Not checked in a real browser or on a phone.

## Unreleased - Copy link no longer wipes the invoice success panel (branch fix-invoice-copy-link)
- Cause: the shared Button had no default type, so it acted as a submit button. Copy link sat inside the invoice form, so clicking it submitted the form again with the cleared fields. The server answered "The request is not valid." and the success panel was replaced by that error. No second invoice was created, because the empty fields failed validation and nothing was written.
- The shared Button now defaults to type="button". Real submit buttons already set type="submit".
- The success panel renders outside the form with a "Create another invoice" button. Copy link shows "Copied", or selects the link and shows "Copy the link manually." when the clipboard fails.
- POST /api/invoices now names the invalid field in its 400 message.
- Unchanged: payment, verification and invoice business rules.

## Unreleased - Detect the signing wallet at Review, re-quote at Send for Phantom (branch phantom-route-detect, D-49)
- Review payment now checks, with no popup, which installed wallet already has the account's verified address authorized (the Wallet Standard accounts list only, no connect call). Exactly one match is the signing wallet: it is sent as `signingWallet` and used again at Send. With none or several, the remembered wallet for that address is used, otherwise nothing is sent.
- The order route falls back to the wallet app the account was linked with (`wallets.wallet_standard_name` mapped to a catalog id) when the request has no valid `signingWallet`. Same untrusted, narrowing-only use as D-48. Embedded stays embedded.
- Send checks before any wallet opens (extension connect, deeplink navigation, or signing). If the signer is Phantom and the order's router is `jupiterz`, the wallet is not called. A fresh order with `signingWallet=phantom` replaces the old one (never reused), and the notice "The quote was updated for your wallet. Review it and press Send." is shown. The payer presses Send again. Nothing is signed or submitted automatically, and a fresh order is re-quoted at most once per Review.
- New `verifiedWallet` (public address) config on checkout. The 10 minute post-failure fallback stays.
- Unchanged: verification, message comparison, settlement, tolerance, eligibility, provider boundaries.
- Not tested with a real browser, extension or Phantom wallet.

## Unreleased - Skip JupiterZ for Phantom from the start (branch phantom-skip-jupiterz, D-48)
- Convert to USDC, authenticated invoice swaps and the deeplink return flow now send the wallet id (catalog id or `embedded`) with the order request. For Phantom the server requests the order with `excludeRouters=jupiterz`, so the first Convert is no longer routed to a JupiterZ order that Phantom's added Lighthouse instructions would break. metis, dflow and okx stay eligible.
- The value is untrusted and can only remove one router for the payer's own order. Unknown or missing values keep all routes. The 10 minute post-failure exclusion stays as a fallback for any wallet.
- New info log `jupiter_route_decision` (wallet, jupiterz excluded, reason). No secrets.
- Unchanged: verification, message comparison, settlement, tolerance, eligibility, provider boundaries.
- Not tested with a real Phantom transaction.

## Unreleased - Fix "The swap quote has an invalid expiry" (branch fix-order-expiry)
- Fixed: Review payment with SOL failed with "The swap quote has an invalid expiry. Try again." The most likely cause is a JupiterZ `expireAt` sent as a Unix timestamp, which `Date.parse` cannot read. Jupiter documents `expireAt` only as a string quote expiration timestamp, with no unit.
- `expireAt` now accepts a string or number as Unix seconds or milliseconds (below 1e12 is seconds) or an ISO 8601 string. Values that are not a time are still refused. A quote already past its expiry is requoted up to 2 times, then refused as "The swap quote expired. Try again."
- Fixed: the recipient USDC account check now counts accounts loaded from address lookup tables (v0). Tables are read through the server RPC, reusing the D-47 adapter. A table that cannot be read refuses the order. An ATA absent from static keys and tables is still refused.
- Unchanged: verification, settlement, tolerance, eligibility, provider boundaries and the D-45 JupiterZ rules.
- Not verified against live Jupiter: the real `expireAt` format could not be confirmed.

## Unreleased - Convert to USDC with a Phantom repacked message (branch fix-lut-resolve, D-47)
- Fixed: Convert to USDC (metis) in Phantom's in-app browser was refused with rule `lookup_tables` because Phantom recompiled the v0 message (lookup tables repacked, 2 instructions added) and Paydeck required identical lookup table entries.
- Messages are now compared by effect. Lookup tables are read server side through Paydeck's Solana RPC (confirmed, owner and layout checked, once per table per request) and both messages are resolved to real addresses. Every ordered instruction must keep its program, data, account addresses and flags. No account may gain a signer or writable flag. Additions stay limited to Lighthouse and ComputeBudget within the D-46 caps, using read-only accounts or accounts already in the order.
- An unreadable table, an RPC error or an index out of range refuses the payment with rule `lookup_table_unresolved`. Nothing is sent and the message says nothing was charged. JupiterZ still refuses every change. Direct transfers use the same resolution.
- Added `getAddressLookupTable` to the Solana RPC adapter.
- The refusal diff now names the failed rule at the resolved level, with truncated addresses and no amounts. A repack with no added instruction is logged as `repack_only`.
- The Associated Token Account entry in the logged programs is most likely Jupiter's own idempotent output account creation. An ATA creation added by a wallet is refused.
- Not tested with a real Phantom transaction.

## Unreleased - Wallet signing hardening (branch wallet-signing-hardening, D-46)
- Audited every flow where a user approves something in a wallet (Pay, Send as is, Convert, invoices, guest checkout, Solana Pay, refunds, SIWS, wallet link, replace, recovery) against official wallet docs. See WALLET_SIGNING_AUDIT.md.
- Fixed: a wallet that adds ComputeBudget limit and price instructions (Phantom documents this on every platform) no longer gets "wallet changed the transaction". Accepted when the limit is at most 1,400,000 units and limit times price is at most 5,000,000 lamports, on direct transfers and aggregator swaps. Paydeck adds no budget instructions itself. JupiterZ still refuses every change.
- Fixed: SIWS and other message signing accepts a wallet that wraps the message in the Solana off-chain header. The client sends `signedMessage`. The wrapped text must equal the server text exactly.
- Review follow-up: the ComputeBudget caps apply only to a budget the wallet added or changed, not to one the order carried. The short off-chain layout is no longer accepted. Deeplink sign-in, link and recovery also accept the canonical off-chain wrapped form when only a signature is returned. Control characters are stripped from the wallet name in logs. Added tests for JupiterZ with a budget-only change, recovery with a stored wrapped proof and deeplink sign-in with a wrapping wallet. Only `completeRecovery` reads `proof_message`.
- Kept: a replaced blockhash, another added program, a reordered or edited instruction and version 1 transactions are refused. Nothing is sent and the message says nothing was charged.
- Added: `wallet_signing_refused` log with wallet name, platform, flow and rule (diagnostics only, no secrets).
- Docs: wallet compatibility matrix in AUTH_WALLET.md, device test list in MAINNET_ACCEPTANCE.md, SIWS_DOMAIN must equal the page host.
- Not tested on any real wallet or device. Undocumented wallet behavior cannot be guaranteed. Trust Wallet docs were unreachable.

## Unreleased - Convert to USDC works with Phantom's Lighthouse checks (branch fix-swap-lighthouse)
- Fixed: Convert to USDC (Jupiter swap) in Phantom showed "Your wallet changed or did not sign this payment..." because Phantom added Lighthouse instructions and swaps were still compared byte for byte.
- `compareOrderedMessage` now reads v0 messages with address lookup tables. Swaps from metis, dflow and okx are accepted when the lookup table entries are unchanged, every ordered instruction is unchanged and in order, and the only additions are read-only Lighthouse instructions. Loaded accounts are compared by table and index. See D-45.
- Submission: a modified swap must be fully signed. It goes to `/execute`. If `/execute` refuses without sending, the identical signed bytes are sent once through the server RPC. The path is recorded in `execute_evidence.submissionPath` and the `execute_wallet_additions_accepted` log (now with `router` and `submissionPath`).
- A modified JupiterZ swap is refused with "Your wallet added extra checks this route does not allow. Try again; Paydeck will pick a different route." The next order for that payer sends `excludeRouters=jupiterz` for 10 minutes (per server instance, best effort).
- Jupiter's docs do not say whether `/execute` accepts a modified message. Verification and reconcile are unchanged. A swap that fails on chain is failed, never retried.
- Not tested with a real Phantom swap or live Jupiter or RPC.

## Unreleased - Tokens load for new wallets, clearer token errors (branch fix-tokens-new-account)
- Fixed: a new account could see "Your tokens are unavailable right now. Try again shortly." while CoinGecko worked for another account. Any 400, 404 or 422 answer (for example an address CoinGecko refuses) or a body that failed the strict schema (a `null` price entry) marked every mint in the batch as failed, so a wallet whose holdings were all in that batch was reported as `coingecko_unavailable`. Refused chunks are now split until the bad address is isolated and skipped. Missing or null fields are tolerated. Only timeouts, network errors, 5xx, 401, 403 and 429 count as unavailable.
- An empty wallet returns an empty list without calling CoinGecko.
- `market_data_failure` logs now include `stage`, `causeCode`, `status`, `errorKind`, `endpoint` (path template) and `addresses` (count). No addresses or keys are logged.
- The 503 body of `/api/tokens` and `/api/tokens/search` adds `source` (`market` or `wallet`). The checkout and token modal show "Token prices are unavailable right now." or "Your wallet balance couldn't be read right now." with a "Try again" button. The token pill opens the modal with that error instead of doing nothing.
- The default USDC pill logo no longer depends on the wallet: the pools snapshot is tried, then CoinGecko token info for the USDC mint, cached in process. The letter stays as the fallback, also while the portfolio is loading or failed.
- `/auth/callback`: the proxy no longer refreshes the session on the callback path (a stale refresh token from an earlier session caused `refresh_token_not_found`), a thrown refresh error elsewhere counts as signed out, and a failed exchange redirects to `/login?error=browser` with "This link was opened in a different browser. Open it on the device where you signed up, or log in." when the PKCE verifier is missing, or `/login?error=link` otherwise. Logged as info, not as an unhandled error.
- Decision: USDC is not selectable while the portfolio is unavailable. The USDC balance comes from the same failed load, and allowing it would skip the client balance check. The server still checks everything at order time.
- Not verified against live CoinGecko, Solana RPC, Supabase or a real browser.

## Unreleased - Phantom guard instructions no longer break direct payments (branch fix-order-binding)
- Fixed: after approving a Send as is SOL payment in Phantom, Paydeck showed "This transaction does not belong to the order." and sent nothing. Phantom documents that it may add Lighthouse assertion instructions to a transaction it signs, so the signed message no longer equaled the ordered message byte for byte.
- Direct transfers (Send as is SOL or token, direct USDC) now also accept a signed message that only adds read-only Lighthouse assertion instructions, proven by a structural check (same fee payer, signers, blockhash and version, every ordered instruction unchanged and in order, extra instructions only from the Lighthouse program with read-only accounts). Jupiter swap orders stay exact. See D-44 and SECURITY.md.
- Clearer errors: the server logs which check failed (`request_id`, `message_bytes` with program ids and counts, or `signer_missing`). The payer sees "This payment was updated. Review it again before sending." for an order mismatch and "Your wallet changed or did not sign this payment, so Paydeck did not send it. Nothing was charged. Try again." for a changed message or missing signature. Nothing is resubmitted.
- Checked and not the cause: the phone return flow submits the reference and request id of the order whose transaction it signed. A test now pins that. It still creates its own order, so the review order goes unused until it expires.
- Not tested on a real phone or wallet.

## Unreleased - Send opens the linked wallet app directly (branch fix-send-direct-wallet)
- Fixed: on a phone browser with no injected wallet, Send showed a "connect wallet" chooser and the user had to tap their wallet again. Send now opens the wallet app the account's verified wallet uses, straight from the Send tap, with no chooser.
- The device remembers the wallet app (catalog id, verified address, account id when known) in `localStorage` key `pd_last_wallet`. No keys, sessions or signatures are stored. It is saved after wallet sign in, wallet link, wallet replace and a verified deeplink sign in or payment. The server stored wallet name (`wallets.wallet_standard_name`, set when the wallet was linked or replaced) is the fallback, passed to checkout by the pay and invoice pages.
- Send order: injected wallet (unchanged), else a remembered Phantom, Solflare or Backpack on a phone starts that wallet's deeplink connect then sign flow with a fresh key. Otherwise (nothing remembered, Jupiter Wallet, Trust Wallet, or a desktop without an extension) the wallet picker shows. If the direct start fails, an error and a "Use a different wallet" link show.
- Session decision: no deeplink session or key is kept beyond the existing 10 minute single use flow record. The protocol needs the dapp secret key to decrypt wallet responses, so every Send does connect then sign. The wallet app opens for each step and the return page still needs one tap to open the signing step (Android needs a user gesture).
- Verification, payment, Jupiter and eligibility logic are unchanged. The signer must still equal the verified wallet and nothing is resubmitted automatically. Not tested on a real phone or wallet.

## Unreleased - Send as is is never converted silently (branch fix-send-as-is-gate)
- Fixed: choosing Send as is for SOL could show a review where the recipient gets USDC. When the server could not confirm Send as is (for example the embedded wallets migration was not applied), the order route quietly built a Jupiter swap to USDC.
- `POST /api/payments/order` now refuses with 409 `send_as_is_unavailable` and builds nothing. The reason (`migration_missing` or `database_error`) is logged without secrets.
- The "Recipient gets" control is shown only when the server reports Send as is as available. Otherwise Convert to USDC is used and sent explicitly. If the server still refuses, the payer sees "Send as is isn't available right now. Choose Convert to USDC or try again later." with no automatic fallback.
- The Pay summary now matches the chosen mode. Verification, Jupiter logic and invoice rules are unchanged.

## Unreleased - Native SOL in the token list and search (branch fix-native-sol)
- Fixed: SOL deposited to a wallet did not appear in the token selector and was missing from search results for "SOL" and "Solana". The portfolio was built only from SPL token accounts, and native SOL is the wallet's lamport balance, not a token account.
- The portfolio now adds a SOL row from `getBalance`, priced by CoinGecko through the wrapped SOL mint (`So111...112`) like any other token. The full balance is shown. The spendable amount is the balance less the existing 10,000 lamport SOL safety margin (`SOL_SAFETY_MARGIN_LAMPORTS`), and that amount drives "Balance is not enough for this payment." and the eligibility balance check. Zero SOL is not listed.
- Wrapped SOL held in token accounts is a separate row named "Wrapped SOL" that cannot be chosen (payments of the `So111...112` mint spend native SOL). Search returns native SOL for "SOL", "sol", "Solana" and the mint address, first among exact matches, greyed with 0 when the balance is zero.
- Removed the Amount box shortcut that skipped the balance check for native SOL with Send as is. Convert to USDC sends `So111...112` as `inputMint` to Jupiter `/order` with no extra parameter, as in Jupiter's Order & Execute example.
- Not tested against live RPC or CoinGecko.

## Unreleased - Export key Reveal step (branch passkey-reset-export)
- Export key now has a Reveal step. The key is not requested or in the page until Reveal is tapped. It is removed on Hide, when the tab is hidden, on navigation or unmount, and after 30 seconds (was 60). Right before the export, a user with the Paydeck passkey check on confirms with the passkey (`POST /api/passkey/confirm`, no side effect, single use, reuses the `enable` challenge purpose so no migration change). Openfort's own verification still runs inside the export.
- Openfort's built in Export key screen was checked and not used (D-42).

## 2027-01-11 - Openfort embedded wallets and Paydeck passkey check (branch openfort-wallets)
- Optional embedded wallets from Openfort (`@openfort/react` 2.2.0), logged in through Supabase third party auth. Onboarding: Create a wallet, OR, Connect my wallet. Passkey recovery by default, password fallback. Privy was evaluated and set aside (needs the Scale plan for its own login). The `embedded-wallets` branch stays unmerged.
- Sign-only signing in every payment flow. New `POST /api/refunds/[reference]/submit-signed` for embedded merchants (server submit).
- Deposit screen with QR, Export key, replace wallet with `newWalletKind`, recovery request refused (403) for embedded wallets.
- Optional passkey confirmation at Send (WebAuthn verified on the server, no library). Routes `/api/passkey/*`. Migration `20261231010000_passkey_send_check.sql`.
- CSP hosts, env variables and config check group added, all inert without the keys. `ws` override and peer dependencies (D-41). `npm audit --omit=dev`: 10 low, 0 moderate, 0 high, 0 critical.
- Decisions D-36 (extended), D-39, D-40, D-41. Not verified in a browser or with a real Openfort project.

## 2027-01-10 - nodemailer 7.0.13 to 10.6.6 (security advisories)
- Upgraded `nodemailer` to 10.6.6 to clear the high severity advisories reported by `npm audit --omit=dev` (SMTP command injection via `envelope.size` and the transport `name` option, among others). `npm audit --omit=dev` now reports 0 vulnerabilities.
- Breaking changes reviewed (8.0: `NoAuth` error code renamed `ENOAUTH`; 9.0: remote content and OAuth2 fetches validate TLS by default; 10.0: Node 20 or newer). None affect Paydeck: it only calls `createTransport` with host, port, secure and auth, and `sendMail` with fixed from and user-visible to, subject, text. No attachments, OAuth2 or envelope options are used. No code change was needed.
- Removed `@types/nodemailer` because nodemailer 10 ships its own types. SMTP configuration (`SMTP_*`) is unchanged. Real delivery was not tested.

## 2027-01-10 - Address recipients, Recipient gets and Send as is, QR addresses and Solana Pay transfers
- Normal Pay accepts a username or an address with server side safety rules. "Recipient gets": Send as is (default) or Convert to USDC, set in Settings (`profiles.recipient_gets_default`).
- QR scanner reads a plain address and Solana Pay transfer requests (transaction requests refused).
- Accounting fix: `merchant_sales` excludes Send as is from USDC totals and returns `sent_as_is_payments`.
- Migration `20261231000000_embedded_wallets.sql` (additive). Earlier "no app-generated wallets" and "no Solana Pay" exclusions are revised by user decision (D-36, D-37).
- `create_refund` refuses a Send as is payment in SQL as well as in the app (defense in depth).

## 2027-01-09 - CoinGecko / GeckoTerminal link on token search results
- Each search result (not the wallet holdings list) shows a small official CoinGecko logo to the right of the copyable short mint, linking to `https://www.coingecko.com/en/coins/<coingeckoId>`. Without a valid coin id it shows the GeckoTerminal logo linking to `https://www.geckoterminal.com/solana/tokens/<mint>`. Ids and mints are validated and encoded; with neither valid, no logo is shown. Links carry `utm_source=paydeck&utm_medium=referral`, open in a new tab with `rel="noopener noreferrer"`, and have a 44px hit area.
- The link and the copy button are outside the selectable row button, so clicking them never selects a token (also on inactive rows). The search row now carries `coingeckoId` (already known server side).
- Official symbol SVGs from the CoinGecko brand kit added unmodified under `public/brand/` (source and date in `public/brand/README.md`). If an image fails to load, a text link is shown.
- GeckoTerminal URL pattern not confirmed from the live site (see COINGECKO_INTEGRATION.md). Unchanged: search logic, eligibility, payment, Jupiter, CoinGecko API calls. Tests: `tests/unit/token-links.test.ts`. Not verified in a browser.

## 2027-01-08 - "Enter an amount first." hint on the token pill
- Normal Pay: pressing the token pill while the amount is empty or not above zero shows "Enter an amount first." directly under the Amount box for 2.5 seconds, and focus moves to the amount input. Pressing again restarts the timer. The pill never opens the modal in that state.
- The pill is now an enabled button with `aria-disabled="true"` (still dimmed) instead of a native disabled button, so it receives clicks and keyboard activation. The hint sits in an `aria-live="polite"` region. The timer is cleared on unmount.
- Not shown while the portfolio is still loading, and not shown for invoice checkout (fixed amount) or the guest pill. Pure rule: `pillPressAction` in `src/lib/payments/amount-box.ts`.
- Unchanged: payment, eligibility, Jupiter, CoinGecko. Tests: `tests/unit/amount-box.test.ts` (rule and source checks). Not verified in a browser.

## 2027-01-07 - Token logos in the pill and lists
- Root cause: the default USDC pill took its logo from the wallet's USDC portfolio row, and the portfolio only lists tokens the wallet holds, so a wallet without USDC (or a row without a logo) showed the letter "U". Fixed by fetching the USDC identity from CoinGecko on the server (`usdcLogoUrl` in `src/server/market/index.ts`, existing pools endpoint and cache) and passing it as `usdcImageUrl` to the pay page, the invoice page and the guest pill. `defaultUsdcToken` prefers the portfolio row logo, then the server logo.
- New shared `TokenLogo` (`src/features/tokens/token-logo.tsx`) is used by the pill and by the portfolio and search rows. It shows the letter only when there is no logo, and falls back to the letter when the browser fails to load the image (`onError`). A selected token's `imageUrl` already flows from the row into the pill.
- `safeTokenImageUrl` now treats CoinGecko's literal `missing.png` placeholder as no logo. The allowed host list is unchanged (matches the documented `image_url` hosts; CSP unchanged).
- Unchanged: payment verification, settlement, Jupiter, eligibility, order APIs.
- Tests: `tests/unit/token-logo.test.ts`. Not run against live CoinGecko or in a browser.

## 2027-01-06 - Combined Amount box with token pill and modal
- Normal Pay and signed in invoice checkout show one "Amount" box: amount input (saved currency, no selector) or fixed invoice amount, token pill (USDC default), wallet balance under the pill. The pill opens an accessible token modal (search bar, token list, same inactive and eligibility rules). Choosing a token closes the modal, then the server eligibility check runs.
- Fixed gap: Normal Pay now passes the USDC equivalent of the entered amount to the list, so tokens whose balance cannot cover it are inactive with "Balance is not enough for this payment." USDC is treated as a direct transfer (no slippage buffer) in the list and the amount.
- Removed from Normal Pay: the separate "Token amount" field and "Use suggested amount" button. The review breakdown gained a "You send" row.
- "Review payment" needs a valid amount and an eligible selected token. If a changed amount makes the chosen token too small, the pill returns to USDC. No MAX chip. Guest invoice checkout shows USDC as a fixed pill.
- Unchanged: payment verification, settlement, Jupiter, CoinGecko, order APIs, /app/tokens layout.
- Tests: `tests/unit/amount-box.test.ts` (pure rules and source checks). Not exercised in a browser.
- Docs: UI_UX_SPECIFICATION.md, HANDOFF.md, DECISIONS.md D-35.

## 2027-01-05 - Token search by name and symbol, inactive rows
- `POST /api/tokens/search` accepts `{ query }` (name, symbol or full mint address) and returns up to 10 rows, held tokens first, then by CoinGecko liquidity and volume. Discovery uses CoinGecko `/onchain/search/pools` (Solana); RPC supplies balances; Jupiter is not used. `{ mint }` bodies still work. New per address limit `token-search-ip`.
- Token selector: search as you type with debounce and abort, shortened copyable mint on every result, "Price" line. Tokens not held show inactive with quantity 0 and a zero value (for example "₦0.00"). Held tokens worth less than the amount owed show inactive with the real balance and "Balance is not enough for this payment." The old not held message is gone. The main list is unchanged.
- Unchanged: payment verification, settlement, Jupiter logic, order APIs. Order creation still rechecks everything.
- Tests: `tests/unit/token-search.test.ts`. Not exercised in a browser, and not run against live CoinGecko (no credentials).
- Docs: API_CONTRACTS.md, COINGECKO_INTEGRATION.md, UI_UX_SPECIFICATION.md, SECURITY.md, DECISIONS.md D-34.

## 2027-01-04 - Token rows: grouped quantities, fiat without currency code
- `formatTokenAmount` groups the whole part with commas ("546,000 BONK"), still exact with trailing zeros removed. `formatFiat` returns symbol plus number only ("₦1,415.11", "<₦0.01"), no trailing currency code. Affects the portfolio rows, the token detail frozen note and `usdcToPreferred` / `invoiceEstimate` estimates.
- Unchanged: very small positive values show "<" form, frozen balances keep the "frozen, not spendable" note, tokens with no current value are not listed. Invoice amounts (`formatMinor`) keep their currency code. The "Use suggested amount" input uses `fromBaseUnitsString`, an ungrouped form, so it is unaffected.
- Docs: API_CONTRACTS.md, PAYMENT_FLOWS.md. Tests: `tests/unit/portfolio.test.ts`, `tests/unit/currency-display.test.ts`.

## 2027-01-03 - Review payment, Back, Send
- Checkout has one "Review payment" button. There is no wallet dropdown, no per-wallet button and no wallet detection UI. The review screen has exactly two actions: "Back" (`/app/pay` for pay a user, `/i/<reference>` for invoices) and "Send".
- Signed in: Review payment builds the order from the account's verified wallet, which the server knows, without touching a wallet. "Send" finds the wallet through Wallet Standard (`src/features/wallet/find-signer.ts`): an already authorized matching account, then a silent probe, then the first wallet's own connect prompt. The signing account must equal the verified wallet. No other wallet is substituted.
- Guest invoice checkout: Review payment connects the first compliant wallet through the wallet's own prompt and uses its account as the payer. `guest-invoice-checkout.tsx` follows the same Review payment, Back, Send layout.
- The wallet picker (open in app, install links, mobile return flow) shows only when no wallet can be found at the moment it is needed.
- Unchanged: 401 handling, SOL fee check, review breakdown, no auto-resubmission, worst-case sizing and Underpaid warnings, payment verification, settlement, Jupiter and CoinGecko logic.
- Tested: source assertions and unit tests of the signer lookup (`tests/unit/review-payment-button.test.ts`). Not exercised in a browser or with a real wallet.

## 2027-01-02 - Single "Review payment" button (wallet select superseded by 2027-01-03)
- `src/features/payments/checkout.tsx` shows one "Review payment" button instead of "Get quote with <wallet>" / "Calculate amount with <wallet>" per wallet. Invoice mode still calculates the amount automatically.
- One detected wallet is used automatically. Several detected wallets show one "Wallet" select (44px minimum height) and the choice is kept in state; the button stays disabled until a wallet is chosen. No wallet shows the existing wallet picker.
- Wallet match, 401 handling, SOL fee check, review breakdown and no auto-resubmission are unchanged. Not exercised in a browser (no DOM test environment).
- Docs: HANDOFF.md, UI_UX_SPECIFICATION.md. Tests: `tests/unit/review-payment-button.test.ts`.

## 2026-12-31 - Token selector no longer offers a currency choice
- Removed the "Show values in" / "Choose a currency" selector from `src/features/tokens/token-selector.tsx`. It is still visible on the Pay page (inside the checkout) and on `/app/tokens`.
- `TokenSelector` now takes a `currency` prop. Checkout passes the account's saved currency; `src/app/app/tokens/page.tsx` reads `preferredCurrency(user.id)` on the server. The component shows "Values shown in USD. Change this in Settings." with a link to `/app/settings`, and no longer reads or writes `/api/account/preferences`.
- `/api/tokens` and `/api/tokens/search` still validate the currency. Settings selector and invoice creation currency are unchanged.
- Tests: `tests/unit/pay-user-currency.test.ts`.

## 2026-12-31 - Pay a user uses the saved preferred currency
- Removed the currency selector from the signed in pay-a-user page. The amount entry, fiat estimate and quote use the account's saved preferred currency (read server side in `src/app/app/pay/page.tsx`). It is changed only in settings.
- The settings selector, invoice checkout and other pages are unchanged. The order API takes no currency from the client; the `currency` query and body fields on the token routes stay validated against NGN, USD and EUR.
- Tests: `tests/unit/pay-user-currency.test.ts`.

## 2026-12-30 - Review fixes for the approved decisions phase (D-33)
- Removal migration deletes only never-submitted request attempts; submitted, confirming, requires_review and signed payments are kept. Trigger disable, delete and enable run in one `DO` block.
- Public order limiter: invoice backstop charged only for callers within their own limit; wallet keyed bucket removed (lockout risk).
- Replay of a pre-deploy guest order returns `409 order_outdated`. Pre-deploy swap orders without `worstCaseUsdcBaseUnits` are refused at execute (documented in the runbook).
- SECURITY.md states `guestWallet` is not authentication. Batch pricing assumptions stay in MAINNET_ACCEPTANCE (not fixed).
- Tests: `tests/unit/public-order-limit.test.ts`, `tests/integration/payment-requests-removal.test.ts`, `tests/integration/guest-invoice.test.ts`.

## 2026-12-30 - Approved decisions phase (branch product-model-consolidation)
- Preferred currency stored on the account: migration `20261230000000_preferred_currency.sql`, `GET` and `PATCH /api/account/preferences`, settings selector, used for the Pay amount, invoice default currency, portfolio, dashboard, sales and activity. Browser storage of the currency was removed (D-23).
- Signed in USDC payers use a direct USDC transfer, no Jupiter (D-24). SOL network fee and rent check before a direct transfer (`insufficient_sol`, D-30).
- Swap invoice sizing uses the worst case output after slippage; orders without `otherAmountThreshold` or `slippageBps` are refused with `quote_unprotected` (D-25).
- Token-2022 transfer fee tokens are unsupported unless `TOKEN_2022_TRANSFER_FEE_SUPPORT=true` (default false); when on, the fee is added on top (D-26). Live behavior NOT VERIFIED; MAINNET_ACCEPTANCE.md step Q.
- Portfolio pricing in batches: top 50 shown, 300 mint ceiling, no cache (D-27).
- Public invoice payment-order rate limit per caller and per invoice with `PUBLIC_ORDER_RATE_LIMIT_PER_CALLER_PER_MIN` and `PUBLIC_ORDER_RATE_LIMIT_PER_INVOICE_PER_MIN` (D-28).
- `POST /api/payments/execute` returns 401 without credentials; the guest proof is the `guestWallet` body field; mismatches return 404 (D-29). Replace wallet stash bound to the signed in user.
- Landing page scanner removed (D-31).
- Payment Request removal migration `20261229000000_remove_payment_requests.sql` edited in place: duplicate confirmed payment stop (`23505`), request data and only never-submitted request attempts deleted, in-flight and signed payments kept (D-32). Do not re-run it if the earlier version already ran.
- Docs updated: DECISIONS D-23 to D-32, SUPABASE_RUNBOOK, MAINNET_ACCEPTANCE M to Q, and the specification files.
- Checks: typecheck, lint, build exit 0; `npm test` 1232 passed, 34 skipped; `npm run pg:test` 44 passed; `config:check` exit 1 (expected, no credentials). Not verified: any live provider, Supabase project, wallet or device.

## 2026-12-11 - Checkpoint 5: in-app camera QR scanner (branch product-model-consolidation)
- New camera scanner opened from the landing page, the account home and the Pay page (`src/features/scanner/qr-scanner.tsx`). The camera is requested only after the person presses Scan, rear camera preferred, camera switching, stopped on close, accepted code and unmount. Manual paste fallback is always shown.
- `src/lib/qr/parse.ts` (pure) accepts only own-origin `/i/<reference>` and `/u/<username>` payloads and returns a reference only. `src/lib/qr/scanner-controller.ts` is the framework-free lifecycle controller (injected media devices, frame source, clock, timer).
- Decoder: native `BarcodeDetector` where it reports `qr_code`, else `jsqr` 1.4.0 (new dependency). See D-22.
- `Permissions-Policy` now `camera=(self)`; CSP gained `media-src 'self' blob:`.
- `src/server/qr.ts` now refuses to encode anything the scanner would not accept. Invoice and receive QR generation unchanged. No payment request QR exists.
- Tests: `tests/unit/qr-parse.test.ts`, `tests/unit/qr-scanner-controller.test.ts`, CSP and header tests.
- Not verified: real cameras (desktop and mobile), iOS Safari, Firefox, Chrome Android, torch or focus behaviour, jsqr read rates on real screens and prints.

## 2026-12-29 - Checkpoint 2: auth return destinations and guest invoice checkout (branch product-model-consolidation)
- Added `src/lib/auth/return-to.ts` and used it in the proxy, login, signup, login form, onboarding, `/auth/callback` and `requireAccount`. Login and signup from an invoice return to that invoice. Query strings are preserved only for allowlisted keys. Stored wallet flow records are cleared at login and onboarding completion.
- `/i/<reference>`: signed out visitors get Pay as guest and Login / Sign up; signed in payers get the full multi-token checkout; every non-payable or unknown invoice shows one identical state.
- Guest checkout is now USDC only: a server-built direct transfer (`src/lib/payments/guest-invoice.ts`), spendable USDC check over RPC, merchant and recipient wallet shown before signing, broadcast through RPC (`direct_usdc` router), finalized verification as before. No Jupiter for guests. `createTargetOrder` and `createOrder` now require an account.
- `GET` and `POST` public invoice routes answer uniformly for unavailable invoices; new per-reference order rate limit; unauthenticated payment status reads rate limited.
- `SolanaRpc` gained `getTokenAccount` and `sendTransaction`.
- Tests: `tests/unit/return-to.test.ts`, `tests/integration/guest-invoice.test.ts`; swap tests moved from guest payers to account payers.
- Not verified: wallets, devices, live RPC, browser rendering.

## 2026-12-29 - Checkpoint 1: Payment Requests removed, invoice and payment model consolidated (branch product-model-consolidation)
- Removed standalone Payment Requests: pages, routes (`/app/requests`, `/api/payment-requests`), the request form and checkout, `src/lib/invoices/token-request.ts`, request branches in the invoice and payment services, `paymentRequestReference` in the order schema, receipt and pay page branches, and the request tests and docs. There is no compatibility layer and no data preservation.
- Migration `supabase/migrations/20261229000000_remove_payment_requests.sql` (new, forward only): drops `payment_requests`, `payments.payment_request_id` and the request functions, and redefines `guard_payment_update`, `enforce_payment_recipient_snapshot`, `sync_after_payment_update`, `create_payment`, `record_submission`, `settle_payment`, `payment_receipt`, `admin_review_queue`, `admin_review_detail` without request branches.
- Invoice status transitions are now enforced in the database (`invoice_transition_allowed`, `invoices_transition_guard`) and mirrored by `INVOICE_TRANSITIONS`. Added the unique index `payments_one_confirmed_per_invoice`. The Awaiting Payment label is now title case. The public invoice projection exposes `minimumAcceptableUsdcBaseUnits` next to the nominal target and `/i/<reference>` shows both.
- Tests: removed the request tests, converted the settlement and snapshot tests to invoices, added `tests/unit/payment-requests-removed.test.ts` and `tests/integration/payment-requests-removal.test.ts`.
- Not verified: real Postgres run is `npm run pg:test`; no live Supabase, Jupiter, CoinGecko or wallet was used. See D-18.

## 2026-12-10 - Mobile return to browser wallet flow (review fixes)
- Return page now shows an error with a link back when a network call fails, including during payment status polling.
- Flow records and the replace proof are purged on return page load, cleared on Cancel and on log out. Docs now list the session token and wallet key as stored secrets and no longer present a client address comparison as a binding.
- `prepareSign` removes the rotated record if building the wallet URL throws. Tests added for these paths. Still implemented, untested on device.

## 2026-12-10 - Mobile return to browser wallet flow (docs)
- Phantom, Solflare and Backpack: connect, sign in, link, replace, recover and pay can return the user to their own mobile browser through the wallets' encrypted deeplinks. Refund only for Solflare and Backpack (Phantom deprecates signAndSendTransaction). Return route `/wallet/return`, code in `src/features/wallet/deeplink/`. Server endpoints unchanged.
- Jupiter Wallet and Trust Wallet have no documented return path and keep install links.
- Mobile Wallet Adapter evaluated from docs (2026-12-10) and not adopted now. Documented in AUTH_WALLET.md and D-17.
- Status: implemented, untested on device. No wallet compatibility is claimed. Owner checklist in HANDOFF.md.

## 2026-12-28 - Review fixes: sweep failures, history coupling, UI tests
- Sweep: `sweepDueRecoveries` now returns `failed` (requests that threw). The internal route returns HTTP 500 with the counts when `failed > 0`, so the five minute `recovery` job fails instead of staying green. Other requests are still completed and failed ones are retried. Response shape is now `{ completed, skipped, failed }`. Tests updated, plus a total failure test.
- `GET /api/admin/wallet-recovery`: a failing or missing history function no longer fails the pending queue. It returns `history: []`, `history_available: false` and logs `admin_wallet_recovery_history_failed`. The UI shows a notice instead of an empty history. Unit test added.
- UI: decision validation, request and response mapping moved into `src/features/admin/recovery-decision.ts` (behavior unchanged) so it can be tested without a DOM (no new dependencies). New `tests/unit/recovery-review-ui.test.ts` covers the own request lock, validation, 409, 429, 404, 5xx and network handling, the request body, and history states.
- Not changed, by decision: no CI workflow for `npm run pg:test` (needs an embedded PostgreSQL download that cannot be verified here; manual run recorded in TESTING.md, 44 passed). The overlapping sweep pg test keeps calling the SQL function to target idempotency, now stated in a comment. `PAYDECK_RECOVERY_URL` stays optional with a warning annotation, documented in DEPLOYMENT.md.
- Verification: typecheck, lint, `npm test` (764 passed, 34 skipped), `npm run build`, `npm run pg:test` (44 passed). No double submit or interactive component test exists (no DOM environment); the in flight guard remains untested.

## 2026-12-28 - Scheduler coordination verification
- Reviewed immediate reconcile, persisted backoff, 5 minute GitHub Actions and daily Vercel jobs for reconcile and recovery. Jobs are independent, sweeps are idempotent (atomic SQL claim, `complete_wallet_recovery` re-checks), curl POST retry is safe, exit codes and logs are correct. Repeated and manual runs are safe. No backoff, rate limit, payment or recovery logic changed.
- Workflow: a missing `PAYDECK_RECOVERY_URL` now emits a `::warning::` annotation instead of a notice. Test updated. Architecture documented in DEPLOYMENT.md, HANDOFF.md, DECISIONS.md (D-16), TESTING.md.

## 2026-12-28 - Migration identifier and ordering audit
- Audited all 18 migrations: unique 14 digit versions and names, strictly ascending, Supabase CLI compatible, no forward dependencies, no overloaded functions. No correction needed and no migration changed. Future dated versions are valid; new migrations need a hand chosen version above `20261228000000`.
- Full set applied to clean PGlite (`npm test`: 757 passed) and real PostgreSQL (`npm run pg:test`: 44 passed). New `tests/unit/migration-identifiers.test.ts`.
- Hosted Supabase application is still outstanding. Audit in DATABASE.md; stale migration count there fixed.

## 2026-12-28 - Recovery completion, sweep route and merchant admin route tests
- New `tests/integration/recovery-hardening.test.ts` (real migrations on PGlite, real route handlers, deterministic clocks): recovery completion cases (cooldown boundary, eligible completion, cancelled, completed, rejected, invalid or missing replacement wallet, invalid transitions, other account sessions kept, terminal state, audit rows, rollback after a database failure), the internal sweep route (auth, eligibility matrix, merchant review gating, repeated and overlapping sweeps, partial failures, safe bodies) and the merchant admin routes (authorization, self review, validation, duplicate and overlapping decisions, stale decision after cancellation).
- `tests/pg-concurrency/wallets.test.ts` gains 7 tests on independent connections: overlapping sweeps, session revocation scope, admin rejection versus completion, approval versus cancellation, three admins deciding, self review while racing, and full rollback on a failure at the end of completion. `npm run pg:test`: 44 passed.
- Fix (`sweepDueRecoveries`): an error on one request (for example a database error) aborted the whole sweep with a 500, so a request that always fails and has the earliest due time starved every later one. Each request is now handled separately, a failure is logged as `wallet_recovery_complete_failed`, counted under `skipped`, left as the rolled back transaction left it and retried by the next sweep. A failure to read the due list still returns 500.
- Hosted Supabase session invalidation is NOT verified. The tests prove that `complete_wallet_recovery` deletes the account's rows from `auth.sessions` when that table exists, using a stand in table.

## 2026-12-28 - Recovery history for admins
- Migration `20261228000000`: read only `admin_wallet_recovery_history(p_admin, p_limit)` (service role, `assert_payment_admin`). Returns up to 100 (default 30) recent merchant recovery requests, newest first, with a derived `state`: `pending_review`, `awaiting_cooldown`, `rejected`, `completed`, `cancelled`. No email, proof, token or rejection reason is returned. Decision functions and the pending queue are unchanged.
- `GET /api/admin/wallet-recovery` keeps `requests` (pending queue) and adds `history`.
- `recovery-review.tsx` shows the pending section with actions, then a compact recent history with a distinct badge per state.
- Tests: `tests/integration/admin-recovery-history.test.ts` (real migrations), `tests/unit/admin-wallet-recovery-route.test.ts`.

## 2026-12-28 - Merchant recovery review in the Admin Review dashboard
- `/admin/review` now lists pending merchant wallet recovery requests (`src/features/admin/recovery-review.tsx`) with approve and reject, explicit confirmation, required reason and evidence, duplicate submit prevention, and loading, empty, error, success and 409 stale state messages. Own requests show no actions.
- No server or SQL changes: existing routes and `review_wallet_recovery` already enforce admin authorization, rate limits, self review block, pending only, row lock and audit. Completion still only runs through `complete_wallet_recovery`.

## 2026-12-27 - Final hardening: review fixes (branch build-paydeck)
- Migration `20261227000000`: index on `rate_limit_counters(window_start)`, `consume_rate_limit_window` cleanup now deletes at most 100 expired rows per call through that index, and an explicit `service_role` grant on `admin_release_failed_invoice`.
- `guardWalletChange` uses `trustedClientIp`. New per account limit on `/api/wallet/recovery/email-code` (3 per 10 minutes).
- `config:check` requires `ADMIN_TRUSTED_PROXY_HOPS` when `NODE_ENV=production` and `VERCEL` is unset.
- Recovery request email states that completion can take up to 24 hours longer than the 48 hour wait (daily sweep). The sweep schedule is unchanged.
- `email-verify` logs and returns a clean 500 when recording the proof fails.
- New `tests/unit/wallet-recovery-routes.test.ts` (email-code, email-verify), config check and email wording assertions.

## 2026-12-26 - Final hardening: GitHub Actions reconcile workflow, docs and acceptance checklist (branch build-paydeck)
- `.github/workflows/reconcile.yml` now has an independent `recovery` job (own concurrency group `paydeck-recovery`) that calls the wallet recovery completion route every five minutes using the optional secret `PAYDECK_RECOVERY_URL` and `RECONCILE_SECRET`. Skips with a notice when the URL is unset. Vercel daily crons unchanged. No route or SQL changes were needed.
- New `.github/workflows/reconcile.yml`: `*/5 * * * *` schedule and `workflow_dispatch`, `permissions: {}`, 4 minute timeout, concurrency group without cancellation, one curl step, no third party actions. POSTs to the existing reconcile route with `Authorization: Bearer`, using repository secrets `PAYDECK_RECONCILE_URL` and `RECONCILE_SECRET`. Fails clearly on missing secrets, non https URL, no response or non 2xx. No reconciliation logic in Actions.
- Immediate reconciliation after `/execute`, persisted retries (36 attempts) and the Vercel daily crons are unchanged.
- New test `tests/unit/reconcile-workflow.test.ts` (adds devDependency `yaml`). actionlint 1.7.7 reported no findings.
- Docs: DEPLOYMENT, MAINNET_ACCEPTANCE, SUPABASE_RUNBOOK (migration list through `20261226000000`), SECURITY, AUTH_WALLET, TESTING, DECISIONS, TASKS, HANDOFF (acceptance checklist sections A to D), README.

## 2026-12-26 - Final hardening: real PostgreSQL concurrency suite and race fixes (branch build-paydeck)
- New suite `tests/pg-concurrency` runs the real migrations (including a stub of the Supabase `auth` schema and roles) on a real multi connection PostgreSQL. Each scenario uses independent connections and real concurrent transactions released together through a barrier. No PGlite. Run it with `npm run pg:test` (starts an embedded PostgreSQL, runs `npm run test:pg`, stops it) or point `PG_TEST_URL` at your own throwaway server and run `npm run test:pg`. It refuses to run unless the host is localhost and the database name contains `test`. Without `PG_TEST_URL`, `npm test` reports these tests as skipped. Only the guard unit test (10 tests) runs by default.
- Scenarios (spec section 8): 1 concurrent settlement of one invoice, 2 same transaction signature twice, 3 submission versus reconciliation, 4 two writers on one invoice, 5 admin release versus reconciliation, 6 concurrent wallet replacement and recovery on one account, 7 two accounts registering the same wallet. Latest local result: 37 passed (27 concurrency scenarios plus the 10 guard tests), stable over repeated runs.
- Real races found and fixed in migration `20261226000000`: (1) `admin_release_failed_invoice` could deadlock (SQLSTATE 40P01) with `record_submission` because it locked the other payments of an invoice after the invoice lock, the reverse of the payment then invoice order used elsewhere. It now reads the other payments under the invoice lock instead. (2) `replace_wallet` and `complete_wallet_recovery` raised a raw unique violation when two accounts took the same address at the same moment. Data was never corrupted (unique constraint plus rollback), but they now return `wallet_unavailable`, with the request rejected and audited for recovery.
- Existing tests unchanged. `npm test`: 692 passed, 27 skipped.

## 2026-12-10 - Final hardening: Jupiter fixtures and verifier validation (branch build-paydeck)
- Verifier fix: `analyzeFinalizedTransaction` returns `insufficient_evidence` (`missing_balances`, Requires Review) when `preTokenBalances` or `postTokenBalances` is missing. Before, a missing pre list read as a zero starting balance and credited the recipient's whole balance as received.
- New public historical fixtures: 9 real finalized Jupiter v6 mainnet transactions from the public RPC, in `tests/fixtures/jupiter-mainnet/public-historical` with `manifest.json`. They do not prove Paydeck compliance. `paydeck-acceptance` is empty and Paydeck mainnet acceptance is still not performed.
- New tests: `tests/unit/jupiter-synthetic-coverage.test.ts` (synthetic coverage of the section 7.A patterns) and `tests/unit/jupiter-public-historical.test.ts` (structure, USDC received, recipient, association, settlement minimum, duplicates on real data). No existing test was changed.
- Docs: TESTING.md (classes, findings, limits), MAINNET_ACCEPTANCE.md (fixture capture), `tests/fixtures/jupiter-mainnet/README.md`.

## 2026-12-25 - Final hardening: shared admin API rate limiting (branch build-paydeck)
- All admin API routes (review list, detail, decision, failed invoice release, wallet recovery list and decision) go through `guardAdminRoute` (`src/server/admin/guard.ts`): IP flood limit, authentication, `admin_users` authorization, per administrator and per IP category limits, then the handler and its audit writes. Non admins still get 404. The `admin_users` model is unchanged and there is no admin self registration.
- Default limits per minute: reads 60, evidence reads 30, modifications 5, verified failed invoice release 3, pre auth IP 120. Configurable with `ADMIN_RATE_LIMIT_READ_PER_MIN`, `ADMIN_RATE_LIMIT_EVIDENCE_PER_MIN`, `ADMIN_RATE_LIMIT_MODIFY_PER_MIN`, `ADMIN_RATE_LIMIT_RELEASE_PER_MIN`, `ADMIN_RATE_LIMIT_PREAUTH_IP_PER_MIN` (documented in `.env.example`, validated by `config:check`, not required by `env.ts`). Overlapping categories are all charged, so the stricter wins. Failed and rejected requests count. 429 responses carry `Retry-After` and a generic body.
- Shared state in Postgres: migration `20261225000000` adds `consume_rate_limit_window` (atomic upsert counter over `rate_limit_counters`, service role only, optional `p_now` for tests). If the store is down, admin routes fail closed with 503.
- Spoofing: new `trustedClientIp` uses Vercel's platform header, or the rightmost trusted hop when `ADMIN_TRUSTED_PROXY_HOPS` is set, else one shared bucket. See SECURITY.md for limitations (fixed windows, real multi connection test is FEAT-006).
- Tests: `tests/unit/admin-rate-limit.test.ts`, `tests/unit/admin-rate-limit-routes.test.ts`, `tests/integration/admin-rate-limit-db.test.ts`, a config check case. `admin-routes.test.ts` and `admin-release-route.test.ts` now pass a Request to `list`, install a fresh limiter store and raise the limits so their authorization and validation assertions are unchanged.

## 2026-12-24 - Final hardening: recipient snapshot and removal of the unproven release (branch build-paydeck)
- Invoices and payment requests record the settlement wallet address (`recipient_wallet_address`) when they become payable (invoice: created open or published; request: created). After a wallet replacement or recovery, pending invoices and requests keep paying the original wallet, while new invoices, new requests and username payments resolve to the new verified wallet. Migration `20261224000000`: columns, backfill from the current wallet, triggers that set the value from `wallets` (a client supplied value is overwritten) and reject any later change, a trigger that rejects a payment whose recipient differs from the snapshot, and `invoice_json`/`request_json` that read the snapshot (drafts show the live wallet until published).
- Payment orders for requests now use the snapshot (`createTargetOrder`). Verification and settlement already compare chain data with `payments.recipient_wallet_address`, which is now always the snapshot for invoice and request payments.
- `admin_release_held_invoice` released an invoice with no chain proof. It is dropped (no role can call it) and `AdminReviewStore.releaseHeldInvoice` is removed. The only release path is `admin_release_failed_invoice`, which needs conclusive finalized failure evidence. No admin path writes Paid.
- Tests: new case in `tests/integration/wallet-change.test.ts`. `admin-review.test.ts` release tests now use `releaseFailedInvoice` with chain evidence and assert the legacy function is gone. Fixtures in `payments-db`, `phase6-settlement` and `rls` tests now use the real recipient wallet of the seeded invoice, because payments must match the snapshot.

## 2026-12-23 - Final hardening: two signature wallet replacement and 48 hour wallet recovery (branch build-paydeck)
- Normal replacement now needs a signature from the current wallet and one from the new wallet, plus a sign in within 15 minutes. New route `POST /api/wallet/replace`. Challenge purposes `wallet-replace-old` and `wallet-replace-new` replace `wallet-link`. `replace_wallet` takes two challenges and spends both with the wallet swap in one transaction (migration `20261223000000`).
- Lost wallet recovery: registered email code check, new wallet signature, pending request, 48 hour cooldown, cancel, completion by the owner or a daily cron (`/api/internal/wallet-recovery/complete`), session revocation, audit rows, merchant accounts need an admin decision with evidence (API only, no admin page yet). Never activates on request.
- Security notifications go through SMTP (`SMTP_*` variables, `nodemailer`). Without SMTP the status is `not_configured` and the UI and API say so. Real delivery was not tested.
- Settings page: two step replace flow and a recovery section (start, pending view, cancel, complete).
- Existing `tests/integration/wallet-replacement.test.ts` was updated only to the new `replace_wallet` signature and new purposes (the requirement changed from one to two signatures). No assertion was removed. New tests: `tests/integration/wallet-change.test.ts` (16), `tests/unit/security-email.test.ts` (3).
- Gap closed by the 2026-12-24 entry above: invoices and requests now snapshot their recipient.

## 2026-12-22 - Final hardening: verified failed invoice release (branch build-paydeck)
- New admin route `POST /api/admin/review/[reference]/release` and Admin Review UI card "Release held invoice" (reason textarea, confirmation dialog, success and error feedback).
- The backend re-reads the transaction at finalized commitment itself. Only a finalized transaction with `meta.err` set, the matching signature and no contradicting signature status is conclusive. RPC timeout, missing, pending, unconfirmed or ambiguous results never count as failure and change nothing (503 for unavailable RPC, 409 otherwise).
- New SQL function `admin_release_failed_invoice` (migration `20261222000000`): locks the payment, the invoice and the invoice's other payments `FOR UPDATE`, rechecks state, rejects stale evidence through a version token (`payments.updated_at`), is idempotent, never writes Paid and never changes `expires_at` (a past-expiry invoice becomes `expired`). Success appends a `payment_review_decisions` row (action `invoice_released`) and an `admin_failed_invoice_released` event. Rejected attempts append `admin_failed_invoice_release_rejected` events. Attempt history is never edited.
- Tests: `tests/integration/failed-invoice-release.test.ts`, `tests/unit/admin-release-route.test.ts`.
- The older `admin_release_held_invoice` (no chain proof) was removed on 2026-12-24 (see above).

## 2026-12-21 - Phase 6 review follow-ups (branch build-paydeck)
Addresses `2026-12-10-150000-review.md`.
- Admin "Verified failed" no longer reopens the invoice: the invoice stays `processing` until an admin runs the second step `admin_release_held_invoice` (`AdminReviewStore.releaseHeldInvoice`). Tests assert the invoice state. Corrected the misleading SQL comment (migration `20261221000000`).
- Tolerance cap lowered from 10000 to 100 bps in `settlement.ts`, `env.ts` (via the parser), `config-check.ts` and the `invoices` check constraint. Default stays 50. Tests updated (10000 is now rejected).
- Verified failed and its audit row are one SQL transaction (`admin_fail_and_record`). `admin_unrecorded_reverifications` lists re-verifications without a later decision row.
- Wallet replacement requires a sign in within the last 15 minutes (`src/lib/security/recent-auth.ts`, challenge and verify routes). Old wallet proof, email notification and cool-down are not added (see SECURITY.md).
- Retry limit raised from 12 to 36 attempts (about 29 hours) before Requires Review.
- A request is never expired while its payment is in flight (existing guard), now covered by a test. There is no request cancel path.
- Not changed: real mainnet fixtures (no credentials), real Postgres concurrency (documented in TESTING.md).

## 2026-12-10 - Phase 6 FEAT-009 configuration check, runbooks and acceptance checklist (branch build-paydeck)
- `src/lib/config-check.ts` and `scripts/check-config.mjs` (`npm run config:check`): read only presence and shape check for app, Supabase, CoinGecko, Jupiter, Solana RPC primary and fallback, payments, tolerance and reconcile secrets. Never prints values. Tests: `tests/unit/config-check.test.ts` (9).
- New `SUPABASE_RUNBOOK.md` (hosted setup, migrations 1 to 10, auth, email verification, password recovery, `/auth/callback` allow-list, Gmail SMTP app password handling) and `MAINNET_ACCEPTANCE.md` (user performed low value Mainnet procedure and untested result tables).
- Final lifecycle review recorded in SECURITY.md (no code defect found). 20 item acceptance checklist and external test actions in HANDOFF.md. TASKS, DECISIONS (D-14), TESTING, PAYMENT_FLOWS, DATABASE, API_CONTRACTS updated.
- Nothing was run live. Live API, hosted Supabase, wallet and Mainnet checks are blocked or untested.

## 2026-12-10 - Phase 6 FEAT-008 refund wallet compatibility (branch build-paydeck)
- `src/lib/wallet/refund-capability.ts`: capability detection (`supported`, `sign_only`, `no_connect`, `unsupported`), actionable unsupported errors, signer authorization check, wallet error mapping. `signAndSendRefund` asserts capability first.
- Refund panel lists sign capable wallets, disables unsupported ones with an explanation, verifies the connected account is the bound merchant wallet before signing. No relay, no custody, no wallet substitution. API contracts unchanged.
- Per wallet matrix with vendor sources in AUTH_WALLET.md. All wallets Not tested. Decision D-11.
- Tests: `tests/unit/refund-capability.test.ts` (9).

## 2026-12-19 - Phase 6 FEAT-006 wallet replacement (branch build-paydeck)
- Migration `supabase/migrations/20261219000000_phase6_wallet_replacement.sql`: SECURITY DEFINER `replace_wallet` (service role only) that locks the wallet row, rejects same or already linked addresses, consumes the single use `wallet-link` challenge (bound to the account, new address, expiry), replaces the address and writes a `wallet_replaced` audit row in one transaction. Trigger `wallets_guard` blocks any change to `address` or `user_id` outside that function, even for service role.
- `POST /api/wallet/challenge` and `POST /api/wallet/verify` no longer return 501 for `wallet-link`. They need a session and a verified email. Verification rebuilds the SIWS message (domain, nonce, expiry, address) and defers consumption to SQL (`deferConsumeFor` in `verifyChallenge`).
- UI: `/app/settings` with `ReplaceWallet`, linked from the account home.
- Payments, refunds and invoices keep their stored recipient and signer wallet snapshots. Nothing is rewritten.
- Tests: `tests/integration/wallet-replacement.test.ts` (10).
- Not done: a security notification (no SMTP), and fresh proof of control of the old wallet (not required, since the old wallet may be lost).

## 2026-12-18 - Phase 6 FEAT-005 token denominated payment requests (branch build-paydeck)
- Migration `supabase/migrations/20261218000000_phase6_token_requests.sql`: `payment_requests.token_mint`, `token_decimals`, `token_amount_base_units`, constraint `payment_requests_denomination_valid` (replaces `payment_requests_currency_valid`), `create_payment_request` and `request_json` updated. Existing rows are unchanged.
- `src/lib/invoices/token-request.ts`: exact decimal to base units, integer USDC conversion (rounded up), eligibility and freshness check through `MarketService` (CoinGecko plus RPC mint inspection only). `createPaymentRequest` and `requestRequirement` use it; `createTargetOrder` maps failures to `token_ineligible` or `market_unavailable`.
- `POST /api/payment-requests` accepts `tokenMint` for token mode. The price is recomputed when a payer starts a payment; stale or ineligible tokens are rejected; Jupiter is never used for market data.
- UI: "Other token" option on the request form; pay page shows the token and mint.
- Tests: `tests/integration/token-requests.test.ts` (22).

## 2026-12-17 - Phase 6 FEAT-004 draft invoices (branch build-paydeck)
- Migration `supabase/migrations/20261217000000_phase6_invoice_drafts.sql`: `invoices.expiry_seconds`, `invoices_draft_guard` trigger, `create_invoice` accepts `draft` or `open`, new `publish_invoice`, `merchant_sales` reports `draft_invoices`. Existing rows are unchanged.
- `POST /api/invoices` accepts `draft: true`. New `POST /api/invoices/:reference/publish` validates required fields, recomputes the settlement from fresh rates and starts the expiry window at publish.
- Drafts are private and never payable. Public invoice route, guest page and `createTargetOrder` treat a draft as not found. Drafts do not expire. A draft can be cancelled.
- UI: Save as draft button, draft detail with Publish and Cancel, Drafts count on Sales.
- Tests: `tests/integration/invoice-drafts.test.ts` (17). `createDb` in the harness accepts an `until` migration to test upgrades over existing data.

## 2026-12-10 - Phase 6 FEAT-003 persisted immediate and scheduled reconciliation (branch build-paydeck)
- Execute now persists the signature and evidence, then verifies immediately through `runReconcileAttempt` (primary). The scheduled sweep and opportunistic processing after status polls are the backup and use the same code.
- Migration `supabase/migrations/20261216000000_phase6_reconcile_retries.sql`: retry columns on `payments`, append only `payment_reconcile_attempts`, atomic `claim_payment_reconcile` with a lease, `finish_payment_reconcile`, bounded due lists.
- `src/lib/payments/retry-policy.ts`: deterministic capped exponential backoff (30s doubling to 3600s), 12 attempts then Requires Review (`reconcile_exhausted`). Raised to 36 attempts on 2026-12-21, see the review follow-up entry.
- Reconcile route: constant time bearer check on hashes (`src/lib/security/bearer.ts`), bounded batch, ignores client input. Manual reconcile route uses the same claim and schedule.
- `vercel.json` unchanged (daily cron, Hobby limit). Scheduler research recorded in DEPLOYMENT.md and DECISIONS.md D-08. No scheduler is configured.
- Tests: `tests/unit/retry-policy.test.ts`, `tests/integration/reconcile-retries.test.ts`.

## 2026-12-20 - Phase 6 FEAT-007 Admin Review dashboard (branch build-paydeck)
- Migration `supabase/migrations/20261220000000_phase6_admin_review.sql`: `admin_users`, append only `payment_review_decisions`, service role admin functions.
- `src/lib/admin/review.ts`, `src/server/admin`, routes under `src/app/api/admin/review`, pages `/admin/review` and `/admin/review/[reference]`, `src/features/admin/decision-form.tsx`.
- Verified successful and Verified failed re-run the shared verification and settlement path. No direct Paid, manual settlement or admin refund.
- Tests: `tests/integration/admin-review.test.ts`, `tests/unit/admin-routes.test.ts`.

## 2026-12-15 - Phase 6 FEAT-002 transaction level verification and shared settlement (branch build-paydeck)
- Rewrote SOL payment verification. New pure module `src/lib/solana/tx-evidence.ts` derives the real swap input from the finalized transaction (fee, recipient ATA rent, parsed system and token instructions including inner instructions, token balances) and rejects an input above the Jupiter order's authorized amount, unrelated transfers, unexplained SOL debits and other tokens leaving the payer. Insufficient evidence yields Requires Review, never Paid. SPL input gets equivalent checks. The RPC schema now carries `fee`, instructions and inner instructions.
- Added migration `supabase/migrations/20261215000000_phase6_settlement_verification.sql`: `payments.required_target_usdc_base_units`, `required_minimum_usdc_base_units`, `settlement_evidence`; `invoices.settlement_tolerance_bps`; request status `underpaid`; `settle_payment` now enforces the minimum for payment requests and records expected, actual, tolerance and minimum; one confirmed payment per request.
- D-06 approved: `INVOICE_SETTLEMENT_TOLERANCE_BPS` default 50, integer 0 to 10000, validated in `src/lib/env.ts` and rejected when invalid. Applies to invoices only. Payment requests use zero tolerance. Added `evaluateSettlement` in `src/lib/invoices/settlement.ts`.
- Wired `SOLANA_RPC_FALLBACK_URL` for Solana RPC reads only (`src/lib/solana/rpc.ts`, `rpc-mint.ts`).
- Updated existing tests whose expectations changed with the requirement (tolerance default and range, SOL `inputSpentBaseUnits`, SPL over-authorization reason). No test was removed or loosened.
- New tests: `tests/unit/tx-evidence.test.ts`, `settlement-verify.test.ts`, `rpc-fallback.test.ts`, `tests/integration/phase6-settlement.test.ts`.

## 2026-12-10 - Phase 5 refunds, landing page and operational hardening (branch build-paydeck)
- Added merchant initiated full and partial refunds: `supabase/migrations/20261214000000_phase5_refunds.sql`, `src/lib/refunds/`, `src/lib/solana/transfer.ts`, `src/lib/solana/verify-refund.ts`, `POST /api/refunds`, `POST /api/refunds/:reference/verify`, `src/features/refunds/refund-panel.tsx`, refund list and panel on `/receipt/:reference`.
- Refund limits live in SQL: verified received amount minus confirmed, in flight and signing window refunds, under a payment row lock. Confirmation needs the exact amount, the merchant as signer and the server issued blockhash, read from a finalized transaction.
- Revoked the client insert grant and policy on `invoices` and `refunds`. RLS tests now assert clients cannot insert and can still read their own rows.
- Added `getLatestBlockhash` to the RPC interface.
- Replaced the landing page with a full page (hero, how it works, capabilities, merchant section, trust section, CTAs) and illustrative mockups built from the real status badge and card patterns. Added `StatusBadge`.
- Added error, not found and loading screens.
- Added structured JSON logging with redaction (`src/lib/log.ts`) and moved every `console.error` call to it.
- Replaced the static CSP with a per request nonce policy in `src/proxy.ts`. `script-src` no longer allows `unsafe-inline`. Every page now renders per request.
- Sweep route now also reconciles refunds, accepts `CRON_SECRET`, and answers `GET` for Vercel Cron. Added `vercel.json` with a daily cron (Hobby limit).
- Added the root `README.md`, DEPLOYMENT.md Phase 5 notes, D-08 update and D-12.
- Tests: 325 pass (typecheck, lint, test and build all pass). New: `tests/integration/refunds.test.ts` (23), `tests/unit/refund-transfer.test.ts` (18), `tests/unit/csp.test.ts` (6), `tests/unit/log.test.ts` (2).

## 2026-12-10 - Phase 4 username payments, requests, QR, invoices, guest checkout (branch build-paydeck)
- Added `supabase/migrations/20261213000000_phase4_invoices_requests.sql`: invoice and request lifecycle triggers, `create_payment` and `record_submission` with invoice and request locking, invoice, request, receipt, activity and sales functions, `upgrade_to_merchant`. All server only.
- Added recipient resolution (`POST /api/recipients/resolve`) with expiring HMAC recipient references. `POST /api/payments/order` now accepts `recipientReference`, `invoiceReference` or `paymentRequestReference`, never a username or wallet.
- Added payment requests, merchant invoices (NGN, USD, EUR), invoice cancel, Personal to Merchant upgrade, guest invoice checkout, receipts, activity and the merchant sales dashboard, with pages under `/app`, `/i/<reference>`, `/u/<username>` and `/receipt/<reference>`.
- Added permanent receive QR and invoice QR (`qrcode` package). QR content is an application URL only.
- Added D-06 conservative settlement defaults (target rounded up, minimum equals target, optional `INVOICE_SETTLEMENT_TOLERANCE_BPS`). Pending user approval.
- Guest payments are executed, reconciled and read through the existing payment routes using the unguessable payment reference.
- Phase 3 settle tests now bypass the new submission lock explicitly, so `settle_payment` stays tested as a second line of defense.

## 2026-12-10 - Phase 3 Jupiter execution and independent verification (branch build-paydeck)
- Added Jupiter Swap API V2 adapter (`src/lib/jupiter/`): Zod validated `/order` and `/execute`, per process throttle, 429 backoff using `x-ratelimit-reset`, no retry of ambiguous `/execute`, keyless or keyed.
- Added the receiver flow: `POST /api/payments/order` resolves payer and recipient wallets server side, validates the order, checks the recipient USDC ATA and rent from RPC, and returns a fee and cost breakdown.
- Added payment lifecycle in SQL (`supabase/migrations/20261212000000_payments_phase3.sql`): status checks, transition guard, confirmed-requires-verification constraint, idempotency functions, unique signature binding, atomic `settle_payment`, invoice Paid and Underpaid guards.
- Added `POST /api/payments/execute` with exact order binding, `GET /api/payments/:reference`, `POST /api/payments/:reference/reconcile`, and a protected stale sweep at `/api/internal/payments/reconcile`.
- Added independent finalized-commitment verification (`src/lib/solana/verify-payment.ts`) and blockhash based recovery for unknown or ambiguous submissions.
- Added Wallet Standard `solana:signTransaction` support and the pay page at `/app/pay`.
- `POST /api/tokens/eligibility` now returns `eligible` from a Jupiter quote-only route check and fails closed when Jupiter is unavailable.
- Added `@solana/addresses` (ATA derivation only). Tests use labelled fixtures. No Mainnet proof was performed (see HANDOFF.md).

## 2026-12-10 - Phase 2 CoinGecko data and token eligibility (branch build-paydeck)
- Added typed CoinGecko adapter (`src/lib/market/coingecko-client.ts`): Zod validated responses, bounded retries with jitter, Retry-After handling, plan restriction and auth error mapping, key sent only in a header.
- Added per-mint snapshots with a deterministic single pool rule, TTL caches, the 2 and 5 minute freshness policy, and no fallback provider (`src/lib/market/`).
- Added eligibility rules (USD 50,000 liquidity, USD 10,000 24h volume, mint mapping, freshness, price impact 0.5% warn and 1% reject, amount aware) with exact bigint decimal math.
- Added Token-2022 inspection (`src/lib/solana/mint-policy.ts`, `rpc-mint.ts`): transfer fee, transfer hook, confidential transfer, non-transferable and unknown extensions are rejected.
- Added NGN, USD, EUR conversion from CoinGecko `/exchange_rates` (D-07).
- Added `GET /api/tokens`, `POST /api/tokens/eligibility`, `/app/tokens` token selector, rate limit policies, snapshot writes to `token_eligibility_snapshots`.
- Plan access and cache cadences are unverified (D-01). Tests use clearly labelled fixtures only.

## 2026-12-10 - Phase 0 and Phase 1 implementation (branch build-paydeck)
- Scaffolded the app at the repo root: Next.js 16.5, React 19, TypeScript 6, Tailwind 4, Lucide, Supabase JS and SSR, Zod, tweetnacl, bs58, Wallet Standard packages, Vitest 5, PGlite (test only). Exact versions are in `package-lock.json`.
- Added `supabase/migrations/20261211000000_foundation.sql`: all DATABASE.md core tables, `audit_events`, `rate_limit_counters`, RLS on every table, column level grants, atomic `consume_wallet_challenge` and `consume_rate_limit` functions.
- Added email/password signup, email or username login, password reset, SIWS challenge and verify, five step onboarding, audit events, database backed rate limiting, security headers.
- Added unit and integration tests (RLS, SIWS, rate limits, challenge consumption).
- Recorded USDC mint and token program verification (D-05) and CoinGecko tooling evidence.
- Wallet replacement (`wallet-link` purpose) is not implemented and returns 501.

## 2026-12-10 — Product named Paydeck
- Approved Paydeck as the official product name.
- Updated product identity and branding references across the specification.
- Preserved all previously approved technical, security, payment, and agent workflow decisions.

## 2026-12-10 — Specification baseline created
- Consolidated approved product scope and payment rules.
- Documented CoinGecko/Jupiter/RPC separation.
- Added auth, wallet, invoice, guest checkout, refunds, and verification requirements.
- Added Token-2022 compatibility policy.
- Added wallet compatibility target matrix.
- Added agent responsibilities and phase-based workflow.
- Added approved visual system and public landing page requirements.
- Recorded unresolved provider and implementation verification gates.

### 2026-12-29 checkpoint 3
- Added wallet portfolio, mint address search, per payment eligibility rules (balance, frozen, settlement, Token-2022 fee), shared threshold config and server side balance recheck at order creation. Removed the top pools token list. See API_CONTRACTS, PAYMENT_FLOWS, TOKEN_2022_POLICY, D-20.

### 2026-12-29 checkpoint 4
- Added automatic invoice input calculation: bounded ExactIn requote (`invoice-calc.ts`), invoice checkout without an amount field, a separate row review breakdown, execute time revalidation (`order_insufficient`), optional ignored `inputAmountBaseUnits` for invoices, `detail` on order failures. Normal Pay and guest USDC checkout unchanged. Docs: JUPITER_INTEGRATION, PAYMENT_FLOWS, API_CONTRACTS, UI_UX_SPECIFICATION, TESTING, TASKS, HANDOFF, DECISIONS (D-21).

Implementation changes should be added above this entry using date, summary, and relevant commit references.

## Unreleased - Passkey check email reset (branch passkey-reset-export)
- New migration `20261231020000_passkey_reset.sql` (additive, apply after `20261231010000`): `passkey_reset_email_checks`, `passkey_reset_requests` and service role functions `passkey_reset_*`.
- Routes `POST /api/passkey/reset/{email-code,email-verify,request,cancel,complete}` and `GET /api/passkey/reset/state`. The daily recovery sweep also completes due resets (response gains `passkeyReset` only when it did or failed something). Hidden before the migration is applied (D-43).
- Security emails on request and completion. Audit events `passkey_reset_requested`, `_cancelled`, `_completed`, `_superseded`, `_failed`.

## Unreleased - Review screen Back keeps the amount step (branch fix-review-back)
- Back on the review screen (in-app and phone or browser back) now returns to the amount and token step with recipient, amount, token and Recipient gets kept, instead of reloading to the recipient step. The unsigned order is discarded and Review payment builds a new one. Applies to Normal Pay, authenticated invoice checkout and guest invoice checkout.
- Review pushes one history entry; Send replaces it so back cannot return to a submittable review. Forward never restores an old order. No payment, verification, Jupiter or eligibility logic changed.
