import { Activity, ArrowDownToLine, ArrowUpRight, FileText, House, QrCode, Settings, Store, type LucideIcon } from "lucide-react";
import type { NavIconName } from "./nav";

const ICONS: Record<NavIconName, LucideIcon> = {
  home: House,
  pay: ArrowUpRight,
  receive: QrCode,
  activity: Activity,
  invoices: FileText,
  sales: Store,
  deposit: ArrowDownToLine,
  settings: Settings,
};

export function NavIcon({ name, className = "size-5" }: { name: NavIconName; className?: string }) {
  const Icon = ICONS[name];
  return <Icon className={className} aria-hidden strokeWidth={1.75} />;
}
