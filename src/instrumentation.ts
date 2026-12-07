/**
 * Next.js instrumentation hook — runs once when the server boots.
 * Arms the Auto-Hunter background loop (60s ticks) so hunting,
 * finalizing and auto-publishing work without any page being open.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      const { ensureHunterLoop } = await import("./lib/hunter");
      ensureHunterLoop();
    } catch (e) {
      console.error("[instrumentation] hunter loop failed to arm:", e);
    }
  }
}
