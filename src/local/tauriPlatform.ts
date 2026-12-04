/**
 * What the installed app adds to the local library: AI requests sent by the
 * app itself (a web page may not call the AI service directly), and keys and
 * logins kept in the device's protected storage instead of the library.
 */
import { invoke } from "@tauri-apps/api/core";
import { fetch as tauriFetch } from "@tauri-apps/plugin-http";
import type { Secrets } from "./passages/aiProvider";

/** Requests to the AI service, never following a redirect elsewhere. */
export const tauriHttpFetch: typeof fetch = (input, init) => tauriFetch(input, { ...init, maxRedirections: 0 });

export const tauriSecrets: Secrets = {
  get: (name) => invoke<string | null>("secret_get", { name }),
  set: (name, value) => invoke("secret_set", { name, value }),
  delete: (name) => invoke("secret_delete", { name }),
};
