/** The reader's /api requests, answered on the device. */
import { ApiError, type LocalLibrary } from "./library";
import type { Originals } from "./originals";
import type { Store } from "./store";

export type RouteContext = { url: URL; request: Request; params: string[] };
export type Route = [method: string, pattern: RegExp, handler: (context: RouteContext) => Promise<unknown>];

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

async function body<T>(request: Request): Promise<T> {
  try {
    return (await request.json()) as T;
  } catch {
    throw new ApiError(422, "The request could not be read.");
  }
}

const BOOK = "([a-f0-9]{20})";

export function libraryRoutes(library: LocalLibrary, originals: Originals | null): Route[] {
  return [
    ["GET", /^\/api\/book$/, async () => library.mostRecentBook()],
    ["GET", /^\/api\/books$/, async () => ({ books: await library.listBooks() })],
    [
      "POST",
      /^\/api\/books$/,
      async ({ request }) => {
        const form = await request.formData();
        const file = form.get("file");
        if (!(file instanceof File)) throw new ApiError(400, "Choose a PDF, EPUB, or MOBI file.");
        const path = form.get("path");
        return library.importBook(new Uint8Array(await file.arrayBuffer()), file.name || "book.pdf", typeof path === "string" ? path : undefined);
      },
    ],
    ["GET", new RegExp(`^/api/books/${BOOK}$`), async ({ params: [id] }) => library.bookMetadata(id)],
    [
      "DELETE",
      new RegExp(`^/api/books/${BOOK}$`),
      async ({ params: [id], url }) => {
        await library.record(id);
        if (url.searchParams.get("file") === "delete") {
          if (!originals) throw new ApiError(400, "This device cannot delete the file from here.");
          // The file first: backing out of that leaves the library as it was.
          if (!(await originals.discard(id, await library.originalPath(id)))) return { removed: false };
        }
        return library.removeBook(id);
      },
    ],
    [
      "GET",
      new RegExp(`^/api/books/${BOOK}/original$`),
      async ({ params: [id] }) => ({ deletable: Boolean(originals), path: await library.originalPath(id), bin: originals?.bin ?? null }),
    ],
    [
      "PUT",
      new RegExp(`^/api/books/${BOOK}/progress$`),
      async ({ params: [id], request }) => library.saveProgress(id, (await body<{ page: number }>(request)).page),
    ],
    ["GET", new RegExp(`^/api/books/${BOOK}/pages/(\\d+)$`), async ({ params: [id, n], request, url }) => {
      const index = Number(n);
      library.prioritizePage(id, index);
      const page = await library.pageView(id, index, request.signal);
      if (!url.searchParams.has("analysis")) return page;
      // Saved analysis that cannot be read must not keep the page's diagrams from opening.
      const analysis = await library.pageAnalysis(id, index, page).catch(() => ({ analysis: {} }));
      return { ...page, ...analysis };
    }],
    [
      "PUT",
      new RegExp(`^/api/books/${BOOK}/diagrams/(p\\d+-b\\d+)$`),
      async ({ params: [id, diagram], request }) => library.correctDiagram(id, diagram, await body(request)),
    ],
    ["DELETE", new RegExp(`^/api/books/${BOOK}/diagrams/(p\\d+-b\\d+)$`), async ({ params: [id, diagram] }) => library.restoreDiagram(id, diagram)],
    [
      "GET",
      new RegExp(`^/api/books/${BOOK}/analysis$`),
      async ({ params: [id], url }) => library.pageAnalysis(id, Number(url.searchParams.get("page"))),
    ],
    [
      "PUT",
      new RegExp(`^/api/books/${BOOK}/analysis/(p\\d+-b\\d+)$`),
      async ({ params: [id, diagram], request }) => library.saveAnalysis(id, diagram, await body(request)),
    ],
  ];
}

/** Replace asset addresses in a response with ones the device can show. */
async function resolveAssets(value: unknown, store: Store, library: LocalLibrary): Promise<unknown> {
  if (typeof value === "string") {
    let match = /^\/api\/books\/([a-f0-9]{20})\/assets\/([A-Za-z0-9_-]+\.png)$/.exec(value);
    if (match) return store.url(`books/${match[1]}/assets/${match[2]}`);
    match = /^\/api\/books\/([a-f0-9]{20})\/pages\/(\d+)\/image$/.exec(value);
    if (match) return store.url(await library.pageImage(match[1], Number(match[2])));
    return value;
  }
  if (Array.isArray(value)) return Promise.all(value.map((item) => resolveAssets(item, store, library)));
  if (value && typeof value === "object") {
    const entries = await Promise.all(Object.entries(value).map(async ([key, item]) => [key, await resolveAssets(item, store, library)]));
    return Object.fromEntries(entries);
  }
  return value;
}

export function createRouter(library: LocalLibrary, store: Store, extra: Route[] = [], originals: Originals | null = null) {
  const routes = [...libraryRoutes(library, originals), ...extra];
  return async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      // Pictures are served as files for anything that fetches them.
      let match = /^\/api\/books\/([a-f0-9]{20})\/pages\/(\d+)\/image$/.exec(path);
      if (match && request.method === "GET") {
        const file = await library.pageImage(match[1], Number(match[2]), request.signal);
        return new Response((await store.read(file)) as BodyInit, { headers: { "Content-Type": "image/png" } });
      }
      match = /^\/api\/books\/([a-f0-9]{20})\/assets\/([A-Za-z0-9_-]+\.png)$/.exec(path);
      if (match && request.method === "GET") {
        const bytes = await store.read(`books/${match[1]}/assets/${match[2]}`);
        if (!bytes) throw new ApiError(404, "Image not found");
        return new Response(bytes as BodyInit, { headers: { "Content-Type": "image/png" } });
      }
      for (const [method, pattern, handler] of routes) {
        const found = pattern.exec(path);
        if (!found || method !== request.method) continue;
        const result = await handler({ url, request, params: found.slice(1) });
        if (result instanceof Response) return result;
        return json(await resolveAssets(result, store, library));
      }
      return json({ detail: "Not found" }, 404);
    } catch (error) {
      if (request.signal.aborted) throw request.signal.reason;
      if (error instanceof ApiError) return json({ detail: error.detail }, error.status);
      console.error(error);
      return json({ detail: "Something went wrong on this device. Try again." }, 500);
    }
  };
}

/** Send the reader's /api requests to the local library instead of a server. */
export function installFetch(handle: (request: Request) => Promise<Response>) {
  const network = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.origin !== location.origin || !url.pathname.startsWith("/api/")) return network(input, init);
    const request = input instanceof Request ? new Request(input, init) : new Request(url, init);
    if (request.signal?.aborted) throw new DOMException("The request was aborted.", "AbortError");
    return handle(request);
  };
}
