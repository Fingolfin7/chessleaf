import { apiFetch, currentAccount, isHostedLibrary, storageKey } from "./hosting";
import { isLocalApp } from "./local/mode";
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
const sessionKey = "chessleaf:session";
export const isLocalDesktop = () =>
  isLocalApp || ["localhost", "127.0.0.1", "[::1]", "::1"].includes(location.hostname);

export function capturePairingFragment() {
  const fragment = new URLSearchParams(location.hash.slice(1));
  const token = fragment.get("connect");
  if (!token) return;
  if (!currentAccount()) sessionStorage.setItem(storageKey(sessionKey), token);
  fragment.delete("connect");
  history.replaceState(
    history.state,
    "",
    location.pathname +
      location.search +
      (fragment.size ? "#" + fragment.toString() : ""),
  );
}
export function storedSession() {
  return sessionStorage.getItem(storageKey(sessionKey)) ?? "";
}
export function setSession(token: string) {
  sessionStorage.setItem(storageKey(sessionKey), token.trim());
}

export async function readJSON<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await apiFetch(url, init);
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
      /* Non-JSON server error. */
    }
    throw new Error(
      detail || `The request could not be completed (${response.status}).`,
    );
  }
  return response.json();
}
let bootstrap: Promise<string> | null = null;
export async function ensureSession(): Promise<string> {
  const existing = storedSession();
  if (existing) return existing;
  if (!isLocalDesktop() && !isHostedLibrary())
    throw new Error(
      "Pair this device in Settings before using a model. Local reading remains available.",
    );
  if (!bootstrap)
    bootstrap = readJSON<{ sessionToken: string }>("/api/ai/session")
      .then((result) => {
        setSession(result.sessionToken);
        return result.sessionToken;
      })
      .finally(() => {
        bootstrap = null;
      });
  return bootstrap;
}
export async function sessionRequest<T>(
  url: string,
  init: RequestInit = {},
): Promise<T> {
  const token = await ensureSession();
  const headers = new Headers(init.headers);
  headers.set("X-Chessleaf-Session", token);
  return readJSON<T>(url, { ...init, headers });
}
