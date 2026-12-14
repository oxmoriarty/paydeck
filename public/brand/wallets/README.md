# Wallet logos

Official logo files taken unmodified from each wallet's own brand kit, downloaded 2026-12-14 (system date of the download). Do not edit, recolor or redraw them. Served same-origin. When a wallet is detected in the browser, the log in page shows the icon the wallet itself provides through Wallet Standard instead.

| File | Wallet | Original file | Source |
| --- | --- | --- | --- |
| `phantom.svg` | Phantom | `Phantom App Icon/phantom-app-icon-drkprpl.svg` | Press Kit ("Nov 2024.zip") linked from https://phantom.com/en/learn/guides |
| `solflare.svg` | Solflare | `solflare-brand-kit/SVG/Solflare_INSIGNIA_Obsidian_Noir_BACKGROUND_Yellow.svg` | https://www.solflare.com/solflare-brand-kit.zip |
| `backpack.svg` | Backpack | `backpack-symbol-color.svg` | https://backpack.exchange/brand (`/marketing/brand/assets/symbol/backpack-symbol-color.svg`) |
| `jupiter.svg` | Jupiter Wallet | `JupiterLogo/logo-bright.svg` | Jupiter Brand Kit, https://developers.jup.ag/docs/resources/brand-kit (`jup-ag/docs`, `static/files/brand-kit/jupiter-brand-kit.zip`) |

Missing: Trust Wallet. Its press kit (https://trustwallet.com/press, `logos.zip`) only has logos that include the wordmark, none is the shield alone. Until a shield only file is added as `trust.svg` (then register it in `src/features/auth/login-wallet-list.ts`), a neutral wallet icon is shown for Trust Wallet when it is not detected.
