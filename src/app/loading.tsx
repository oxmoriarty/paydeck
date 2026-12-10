import { Loader2 } from "lucide-react";

export default function Loading() {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-xl items-center justify-center px-4" aria-busy="true">
      <Loader2 className="size-6 animate-spin text-muted" aria-hidden />
      <span className="sr-only">Loading</span>
    </main>
  );
}
