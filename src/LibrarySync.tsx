import { useCallback, useEffect, useState } from "react";
import { PairingCode, PairingScanner } from "./SyncQr";

type Report = { sent: number; received: number; files: number; missing: string[] };
type ComputerStatus = { role: "computer"; enabled: boolean; address: string | null; code: string | null };
type PhoneStatus = {
  role: "phone";
  paired: boolean;
  address: string | null;
  lastSync: number | null;
  last: Report | null;
  error: string | null;
  syncing: boolean;
};
type Status = ComputerStatus | PhoneStatus;

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.detail ?? "Sync is not available. Try again.");
  return data as T;
}

/** Tell the reader its list of books may have changed. */
export const LIBRARY_CHANGED = "chessleaf:library-changed";

function summary(report: Report | null) {
  if (!report) return "";
  const parts = [];
  if (report.received) parts.push(`${report.received} change${report.received === 1 ? "" : "s"} received`);
  if (report.sent) parts.push(`${report.sent} sent`);
  if (report.files) parts.push(`${report.files} file${report.files === 1 ? "" : "s"} copied`);
  return parts.length ? parts.join(", ") + "." : "Already up to date.";
}

/** Keep the phone's and the computer's libraries in step over Wi-Fi. */
export function LibrarySync() {
  const [status, setStatus] = useState<Status | null>(null);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [scanning, setScanning] = useState(false);

  useEffect(() => {
    call<Status>("/api/sync").then(setStatus, () => setStatus(null));
  }, []);

  async function act(step: () => Promise<Status>, changed = false) {
    setBusy(true);
    setError("");
    try {
      setStatus(await step());
      if (changed) window.dispatchEvent(new Event(LIBRARY_CHANGED));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
      call<Status>("/api/sync").then(setStatus, () => undefined);
    } finally {
      setBusy(false);
    }
  }

  const pair = useCallback((found: { address: string; code: string }) => {
    setScanning(false);
    setAddress(found.address);
    setCode(found.code);
    act(() => call<Status>("/api/sync/pair", { method: "PUT", body: JSON.stringify(found) }), true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!status) return null;

  if (status.role === "computer") {
    return (
      <section className="settings-section">
        <h3>Sync with your phone</h3>
        <p>
          Your phone can copy books, reading places, corrected diagrams and
          analysis to and from this computer while both are on the same Wi-Fi
          and Chessleaf is open here.
        </p>
        <label className="settings-check">
          <input
            type="checkbox"
            checked={status.enabled}
            disabled={busy}
            onChange={(e) =>
              act(() =>
                call<Status>("/api/sync/computer", {
                  method: "PUT",
                  body: JSON.stringify({ enabled: e.target.checked }),
                }),
              )
            }
          />
          Let my phone sync with this computer
        </label>
        {status.enabled && status.address && status.code && (
          <div className="login-instructions">
            <p>On the phone, open Settings and scan this code:</p>
            <PairingCode address={status.address} code={status.code} />
            <p>Or enter:</p>
            <span>Computer address</span>
            <code>{status.address}</code>
            <span>Pairing code</span>
            <code>{status.code}</code>
            <button
              type="button"
              disabled={busy}
              onClick={() => act(() => call<Status>("/api/sync/computer/code", { method: "POST" }))}
            >
              Make a new code
            </button>
            <p>
              A new code stops phones paired with the old one. If Windows asks,
              allow Chessleaf on private networks.
            </p>
          </div>
        )}
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
      </section>
    );
  }

  return (
    <section className="settings-section">
      <h3>Sync with your computer</h3>
      {status.paired ? (
        <>
          <p>
            Paired with the computer at <strong>{status.address}</strong>.
            Chessleaf syncs when it opens; sync now after reading elsewhere.
          </p>
          {status.lastSync && !status.error && (
            <p role="status">
              Last synced {new Date(status.lastSync * 1000).toLocaleString()}.{" "}
              {summary(status.last)}
            </p>
          )}
          <div className="sync-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || status.syncing}
              onClick={() => act(() => call<Status>("/api/sync/now", { method: "POST" }), true)}
            >
              {busy ? "Syncing…" : "Sync now"}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => act(() => call<Status>("/api/sync/pair", { method: "DELETE" }))}
            >
              Forget this computer
            </button>
          </div>
        </>
      ) : scanning ? (
        <PairingScanner onFound={pair} onCancel={() => setScanning(false)} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            act(
              () =>
                call<Status>("/api/sync/pair", {
                  method: "PUT",
                  body: JSON.stringify({ address, code }),
                }),
              true,
            );
          }}
        >
          <p>
            On the computer, open Chessleaf’s Settings and turn on phone sync,
            then scan the code it shows.
          </p>
          <button type="button" className="primary" disabled={busy} onClick={() => setScanning(true)}>
            {busy ? "Syncing…" : "Scan the code"}
          </button>
          <p>Or enter the address and code it shows:</p>
          <label>
            Computer address
            <input
              aria-label="Computer address"
              inputMode="url"
              autoComplete="off"
              placeholder="192.168.1.20:47813"
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              required
            />
          </label>
          <label>
            Pairing code
            <input
              aria-label="Sync pairing code"
              autoComplete="off"
              autoCapitalize="characters"
              placeholder="ABCD-EFGH-JKLM"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              required
            />
          </label>
          <button type="submit" disabled={busy}>
            Pair and sync
          </button>
        </form>
      )}
      {(error || (status.paired && status.error)) && (
        <p className="settings-error" role="alert">
          {error || status.error}
        </p>
      )}
    </section>
  );
}
