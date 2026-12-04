import { useEffect, useRef, useState } from "react";
import {
  type AISettings,
  localSettings,
  isLocalDesktop,
  sessionRequest,
  setSession,
  storedSession,
} from "./ai";
import "./settings.css";
import { InstallChessleaf } from "./PwaControls";
import { isLocalApp } from "./local/mode";
import { LibrarySync } from "./LibrarySync";
import { isHostedLibrary, currentAccount } from "./hosting";

type Login = {
  loginId: string;
  userCode: string;
  verificationUrl: string;
  interval: number;
  expiresAt: string | number;
};
export function Settings({
  onClose,
  onChange,
}: {
  onClose: () => void;
  onChange: (settings: AISettings) => void;
}) {
  const [settings, setSettings] = useState<AISettings>(localSettings);
  const [key, setKey] = useState(""),
    [pairToken, setPairToken] = useState(""),
    [pairCode, setPairCode] = useState("");
  const [login, setLogin] = useState<Login | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const dialog = useRef<HTMLDivElement>(null),
    close = useRef<HTMLButtonElement>(null);
  const alive = useRef(true),
    // A choice made while saved settings are still loading must survive them.
    chosen = useRef(false);
  async function refresh(keepSelection = false) {
    const value = await sessionRequest<AISettings>("/api/ai/settings");
    if (alive.current) {
      setSettings((previous) =>
        keepSelection || chosen.current
          ? { ...value, provider: previous.provider, model: previous.model }
          : value,
      );
      onChange(value);
      if (isLocalDesktop() && !isLocalApp) setPairCode(storedSession());
    }
  }
  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    if (isLocalDesktop() || isHostedLibrary() || storedSession()) {
      setBusy(true);
      refresh()
        .catch((e) => setError(e.message))
        .finally(() => setBusy(false));
    }
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      alive.current = false;
      setKey("");
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);
  async function action(run: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await run();
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <div
      className="settings-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        ref={dialog}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
          if (e.key === "Tab") {
            const nodes = Array.from(
              dialog.current?.querySelectorAll<HTMLElement>(
                "button:not(:disabled),input:not(:disabled),select:not(:disabled),a[href],textarea",
              ) ?? [],
            );
            if (e.shiftKey && document.activeElement === nodes[0]) {
              e.preventDefault();
              nodes.at(-1)?.focus();
            } else if (!e.shiftKey && document.activeElement === nodes.at(-1)) {
              e.preventDefault();
              nodes[0]?.focus();
            }
          }
        }}
      >
        <header>
          <div>
            <h2 id="settings-title">Settings</h2>
            <p>Choose how Chessleaf reads a passage.</p>
          </div>
          <button
            type="button"
            aria-label="Close settings"
            ref={close}
            onClick={onClose}
          >
            ×
          </button>
        </header>
        {!isLocalApp && <InstallChessleaf />}
        {isLocalApp && <LibrarySync />}
        {isHostedLibrary() && (
          <section className="settings-section">
            {currentAccount() && (
              <p>
                Signed in as <strong>{currentAccount()!.username}</strong>.{" "}
                <a href="/api/accounts/profile/">Manage your account</a>
              </p>
            )}
            <p>
              Your books, saved analysis and reading place are shared with
              devices signed in to this library. Reopen a book to pick up saved
              changes.
            </p>
            <form
              action={
                currentAccount()
                  ? `/logout?account=${currentAccount()!.id}`
                  : "/logout"
              }
              method="post"
            >
              <button type="submit">Sign out of library</button>
            </form>
          </section>
        )}
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="settings-notice" role="status">
            {notice}
          </p>
        )}
        {!isLocalApp && !isLocalDesktop() && !isHostedLibrary() && (
          <section className="settings-section">
            <h3>Connect this device</h3>
            <p>
              Copy the pairing code from Chessleaf’s Settings on the computer
              hosting your books.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                action(async () => {
                  setSession(pairToken);
                  await refresh();
                  setPairToken("");
                  setNotice("This device is connected.");
                });
              }}
            >
              <label>
                Pairing code
                <input
                  aria-label="Pairing code"
                  type="password"
                  autoComplete="off"
                  value={pairToken}
                  onChange={(e) => setPairToken(e.target.value)}
                  required
                />
              </label>
              <button type="submit" disabled={busy}>
                Connect device
              </button>
            </form>
          </section>
        )}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            action(async () => {
              const next = await sessionRequest<AISettings>(
                "/api/ai/settings",
                {
                  method: "PUT",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    provider: settings.provider,
                    model: settings.model,
                    ...(key ? { apiKey: key } : {}),
                  }),
                },
              );
              setKey("");
              setSettings(next);
              onChange(next);
              setNotice("Settings saved.");
            });
          }}
        >
          <section className="settings-section">
            <label>
              Read passages with
              <select
                aria-label="Read passages with"
                value={settings.provider}
                onChange={(e) => {
                  chosen.current = true;
                  setSettings({
                    ...settings,
                    provider: e.target.value as AISettings["provider"],
                  });
                }}
              >
                <option value="local">Local backup (no model)</option>
                <option value="api">OpenAI API key</option>
                <option value="codex">Codex sign-in</option>
              </select>
            </label>
            <p>
              Connected models read the selected images and text directly. Local
              OCR and notation recognition are available as a backup. Model
              requests start only when you choose to read a passage.
            </p>
            {settings.provider !== "local" && (
              <label>
                Model
                <input
                  aria-label="Model"
                  value={settings.model}
                  onChange={(e) => {
                    chosen.current = true;
                    setSettings({ ...settings, model: e.target.value });
                  }}
                  required
                  spellCheck={false}
                  list="chessleaf-models"
                />
                <datalist id="chessleaf-models">
                  <option value="gpt-6-luna" />
                  <option value="gpt-6.1-sol" />
                  <option value="gpt-6.1-terra" />
                </datalist>
              </label>
            )}
            {settings.provider === "api" && (
              <>
                <label>
                  OpenAI API key
                  <input
                    aria-label="OpenAI API key"
                    type="password"
                    autoComplete="off"
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                    placeholder={
                      settings.hasApiKey
                        ? "A key is saved. Enter a new one to replace it."
                        : "Enter your API key"
                    }
                    spellCheck={false}
                  />
                </label>
                <p>
                  {settings.hasApiKey
                    ? "An API key is saved on the host computer."
                    : "The key will be stored on the host computer."}
                </p>
                {settings.hasApiKey && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      action(async () => {
                        const value = await sessionRequest<AISettings>(
                          "/api/ai/settings",
                          {
                            method: "PUT",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              provider: settings.provider,
                              model: settings.model,
                              clearApiKey: true,
                            }),
                          },
                        );
                        setKey("");
                        setSettings(value);
                        onChange(value);
                        setNotice("API key removed.");
                      })
                    }
                  >
                    Remove API key
                  </button>
                )}
              </>
            )}
            {settings.provider === "codex" && (
              <div className="codex-connect">
                <p>
                  {settings.hasCodexLogin
                    ? "Codex is connected."
                    : "Connect a Codex account on the host computer."}
                </p>
                {!settings.hasCodexLogin && !login && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      action(async () => {
                        const value = await sessionRequest<Login>(
                          "/api/ai/auth/start",
                          { method: "POST" },
                        );
                        setLogin(value);
                      })
                    }
                  >
                    Connect Codex
                  </button>
                )}
                {login && (
                  <div className="login-instructions">
                    <p>Open the sign-in page and enter this code:</p>
                    <code>{login.userCode}</code>
                    <a
                      href={
                        /^https:\/\//.test(login.verificationUrl)
                          ? login.verificationUrl
                          : undefined
                      }
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open Codex sign-in
                    </a>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        action(async () => {
                          const result = await sessionRequest<{
                            status: string;
                          }>("/api/ai/auth/poll", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({ loginId: login.loginId }),
                          });
                          if (result.status === "connected") {
                            setLogin(null);
                            await refresh(true);
                            setNotice(
                              "Codex is connected. Save settings to use it.",
                            );
                          } else
                            setNotice(
                              "Sign-in is still pending. Finish in the sign-in page, then check again.",
                            );
                        })
                      }
                    >
                      Check sign-in
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setLogin(null)}
                    >
                      Cancel sign-in
                    </button>
                  </div>
                )}
                {settings.hasCodexLogin && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      action(async () => {
                        await sessionRequest("/api/ai/auth/disconnect", {
                          method: "POST",
                        });
                        await refresh();
                        setNotice("Codex disconnected.");
                      })
                    }
                  >
                    Disconnect Codex
                  </button>
                )}
              </div>
            )}
          </section>
          <button
            className="primary settings-save"
            type="submit"
            disabled={busy}
          >
            Save settings
          </button>
        </form>
        {isLocalDesktop() && pairCode && (
          <details className="settings-section">
            <summary>Connect a phone</summary>
            <p>
              Open Chessleaf’s network address on your phone, then enter this
              code in Settings. Treat this code like access to your model
              settings.
            </p>
            <label>
              Device pairing code
              <input
                aria-label="Device pairing code"
                type="password"
                readOnly
                value={pairCode}
                onFocus={(e) => e.currentTarget.select()}
              />
            </label>
            <button
              type="button"
              onClick={() =>
                action(async () => {
                  await navigator.clipboard.writeText(pairCode);
                  setNotice("Pairing code copied.");
                })
              }
            >
              Copy pairing code
            </button>
          </details>
        )}
      </div>
    </div>
  );
}
