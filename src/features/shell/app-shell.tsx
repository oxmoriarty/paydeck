"use client";

import { Check, Copy, PanelLeftClose, PanelLeftOpen } from "lucide-react";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { BrandLogo } from "@/components/brand-logo";
import { copyText } from "@/features/account/copy-text";
import { LogoutButton } from "@/features/auth/logout-button";
import { initials, isActive, isTabActive, pageTitle, shortAddress, sidebarItems, TAB_ITEMS } from "./nav";
import { NavIcon } from "./nav-icon";
import { useLocalFlag } from "./use-local-flag";

export const SIDEBAR_COLLAPSED_KEY = "paydeck.sidebar.collapsed";

const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";

/** Shows at once inside a Link while its page is loading, so a tap never looks ignored. Must be a child of the Link. */
function LinkPending() {
  const { pending } = useLinkStatus();
  return pending ? <span className="absolute right-2 top-2 size-1.5 animate-pulse rounded-full bg-primary" aria-hidden /> : null;
}

/** Avatar with the first letters of the username. */
export function Avatar({ username }: { username: string }) {
  return (
    <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-semibold text-primary" aria-hidden>
      {initials(username)}
    </span>
  );
}

export function CopyAddress({ address }: { address: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label={copied ? "Wallet address copied" : "Copy wallet address"}
      onClick={async () => {
        if ((await copyText(address, navigator.clipboard)) === "copied") {
          setCopied(true);
          setTimeout(() => setCopied(false), 2000);
        }
      }}
      className={`inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-muted hover:text-fg ${FOCUS}`}
    >
      {copied ? <Check className="size-4 text-primary" aria-hidden /> : <Copy className="size-4" aria-hidden />}
    </button>
  );
}

/**
 * Frame for every signed in page. From 768px: a left sidebar (collapsible to an icon rail) and a top bar with the page
 * title and the account chip. Below 768px: a fixed bottom tab bar with four tabs. The page content is the `children`.
 */
export function AppShell({ username, address, merchant, children }: { username: string; address: string; merchant: boolean; children: ReactNode }) {
  const pathname = usePathname();
  const [collapsed, setCollapsed] = useLocalFlag(SIDEBAR_COLLAPSED_KEY);
  const items = sidebarItems({ merchant });

  return (
    <div className="min-h-dvh md:flex">
      <aside
        data-collapsed={collapsed}
        className={`hidden shrink-0 flex-col border-r border-border bg-[#0c0c0f] md:sticky md:top-0 md:flex md:h-dvh ${collapsed ? "w-14" : "w-52"}`}
      >
        <div className={`flex items-center py-3 ${collapsed ? "flex-col gap-1 px-1.5" : "justify-between pl-2 pr-2"}`}>
          <BrandLogo href="/app" collapsed={collapsed} className={collapsed ? "!px-0 justify-center size-11" : ""} />
          <button
            type="button"
            onClick={() => setCollapsed(!collapsed)}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            aria-expanded={!collapsed}
            className={`inline-flex size-11 items-center justify-center rounded-lg text-muted hover:bg-surface hover:text-fg ${FOCUS}`}
          >
            {collapsed ? <PanelLeftOpen className="size-5" aria-hidden /> : <PanelLeftClose className="size-5" aria-hidden />}
          </button>
        </div>
        <nav aria-label="Main" className={`flex-1 overflow-y-auto py-2 ${collapsed ? "px-1.5" : "px-2"}`}>
          <ul className="space-y-1">
            {items.map((item) => {
              const active = isActive(pathname, item.href);
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    aria-label={collapsed ? item.label : undefined}
                    title={collapsed ? item.label : undefined}
                    className={`press relative flex min-h-11 items-center rounded-xl text-sm font-medium transition-colors active:bg-surface ${FOCUS} ${collapsed ? "justify-center" : "gap-3 px-3"} ${active ? "bg-surface text-fg" : "text-muted hover:bg-surface/60 hover:text-fg"}`}
                  >
                    <NavIcon name={item.icon} className={`size-5 ${active ? "text-primary" : ""}`} />
                    {!collapsed && item.label}
                    <LinkPending />
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className={`py-3 ${collapsed ? "px-1.5" : "px-2"}`}>
          <LogoutButton link iconOnly={collapsed} />
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="hidden h-16 items-center justify-between gap-4 px-8 md:flex">
          <p className="text-xl font-semibold">{pageTitle(pathname)}</p>
          <div className="flex items-center rounded-full border border-border bg-surface pl-1 pr-1">
            <Link href="/app/settings" aria-label={`Account settings for @${username}`} className={`press flex min-h-11 items-center gap-2 rounded-full pl-1 pr-2 ${FOCUS}`}>
              <Avatar username={username} />
              <span className="text-left text-sm leading-tight">
                <span className="block font-medium">@{username}</span>
                <span className="block text-xs tabular-nums text-muted">{shortAddress(address)}</span>
              </span>
            </Link>
            <CopyAddress address={address} />
          </div>
        </header>
        <div className="app-content min-w-0 flex-1 pb-[calc(5rem+env(safe-area-inset-bottom))] md:pb-0">{children}</div>
      </div>

      <nav aria-label="Tabs" className="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-[#0c0c0f]/95 pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden">
        <ul className="grid grid-cols-4">
          {TAB_ITEMS.map((item) => {
            const active = isTabActive(pathname, item.href);
            return (
              <li key={item.href}>
                <Link
                  href={item.href}
                  aria-current={active ? "page" : undefined}
                  className={`press relative flex min-h-14 flex-col items-center justify-center gap-1 text-xs font-medium active:bg-surface/60 ${FOCUS} ${active ? "text-fg" : "text-muted"}`}
                >
                  <NavIcon name={item.icon} className={`size-6 ${active ? "text-primary" : ""}`} />
                  {item.label}
                  <LinkPending />
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
