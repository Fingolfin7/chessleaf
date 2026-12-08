import { useEffect, useRef, useState } from "react";
import { chooseTheme, savedTheme, type Theme } from "./theme";
import { type AISettings, localSettings, openExternal, readJSON } from "./ai";
import "./settings.css";
import { LibrarySync } from "./LibrarySync";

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
  const [key, setKey] = useState("");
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
    const value = await readJSON<AISettings>("/api/ai/settings");
    if (alive.current) {
      setSettings((previous) =>
        keepSelection || chosen.current
          ? { ...value, provider: previous.provider, model: previous.model }
          : value,
      );
      setStored(value);
      onChange(value);
    }
  }
  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement as HTMLElement | null;
    close.current?.focus();
    setBusy(true);
    refresh()
      .catch((e) => setError(e.message))
      .finally(() => setBusy(false));
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      alive.current = false;
      setKey("");
      document.body.style.overflow = overflow;
      previous?.focus();
    };
  }, []);
  /** What the device has saved, as opposed to choices not yet saved. */
  const [stored, setStored] = useState<AISettings>(localSettings);
  function saved(value: AISettings) {
    chosen.current = false;
    setSettings(value);
    setStored(value);
    onChange(value);
  }
  const connected =
    (stored.provider === "codex" && stored.hasCodexLogin) ||
    (stored.provider === "api" && stored.hasApiKey);
  const status =
    stored.provider === "local"
      ? "Off. Passages are read from the book’s text or notation you enter."
      : connected
        ? `On: ${stored.provider === "codex" ? "ChatGPT sign-in" : "OpenAI API key"}, model ${stored.model}.`
        : `Not connected yet. ${stored.provider === "codex" ? "Sign in below" : "Enter an API key below"} to read passages with a model.`;
  /** Ask once whether the ChatGPT sign-in has finished; save it when it has. */
  async function poll(attempt: Login) {
    const result = await readJSON<{ status: string }>("/api/ai/auth/poll", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ loginId: attempt.loginId }),
    });
    if (result.status !== "connected" || !alive.current) return;
    const next = await readJSON<AISettings>("/api/ai/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "codex", model: model.current }),
    });
    if (!alive.current) return;
    setLogin(null);
    saved(next);
    setNotice(`Signed in. Chessleaf reads passages with ${next.model}.`);
  }
  const model = useRef(settings.model);
  model.current = settings.model;
  useEffect(() => {
    if (!login) return;
    let stopped = false;
    const every = Math.max(2, Math.min(login.interval || 5, 15)) * 1000;
    const timer = window.setInterval(() => {
      if (stopped) return;
      poll(login).catch((e) => {
        if (stopped || !alive.current) return;
        stopped = true;
        setLogin(null);
        setError((e as Error).message);
      });
    }, every);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [login]);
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
            <p>AI passage reading, appearance and phone sync.</p>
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
        <form
          className="settings-section settings-ai"
          aria-labelledby="ai-title"
          onSubmit={(e) => {
            e.preventDefault();
            action(async () => {
              const next = await readJSON<AISettings>("/api/ai/settings", {
                method: "PUT",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  provider: settings.provider,
                  model: settings.model,
                  ...(key ? { apiKey: key } : {}),
                }),
              });
              setKey("");
              saved(next);
              setNotice("Settings saved.");
            });
          }}
        >
          <h3 id="ai-title">AI passage reading</h3>
          <p className="ai-status" data-connected={connected || undefined}>
            {status}
          </p>
          <label>
            Read passages with
            <select
              aria-label="Read passages with"
              value={settings.provider}
              onChange={(e) => {
                chosen.current = true;
                setLogin(null);
                setSettings({
                  ...settings,
                  provider: e.target.value as AISettings["provider"],
                });
              }}
            >
              <option value="local">Off: local reading only</option>
              <option value="codex">ChatGPT sign-in (Codex)</option>
              <option value="api">OpenAI API key</option>
            </select>
          </label>
          {settings.provider !== "local" && (
            <p>
              When you ask a model to read a passage, Chessleaf sends the
              selected passage and starting position to OpenAI.
            </p>
          )}
          {settings.provider === "codex" && (
            <div className="codex-connect">
              {settings.hasCodexLogin ? (
                <p>Your ChatGPT account is connected on this device.</p>
              ) : !login ? (
                <>
                  <p>
                    Sign in once with your ChatGPT account. The sign-in page
                    opens in your browser.
                  </p>
                  <button
                    type="button"
                    className="primary"
                    disabled={busy}
                    onClick={() =>
                      action(async () => {
                        const value = await readJSON<Login>(
                          "/api/ai/auth/start",
                          { method: "POST" },
                        );
                        setLogin(value);
                        await openExternal(value.verificationUrl).catch(() =>
                          setNotice(
                            "Open the sign-in page with the button below.",
                          ),
                        );
                      })
                    }
                  >
                    Sign in with ChatGPT
                  </button>
                </>
              ) : (
                <div className="login-instructions" aria-live="polite">
                  <p>
                    Enter this code on the sign-in page in your browser.
                    Chessleaf connects by itself once you finish.
                  </p>
                  <code>{login.userCode}</code>
                  <div className="sync-actions">
                    <button
                      type="button"
                      onClick={() =>
                        navigator.clipboard
                          ?.writeText(login.userCode)
                          .then(() => setNotice("Code copied."))
                          .catch(() => undefined)
                      }
                    >
                      Copy code
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openExternal(login.verificationUrl).catch((e) =>
                          setError((e as Error).message),
                        )
                      }
                    >
                      Open the sign-in page
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => action(() => poll(login))}
                    >
                      Check sign-in
                    </button>
                    <button type="button" onClick={() => setLogin(null)}>
                      Cancel
                    </button>
                  </div>
                  <p className="login-wait">Waiting for the sign-in…</p>
                </div>
              )}
              {settings.hasCodexLogin && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    action(async () => {
                      await readJSON("/api/ai/auth/disconnect", {
                        method: "POST",
                      });
                      await refresh();
                      setNotice("ChatGPT account disconnected.");
                    })
                  }
                >
                  Disconnect ChatGPT
                </button>
              )}
            </div>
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
                  ? "An API key is saved on this device."
                  : "The key is stored on this device only."}
              </p>
              {settings.hasApiKey && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    action(async () => {
                      const value = await readJSON<AISettings>(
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
                      saved(value);
                      setNotice("API key removed.");
                    })
                  }
                >
                  Remove API key
                </button>
              )}
            </>
          )}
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
          <button
            className="primary settings-save"
            type="submit"
            disabled={busy || !!login}
          >
            Save settings
          </button>
        </form>
        <Appearance />
        <LibrarySync />
      </div>
    </div>
  );
}

/** Light or dark around the page, or whatever the device uses. */
function Appearance() {
  const [theme, setTheme] = useState<Theme>(savedTheme);
  const choices: [Theme, string][] = [
    ["system", "Like this device"],
    ["light", "Light"],
    ["dark", "Dark"],
  ];
  return (
    <section className="settings-section settings-appearance">
      <h3 id="appearance-title">Appearance</h3>
      <div
        className="segmented"
        role="radiogroup"
        aria-labelledby="appearance-title"
      >
        {choices.map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={theme === value}
            onClick={() => {
              setTheme(value);
              chooseTheme(value);
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <p>The book’s pages always stay as printed.</p>
    </section>
  );
}
