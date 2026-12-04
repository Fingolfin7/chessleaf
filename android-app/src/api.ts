import type { LibraryBook, ReaderPage } from "../../src/readerPage";
import type { AnalysisTree, SavedAnalysis } from "../../src/analysis";
import type { SourceLink } from "../../src/SourceSelection";

export type LibraryConfig = {
  hosted: boolean;
  authenticated: boolean;
  accounts?: boolean;
  user?: { id: string; email?: string; username?: string } | null;
};
export type Book = LibraryBook & { opened?: number };
export type BooksResponse = { books: Book[] };
export type Progress = { page: number; updated: number };
export type LinkedLine = Omit<SourceLink, "createdAt"> & { createdAt?: number };
export type LinkedLinesResponse = { links: LinkedLine[] };
export type BookFile = { uri: string; name: string; type?: string };
export type ApiOptions = { baseUrl: string };
export type LoginIdentity = { login: string; password: string };

export class ChessleafApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly detail?: unknown,
  ) {
    super(message);
    this.name = "ChessleafApiError";
  }
}

/** Thin native-friendly client. Set baseUrl to the hosted origin, emulator host, or LAN URL. */
export class ChessleafApi {
  private readonly base: string;
  private account?: string;

  constructor(options: ApiOptions) {
    this.base = options.baseUrl.replace(/\/+$/, "");
  }

  private fetchTimed(
    input: RequestInfo | URL,
    init: RequestInit = {},
    timeout = 60_000,
  ) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    return fetch(input, {
      ...init,
      signal: controller.signal,
      credentials: "include",
    })
      .catch((failure) => {
        if (controller.signal.aborted)
          throw new Error("The library took too long to respond. Try again.");
        throw failure;
      })
      .finally(() => clearTimeout(timer));
  }

  private assertAuthTransport() {
    const target = new URL(this.base);
    const localHost = ["localhost", "127.0.0.1", "10.0.2.2"].includes(
      target.hostname,
    );
    if (target.protocol !== "https:" && !localHost)
      throw new Error("Sign-in to a hosted Chessleaf library requires HTTPS.");
  }

  /** Sign in through the same Django/allauth password form as the hosted website.
   * React Native Android's NetworkingModule stores Set-Cookie cookies in its
   * CookieManager when requests use credentials: "include" (kept below).
   */
  async signIn(
    { login, password }: LoginIdentity,
    accounts: boolean,
  ): Promise<LibraryConfig> {
    this.assertAuthTransport();
    if (!accounts) {
      const response = await this.fetchTimed(`${this.base}/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: this.base,
        },
        body: `password=${encodeURIComponent(password)}`,
      });
      if (!response.ok)
        throw new ChessleafApiError(
          "The library password wasn't accepted.",
          response.status,
        );
      const state = await this.libraryConfig();
      if (!state.authenticated)
        throw new Error("Chessleaf did not start a library session.");
      return state;
    }
    const formResponse = await this.fetchTimed(
      `${this.base}/api/accounts/login/`,
      {
        credentials: "include",
        redirect: "follow",
        headers: { Accept: "text/html" },
      },
    );
    if (!formResponse.ok)
      throw new ChessleafApiError(
        "Couldn't open the sign-in form.",
        formResponse.status,
      );
    const html = await formResponse.text();
    const csrf =
      html.match(
        /name=["']csrfmiddlewaretoken["'][^>]*value=["']([^"']+)["']/i,
      )?.[1] ??
      html.match(
        /value=["']([^"']+)["'][^>]*name=["']csrfmiddlewaretoken["']/i,
      )?.[1];
    if (!csrf)
      throw new Error("Chessleaf did not provide a sign-in security token.");
    const body = Object.entries({ csrfmiddlewaretoken: csrf, login, password })
      .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
      .join("&");
    const response = await this.fetchTimed(`${this.base}/api/accounts/login/`, {
      method: "POST",
      credentials: "include",
      redirect: "follow",
      headers: {
        Accept: "text/html",
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: this.base,
      },
      body,
    });
    if (!response.ok)
      throw new ChessleafApiError("Sign-in was rejected.", response.status);
    const state = await this.libraryConfig();
    if (!state.authenticated) {
      const resultHtml = await response.text().catch(() => "");
      const detail = resultHtml
        .match(/<ul class="errorlist[^>]*>[\s\S]*?<li>([\s\S]*?)<\/li>/i)?.[1]
        ?.replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      throw new Error(
        detail || "The email, username, or password wasn't accepted.",
      );
    }
    return state;
  }

  /** Revoke the server session and let its response clear the native cookie jar. */
  async signOut(): Promise<void> {
    this.assertAuthTransport();
    const response = await this.fetchTimed(`${this.base}/logout`, {
      method: "POST",
      headers: { Accept: "text/html", ...this.accountHeader() },
    });
    if (!response.ok)
      throw new ChessleafApiError("Couldn't sign out.", response.status);
    this.account = undefined;
  }

  private accountHeader(): Record<string, string> {
    return this.account ? { "X-Chessleaf-Account": this.account } : {};
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    timeout?: number,
  ): Promise<T> {
    const headers = new Headers(init.headers);
    headers.set("Accept", "application/json");
    if (this.account && path !== "/api/library/config")
      headers.set("X-Chessleaf-Account", this.account);
    const response = await this.fetchTimed(
      `${this.base}${path}`,
      {
        ...init,
        headers,
        credentials: "include",
        redirect: "follow",
      },
      timeout,
    );
    if (!response.ok) {
      let detail: unknown = await response.text();
      try {
        detail = JSON.parse(detail as string) as unknown;
      } catch {
        /* The response can be plain text. */
      }
      const message =
        typeof detail === "object" && detail && "detail" in detail
          ? String((detail as { detail: unknown }).detail)
          : `${response.status} ${response.statusText}`;
      throw new ChessleafApiError(message, response.status, detail);
    }
    return (await response.json()) as T;
  }

  async libraryConfig() {
    const config = await this.request<LibraryConfig>("/api/library/config");
    this.account = config.user?.id;
    return config;
  }
  listBooks() {
    return this.request<BooksResponse>("/api/books");
  }
  getBook(id: string) {
    return this.request<Book>(`/api/books/${encodeURIComponent(id)}`);
  }
  getPage(bookId: string, page: number) {
    return this.request<ReaderPage>(
      `/api/books/${encodeURIComponent(bookId)}/pages/${page}`,
    );
  }
  saveProgress(bookId: string, page: number) {
    return this.request<Progress>(
      `/api/books/${encodeURIComponent(bookId)}/progress`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ page }),
      },
    );
  }
  async uploadBook(file: BookFile) {
    // Send the UTF-8 filename in the multipart header like the web reader.
    // React Native's default filename formatter percent-encodes spaces and accents.
    const filename = file.name
      .replace(/[\x00-\x1f\x7f/\\]/g, "_")
      .replace(/"/g, '\\"');
    const body = Object.assign(new FormData(), {
      getParts: () => [
        {
          uri: file.uri,
          headers: {
            "content-disposition": `form-data; name="file"; filename="${filename}"`,
            "content-type": file.type ?? "application/octet-stream",
          },
        },
      ],
    });
    return this.request<Book>("/api/books", { method: "POST", body }, 180_000);
  }
  imageSource(path: string) {
    // Account-mode page payloads scope every asset URL with an account query parameter.
    return { uri: `${this.base}${path}` };
  }
  getAnalysis(bookId: string, page: number) {
    return this.request<{ analysis: SavedAnalysis }>(
      `/api/books/${encodeURIComponent(bookId)}/analysis?page=${page}`,
    );
  }
  saveAnalysis(bookId: string, diagramId: string, tree: AnalysisTree) {
    return this.request<AnalysisTree>(
      `/api/books/${encodeURIComponent(bookId)}/analysis/${encodeURIComponent(diagramId)}`,
      {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...tree,
          nodes: tree.nodes.map(({ id, parent, uci }) => ({ id, parent, uci })),
        }),
      },
    );
  }
  getLinkedLines(bookId: string, sourcePage?: number) {
    const query = sourcePage === undefined ? "" : `?sourcePage=${sourcePage}`;
    return this.request<LinkedLinesResponse>(
      `/api/books/${encodeURIComponent(bookId)}/lines${query}`,
    );
  }
}
