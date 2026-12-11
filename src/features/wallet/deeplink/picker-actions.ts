/** Pure choice of what the wallet picker offers for each undetected wallet. Unit tested. */
import { buildMobileLink, type SupportedWallet } from "@/features/wallet/supported-wallets";

export interface PickerPage {
  mobile: boolean;
  location: { origin: string; pathname: string; search: string };
}

export interface PickerActions {
  /** Same-device connect that returns the user to this browser. Only Phantom, Solflare and Backpack. */
  deeplink: { label: string } | null;
  link: { href: string; label: string; external: boolean };
  /** Shown when the wallet cannot send the user back to this browser. */
  note: string | null;
}

/**
 * @param deeplinkEnabled the caller can complete a deeplink flow for its purpose (sign in, link, replace, recover).
 */
export function pickerActions(w: SupportedWallet, page: PickerPage, deeplinkEnabled: boolean, needsSignAndSend = false): PickerActions {
  const browse = page.mobile ? buildMobileLink(w, page.location) : null;
  // Refunds need send-and-sign. Phantom's deeplink cannot do it, so it gets no deeplink button for a refund.
  const canDeeplink = page.mobile && deeplinkEnabled && !!w.deeplink && (!needsSignAndSend || w.deeplink.supportsSignAndSend);
  let link: PickerActions["link"];
  if (browse) {
    link = { href: browse, label: canDeeplink ? `Open Paydeck inside ${w.displayName} app instead` : `Open in ${w.displayName} app`, external: false };
  } else {
    link = { href: w.installUrl, label: `Get ${w.displayName}`, external: true };
  }
  const note =
    page.mobile && deeplinkEnabled && needsSignAndSend && w.deeplink && !w.deeplink.supportsSignAndSend
      ? `${w.displayName}'s app link cannot send-and-sign a transaction, which Paydeck needs for refunds. Nothing was sent. Open Paydeck inside the ${w.displayName} app to refund from there, or use Solflare or Backpack.`
      : page.mobile && !w.deeplink ? `${w.displayName} cannot return you to your browser. You would continue inside the wallet app, where you may need to log in to Paydeck again.` : null;
  return { deeplink: canDeeplink ? { label: `Connect with ${w.displayName} app` } : null, link, note };
}
