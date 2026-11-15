let hosted = false;
export const isHostedLibrary = () => hosted;

export async function initializeHosting() {
  try {
    const response = await fetch("/api/library/config", { cache: "no-store" });
    if (!response.ok) return;
    const config = await response.json();
    hosted = config.hosted === true;
    if (hosted && !config.authenticated) {
      location.replace("/login");
      // Keep the reader from making protected requests during navigation.
      await new Promise(() => {});
    }
  } catch {
    /* The cached shell still supplies the offline explanation. */
  }
}
