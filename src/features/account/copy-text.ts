export const COPY_MANUAL_MESSAGE = "Copy the link manually.";

export type CopyResult = "copied" | "failed";

/** Copies text with the given clipboard. Never throws, so a click cannot break the page. */
export async function copyText(value: string, clipboard: Pick<Clipboard, "writeText"> | undefined): Promise<CopyResult> {
  if (!clipboard) return "failed";
  try {
    await clipboard.writeText(value);
    return "copied";
  } catch {
    return "failed";
  }
}
