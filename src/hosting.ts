let hosted = false;
export const isHostedLibrary = () => hosted;
type Account = { id: string; username: string; name: string; email: string };
let account: Account | null = null;
let verified = false;
export const currentAccount = () => account;
export function storageKey(key: string): string {
  if (!verified) return `chessleaf:unverified:${key}`;
  return account
    ? `chessleaf:account:${account.id}:${key.replace(/^chessleaf:/, "")}`
    : key;
}

export async function apiFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.href,
  );
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  if (
    account &&
    url.origin === location.origin &&
    url.pathname.startsWith("/api/")
  )
    headers.set("X-Chessleaf-Account", account.id);
  const response = await fetch(input, { ...init, headers });
  if (response.headers.get("X-Chessleaf-Account-Changed") === "1")
    location.reload();
  return response;
}

export async function initializeHosting() {
  try {
    const response = await fetch("/api/library/config", { cache: "no-store" });
    if (!response.ok) return;
    const config = await response.json();
    hosted = config.hosted === true;
    account = config.accounts && config.user ? config.user : null;
    verified = true;
    if (account && config.legacyOwner) {
      try {
        for (const key of Object.keys(localStorage)) {
          if (!key.startsWith("chessleaf:analysis-save:")) continue;
          const value = localStorage.getItem(key);
          const target = storageKey(key);
          if (value && localStorage.getItem(target) === null) {
            localStorage.setItem(target, value);
            if (localStorage.getItem(target) === value)
              localStorage.removeItem(key);
          }
        }
      } catch {
        /* The previous queue stays intact if storage is unavailable. */
      }
    }
    if (hosted && !config.authenticated) {
      location.replace("/login");
      // Keep the reader from making protected requests during navigation.
      await new Promise(() => {});
    }
    if (account) {
      const id = account.id;
      const check = async () => {
        if (document.visibilityState === "hidden") return;
        try {
          const result = await fetch("/api/library/config", {
            cache: "no-store",
          });
          if (result.ok && (await result.json()).user?.id !== id)
            location.reload();
        } catch {
          /* Keep pending saves in their owner's namespace while offline. */
        }
      };
      window.addEventListener("focus", check);
      document.addEventListener("visibilitychange", check);
      window.addEventListener("pageshow", (event) => {
        if (event.persisted) location.reload();
      });
    }
  } catch {
    /* The cached shell still supplies the offline explanation. */
  }
}
