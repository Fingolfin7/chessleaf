import { useEffect, useMemo, useRef, useState } from "react";
import { enginePosition } from "./enginePosition";
import type { Engine, EngineState, SearchLimits } from "./engine";

const preference = "chessleaf:engine";
function remembered() {
  try {
    return localStorage.getItem(preference) === "on";
  } catch {
    return false;
  }
}

export function useEngine(
  fen: string | null,
  diagramId: string | null,
  limits?: SearchLimits,
) {
  const [enabled, setEnabled] = useState(remembered);
  const [visible, setVisible] = useState(() => !document.hidden);
  const [state, setState] = useState<
    (EngineState & { diagramId: string }) | null
  >(null);
  const controller = useRef<Engine | null>(null);
  const latestFen = useRef(fen);
  latestFen.current = fen;
  const position = useMemo(
    () => (fen === null ? {} : enginePosition(fen)),
    [fen],
  );
  const searchable = fen !== null && !position.message;
  const depth = limits?.depth,
    movetime = limits?.movetime,
    debounce = limits?.debounce;

  useEffect(() => {
    const change = () => setVisible(!document.hidden);
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);

  useEffect(() => {
    if (!enabled || !visible || !diagramId || !searchable) return;
    let cancelled = false;
    setState(null);
    import("./engine")
      .then(({ Engine }) => {
        if (cancelled) return;
        const engine = new Engine(
          (next) => {
            if (!cancelled) setState({ ...next, diagramId });
          },
          depth === undefined
            ? undefined
            : { depth, movetime: movetime!, debounce: debounce! },
        );
        controller.current = engine;
        engine.analyse(latestFen.current!);
      })
      .catch(() => {
        if (!cancelled)
          setState({ fen: latestFen.current!, diagramId, phase: "error" });
      });
    return () => {
      cancelled = true;
      controller.current?.terminate();
      controller.current = null;
    };
  }, [enabled, visible, diagramId, searchable, depth, movetime, debounce]);

  useEffect(() => {
    if (fen !== null) controller.current?.analyse(fen);
  }, [fen]);

  const current =
    (state?.fen === fen || state?.phase === "error") &&
    state?.diagramId === diagramId
      ? state
      : null;
  const phase = !enabled
    ? "off"
    : position.message
      ? "message"
      : !visible
        ? "paused"
        : (current?.phase ?? "loading");
  return {
    enabled,
    toggle() {
      const next = !enabled;
      setEnabled(next);
      try {
        localStorage.setItem(preference, next ? "on" : "off");
      } catch {
        /* Private storage can be unavailable. */
      }
    },
    fen,
    phase,
    message: enabled ? position.message : undefined,
    info:
      enabled && visible && !position.message && phase !== "error"
        ? current?.info
        : undefined,
  };
}

export type EngineView = ReturnType<typeof useEngine>;
