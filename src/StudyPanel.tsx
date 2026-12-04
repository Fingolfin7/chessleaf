import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { Icon } from "./Icon";

/** Where the reader keeps the study panel on a wide window. */
export type Dock = "left" | "right" | "bottom";
/** How the panel is laid out now: a phone always gets a bottom sheet. */
export type PanelLayout = Dock | "sheet";

/** Sent when the panel moves without resizing, so a pinned board follows. */
const PANEL_MOVED = "chessleaf:panel-moved";
const DOCK_KEY = "chessleaf:dock",
  WIDTH_KEY = "chessleaf:panelWidth";
/** Windows this wide (or a phone turned sideways) have room for a side panel. */
const WIDE =
  "(min-width: 900px), (min-width: 640px) and (orientation: landscape)";
const MIN_WIDTH = 300,
  MAX_WIDTH = 720,
  DEFAULT_WIDTH = 380;

function stored(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* A remembered layout is a convenience only. */
  }
}
function clampWidth(width: number) {
  // Leave the page at least 360px beside the panel.
  const room = Math.max(MIN_WIDTH, window.innerWidth - 360);
  return Math.round(Math.min(MAX_WIDTH, room, Math.max(MIN_WIDTH, width)));
}

export function useDock() {
  const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
  const [dock, setDockState] = useState<Dock>(() => {
    const value = stored(DOCK_KEY);
    return value === "left" || value === "bottom" ? value : "right";
  });
  const [width, setWidthState] = useState(() => {
    const value = Number(stored(WIDTH_KEY));
    return Number.isFinite(value) && value > 0 ? value : DEFAULT_WIDTH;
  });
  useEffect(() => {
    const query = matchMedia(WIDE);
    const change = () => setWide(query.matches);
    query.addEventListener("change", change);
    return () => query.removeEventListener("change", change);
  }, []);
  const setDock = (next: Dock) => {
    setDockState(next);
    store(DOCK_KEY, next);
  };
  const setWidth = (next: number) => {
    const value = clampWidth(next);
    setWidthState(value);
    store(WIDTH_KEY, String(value));
  };
  const layout: PanelLayout = wide ? dock : "sheet";
  return { wide, dock, setDock, width, setWidth, layout };
}

/**
 * The window position of the panel's board space, so the page's own board
 * can be shown there without being remounted (it keeps its moves).
 */
export function usePinnedRect(slot: HTMLElement | null) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  useLayoutEffect(() => {
    if (!slot) {
      setRect(null);
      return;
    }
    let frame = 0;
    const measure = () => {
      const next = slot.getBoundingClientRect();
      setRect((previous) =>
        previous &&
        previous.left === next.left &&
        previous.top === next.top &&
        previous.width === next.width &&
        previous.height === next.height
          ? previous
          : next,
      );
    };
    const later = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    };
    measure();
    const observer = new ResizeObserver(later);
    observer.observe(slot);
    const panel = slot.closest(".study-panel");
    if (panel) observer.observe(panel);
    for (const child of panel?.children ?? []) observer.observe(child);
    window.addEventListener("resize", later);
    window.addEventListener("scroll", later, true);
    window.addEventListener(PANEL_MOVED, measure);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", later);
      window.removeEventListener("scroll", later, true);
      window.removeEventListener(PANEL_MOVED, measure);
    };
  }, [slot]);
  return rect;
}

export function pinnedStyle(rect: DOMRect | null): CSSProperties {
  if (!rect) return { position: "fixed", visibility: "hidden" };
  return {
    position: "fixed",
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  };
}

/** The three places a wide window can keep the panel. */
export function DockChoice({
  dock,
  onDock,
}: {
  dock: Dock;
  onDock: (dock: Dock) => void;
}) {
  const choices: [Dock, "dockLeft" | "dockBottom" | "dockRight", string][] = [
    ["left", "dockLeft", "Dock panel on the left"],
    ["bottom", "dockBottom", "Dock panel at the bottom"],
    ["right", "dockRight", "Dock panel on the right"],
  ];
  return (
    <div className="dock-choice" role="group" aria-label="Panel position">
      {choices.map(([value, icon, label]) => (
        <button
          key={value}
          type="button"
          className="icon-button"
          aria-label={label}
          title={label}
          aria-pressed={dock === value}
          onClick={() => onDock(value)}
        >
          <Icon name={icon} size={16} />
        </button>
      ))}
    </div>
  );
}

function ResizeHandle({
  side,
  width,
  onWidth,
}: {
  side: "left" | "right";
  width: number;
  onWidth: (width: number) => void;
}) {
  const start = useRef<{ x: number; width: number } | null>(null);
  const [live, setLive] = useState<number | null>(null);
  const sign = side === "right" ? -1 : 1;
  useEffect(() => {
    // Apply the dragged width while dragging; store it once on release.
    if (live !== null)
      document.documentElement.style.setProperty("--panel-w", `${live}px`);
  }, [live]);
  return (
    <div
      className="panel-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize panel"
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { x: event.clientX, width };
        document.documentElement.classList.add("is-resizing-panel");
      }}
      onPointerMove={(event) => {
        if (!start.current) return;
        setLive(
          clampWidth(
            start.current.width + sign * (event.clientX - start.current.x),
          ),
        );
      }}
      onPointerUp={(event) => {
        if (!start.current) return;
        onWidth(start.current.width + sign * (event.clientX - start.current.x));
        start.current = null;
        setLive(null);
        document.documentElement.classList.remove("is-resizing-panel");
      }}
      onPointerCancel={() => {
        start.current = null;
        setLive(null);
        document.documentElement.classList.remove("is-resizing-panel");
      }}
      onDoubleClick={() => onWidth(DEFAULT_WIDTH)}
      onKeyDown={(event) => {
        const step = event.shiftKey ? 60 : 20;
        if (event.key === "ArrowLeft") onWidth(width - sign * step);
        else if (event.key === "ArrowRight") onWidth(width + sign * step);
        else return;
        event.preventDefault();
      }}
    />
  );
}

/**
 * The study panel: docked beside or below the page on a wide window, a bottom
 * sheet on a phone. While a board is pinned, `slot` marks where it is shown.
 */
export function StudyPanel({
  layout,
  floating,
  pinned,
  width,
  onWidth,
  head,
  actions,
  children,
  onSlot,
  label,
  onDismiss,
}: {
  layout: PanelLayout;
  /** Kept in view beside or over the page, rather than in the page's flow. */
  floating: boolean;
  pinned: boolean;
  width: number;
  onWidth: (width: number) => void;
  head: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  onSlot: (slot: HTMLElement | null) => void;
  label: string;
  /** Swiping a phone's sheet down past its smaller size closes it. */
  onDismiss?: () => void;
}) {
  const root = useRef<HTMLElement>(null);
  const [tall, setTall] = useState(false);
  const swipe = useRef<{ y: number; moved: boolean } | null>(null);
  const [drag, setDrag] = useState(0);
  const swiped = useRef(false);
  useLayoutEffect(() => {
    // A pinned board follows the panel when it is docked elsewhere (its size
    // may not change, so nothing else would tell it) or the sheet is dragged.
    window.dispatchEvent(new Event(PANEL_MOVED));
  }, [drag, layout]);
  const side = layout === "left" || layout === "right";
  useLayoutEffect(() => {
    // Only the panel beside the page sets the page's margin.
    if (!side || !floating) return;
    const style = document.documentElement.style;
    style.setProperty("--panel-w", `${width}px`);
    return () => {
      style.removeProperty("--panel-w");
    };
  }, [side, floating, width]);
  useLayoutEffect(() => {
    // The page keeps clear of a panel along the bottom of the window.
    const style = document.documentElement.style;
    const element = root.current;
    if (!floating || side || !element) return;
    const measure = () =>
      style.setProperty(
        "--dock-h",
        `${Math.ceil(element.getBoundingClientRect().height)}px`,
      );
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => {
      observer.disconnect();
      style.removeProperty("--dock-h");
    };
  }, [floating, side]);
  const slot = useCallback(
    (element: HTMLDivElement | null) => onSlot(element),
    [onSlot],
  );
  return (
    <aside
      ref={root}
      className={`study-panel layout-${layout} ${floating ? "is-floating" : "is-static"} ${pinned ? "is-pinned" : ""} ${tall ? "is-tall" : ""}`}
      aria-label={label}
      style={drag ? { transform: `translateY(${drag}px)` } : undefined}
    >
      {layout === "sheet" && floating && (
        <button
          type="button"
          className="sheet-grip"
          aria-label={
            tall ? "Show less of the panel" : "Show more of the panel"
          }
          aria-expanded={tall}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            swipe.current = { y: event.clientY, moved: false };
          }}
          onPointerMove={(event) => {
            if (!swipe.current) return;
            const dy = event.clientY - swipe.current.y;
            if (Math.abs(dy) > 6) swipe.current.moved = true;
            // Follow the finger downwards only; upwards just grows the sheet.
            setDrag(Math.max(0, dy));
          }}
          onPointerUp={(event) => {
            const start = swipe.current;
            swipe.current = null;
            setDrag(0);
            if (!start?.moved) return;
            swiped.current = true;
            const dy = event.clientY - start.y;
            if (dy < -30) setTall(true);
            else if (dy > 60 && tall) setTall(false);
            else if (dy > 60) onDismiss?.();
          }}
          onPointerCancel={() => {
            swipe.current = null;
            setDrag(0);
          }}
          onClick={() => {
            // A swipe already decided; only a tap toggles.
            if (swiped.current) {
              swiped.current = false;
              return;
            }
            setTall((x) => !x);
          }}
        >
          <span />
        </button>
      )}
      <div className="panel-head">{head}</div>
      {pinned && (
        <div className="board-slot-frame">
          <div className="board-slot" ref={slot} />
        </div>
      )}
      {actions && <div className="panel-actions">{actions}</div>}
      <div className="panel-body">{children}</div>
      {side && floating && (
        <ResizeHandle side={layout} width={width} onWidth={onWidth} />
      )}
    </aside>
  );
}
