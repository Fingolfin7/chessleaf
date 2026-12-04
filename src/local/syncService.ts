/**
 * Library sync as the reader sees it: the computer lets the phone in with a
 * pairing code, and the phone brings both libraries in step whenever the
 * two are on the same Wi-Fi.
 */
import { ApiError } from "./library";
import type { Route } from "./router";
import { readJson, writeJson, type Store } from "./store";
import { LocalSync, syncWith, type Manifest, type SyncPeer, type SyncRecord, type SyncReport } from "./sync";

const SETTINGS = "private/sync.json";
const PORT = 47813;
const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

type Settings = {
  host?: { code: string; enabled: boolean };
  phone?: { address: string; code: string; lastSync?: number; last?: SyncReport | null; error?: string | null };
};

export type SyncPlatform = {
  /** Only the computer listens for the phone. */
  canHost: boolean;
  startHost?: (code: string, port: number, answer: HostAnswer) => Promise<{ address: string; port: number }>;
  stopHost?: () => Promise<void>;
  http?: typeof fetch;
  /** Asks the system to let the app reach the computer (Android 17's local network permission). */
  allowNetwork?: () => Promise<boolean>;
};
export type HostAnswer = (op: string, body: string) => Promise<unknown>;

const tidyCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, "");
const showCode = (code: string) => code.match(/.{1,4}/g)!.join("-");

function newCode() {
  return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => CODE_LETTERS[b % CODE_LETTERS.length]).join("");
}

/** The computer, as the phone reaches it over the network. */
export class HttpPeer implements SyncPeer {
  private readonly base: string;
  constructor(
    address: string,
    private readonly code: string,
    private readonly http: typeof fetch = fetch.bind(globalThis),
  ) {
    const trimmed = address.trim().replace(/\/+$/, "");
    const withScheme = /^https?:\/\//.test(trimmed) ? trimmed : `http://${trimmed}`;
    this.base = /:\d+$/.test(withScheme) ? withScheme : `${withScheme}:${PORT}`;
  }

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    let response: Response;
    try {
      response = await this.http(this.base + path, { ...init, headers: { Authorization: `Bearer ${this.code}`, ...(init.headers ?? {}) } });
    } catch {
      throw new ApiError(502, "Could not reach the computer. Check that Chessleaf is open there with phone sync on, and that both are on the same Wi-Fi.");
    }
    if (response.ok || response.status === 404) return response;
    let detail = "The computer could not sync. Try again.";
    try {
      detail = ((await response.json()) as { detail?: string }).detail ?? detail;
    } catch {
      /* keep the general message */
    }
    throw new ApiError(response.status === 401 ? 400 : 502, detail);
  }

  private async post<T>(op: string, body: unknown): Promise<T> {
    const response = await this.call(`/sync/${op}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
    return (await response.json()) as T;
  }

  async hello() {
    const response = await this.call("/sync/hello");
    const data = (await response.json().catch(() => ({}))) as { app?: string };
    if (data.app !== "Chessleaf") throw new ApiError(400, "That address is not a computer running Chessleaf.");
  }
  manifest() {
    return this.post<Manifest>("manifest", {});
  }
  records(keys: string[]) {
    return this.post<SyncRecord[]>("records", { keys });
  }
  apply(records: SyncRecord[]) {
    return this.post<string[]>("apply", { records });
  }
  async readFile(path: string) {
    const response = await this.call(`/sync/file?path=${encodeURIComponent(path)}`);
    if (response.status === 404) return null;
    return new Uint8Array(await response.arrayBuffer());
  }
  async writeFile(path: string, bytes: Uint8Array) {
    await this.call(`/sync/file?path=${encodeURIComponent(path)}`, { method: "PUT", body: bytes as BodyInit });
  }
}

export class SyncService {
  readonly local: LocalSync;
  private hosting: { address: string; port: number } | null = null;
  private running: Promise<SyncReport> | null = null;

  constructor(
    private readonly store: Store,
    private readonly platform: SyncPlatform,
  ) {
    this.local = new LocalSync(store);
  }

  private settings() {
    return readJson<Settings>(this.store, SETTINGS, {});
  }

  /** Answer the phone's requests with this device's library. */
  readonly answer: HostAnswer = async (op, body) => {
    const data = body ? JSON.parse(body) : {};
    if (op === "manifest") return this.local.manifest();
    if (op === "records") return this.local.records(Array.isArray(data.keys) ? data.keys : []);
    if (op === "apply") return this.local.apply(Array.isArray(data.records) ? data.records : []);
    throw new ApiError(404, "Not found");
  };

  /** Resume what was on when the app last closed. */
  async start() {
    const settings = await this.settings();
    if (this.platform.canHost && settings.host?.enabled) await this.setHosting(true).catch((error) => console.warn("Phone sync did not start", error));
    if (!this.platform.canHost && settings.phone) void this.syncNow().catch(() => undefined);
  }

  async status() {
    const settings = await this.settings();
    if (this.platform.canHost) {
      return {
        role: "computer" as const,
        enabled: Boolean(settings.host?.enabled && this.hosting),
        address: this.hosting ? `${this.hosting.address}:${this.hosting.port}` : null,
        code: settings.host ? showCode(settings.host.code) : null,
      };
    }
    const phone = settings.phone;
    return {
      role: "phone" as const,
      paired: Boolean(phone),
      address: phone?.address ?? null,
      lastSync: phone?.lastSync ?? null,
      last: phone?.last ?? null,
      error: phone?.error ?? null,
      syncing: Boolean(this.running),
    };
  }

  async setHosting(enabled: boolean) {
    if (!this.platform.canHost || !this.platform.startHost || !this.platform.stopHost) throw new ApiError(400, "Only the computer can let a phone sync.");
    const settings = await this.settings();
    const code = settings.host?.code ?? newCode();
    if (enabled) this.hosting = await this.platform.startHost(code, PORT, this.answer);
    else {
      await this.platform.stopHost();
      this.hosting = null;
    }
    await writeJson(this.store, SETTINGS, { ...settings, host: { code, enabled } });
    return this.status();
  }

  async newHostCode() {
    const settings = await this.settings();
    await writeJson(this.store, SETTINGS, { ...settings, host: { code: newCode(), enabled: Boolean(settings.host?.enabled) } });
    if (settings.host?.enabled) await this.setHosting(true);
    return this.status();
  }

  async pair(address: string, code: string) {
    const tidy = tidyCode(code);
    if (!address.trim()) throw new ApiError(400, "Enter the computer's address from its Settings.");
    if (tidy.length !== 12) throw new ApiError(400, "Enter the 12-letter pairing code from the computer's Settings.");
    await this.allowNetwork();
    await new HttpPeer(address, tidy, this.platform.http).hello();
    const settings = await this.settings();
    await writeJson(this.store, SETTINGS, { ...settings, phone: { address: address.trim(), code: tidy, last: null, error: null } });
    return this.syncNow();
  }

  private async allowNetwork() {
    if (this.platform.allowNetwork && !(await this.platform.allowNetwork()))
      throw new ApiError(
        403,
        "Chessleaf needs permission to reach your computer. Allow “Nearby devices” (local network) for Chessleaf in the phone’s app settings, then try again.",
      );
  }

  async unpair() {
    const { phone: _, ...rest } = await this.settings();
    await writeJson(this.store, SETTINGS, rest);
    return this.status();
  }

  async syncNow() {
    if (!this.running) {
      this.running = (async () => {
        const phone = (await this.settings()).phone;
        if (!phone) throw new ApiError(400, "Pair with the computer first.");
        try {
          await this.allowNetwork();
          const report = await syncWith(this.local, new HttpPeer(phone.address, phone.code, this.platform.http));
          const settings = await this.settings();
          if (settings.phone) await writeJson(this.store, SETTINGS, { ...settings, phone: { ...settings.phone, lastSync: Date.now() / 1000, last: report, error: null } });
          return report;
        } catch (error) {
          const settings = await this.settings();
          const message = error instanceof ApiError ? error.detail : "The libraries could not be synced. Try again.";
          if (settings.phone) await writeJson(this.store, SETTINGS, { ...settings, phone: { ...settings.phone, error: message } });
          throw error instanceof ApiError ? error : new ApiError(502, message);
        }
      })();
      this.running.then(
        () => (this.running = null),
        () => (this.running = null),
      );
    }
    await this.running;
    return this.status();
  }

  routes(): Route[] {
    const body = async <T>(request: Request): Promise<T> => {
      try {
        return (await request.json()) as T;
      } catch {
        throw new ApiError(422, "The request could not be read.");
      }
    };
    return [
      ["GET", /^\/api\/sync$/, () => this.status()],
      ["PUT", /^\/api\/sync\/computer$/, async ({ request }) => this.setHosting(Boolean((await body<{ enabled?: boolean }>(request)).enabled))],
      ["POST", /^\/api\/sync\/computer\/code$/, () => this.newHostCode()],
      [
        "PUT",
        /^\/api\/sync\/pair$/,
        async ({ request }) => {
          const { address = "", code = "" } = await body<{ address?: string; code?: string }>(request);
          return this.pair(String(address), String(code));
        },
      ],
      ["DELETE", /^\/api\/sync\/pair$/, () => this.unpair()],
      ["POST", /^\/api\/sync\/now$/, () => this.syncNow()],
    ];
  }
}

/** Phone sync in the installed app: the computer listens through Tauri. */
export async function tauriSyncPlatform(): Promise<SyncPlatform> {
  const canHost = !/Android|iPhone|iPad/i.test(navigator.userAgent);
  if (!canHost) return { canHost, allowNetwork: askAndroidLocalNetwork };
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  let stopListening: (() => void) | null = null;
  return {
    canHost,
    async startHost(code, port, answer) {
      stopListening?.();
      stopListening = await listen<{ id: number; op: string; body: string }>("sync-request", async ({ payload }) => {
        let status = 200;
        let reply: unknown;
        try {
          reply = await answer(payload.op, payload.body);
        } catch (error) {
          status = error instanceof ApiError ? error.status : 500;
          reply = { detail: error instanceof ApiError ? error.detail : "The computer could not sync. Try again." };
        }
        await invoke("sync_reply", { id: payload.id, status, body: JSON.stringify(reply) });
      });
      return invoke<{ address: string; port: number }>("sync_host_start", { token: code, port });
    },
    async stopHost() {
      stopListening?.();
      stopListening = null;
      await invoke("sync_host_stop");
    },
  };
}

type AndroidBridge = { localNetwork(): "granted" | "asking" | "denied"; askLocalNetwork(): void };

/** Android asks the user once; the app's MainActivity exposes the question to the page. */
async function askAndroidLocalNetwork(): Promise<boolean> {
  const bridge = (globalThis as { chessleafAndroid?: AndroidBridge }).chessleafAndroid;
  if (!bridge) return true;
  if (bridge.localNetwork() === "granted") return true;
  bridge.askLocalNetwork();
  // The answer arrives when the system dialog closes; wait for it.
  for (let waited = 0; waited < 120_000; waited += 250) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const state = bridge.localNetwork();
    if (state !== "asking" && waited >= 500) return state === "granted";
  }
  return bridge.localNetwork() === "granted";
}
