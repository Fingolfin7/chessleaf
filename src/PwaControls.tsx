import { useEffect, useState } from "react";
import { canInstall, install, isInstalled, isIosSafari } from "./pwa";
import "./pwa.css";

export function InstallChessleaf() {
  const [, update] = useState(0);
  useEffect(() => {
    const changed = () => update((value) => value + 1);
    window.addEventListener("chessleaf-install", changed);
    return () => window.removeEventListener("chessleaf-install", changed);
  }, []);
  if (isInstalled()) return null;
  if (canInstall())
    return (
      <p className="install-chessleaf">
        <button type="button" onClick={() => void install()}>
          Install Chessleaf
        </button>
      </p>
    );
  if (isIosSafari() && window.isSecureContext)
    return (
      <p className="install-chessleaf">
        In Safari, tap Share, then Add to Home Screen.
      </p>
    );
  return null;
}

export function LibraryConnection() {
  const [offline, setOffline] = useState(
    import.meta.env.PROD && !navigator.onLine,
  );
  const [checking, setChecking] = useState(false);
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    let alive = true;
    let pending = false;
    async function check() {
      if (pending) return;
      pending = true;
      try {
        const response = await fetch("/api/health", {
          cache: "no-store",
          signal: AbortSignal.timeout(5000),
        });
        if (alive && !response.ok) setOffline(true);
      } catch {
        if (alive) setOffline(true);
      } finally {
        pending = false;
      }
    }
    const lost = () => setOffline(true);
    void check();
    window.addEventListener("online", check);
    window.addEventListener("offline", lost);
    window.addEventListener("focus", check);
    const timer = window.setInterval(check, 30000);
    return () => {
      alive = false;
      clearInterval(timer);
      window.removeEventListener("online", check);
      window.removeEventListener("offline", lost);
      window.removeEventListener("focus", check);
      document.body.classList.remove("library-offline");
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle("library-offline", offline);
  }, [offline]);
  if (!offline) return null;
  return (
    <main className="library-unreachable" role="alert">
      <img src="/leaf.svg" width="48" height="48" alt="" />
      <h1>Chessleaf can't reach your library.</h1>
      <p>
        Check your internet connection and retry. A hosted library may take a
        minute to wake up. For a local library, keep Chessleaf running on your
        computer on the same network.
      </p>
      <button
        type="button"
        disabled={checking}
        onClick={async () => {
          setChecking(true);
          try {
            const response = await fetch("/api/health", {
              cache: "no-store",
              signal: AbortSignal.timeout(5000),
            });
            if (response.ok) location.reload();
          } catch {
            /* Keep the explanation visible until the library is reachable. */
          } finally {
            setChecking(false);
          }
        }}
      >
        {checking ? "Checking…" : "Retry"}
      </button>
    </main>
  );
}
