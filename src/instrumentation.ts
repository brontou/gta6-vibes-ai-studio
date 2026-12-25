/**
 * Next.js instrumentation hook — runs once when the server boots.
 * Arms the Auto-Hunter background loop (60s ticks) so hunting,
 * finalizing and auto-publishing work without any page being open.
 * Also arms the Telegram Cloud Storage boot sequence: interrupted
 * transfer recovery + the @gtavis_bot control long-polling loop
 * (menus, AI commands) when a control token is configured.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { ensureHunterLoop } = await import("./lib/hunter");
      ensureHunterLoop();
    } catch (e) {
      console.error("[instrumentation] hunter loop failed to arm:", e);
    }
    try {
      const { tcseBoot } = await import("./lib/tcse/bot");
      void tcseBoot();
    } catch (e) {
      console.error("[instrumentation] tcse boot failed:", e);
    }
  }
}
