import { useEffect, useRef, useState } from "react";
import { chooseTheme, savedTheme, type Theme } from "./theme";
import { type AISettings, localSettings, readJSON } from "./ai";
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
        <Appearance />
        <LibrarySync />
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
        <form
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
              Local reading uses the book’s text layer or notation you enter.
              When you choose to use a model, Chessleaf sends the selected
              passage and starting position to your provider.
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
                    ? "An API key is saved on this device."
                    : "The key will be stored on this device."}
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
                    : "Connect your ChatGPT account to use Codex on this device."}
                </p>
                {!settings.hasCodexLogin && !login && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      action(async () => {
                        const value = await readJSON<Login>(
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
                          const result = await readJSON<{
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
                        await readJSON("/api/ai/auth/disconnect", {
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
