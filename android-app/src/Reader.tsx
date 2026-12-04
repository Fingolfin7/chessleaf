import { useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  ActivityIndicator,
  BackHandler,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from "react-native";
import {
  addPath,
  asLine,
  samePosition,
  type AnalysisTree,
  type SavedAnalysis,
} from "../../src/analysis";
import type { Diagram, PathMove } from "../../src/Board";
import type { ReaderPage } from "../../src/readerPage";
import type { LineMove } from "../../src/SourceSelection";
import type { Book, ChessleafApi, LinkedLine } from "./api";
import { Board, type BoardVariation } from "./Board";
import { demoPage, demoVariations } from "./demo";
import { Button, Notice, color, styles } from "./ui";

type Props = {
  book: Book;
  api?: ChessleafApi;
  onClose: (page: number) => void;
};
type Loaded = { index: number; page: ReaderPage };
const demoProgress = "chessleaf:sample-position";

function extractVariations(
  moves: LineMove[],
  startFen: string,
  key: string,
  label: string,
): BoardVariation[] {
  if (!moves.length) return [];
  const line = { id: key, label, startFen, moves: moves.map(({ uci }) => uci) };
  const sides = moves.flatMap((move, index) =>
    (move.variations ?? []).flatMap((branch, number) => {
      const branchKey = `${key}-${index}-${number}`;
      const preview = branch.moves
        .slice(0, 3)
        .map(({ san }) => san)
        .join(" ");
      return extractVariations(
        branch.moves,
        branch.startFen,
        branchKey,
        preview,
      );
    }),
  );
  return [line, ...sides];
}

function boardArtwork(diagram: Diagram, api?: ChessleafApi): Diagram {
  if (!api) return diagram;
  const uri = (path: string) => (path ? api.imageSource(path).uri : "");
  return {
    ...diagram,
    originalUrl: uri(diagram.originalUrl),
    backgroundUrl: uri(diagram.backgroundUrl),
    sprites: Object.fromEntries(
      Object.entries(diagram.sprites ?? {}).map(([piece, art]) => [
        piece,
        uri(art),
      ]),
    ),
  };
}

export function Reader({ book, api, onClose }: Props) {
  const initialPage = Math.max(
    0,
    Math.min(book.initialPage ?? 0, book.pageCount - 1),
  );
  const [index, setIndex] = useState(initialPage);
  const [number, setNumber] = useState(String(initialPage + 1));
  const [loaded, setLoaded] = useState<Loaded>();
  const [loadedImage, setLoadedImage] = useState(false);
  const [imageError, setImageError] = useState(false);
  const [error, setError] = useState("");
  const [reload, setReload] = useState(0);
  const [pageWidth, setPageWidth] = useState(0);
  const [zoomed, setZoomed] = useState(false);
  const { width: windowWidth } = useWindowDimensions();
  const [diagramId, setDiagramId] = useState<string>();
  const [links, setLinks] = useState<LinkedLine[]>([]);
  const [trees, setTrees] = useState<SavedAnalysis>({});
  const [analysisReady, setAnalysisReady] = useState(!api);
  const [analysisError, setAnalysisError] = useState(false);
  const currentTrees = useRef<SavedAnalysis>({});
  const pending = useRef(
    new Map<string, { diagramId: string; tree: AnalysisTree }>(),
  );
  const saving = useRef(false);
  const [saveError, setSaveError] = useState(false);
  const writtenProgress = useRef(Promise.resolve());
  const lastRead = useRef(initialPage);
  const page = loaded?.index === index ? loaded.page : undefined;
  const diagram = page?.boards.find(({ id }) => id === diagramId);
  const scroll = useRef<ScrollView>(null);

  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (diagram) setDiagramId(undefined);
      else onClose(lastRead.current);
      return true;
    });
    return () => listener.remove();
  }, [diagram, onClose]);

  useEffect(() => {
    if (api) return;
    let active = true;
    void AsyncStorage.getItem(demoProgress)
      .then((value) => {
        if (active && value === "1") {
          setIndex(1);
          setNumber("2");
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [api]);

  useEffect(() => {
    let active = true;
    setError("");
    setImageError(false);
    setLoadedImage(false);
    setDiagramId(undefined);
    setLinks([]);
    setAnalysisReady(!api);
    setAnalysisError(false);
    scroll.current?.scrollTo({ y: 0, animated: false });
    const read = api
      ? api.getPage(book.id, index)
      : Promise.resolve(demoPage(index));
    void read
      .then((result) => {
        if (!active) return;
        setLoaded({ index, page: result });
        if (!api) return;
        void api
          .getLinkedLines(book.id, index)
          .then(({ links: next }) => {
            if (active) setLinks(next);
          })
          .catch(() => undefined);
        void api
          .getAnalysis(book.id, index)
          .then(({ analysis }) => {
            if (!active) return;
            const remaining = { ...currentTrees.current };
            for (const board of result.boards) {
              if (
                !pending.current.has(`${board.id}:w`) &&
                !pending.current.has(`${board.id}:b`)
              ) {
                delete remaining[board.id];
                if (analysis[board.id])
                  remaining[board.id] = analysis[board.id];
              }
            }
            currentTrees.current = remaining;
            setTrees(remaining);
            setAnalysisReady(true);
          })
          .catch(() => {
            if (active) setAnalysisError(true);
          });
      })
      .catch((failure) => {
        if (active)
          setError(
            failure instanceof Error
              ? failure.message
              : "The page couldn’t be loaded.",
          );
      });
    return () => {
      active = false;
    };
  }, [api, book.id, index, reload]);

  function navigate(next: number) {
    if (
      !Number.isInteger(next) ||
      next < 0 ||
      next >= book.pageCount ||
      next === index
    ) {
      setNumber(String(index + 1));
      return;
    }
    setLoaded(undefined);
    setIndex(next);
    setNumber(String(next + 1));
    setZoomed(false);
  }

  async function flush() {
    if (!api || saving.current) return;
    saving.current = true;
    setSaveError(false);
    try {
      for (const [key, writing] of pending.current) {
        await api.saveAnalysis(book.id, writing.diagramId, writing.tree);
        if (pending.current.get(key) === writing) pending.current.delete(key);
        else {
          const next = pending.current.get(key)!;
          pending.current.delete(key);
          pending.current.set(key, next);
        }
      }
    } catch {
      setSaveError(true);
    } finally {
      saving.current = false;
    }
  }

  function savePath(board: Diagram, path: PathMove[], startFen: string) {
    if (!samePosition(startFen, board.fen)) return;
    const side = startFen.split(" ")[1] === "b" ? "b" : "w";
    const variants = currentTrees.current[board.id] ?? {};
    const saved = variants[side];
    const base =
      saved && samePosition(saved.rootFen, startFen)
        ? saved
        : { rootFen: startFen, current: null, nodes: [] };
    const tree = addPath(base, path);
    currentTrees.current = {
      ...currentTrees.current,
      [board.id]: { ...variants, [side]: tree },
    };
    setTrees(currentTrees.current);
    if (api && analysisReady) {
      pending.current.set(`${board.id}:${side}`, { diagramId: board.id, tree });
      void flush();
    }
  }

  function markRead() {
    setLoadedImage(true);
    if (lastRead.current === index) return;
    lastRead.current = index;
    writtenProgress.current = writtenProgress.current
      .then(async () => {
        if (api) await api.saveProgress(book.id, index);
        else await AsyncStorage.setItem(demoProgress, String(index));
      })
      .catch(() => undefined);
  }

  const boardNumber = page && diagram ? page.boards.indexOf(diagram) + 1 : 0;
  const tree =
    diagram &&
    trees[diagram.id]?.[diagram.fen.split(" ")[1] === "b" ? "b" : "w"];
  const variations =
    diagram &&
    (api
      ? links
          .filter((link) => link.diagramId === diagram.id && !link.reviewReason)
          .flatMap((link, n) =>
            extractVariations(
              link.tree.moves,
              link.tree.startFen,
              link.id,
              `Passage ${n + 1}`,
            ),
          )
      : demoVariations[index]);
  const saved =
    tree && diagram && samePosition(tree.rootFen, diagram.fen)
      ? extractVariations(
          asLine(tree),
          tree.rootFen,
          "analysis",
          "Your analysis",
        )
      : [];

  return (
    <>
      <View style={layout.header}>
        <Button
          onPress={() =>
            diagram ? setDiagramId(undefined) : onClose(lastRead.current)
          }
        >
          {diagram ? "Back to page" : "Library"}
        </Button>
        <Text
          accessibilityRole="header"
          numberOfLines={2}
          style={layout.bookTitle}
        >
          {diagram ? `Diagram ${boardNumber}` : book.title}
        </Text>
      </View>
      <ScrollView
        ref={scroll}
        key={diagram?.id ?? "page"}
        contentContainerStyle={layout.scroll}
        keyboardShouldPersistTaps="handled"
      >
        {error ? (
          <View style={layout.feedback}>
            <Notice error>{error}</Notice>
            <Button onPress={() => setReload(reload + 1)}>Retry page</Button>
          </View>
        ) : diagram ? (
          <View style={layout.board}>
            <Board
              key={diagram.id}
              diagram={boardArtwork(diagram, api)}
              variations={[...(variations ?? []), ...saved]}
              onUserMove={(path, fen) => {
                if (!api || analysisReady) savePath(diagram, path, fen);
              }}
            />
            {analysisError && (
              <Notice error>
                Saved analysis is unavailable. Try reopening the page to sync
                moves.
              </Notice>
            )}
            {!analysisReady && !analysisError && (
              <Text style={styles.body}>Loading saved analysis…</Text>
            )}
            {saveError && (
              <>
                <Notice error>
                  Analysis couldn’t sync. Keep this book open to retry.
                </Notice>
                <Button onPress={() => void flush()}>
                  Retry analysis save
                </Button>
              </>
            )}
          </View>
        ) : page ? (
          <View style={layout.pageStack}>
            {loadedImage && (
              <View style={layout.pageTools}>
                <Button onPress={() => setZoomed(!zoomed)}>
                  {zoomed ? "Fit page" : "Zoom in"}
                </Button>
                {page.boards.map((board, position) => (
                  <Button key={board.id} onPress={() => setDiagramId(board.id)}>
                    Diagram {position + 1}
                  </Button>
                ))}
              </View>
            )}
            <ScrollView horizontal nestedScrollEnabled scrollEnabled={zoomed}>
              <View
                onLayout={(event) =>
                  setPageWidth(event.nativeEvent.layout.width)
                }
                style={[
                  layout.sheet,
                  {
                    aspectRatio: page.width / page.height,
                    width: (Math.min(windowWidth, 780) - 24) * (zoomed ? 2 : 1),
                  },
                ]}
              >
                <Image
                  source={
                    api
                      ? api.imageSource(page.imageUrl)
                      : { uri: page.imageUrl }
                  }
                  accessibilityLabel={`Printed page ${index + 1}`}
                  style={StyleSheet.absoluteFill}
                  resizeMode="stretch"
                  onLoad={markRead}
                  onError={() => setImageError(true)}
                />
                {!loadedImage && !imageError && (
                  <ActivityIndicator
                    style={StyleSheet.absoluteFill}
                    color={color.accent}
                  />
                )}
                {loadedImage &&
                  pageWidth > 0 &&
                  page.boards.map((board, position) => {
                    const scale = pageWidth / page.width;
                    const [x, y, width, height] = board.rect;
                    return (
                      <Pressable
                        key={board.id}
                        accessibilityRole="button"
                        accessibilityLabel={`Open diagram ${position + 1}`}
                        onPress={() => setDiagramId(board.id)}
                        style={[
                          layout.hit,
                          {
                            left: x * scale,
                            top: y * scale,
                            width: width * scale,
                            height: height * scale,
                          },
                        ]}
                      />
                    );
                  })}
                {imageError && (
                  <View style={layout.feedback}>
                    <Notice error>Couldn’t load the page image.</Notice>
                    <Button
                      onPress={() => {
                        setLoaded(undefined);
                        setReload(reload + 1);
                      }}
                    >
                      Retry image
                    </Button>
                  </View>
                )}
              </View>
            </ScrollView>
          </View>
        ) : (
          <View style={layout.loading}>
            <ActivityIndicator color={color.accent} />
            <Text style={styles.body}>Loading page…</Text>
          </View>
        )}
      </ScrollView>
      {!diagram && (
        <View style={layout.pageBar}>
          <Button
            onPress={() => navigate(index - 1)}
            disabled={index === 0}
            label="Previous page"
          >
            ‹ Previous
          </Button>
          <View style={layout.pageNumber}>
            <TextInput
              accessibilityLabel="Page number"
              keyboardType="number-pad"
              returnKeyType="go"
              selectTextOnFocus
              value={number}
              maxLength={String(book.pageCount).length}
              onChangeText={setNumber}
              onSubmitEditing={() => navigate(Number(number) - 1)}
              style={[styles.input, layout.numberInput]}
            />
            <Text style={styles.body}>of {book.pageCount}</Text>
          </View>
          <Button
            onPress={() => navigate(index + 1)}
            disabled={index + 1 >= book.pageCount}
            label="Next page"
          >
            Next ›
          </Button>
        </View>
      )}
    </>
  );
}

const layout = StyleSheet.create({
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    padding: 12,
    borderBottomWidth: 1,
    borderColor: color.border,
    backgroundColor: color.surface,
  },
  bookTitle: { flex: 1, fontSize: 22, fontFamily: "serif", color: color.ink },
  scroll: {
    padding: 12,
    flexGrow: 1,
    width: "100%",
    maxWidth: 780,
    alignSelf: "center",
  },
  pageStack: { gap: 10 },
  pageTools: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
  },
  sheet: { backgroundColor: "#fffefa" },
  hit: {
    position: "absolute",
    borderWidth: 2,
    borderColor: "#3d797d",
    backgroundColor: "#3d797d0c",
    borderRadius: 2,
  },
  board: { width: "100%", maxWidth: 520, alignSelf: "center", gap: 8 },
  pageBar: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 6,
    padding: 10,
    borderTopWidth: 1,
    borderColor: color.border,
    backgroundColor: color.surface,
  },
  pageNumber: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    flexShrink: 1,
  },
  numberInput: { minWidth: 48, paddingHorizontal: 6, textAlign: "center" },
  feedback: { padding: 12, gap: 10 },
  loading: { padding: 24, alignItems: "center", gap: 10 },
});
