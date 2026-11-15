type InstallPrompt = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
};
let prompt: InstallPrompt | null = null;
const changed = () => window.dispatchEvent(new Event("chessleaf-install"));
const standalone = matchMedia("(display-mode: standalone)");
let installed = false;
export const isInstalled = () =>
  installed ||
  standalone.matches ||
  Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
export const canInstall = () => !isInstalled() && Boolean(prompt);
export const isIosSafari = () =>
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
export async function install() {
  const pending = prompt;
  if (!pending) return;
  prompt = null;
  changed();
  await pending.prompt();
  await pending.userChoice;
}

// Set up at module load so an early beforeinstallprompt is not missed.
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  prompt = event as InstallPrompt;
  changed();
});
window.addEventListener("appinstalled", () => {
  installed = true;
  prompt = null;
  changed();
});
standalone.addEventListener("change", changed);

export function registerPwa() {
  if (import.meta.env.PROD && "serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker
        .register("/sw.js", { updateViaCache: "none" })
        .catch(() => {
          /* Installation stays optional on insecure LAN origins. */
        });
    });
  }
}
