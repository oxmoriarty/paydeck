# UI/UX Specification


## Brand identity

The product is named **Paydeck**. Use Paydeck consistently across the public landing page, navigation, authentication screens, dashboard, invoice checkout, page metadata, and product interface. Do not add payment-related suffixes to the brand name or invent alternate names.

## Product experience goals

The interface must feel like a polished, production-ready financial product: sleek, clean, visually appealing, understandable without explanation, and efficient. It must not resemble a generic AI-generated crypto dashboard.

All copy must be natural, clear, concise, and human. Avoid filler, robotic descriptions, unnecessary explanatory paragraphs, and hyphens in UI copy. Use simple wording. Hyphenated technical terms may remain in developer documentation, but not in user-facing copy.

## Public landing page

Signed out visitors scan an invoice QR code with their phone camera app. That opens the invoice link, which offers Pay as guest or Login / Sign up. The landing page itself never requests camera access. A signed in visitor who opens the login page is forwarded to the validated return destination (open redirect protections apply).

The landing page is the first page visitors see and is a critical product surface.

### Current layout (2027 redesign)
Sticky translucent header (Paydeck logo, Log in, Get started). Hero with a two line headline ("Pay anyone by username." and a lime to cyan gradient "They get USDC."), lead, Get started and See how it works, one muted line for invoice payers, and an illustrative balance card mockup with two floating pieces. Then: "Simple by design." (three cards), "Four steps. That's it." (`#how-it-works`), an invoices section with the invoice mockup, "Built to be trusted with your money." (`#security`, lime to cyan band with dark text), a final Get started card, and a footer (Product and Account links only, no Terms or Privacy because those pages do not exist). Motion is CSS only (`lp-*` classes in `globals.css`): float, hover lift and tilt, and scroll reveal where `animation-timeline: view()` exists. All of it is off under `prefers-reduced-motion`. Source level tests: `tests/unit/landing-page.test.ts`.

### Objectives
- Explain what the product does immediately.
- Establish trust in the non-custodial payment model without overloading visitors with technical detail.
- Show the real product experience through clean, high-quality interface mockups.
- Give visitors clear next steps.
- Route returning users to sign in.
- Allow invoice recipients to reach guest checkout directly from an invoice link.

### Required composition
1. **Navigation:** brand mark, concise navigation if useful, Sign in, and primary Get started CTA.
2. **Hero:** direct headline that communicates the core value proposition; one short supporting sentence; primary CTA to create an account; secondary CTA to explore how it works or sign in.
3. **Hero product visual:** high-quality, realistic mockup of the actual application UI. Show a believable payment flow or dashboard. Avoid generic coins, floating tokens, stock photography, abstract gradients used as a substitute for product clarity, or fake device UI.
4. **How it works:** a short, visual three-step explanation: choose who to pay, choose a token, review and pay.
5. **Core capabilities:** username payments, pay with eligible tokens, receive USDC, merchant invoices, payment links and QR checkout. Keep each explanation short.
6. **Merchant value section:** show invoice creation and payment status in a realistic product mockup.
7. **Trust and control section:** explain that users connect their own wallet and approve transactions. Never imply the app holds funds.
8. **Final CTA and footer:** clear signup CTA, sign-in path, concise legal/support links where available.

Do not add every section merely to fill space. Keep the page focused and concise. Use only visuals that help visitors understand the product.

### CTA behavior
- Primary: Create account / Get started → signup.
- Secondary: Sign in → login.
- Invoice payment link → invoice page. Signed out visitors see two options, **Pay as guest** (USDC only) and **Login / Sign up** (returns to the invoice, full token checkout). Signed in payers see the full checkout directly. Non-payable invoices show one neutral "Invoice not available" state.
- Do not make guest invoice checkout look like general account signup.

### Product mockups
- Mockups should reflect actual application components, visual tokens, typography, navigation, and payment patterns.
- Build them from real reusable UI components or carefully controlled static compositions that match the actual UI.
- Do not display fake balances, fake customer names, fabricated transaction history, or fake live market data as if real.
- If illustrative values are used in a landing mockup, make the mockup clearly illustrative and avoid implying real user activity.
- Keep mockups clean and legible at desktop and mobile breakpoints.
- Use original product visuals, not unrelated stock images.

## Main application information architecture

Suggested navigation:
- Home / Overview
- Pay
- Receive
- Activity
- Invoices (Merchant only)
- Sales (Merchant only)
- Profile / Settings

Avoid redundant navigation and excessive dashboard cards.

### App shell and account home (signed in)
- Desktop (768px and up): left sidebar, 13rem wide, collapsible to a 3.5rem icon rail (saved in localStorage). Items in order: Home, Pay, Receive, Activity, Invoices and Sales (Merchant only), Deposit (only for a Paydeck wallet with embedded wallets on), Settings. Log out at the bottom. The active item has a lighter pill and `aria-current="page"`. Top bar: page title on Home, account chip on the right (initials, @username, short address, copy, links to Settings). No search, bell or gear.
- Phones: no sidebar. Fixed bottom tab bar with four tabs: Home, Pay, Activity, Settings, with safe area padding. Merchants reach Invoices and Sales from Home. Log out is in Settings.
- Logo: the Paydeck wordmark from `BrandLogo`, a single component to replace later.
- Invoice page (`/i/<reference>`) and Transaction details (`/receipt/<reference>`) stay public at the same URLs. When the visitor is signed in with a completed account they render inside this same shell (`AccountShell` in `src/features/shell/account-shell.tsx`, also used by the /app layout): sidebar with no item marked active, desktop top bar title "Pay invoice" or "Transaction details" with the account chip, bottom tab bar on phones, and the shared `PageContainer`. The invoice page shows a phone header with a back arrow to Home and "Pay invoice"; Transaction details hides its own title row from 768px so the title is not doubled. Guests and accounts that have not finished onboarding keep the standalone pages (Pay as guest, Login / Sign up). The paper receipt (`/receipt/<reference>/view`) is not wrapped. Not checked in a browser.
- Shared page width: every signed in page (Home, Pay, Receive, Activity, Invoices, Invoice detail, Sales, Tokens, Settings, Deposit) and the Transaction details page (`/receipt/<reference>`, which renders outside the app shell) use one container, `PageContainer` in `src/components/page-container.tsx`: `mx-auto w-full max-w-6xl px-4 py-4 md:px-8 md:pb-8`. Change the width there only. Narrow parts stay centered inside it: the Receive QR card (420px), the Pay form (`max-w-xl`) and the paper receipt (`/receipt/<reference>/view`, 480px). Login, sign-up, reset, Email verified pages, sheets and dialogs are unchanged. Not checked in a browser.
- Home: balance card (BALANCE label, large total of wallet tokens in the preferred currency, eye toggle, "Received" line), four actions (pills in the card on desktop, round buttons under it on phones): Pay, Receive, Scan (opens a sheet), and Deposit, Invoice or Activity. Tokens card (top 5, link to all), then for Merchants the Invoices and Sales links, then the Recent activity card (last 4, newest first) at the bottom. One full width column at every size, up to `max-w-6xl`. There is no "Accept invoices" card and no right hand column.
- Tokens page (`/app/tokens`, `src/features/tokens/token-list.tsx`): from 768px the top bar shows the title "Tokens" and the account chip (the shell now takes the title from `pageTitle`), below 768px a header row with a back arrow to Home and a centered "Tokens" (bottom tab bar stays). A summary card: uppercase TOTAL VALUE, the total in the preferred currency (hidden by the Home eye toggle, which is also on the card) with the value weighted 24 hour change beside it, and from 768px the pills Pay (primary), Receive and Deposit (only where Home shows it). The change is shown only when every listed token has a CoinGecko 24 hour change. Green with an up arrow for up, red with a down arrow for down, muted at zero, with spoken text such as "up 0.16 percent". Below, a card with a "Search your tokens" field (filters the list by name or symbol as you type), then a real table on desktop (Name, Price / 24h, Balance) and a list on phones: logo (letter fallback), name, symbol; price with the colored change (nothing when CoinGecko sent none); value with amount and symbol; frozen amounts keep a short "frozen, not spendable" note. Rows are not links, but each held, active row has a Pay button (a link to `/app/pay?token=<mint>`). Desktop: it appears on row hover and when anything in the row has keyboard focus (`group-hover` and `group-focus-within`), it stays in the tab order and the accessibility tree (label "Pay with BONK"), and it is always visible where there is no hover (`@media (hover: none)`). Phones: tapping a row reveals its Pay button below it (`aria-expanded`), tapping another row moves it, tapping the same row hides it. Inactive rows (for example wrapped SOL in a token account) and "Other tokens" rows have no Pay button. When nothing listed matches a query of 2 or more characters (or a mint address), an "Other tokens" label shows the existing CoinGecko search results as inactive rows with the shortened mint, copy button and CoinGecko or GeckoTerminal link. "Show N more" after the top 50, the 300 token note, "No tokens yet." with Receive, skeleton rows, and the error message with Try again are kept. There is no Swap, filter or settings icon. Not checked in a browser.
- States: balance loading skeleton, "Couldn't load balance" with Retry (a dash, never a made up number), "No tokens yet." with a Receive link, "No payments yet.".
- Colors are Paydeck's own (charcoal, zinc, lime primary, sky accent). Not verified in a browser.

## Core screens

### Signup and onboarding
- The sign up page (first step) is a plain full height page: the Paydeck wordmark at the top, one narrow centered column (22rem max, 24px side padding on phones). Contents: heading "Create your Paydeck account", Email, Password (10+ characters), one primary "Create account" button, and "Already have an account? Log in". No explanations, no wallet buttons, no OR divider, no stepper on this step. Inputs use a visually hidden label plus a placeholder, are 48px tall on phones and 44px from 768px, and use `autocomplete` email and new-password.
- Steps 1 to 4 (Verify email, Choose a username, Account type, Connect wallet) share the reset page frame (`CardShell`): the dimmed, blurred wordmark, then a four-step stepper, then a bottom sheet with 24px top corners below 768px or a centered card (about 340px, 420px for Account type) from 768px. The stepper (`OnboardingStepper`) is not shown on the sign up step. Labels: "Verify Email", "Choose a Username", "Account type", "Connect wallet". Done steps are an accent circle with a check, the current step an accent circle with a soft ring, later steps an outlined circle, joined by a 1px line. It is an ordered list with `aria-current="step"` and hidden "Completed" or "Not started" text. Labels wrap to two lines on phones, never horizontal scrolling.
- Verify email: envelope tile, "Check your email", "We sent a link to <email>." (email in bold), primary "I've verified" (signs in with the password held in memory since sign up and opens the next step; "Not verified yet. Open the link in your email first." when the email is not confirmed; after a reload it is replaced by email and password fields with "Continue"), "Resend mail" on the left (Supabase resend, 60 second wait, "Mail sent." or a short error) and "Cancel" on the right (signs out and returns to /login). No code input and no other text.
- Email verified page (`/auth/verified`, opened from the mail link on any device): CardShell without stepper, check icon, "Email verified", "Go back to Paydeck and tap I've verified.", small "Continue here" link to /login. A reused link shows an info icon, "Link already used", "This link was already used. If you've verified, go back to Paydeck and tap I've verified, or log in." and a "Log in" link.
- Choose a username: icon circle with @, heading, one input with hidden label, a short availability or error line, primary "Continue".
- Account type: heading "Choose an account type", "You can upgrade later." (a Personal account can switch to Merchant from Settings), a radio group (`role="radiogroup"`, each card `role="radio"` with `aria-checked`, arrow keys, Space or Enter) of Personal ("Send and receive payments.") and Merchant ("Get paid with invoices."). The selected card has an accent border and a filled dot in the top right. A Merchant choice adds a Business name field. Primary "Continue" with a chevron, and a small "Back" link.
- Connect wallet: heading "Connect your wallet" and the same wallet buttons as the log in page (`LoginWallets`, same order, logos and "Last used" badge) with purpose link. When embedded wallets are enabled it first shows "Create a wallet", OR, "Connect my wallet".
- Clear progress and validation.
- Email/password signup.
- Email verification state.
- Username selection with availability feedback.
- Account type cards.
- Wallet connection and signed ownership verification.
- Explain why wallet connection is required.
- Loading, error, success, and retry states.

### Login
- Same plain layout as sign up (wordmark at top, narrow centered column, dark theme, cyber-lime primary button). Contents, top to bottom: heading "Log in to Paydeck", "Email or username" (autocomplete username), "Password" (current-password), "Forgot password?" aligned right under the password, one primary "Log in" button, a small "OR" divider, one outlined "Continue with <wallet>" button per supported wallet in the order Phantom, Solflare, Backpack, Jupiter Wallet, Trust Wallet, and "New to Paydeck? Create an account". No other text. The Terms and Privacy line is omitted because Paydeck has no terms or privacy pages.
- Wallet buttons show the wallet's own icon (the Wallet Standard icon when the wallet is detected, otherwise the official file in `public/brand/wallets/`, or a neutral wallet icon for Trust Wallet) and a small "Last used" badge on the wallet remembered on this device. Behavior per platform is unchanged: an installed wallet starts wallet sign in, a missing wallet on desktop opens its install link, on a phone Phantom, Solflare and Backpack start the deeplink login and Jupiter Wallet and Trust Wallet use the open-in-app or install link.
- Wallet picker (`WalletPicker`, used by the guest invoice checkout, Pay checkout fallback at Send, refund, Change wallet and recovery in Settings): shows the wallets not found in the browser with the exact log in button style, order, logos and "Last used" badge, via the shared `src/features/wallet/wallet-buttons.tsx`. Labels: "Continue with <Wallet>" starts the deeplink flow (Phantom, Solflare, Backpack on a phone), "Open in <Wallet> app" opens the wallet in-app browser, "Get <Wallet>" is the desktop install link. The explanation paragraphs and per wallet notes were removed. The only line is "Return to this browser after approving." after a deeplink starts. Not checked in a browser.
- Wallet sign-in option for already-linked wallets.
- Password reset.
- Generic credential errors to avoid enumeration.

### Password reset pages
- Both steps use one card over the dimmed, blurred page (wordmark only). Phones (below 768px): bottom sheet with 24px top corners and a short slide up (none under reduced motion). From 768px: centered card about 340px wide. It is a normal page section, not a modal.
- Request: accent circle with a key icon, "Reset your password", "Email" field (autocomplete email), primary "Send reset link", link "Back to log in". After sending, the field and button are replaced by a check circle, "Check your email", the address, and the "Back to log in" link. The message is the same whether or not the account exists.
- New password: email row with an initial letter avatar, accent circle with a lock icon, "Set a new password", "New password" field (new-password, minimum 10 characters, error shown only when violated), primary "Save password", text button "Log out". Behavior after saving is unchanged (sign out other sessions, password changed email, redirect to /app).
- Text removed: the success notice "If an account exists for that email, a reset link is on its way." and the hint "At least 10 characters."; headings changed from "Choose a new password".

### Personal home
- Clear primary actions: Pay, Receive.
- Wallet connection state and safe balance summary if implemented.
- Recent verified activity only.
- Avoid fake portfolio charts or unnecessary trading analytics.

### Pay
- Recipient username entry or QR scan. The Scan QR code button opens an in-app camera panel (account home and Pay only; the public landing page has no scanner and no camera code). The camera is requested only after the button is pressed, prefers the rear camera, offers Switch camera when more than one exists, and always shows a paste field for an invoice link, invoice reference or username. Camera errors (blocked, none found, busy, insecure connection, unsupported browser) each have their own message and keep the paste field. Rejected codes show a message and are never opened. Closing the panel, accepting a code or leaving the page stops the camera.
- Amount and currency.
- Token selector sourced from CoinGecko eligible token data.
- Quote review with USDC output and fee breakdown.
- Wallet signing and transaction state.
- Final verified receipt.

### Receive
- Permanent username receive QR.
- Receive page (`/app/receive`): below 768px a back arrow to Home and a centered "Receive" (bottom tab bar stays); from 768px the top bar shows "Receive" and the content sits in one centered card about 420px wide. Content: a white rounded QR card (240px image) with a small rounded Paydeck mark badge in the center (44px, under 20 percent of the QR width; the QR uses error correction level H so it still scans), "@username", the muted line "Scan to pay me on Paydeck.", a rounded pill with the link without the protocol (shortened if long) and a "Copy link" icon button (shows a check and "Link copied", or the manual copy message), a primary "Share" button (navigator.share with the title "Pay @username on Paydeck" and the link, otherwise copies the link), and a small "Download QR" text link that saves paydeck-<username>.png. The QR holds only the `/u/<username>` link. Not checked in a browser and the QR was not scanned.
- Never expose raw wallet address as the primary identity.

### Merchant dashboard
- Sales summary based only on verified payments.
- Sales page (`/app/sales`, Merchant only): stat cards (Received with the preferred currency estimate, Paid, Awaiting Payment, Needs review only above zero), status tabs with counts (All, Paid, Awaiting Payment, Underpaid, Draft, Expired, Cancelled), a date range select (Last 7 days, Last 30 days, All time, by created date) and a search field (description or invoice number), all client side on the loaded invoices. Desktop shows a table (Invoice, Total, Date, Status pill, Open and Receipt icon links); phones show cards with a back arrow header and a full width New invoice button. Refresh icon button and New invoice link (to `/app/invoices`) in the header. No customer, payment method, store, export or print features.
- Invoice list and status filters.
- Create invoice CTA.
- Recent activity.
- Keep metrics useful and avoid decorative charts without meaningful data.

### Create invoice
- Description.
- Amount and currency (NGN/USD/EUR).
- Expiry selection (default 15 minutes).
- Review and create.
- Show settlement explanation in concise language.
- No partial-payment or top-up controls.

### Invoice checkout
- Merchant identity and invoice details.
- Guest wallet connect.
- Token selector.
- Quote, fees, USDC output, and expiry.
- Clear wallet-signing step.
- Payment confirmation and verified receipt.
- Do not require account signup.

### Transaction details and receipt
- `/receipt/<reference>` (works signed out for guest payments): back arrow and centered "Transaction details" in a column up to 480px. Hero card (dark, subtle lime and cyan tint, thin lime to cyan strip at the bottom edge): type pill with icon (Payment, Invoice payment, Send as is), main amount (exact received USDC or exact token; for an invoice the invoice amount in its currency, except Underpaid which shows what arrived), local date and time, status pill. "About <preferred currency>" appears only here, for a signed in viewer on a plain USDC payment. Rows card shows only applicable rows: From, To, Paid with, Received, Invoice, Invoice number, Invoice amount, Extra received, Date, Reference, Transaction. No network fee row (not stored). Two short notices only: "Received, but the invoice is still unpaid." and "Received as <token>. Not refundable in Paydeck.". Refunds card only when refunds exist. Buttons: View receipt (lime), and Refund (recipient, confirmed, refundable; sheet on phones, dialog on desktop) or View on Solscan.
- `/receipt/<reference>/view`: paper receipt with Share as image and Share as PDF. Rows: Type, Sent by, Sent to, Recipient wallet, Paid with, Amount received, Invoice, Status, Reference, Transaction. No fiat estimates. No bank, account number, session ID, report or narration fields.

### Activity and receipt
- Activity page (`/app/activity`): one "Transactions" card with the latest 100 payments. Desktop table columns DATE (time for today, short date otherwise, browser time zone), TYPE (Sent or Received), DETAILS ("To: @name" or "From: @name", or "To: 7xKX...AbCd" / "From: 7xKX...AbCd" (short address, first and last 4) with a "Copy address" button when there is no username, then "Guest wallet" only if the address is unknown, invoice number, token route such as "BONK -> USDC" for Convert to USDC), RESULT (signed amount, green incoming, white outgoing, tiny token logo). Phones: back arrow and centered title, date groups (TODAY, YESTERDAY, short date), round logos. A muted status label shows only when not confirmed. Each row links to its receipt; the Copy address button is outside that link. Token names, symbols and logos come from the saved payment details or a CoinGecko lookup, with the short mint as fallback. Empty state "No activity yet.". No search, filters, menus or extra features.
- Verified payment status.
- Sender/recipient display names where safe.
- Actual token input and USDC output.
- Transaction link to a reputable Solana explorer.
- Fee details.
- Clear handling of pending, failed, underpaid, and requires-review states.

### Refund
- Merchant selects original payment.
- Full or partial refund amount.
- Destination shown from original verified payer wallet.
- Merchant signs a new USDC transaction.
- Clearly explain that a refund is a separate transaction.

### Settings
One page (`/app/settings`, `src/app/app/settings/page.tsx`) with three sections, each a small uppercase muted header over its own rounded card of rows (no sub navigation). Row: title, at most one short muted description, and on the right a button, copy button or select. Phones add a small line icon on the left, a header with a back arrow to Home and a centered "Settings" title, and a Log out row after the cards (the desktop sidebar has its own Log out, so the row is hidden from 768px). The desktop top bar title is "Settings" (`pageTitle`).
- **Account:** Username (@name), Email (when the session has one), Account type (Personal or Merchant; personal accounts get a "Switch to Merchant" button that opens the business name form and its "Switch to Merchant? This can't be undone." confirmation).
- **Preferences:** Currency (select, saves on change, "Saved"), Recipient gets (select "Send as is" or "Convert to USDC", only when the database can store it).
- **Wallet:** Linked wallet (short address and copy button; "Paydeck wallet" for an embedded wallet), the embedded wallet rows (Deposit, Export key, Passkey confirmation at Send) only where they were shown before, and Change wallet.
- **Change wallet:** one button. It opens a dialog (bottom sheet on phones, centered dialog from 768px; `role="dialog"`, `aria-modal`, focus moves in and returns, Escape closes) asking "Do you still have your current wallet?". "Yes, I have it" runs the existing two signature replace. "No, I lost it" runs the existing email code, new wallet signature and 48 hour recovery; merchant accounts also see "Merchant accounts also need admin approval." Wallet buttons appear only at the step that signs. An embedded wallet goes straight to the replace step. While a recovery is pending the row shows "Wallet change pending. Completes on <date>." with Cancel (and Complete once the wait is over) instead. A first signature waiting after a wallet app return reopens the replace step. Not checked in a browser.

## Global interaction requirements

Every interactive component must have:
- default,
- hover,
- focus-visible,
- pressed,
- disabled,
- loading,
- success,
- error states where relevant.

Use confirmation for irreversible or financially significant actions. Never hide transaction state behind a generic spinner.

## Accessibility and responsiveness

- WCAG 2.2 AA target.
- Semantic HTML and accessible names.
- Keyboard navigation and visible focus.
- Adequate color contrast.
- Touch targets sized for mobile use.
- Screen-reader announcements for status changes.
- Respect reduced-motion preferences.
- Test narrow mobile widths, tablet, laptop, and large desktop.
- Wallet connection and signing flows must be usable on mobile, including tested deep-link behavior where supported.

## Guest invoice checkout (checkpoint 2)
- Guest step 1: one "Review payment" button (the wallet picker shows only if no wallet is found, as the same wallet buttons as the log in page). Copy states that no account is created and the wallet is not saved.
- Guest step 2, before signing: merchant name, recipient wallet (full address), amount in USDC, payer wallet, and a line that this is a direct USDC transfer with no swap plus the Solana network fee. Buttons: Back (to the invoice page), Send.
- After payment: status messages, a link to the receipt, and an optional "Create a Paydeck account" link shown only after confirmation. It never interrupts the payment.

## Invoice checkout review (checkpoint 4)
Signed in payers on `/i/<reference>` see the invoice amount and the minimum acceptable USDC, see the same Amount box with the invoice amount fixed and read only (no amount field), and tap "Review payment" once the selected token (USDC by default) passes the eligibility check. The amount is calculated automatically. The review lists, each on its own row: invoice amount, minimum acceptable USDC, input token, available balance, calculated input, expected USDC output, minimum output after slippage, price impact, swap fee (total), platform fee, fee token, slippage (set automatically by Jupiter), network fee, recipient USDC account rent (from RPC) and total cost (input token plus SOL). Fees are never merged. An insufficient balance shows the input the invoice needs and what the wallet can spend. "Send" appears only for an order that meets the minimum. Normal Pay uses the Amount box (below). Both Pay and invoice checkout show one "Review payment" button and nothing else for wallets: no dropdown, no per-wallet buttons, no wallet detection UI. The review screen has two actions: "Back" and "Send". Back is a button, not a page link: it returns to the amount and token step (the invoice token step for an invoice) with the recipient, entered amount, selected token and Recipient gets choice kept, and discards the unsigned order. The phone or browser back button does the same, because entering review pushes one history entry (`pdReview` marker, `src/lib/payments/review-history.ts`, `use-review-history.ts`). Forward onto that entry shows the amount step and never restores the order. After Send the entry is replaced so back cannot reach a review that could submit again. Back from the amount step still goes to the previous page as before. Signed in payers get the order built from their verified wallet. "Send" opens the wallet's own approval prompt, and the signing account must equal the verified wallet. Guests connect the first compliant wallet through its own prompt when they press "Review payment". The wallet picker (open in app and install links) shows only when no wallet can be found at the moment it is needed.

## Amount box and token modal (Normal Pay and signed in invoice checkout)
- One dark rounded box titled "Amount". Left: the amount input (Normal Pay, placeholder "0", in the saved preferred currency with its symbol shown beside it and no currency selector) or the fixed invoice amount as read only text. A thin vertical divider. Right: a rounded token pill with the token logo (or letter), symbol and a down chevron. Under the pill, right aligned: a small wallet icon and the selected token's comma grouped wallet balance. The colors are the existing Paydeck dark system.
- The pill shows USDC by default. It looks inactive (dimmed, `aria-disabled="true"`, still focusable) until the amount is valid and above zero (always active for an invoice). In Normal Pay, pressing it in that state does not open the modal. It shows "Enter an amount first." directly under the Amount box for 2.5 seconds (muted small text in an `aria-live="polite"` region, timer restarted by each press and cleared on unmount) and moves focus to the amount input. The text is not shown while the portfolio is still loading. With a valid amount the pill opens the token modal. A guest invoice shows USDC as a fixed label, not a button, and cannot choose another token.
- The modal is `role="dialog"` with `aria-modal`, focus moves to the search bar and is trapped, Escape, a backdrop click and a close button (44px) close it and focus returns to the pill. Full width bottom sheet on mobile, centered panel from the sm breakpoint. It holds the search bar first, then the token list, with every rule of the token selector below. Tokens that cannot pay this amount are inactive and cannot be chosen.
- Choosing a token closes the modal and the pill shows its logo and symbol. The server eligibility check then runs ("Checking..." is shown). "Review payment" is disabled until the amount is valid and the selected token is eligible. USDC is the default, so it becomes active once the amount is valid and USDC passes. If USDC cannot cover the amount the pill stays on USDC, the message "Not enough USDC. Choose another token." shows and Review stays disabled. Any chosen token that cannot cover the amount stays chosen (the pill does not revert to USDC): the box shows "Not enough <token>. Choose another token." and Review stays disabled, so the payer can lower the amount, pick another token or top up. Opening the token modal loads the balances again, so a top up is picked up. Opening Pay from the Tokens page (`/app/pay?token=<mint>`, a base58 32 byte address, anything else ignored) selects that token once the portfolio loads, after the recipient step as usual (the recipient is never skipped or filled). The same eligibility check runs (at a nominal 1 USDC, since no amount exists yet). A token that is not in the portfolio, is inactive, or is rejected for a reason other than the amount leaves USDC selected and shows one note under the box, "<symbol> can't be used to pay: <reason>." ("That token can't be used to pay." without a symbol). Picking a token in the modal clears the note. Normal Pay only.
- There is no separate "Token amount" field and no "Use suggested amount" button on Normal Pay. The token amount is computed from the entered amount and shown as "You send" in the review. USDC needs exactly the entered USDC amount. Other tokens use the estimate with a small buffer. The server still calculates and validates everything.
- There is no MAX chip. The `/app/tokens` page has its own layout (see Home, Tokens page).
- Not verified in a browser (no DOM test environment): layout, focus trap, mobile sheet, keyboard flow.

## Token selector (checkpoint 3)
The selector lists the signed in user's wallet tokens, not a global token list. Values use the account's preferred currency (NGN, USD, EUR; default USD, changed only in Settings, no per device choice). The selector has no currency control, on the Pay page or on the tokens page; it shows "Values shown in USD. Change this in Settings." with a link to Settings. The top 50 tokens by value are listed and the rest sit behind "Show more". Rows show logo (or letter), symbol, name, balance and value, with frozen amounts noted as not spendable. Tokens that can never be paid (unsupported program or extension) or whose balance clearly cannot cover the amount owed are disabled with a short reason. In checkout the server eligibility check runs after a token is chosen in the modal (see "Amount box and token modal"). Below the list, "Search by token name, symbol or address" searches as you type (350 ms debounce, two character minimum, stale requests aborted) and lists up to 10 results, tokens the wallet holds first. Each result shows logo (or letter), symbol, name, a "Price" line (one token in the preferred currency), the wallet quantity, its value in the preferred currency and the shortened mint ("AbCd...wXyZ", full address in the title) with a copy button and, to its right, a small official CoinGecko logo linking to the token's CoinGecko page (or the GeckoTerminal logo linking to its GeckoTerminal Solana page when there is no valid coin id). The link opens in a new tab (`rel="noopener noreferrer"`), has a label such as "View BONK on CoinGecko", a 44px hit area around a 16px logo, and sits outside the selectable row button so it never selects the token, including on inactive rows. It is not shown in the wallet holdings list. If the logo file fails to load, a plain text link is shown. A token the wallet does not hold is shown inactive (aria-disabled, not clickable, dimmed) with quantity 0 and a zero value such as "₦0.00", and no message. A held token whose value is below the amount owed is inactive with its real quantity and value and the reason "Balance is not enough for this payment." Tokens with a Token-2022 extension, frozen balance, thin liquidity or volume are inactive with their reason. Route problems are found when a row is chosen (server eligibility check). An empty result shows a short notice. The old "Your wallet does not hold this token" message was removed. The main list rule is unchanged. Not verified in a browser (no DOM test environment).

## Preferred currency display

The account's preferred currency (stored server side) is the default for new invoice currency, the Normal Pay amount field (pay a user, no currency selector on that page; the amount label shows the saved currency and it changes only in settings), token portfolio values, the dashboard, sales totals and activity. USDC amounts stay exact and primary; values in the preferred currency are labelled estimates. An invoice keeps the currency its creator chose. That amount is the only billed amount. A signed in payer who prefers another currency also sees a clearly labelled, informational estimate in their own currency, never used for billing or settlement. A guest has no preference and sees the invoice currency and the USDC to pay.

## Payment review messages added with the approved decisions
- USDC payer (signed in): the review shows a direct transfer with the amount, recipient and network fee rows only. There are no route, price impact or swap fee rows.
- SOL shortfall: "You need about X SOL for network fees. Add SOL to your wallet and try again." No transaction is shown or signed. A swap order refused for the same reason shows "Your wallet does not have enough SOL for network fees."
- Transfer fee token (only when `TOKEN_2022_TRANSFER_FEE_SUPPORT` is on): the fee is a separate row and the amount sent is larger than the amount that arrives. When the flag is off the token is listed but disabled as unsupported.
- Too many guest order requests: a short "try again shortly" state (HTTP 429 with `Retry-After`), not a failure of the invoice.
- A swap quote that cannot guarantee the minimum after slippage is refused ("This quote cannot guarantee the amount this invoice needs. Try again or choose a different token.").
- Estimates in the preferred currency are always labelled as estimates, never as settlement amounts.

## Embedded wallets, address recipients, Recipient gets (2027-01-10)
- **Onboarding:** two secondary buttons of equal weight, "Create a wallet", a separator "OR", "Connect my wallet". Shown only when embedded wallets are configured and the database migration is applied.
- **Settings:** Embedded wallet panel (recovery text, Export key, Deposit link, and the Passkey confirmation at Send control, off by default; see the Openfort section below). Recipient gets control (Send as is or Convert to USDC). Replace wallet warns that funds stay in the old wallet and must be moved first.
- **Deposit** (`/app/deposit`): wallet address, copy and QR. No fee note.
- **Pay:** heading "Pay a username or address". An address shows in full with "Transfers to an address can't be reversed. Check it carefully." A Paydeck wallet also shows the username. A segmented control under the Amount box sets Recipient gets for the payment. Rent row shows only when the recipient USDC account is missing.
- **Receipt and activity:** Send as is shows the token amount, not USDC, and no refund action.
- **Scanner:** reads address and Solana Pay transfer requests, locks recipient, token and amount from the request. UI text says "Solana Pay request".
- Not verified in a browser.

## Openfort embedded wallet screens (2027-01-11)
- **Onboarding wallet step:** "Create a wallet", a line "OR", "Connect my wallet". Neither button is highlighted. The Openfort SDK loads only after "Create a wallet" is chosen. Openfort's own wallet screens are never shown.
- **Recovery text:** the wallet is protected by a passkey on this device and account. Paydeck cannot recover it for you.
- **Password dialog (Paydeck's own):** minimum 12 characters, a confirm field, and a warning that Paydeck cannot reset the password. It opens automatically only when the browser reports no PRF support or Openfort returns a PRF not supported error. After any other passkey failure the error is shown with a button "Create a wallet with a password instead". It is never automatic then.
- **Signing unavailable text:** "Paydeck wallet signing is unavailable right now. Try again later." Shown for a 402 or 429 from Openfort. No automatic retry. No password fallback is offered in onboarding in that case.
- **Deposit** (`/app/deposit`): wallet address, QR, copy address button, no network fee note. A link is on the home page.
- **Settings, Export key:** shows a Reveal key button. The key is not on the page before it. Reveal runs the Paydeck passkey confirmation (if on), then Openfort's own verification, then shows the key for 30 seconds (removed on Hide, tab switch, navigation). The text says the key is shown on this page and is never sent to Paydeck's server.
- **Settings, Passkey confirmation at Send:** a control to turn on (register a passkey, then confirm it once) and turn off (needs a passkey confirmation). Text states that it protects the Send action in Paydeck, not the key, that it is separate from the wallet recovery passkey, and that if the passkey is lost the owner cannot send from Paydeck or turn it off. Hidden for external wallets and before the migration is applied. In a browser without WebAuthn the button is disabled with a note. In a browser that cannot report the passkey public key, turning it on fails with the message "This browser cannot create a passkey that Paydeck can use."
- **Settings, passkey reset:** under the check control, only while the check is on and the reset state is available. States: a link "I lost my passkey" (sends a code to the registered email), a code field with Confirm email, a Request reset (48 hour wait) button, a waiting notice with the completion date and a Cancel reset button (the check stays on), and after completion a notice that the check is off. Hidden when the reset state is unavailable (migration not applied).
- **Replace wallet:** warns that funds stay in the old wallet and must be moved first, for both wallet kinds, and lets the person pick the new wallet type.
- **At Send with the passkey check on:** the browser asks for the passkey before the wallet signs.
- Not verified in a browser.

## Send with a linked wallet app (fix-send-direct-wallet)
- On a phone with no injected wallet, tapping Send opens the wallet app the account's verified wallet uses (Phantom, Solflare or Backpack) with no wallet chooser. A short status line says "Opening <wallet>". If the user stays in the wallet app, they switch back and tap Send again.
- The wallet picker shows only when no wallet is remembered, the remembered wallet is Jupiter Wallet or Trust Wallet, or the browser is a desktop without an extension. If opening the wallet app fails, an error shows with a small "Use a different wallet" link that opens the picker.
- Desktop with an extension is unchanged.

## Wallet detected at Review, quote updated at Send (D-49)
- Review payment finds the signing wallet without a wallet popup. At Send, if the wallet is Phantom and the quote used a route Phantom cannot sign, the wallet does not open. The review is replaced with a fresh quote and the info notice "The quote was updated for your wallet. Review it and press Send." is shown above the Back and Send buttons. The payer presses Send again. The notice clears on the next Send or when leaving review.

## Copy link and button types (fix-invoice-copy-link)
- After an invoice is created, the success panel (message, link, Copy link, Open invoice and QR) replaces the form and is not inside a form. Copy link never submits anything. It shows "Copied" for a successful copy. If the clipboard is blocked, the link text is selected and "Copy the link manually." is shown. The panel stays visible.
- The form returns only when the user taps "Create another invoice", so the same create request cannot be sent twice by accident.
- The shared Button defaults to type="button". Real submit buttons set type="submit" explicitly.
- The invoice create API names the field that failed, for example "Enter a valid amount, for example 25 or 25.50.".
