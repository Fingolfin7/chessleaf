import React, { useEffect, useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { Chess, type Color, type PieceSymbol, type Square } from "chess.js";
import type { Diagram, PathMove } from "../../src/Board";

export type BoardVariation = {
  id: string;
  label: string;
  moves: string[];
  startFen?: string;
};
export type BoardProps = {
  diagram: Diagram;
  variations?: BoardVariation[];
  onUserMove?: (path: PathMove[], startFen: string) => void;
};

const names: Record<PieceSymbol, string> = {
  k: "king",
  q: "queen",
  r: "rook",
  b: "bishop",
  n: "knight",
  p: "pawn",
};
const glyphs: Record<string, string> = {
  wK: "♔",
  wQ: "♕",
  wR: "♖",
  wB: "♗",
  wN: "♘",
  wP: "♙",
  bK: "♚",
  bQ: "♛",
  bR: "♜",
  bB: "♝",
  bN: "♞",
  bP: "♟",
};
const pieceKey = (piece: { color: Color; type: PieceSymbol }) =>
  piece.color + piece.type.toUpperCase();
const makeGame = (fen: string, unread?: boolean) => {
  try {
    return unread ? null : new Chess(fen);
  } catch {
    return null;
  }
};

/** A touch-accessible board that retains the page's printed artwork. */
export function Board({ diagram, variations = [], onUserMove }: BoardProps) {
  const game = useMemo(
    () => makeGame(diagram.fen, diagram.unread),
    [diagram.id, diagram.fen, diagram.unread],
  );
  const [, setRevision] = useState(0);
  const [selected, setSelected] = useState<Square | null>(null);
  const [promotion, setPromotion] = useState<{
    from: Square;
    to: Square;
  } | null>(null);
  const [message, setMessage] = useState("");
  const [unavailable, setUnavailable] = useState<Set<string>>(() => new Set());
  const [startFen, setStartFen] = useState(diagram.fen);
  const [replay, setReplay] = useState<{
    variation: BoardVariation;
    index: number;
  } | null>(null);
  useEffect(() => {
    setSelected(null);
    setPromotion(null);
    setMessage("");
    setStartFen(diagram.fen);
    setReplay(null);
    setRevision((n) => n + 1);
  }, [diagram.id, diagram.fen, diagram.unread]);
  const squares = Array.from(
    { length: 64 },
    (_, i) =>
      (String.fromCharCode(
        97 + (diagram.orientation === "black" ? 7 - (i % 8) : i % 8),
      ) +
        (diagram.orientation === "black"
          ? Math.floor(i / 8) + 1
          : 8 - Math.floor(i / 8))) as Square,
  );
  const legal =
    game && selected
      ? game.moves({ square: selected, verbose: true }).map((m) => m.to)
      : [];
  const hasArt = (url: string) => !!url && !unavailable.has(url);
  const noteMissingArt = (url: string) =>
    setUnavailable((previous) => new Set([...previous, url]));
  const reconstructed =
    !!game &&
    (!hasArt(diagram.originalUrl) ||
      game.fen().split(" ")[0] !== diagram.fen.split(" ")[0]);
  const art = reconstructed ? diagram.backgroundUrl : diagram.originalUrl;
  const path = () =>
    game
      ?.history({ verbose: true })
      .map((m) => ({ uci: m.lan, san: m.san, fen: m.after })) ?? [];
  const update = () => setRevision((n) => n + 1);
  function play(from: Square, to: Square, promote?: PieceSymbol) {
    if (!game) return false;
    const candidates = game
      .moves({ square: from, verbose: true })
      .filter((m) => m.to === to);
    if (!candidates.length) {
      setMessage("That move is not legal.");
      return false;
    }
    if (!promote && candidates.some((m) => m.promotion)) {
      setPromotion({ from, to });
      return true;
    }
    try {
      game.move({ from, to, ...(promote ? { promotion: promote } : {}) });
      setSelected(null);
      setPromotion(null);
      setMessage("");
      setReplay(null);
      update();
      onUserMove?.(path(), startFen);
      return true;
    } catch {
      setMessage("That move is not legal.");
      return false;
    }
  }
  function choose(square: Square) {
    if (!game || promotion) return;
    const piece = game.get(square);
    if (selected && selected !== square && play(selected, square)) return;
    if (piece?.color === game.turn()) {
      setSelected(selected === square ? null : square);
      setMessage("");
    } else if (!selected)
      setMessage(`${game.turn() === "w" ? "White" : "Black"} to move.`);
  }
  function reset() {
    if (!game) return;
    game.load(diagram.fen);
    setStartFen(diagram.fen);
    setSelected(null);
    setPromotion(null);
    setReplay(null);
    setMessage("");
    update();
  }
  function replayAt(variation: BoardVariation, index: number) {
    if (!game) return;
    try {
      const preview = new Chess(variation.startFen ?? diagram.fen);
      for (const move of variation.moves.slice(0, index)) {
        if (/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move))
          preview.move({
            from: move.slice(0, 2),
            to: move.slice(2, 4),
            ...(move[4] ? { promotion: move[4] } : {}),
          });
        else preview.move(move);
      }
      game.load(variation.startFen ?? diagram.fen);
      for (const move of preview.history({ verbose: true }))
        game.move({
          from: move.from,
          to: move.to,
          ...(move.promotion ? { promotion: move.promotion } : {}),
        });
      setStartFen(variation.startFen ?? diagram.fen);
      setReplay({ variation, index });
      setSelected(null);
      setPromotion(null);
      setMessage("");
      update();
    } catch {
      setMessage("This variation could not be replayed.");
    }
  }
  const stateMessage = !game
    ? "This position needs correction before it can be played."
    : game.isCheckmate()
      ? "Checkmate."
      : game.isStalemate()
        ? "Stalemate."
        : game.isDraw()
          ? "Draw."
          : game.isCheck()
            ? "Check."
            : `${game.turn() === "w" ? "White" : "Black"} to move.`;
  return (
    <View style={styles.container}>
      <View style={styles.board} accessibilityLabel="Playable book diagram">
        {hasArt(art) && (
          <Image
            source={{ uri: art }}
            style={StyleSheet.absoluteFill}
            resizeMode="stretch"
            accessible={false}
            onError={() => noteMissingArt(art)}
          />
        )}
        {game && (
          <View style={styles.grid}>
            {squares.map((square, index) => {
              const piece = game.get(square),
                key = piece && pieceKey(piece),
                sprite = key && diagram.sprites[key];
              return (
                <Pressable
                  key={square}
                  onPress={() => choose(square)}
                  accessibilityRole="button"
                  accessibilityLabel={`${square}, ${piece ? `${piece.color === "w" ? "white" : "black"} ${names[piece.type]}` : "empty"}${legal.includes(square) ? ", legal destination" : ""}`}
                  accessibilityState={{ selected: selected === square }}
                  style={[
                    styles.square,
                    !hasArt(art) &&
                      (index + Math.floor(index / 8)) % 2 === 0 &&
                      styles.light,
                  ]}
                >
                  {reconstructed &&
                    piece &&
                    (sprite && hasArt(sprite) ? (
                      <Image
                        source={{ uri: sprite }}
                        style={styles.piece}
                        resizeMode="contain"
                        accessible={false}
                        onError={() => noteMissingArt(sprite)}
                      />
                    ) : (
                      <Text
                        style={[
                          styles.glyph,
                          piece.color === "w" && styles.whiteGlyph,
                        ]}
                      >
                        {glyphs[key!]}
                      </Text>
                    ))}
                  {legal.includes(square) && <View style={styles.legal} />}
                  {selected === square && (
                    <View pointerEvents="none" style={styles.selected} />
                  )}
                </Pressable>
              );
            })}
          </View>
        )}
      </View>
      <Text accessibilityLiveRegion="polite" style={styles.status}>
        {message || stateMessage}
      </Text>
      {!!game?.history().length && (
        <Text style={styles.label}>{game.history().join("  ")}</Text>
      )}
      {promotion && game && (
        <View
          style={styles.promotion}
          accessibilityLabel="Choose a promotion piece"
        >
          <Text style={styles.label}>Promote to</Text>
          <View style={styles.controls}>
            {(["q", "r", "b", "n"] as PieceSymbol[]).map((type) => (
              <Pressable
                key={type}
                accessibilityRole="button"
                accessibilityLabel={`Promote to ${names[type]}`}
                style={styles.button}
                onPress={() => play(promotion.from, promotion.to, type)}
              >
                <Text style={styles.buttonText}>{names[type]}</Text>
              </Pressable>
            ))}
            <Pressable
              accessibilityRole="button"
              style={styles.button}
              onPress={() => setPromotion(null)}
            >
              <Text style={styles.buttonText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      )}
      {game && (
        <View style={styles.controls}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: !game.history().length }}
            disabled={!game.history().length}
            style={styles.button}
            onPress={() => {
              game.undo();
              setSelected(null);
              setPromotion(null);
              setReplay(null);
              setMessage("");
              update();
            }}
          >
            <Text style={styles.buttonText}>Undo</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={reset}
          >
            <Text style={styles.buttonText}>Reset</Text>
          </Pressable>
        </View>
      )}
      {game && variations.length > 0 && (
        <View>
          <Text style={styles.label}>Variations</Text>
          <View style={styles.controls}>
            {variations.map((v) => (
              <Pressable
                key={v.id}
                accessibilityRole="button"
                accessibilityState={{ selected: replay?.variation.id === v.id }}
                style={styles.button}
                onPress={() => replayAt(v, 0)}
              >
                <Text style={styles.buttonText}>{v.label}</Text>
              </Pressable>
            ))}
          </View>
          {replay && (
            <View style={styles.controls}>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ disabled: replay.index === 0 }}
                disabled={replay.index === 0}
                style={styles.button}
                onPress={() => replayAt(replay.variation, replay.index - 1)}
              >
                <Text style={styles.buttonText}>Previous</Text>
              </Pressable>
              <Text style={styles.label}>
                {replay.index} / {replay.variation.moves.length}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityState={{
                  disabled: replay.index === replay.variation.moves.length,
                }}
                disabled={replay.index === replay.variation.moves.length}
                style={styles.button}
                onPress={() => replayAt(replay.variation, replay.index + 1)}
              >
                <Text style={styles.buttonText}>Next</Text>
              </Pressable>
            </View>
          )}
        </View>
      )}
    </View>
  );
}
const styles = StyleSheet.create({
  container: { width: "100%" },
  board: {
    width: "100%",
    aspectRatio: 1,
    position: "relative",
    backgroundColor: "#d4c2a0",
  },
  grid: {
    ...StyleSheet.absoluteFillObject,
    flexDirection: "row",
    flexWrap: "wrap",
  },
  square: {
    width: "12.5%",
    height: "12.5%",
    alignItems: "center",
    justifyContent: "center",
  },
  light: { backgroundColor: "#f8f3e5" },
  selected: {
    ...StyleSheet.absoluteFillObject,
    borderWidth: 3,
    borderColor: "#285e60",
  },
  piece: { width: "100%", height: "100%" },
  glyph: { fontSize: 32, color: "#17120e", textAlign: "center" },
  whiteGlyph: { color: "#fff", textShadowColor: "#111", textShadowRadius: 2 },
  legal: {
    position: "absolute",
    width: "25%",
    aspectRatio: 1,
    borderRadius: 100,
    backgroundColor: "rgba(30,80,40,0.55)",
  },
  status: { marginVertical: 8, color: "#332b22" },
  controls: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginVertical: 4,
  },
  button: {
    minHeight: 44,
    paddingHorizontal: 12,
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#887763",
    borderRadius: 6,
    backgroundColor: "#fffaf1",
  },
  buttonText: { color: "#261d16" },
  label: { color: "#261d16", fontWeight: "600" },
  promotion: { marginVertical: 6 },
});
export default Board;
