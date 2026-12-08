export type AIProvider = "local" | "api" | "codex";
export type AISettings = {
  provider: AIProvider;
  model: string;
  hasApiKey: boolean;
  hasCodexLogin: boolean;
};
export const localSettings: AISettings = {
  provider: "local",
  model: "gpt-6-luna",
  hasApiKey: false,
  hasCodexLogin: false,
};
export async function readJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      detail =
        typeof body.detail === "string"
          ? body.detail
          : typeof body.detail?.message === "string"
            ? body.detail.message
            : "";
    } catch {
      /* Fall back to the response status if there is no JSON detail. */
    }
    throw new Error(
      detail || `The request could not be completed (${response.status}).`,
    );
  }
  return response.json();
}

/** Open a web page in the system browser (the app's own window opens none). */
export async function openExternal(url: string): Promise<void> {
  if (!/^https:\/\//.test(url)) return;
  if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else window.open(url, "_blank", "noopener,noreferrer");
}
