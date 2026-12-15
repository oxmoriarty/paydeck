/** Shown inside the app shell while a signed in page loads, so a tap on a link gives feedback at once. */
export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-5xl animate-pulse space-y-4 px-4 py-6 md:px-8" aria-busy="true">
      <div className="h-8 w-48 rounded-lg bg-surface" />
      <div className="h-40 rounded-2xl border border-border bg-surface" />
      <div className="h-24 rounded-2xl border border-border bg-surface" />
      <span className="sr-only">Loading</span>
    </div>
  );
}
