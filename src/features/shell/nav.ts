/** Framework-free navigation rules for the signed in app shell. */

export type NavIconName = "home" | "pay" | "receive" | "activity" | "invoices" | "sales" | "deposit" | "settings";
export type NavItem = { href: string; label: string; icon: NavIconName };

/** Sidebar items in order. Invoices and Sales are merchant only. Deposit shows only for a Paydeck wallet with embedded wallets on. */
export function sidebarItems({ merchant, deposit }: { merchant: boolean; deposit: boolean }): NavItem[] {
  return [
    { href: "/app", label: "Home", icon: "home" },
    { href: "/app/pay", label: "Pay", icon: "pay" },
    { href: "/app/receive", label: "Receive", icon: "receive" },
    { href: "/app/activity", label: "Activity", icon: "activity" },
    ...(merchant
      ? [
          { href: "/app/invoices", label: "Invoices", icon: "invoices" as const },
          { href: "/app/sales", label: "Sales", icon: "sales" as const },
        ]
      : []),
    ...(deposit ? [{ href: "/app/deposit", label: "Deposit", icon: "deposit" as const }] : []),
    { href: "/app/settings", label: "Settings", icon: "settings" },
  ];
}

/** The four bottom tabs on phones. Merchants reach Invoices and Sales from Home. */
export const TAB_ITEMS: NavItem[] = [
  { href: "/app", label: "Home", icon: "home" },
  { href: "/app/pay", label: "Pay", icon: "pay" },
  { href: "/app/activity", label: "Activity", icon: "activity" },
  { href: "/app/settings", label: "Settings", icon: "settings" },
];

/** Home matches only itself. Any other item also matches its sub pages (an invoice page keeps Invoices active). */
export function isActive(pathname: string, href: string): boolean {
  if (href === "/app") return pathname === "/app";
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** Pages reached from Home keep the closest tab highlighted. Sales and Invoices belong to Home on phones. */
export function isTabActive(pathname: string, href: string): boolean {
  if (href === "/app") return pathname === "/app" || /^\/app\/(invoices|sales|receive|deposit|tokens)(\/|$)/.test(pathname);
  return isActive(pathname, href);
}

export function initials(username: string): string {
  return (username.replace(/[^a-zA-Z0-9]/g, "").slice(0, 2) || "?").toUpperCase();
}

export function shortAddress(address: string): string {
  return address.length > 10 ? `${address.slice(0, 4)}...${address.slice(-4)}` : address;
}

/** The title in the desktop top bar. Pages without one leave it empty (they show their own heading). */
export function pageTitle(pathname: string): string {
  if (pathname === "/app") return "Home";
  if (pathname === "/app/tokens") return "Tokens";
  if (pathname === "/app/activity") return "Activity";
  if (pathname === "/app/receive") return "Receive";
  if (pathname === "/app/settings") return "Settings";
  if (pathname === "/app/sales") return "Sales";
  // Public pages that also render inside the shell for a signed in account. The paper receipt (/view) is not wrapped.
  if (/^\/i\/[^/]+$/.test(pathname)) return "Pay invoice";
  if (/^\/receipt\/[^/]+$/.test(pathname)) return "Transaction details";
  return "";
}
