import { useEffect, useRef, useState } from "react";
import type { AnalysisTree, SavedAnalysis } from "./analysis";

type Save = {
  bookId: string;
  page: number;
  diagramId: string;
  tree: AnalysisTree;
};
type Pending = Save & {
  revision: string;
  phase: "saving" | "failed";
  local: boolean;
};
const prefix = "chessleaf:analysis-save:";

function keyOf(save: Save) {
  const turn = save.tree.rootFen.split(" ")[1];
  return `${prefix}${save.bookId}:${save.diagramId}:${turn}`;
}

function restore(): Record<string, Pending> {
  const pending: Record<string, Pending> = {};
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix)) continue;
      try {
        const save = JSON.parse(
          localStorage.getItem(key) ?? "null",
        ) as Pending | null;
        if (save?.tree?.nodes && keyOf(save) === key) pending[key] = save;
      } catch {
        /* Other queued saves can still be recovered. */
      }
    }
  } catch {
    /* Storage can be disabled by the browser. */
  }
  return pending;
}

export function useAnalysisSaves() {
  const [pending, setPending] = useState(restore);
  const latest = useRef(pending);
  const running = useRef(new Set<string>());
  const revision = useRef(0);

  function publish(next: Record<string, Pending>) {
    latest.current = next;
    setPending(next);
  }

  async function flush(key: string) {
    if (running.current.has(key)) return;
    running.current.add(key);
    try {
      while (latest.current[key]) {
        const save = latest.current[key];
        publish({ ...latest.current, [key]: { ...save, phase: "saving" } });
        try {
          const response = await fetch(
            `/api/books/${save.bookId}/analysis/${save.diagramId}`,
            {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                rootFen: save.tree.rootFen,
                nodes: save.tree.nodes.map(({ id, parent, uci }) => ({
                  id,
                  parent,
                  uci,
                })),
                current: save.tree.current,
              }),
            },
          );
          if (!response.ok) throw new Error(`Save failed (${response.status})`);
        } catch {
          if (latest.current[key]?.revision !== save.revision) continue;
          publish({ ...latest.current, [key]: { ...save, phase: "failed" } });
          break;
        }
        if (latest.current[key]?.revision !== save.revision) continue;
        try {
          const stored = JSON.parse(
            localStorage.getItem(key) ?? "null",
          ) as Pending | null;
          if (stored?.revision === save.revision) localStorage.removeItem(key);
        } catch {
          /* A duplicate retry of a saved snapshot is harmless. */
        }
        const next = { ...latest.current };
        delete next[key];
        publish(next);
      }
    } finally {
      running.current.delete(key);
    }
  }

  function retry() {
    for (const key of Object.keys(latest.current)) void flush(key);
  }

  useEffect(() => {
    retry();
  }, []);

  function save(value: Save) {
    const key = keyOf(value);
    const item: Pending = {
      ...value,
      revision: `${Date.now()}-${++revision.current}-${Math.random()}`,
      phase: "saving",
      local: true,
    };
    try {
      localStorage.setItem(key, JSON.stringify(item));
    } catch {
      item.local = false;
    }
    publish({ ...latest.current, [key]: item });
    void flush(key);
  }

  /** Drop what is still unsaved for a book that has left the library. */
  function forget(bookId: string) {
    const next = { ...latest.current };
    for (const [key, item] of Object.entries(next)) {
      if (item.bookId !== bookId) continue;
      delete next[key];
      try {
        localStorage.removeItem(key);
      } catch {
        /* Storage can be disabled by the browser. */
      }
    }
    publish(next);
  }

  function merge(bookId: string, page: number, stored: SavedAnalysis) {
    const merged = { ...stored };
    for (const item of Object.values(latest.current)) {
      if (item.bookId !== bookId || item.page !== page) continue;
      const turn = item.tree.rootFen.split(" ")[1] as "w" | "b";
      merged[item.diagramId] = { ...merged[item.diagramId], [turn]: item.tree };
    }
    return merged;
  }

  return { pending: Object.values(pending), save, merge, forget, retry };
}
