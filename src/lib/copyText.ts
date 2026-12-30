/**
 * Put text on the clipboard, from the tap that asked for it.
 *
 * Android's WebView refuses the Clipboard API outright ("Write permission
 * denied"), even inside a tap, while the old copy command still reaches the
 * system clipboard from a selected, off-screen field. So the API first, where
 * a browser or the Mac grants it, and the copy command after. Focus goes back
 * where it was, so the keyboard does not spring up or move.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const was = document.activeElement as HTMLElement | null;
    const box = document.createElement("textarea");
    box.value = text;
    box.readOnly = true;
    box.setAttribute("aria-hidden", "true");
    box.style.cssText = "position:fixed;top:0;left:-9999px;opacity:0;";
    document.body.appendChild(box);
    box.select();
    box.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    box.remove();
    was?.focus?.();
    return ok;
  }
}
