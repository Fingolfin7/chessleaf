import { useEffect, useRef, useState } from "react";
import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  errorCodes,
  isErrorWithCode,
  keepLocalCopy,
  pick,
  types,
} from "@react-native-documents/picker";
import {
  ActivityIndicator,
  BackHandler,
  Image,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ChessleafApi, type Book, type LibraryConfig } from "./api";
import { demoBook } from "./demo";
import { Reader } from "./Reader";
import { Button, Notice, color, styles } from "./ui";

const hosted = "https://chessleaf.onrender.com";
const connectionKey = "chessleaf:server";
type Library = { api: ChessleafApi; origin: string; config: LibraryConfig };
const canRead = (config: LibraryConfig) =>
  !config.hosted || config.authenticated;

function message(error: unknown) {
  return error instanceof Error
    ? error.message
    : "Something went wrong. Try again.";
}

function serverOrigin(value: string) {
  try {
    const url = new URL(value.trim());
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw new Error();
    return url.origin;
  } catch {
    throw new Error(
      "Enter a server address such as https://chessleaf.onrender.com.",
    );
  }
}

function LibraryApp() {
  const [book, setBook] = useState<Book | null>(null);
  const [books, setBooks] = useState<Book[]>([]);
  const [library, setLibrary] = useState<Library | null>(null);
  const [connectionOpen, setConnectionOpen] = useState(false);
  const [address, setAddress] = useState(hosted);
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const working = useRef(false);
  const manuallyConnected = useRef(false);

  async function run(label: string, operation: () => Promise<void>) {
    if (working.current) return;
    working.current = true;
    setBusy(label);
    setError("");
    try {
      await operation();
    } catch (failure) {
      setError(message(failure));
    } finally {
      working.current = false;
      setBusy("");
    }
  }

  async function connect(value: string, isAutomatic = false) {
    const origin = serverOrigin(value);
    const api = new ChessleafApi({ baseUrl: origin });
    const config = await api.libraryConfig();
    if (
      typeof config.hosted !== "boolean" ||
      typeof config.authenticated !== "boolean"
    )
      throw new Error("This address did not return a Chessleaf library.");
    const result = canRead(config) ? await api.listBooks() : { books: [] };
    if (isAutomatic && manuallyConnected.current) return;
    setLibrary({ origin, api, config });
    setBooks(result.books);
    setAddress(origin);
    if (canRead(config)) setConnectionOpen(false);
    void AsyncStorage.setItem(connectionKey, origin).catch(() => undefined);
  }

  useEffect(() => {
    void AsyncStorage.getItem(connectionKey)
      .then(async (saved) => {
        if (!saved || manuallyConnected.current) return;
        try {
          await connect(saved, true);
        } catch {
          if (manuallyConnected.current) return;
          setAddress(saved);
          setError(
            "The saved library is unavailable. Reconnect from Library connection.",
          );
        }
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    const listener = BackHandler.addEventListener("hardwareBackPress", () => {
      if (book) return false;
      if (connectionOpen) {
        setConnectionOpen(false);
        return true;
      }
      return false;
    });
    return () => listener.remove();
  }, [book, connectionOpen]);

  function signIn() {
    if (!library || !password || (library.config.accounts && !login.trim()))
      return;
    void run("Signing in…", async () => {
      const state = await library.api.signIn(
        { login: login.trim(), password },
        !!library.config.accounts,
      );
      setPassword("");
      setLibrary({ ...library, config: state });
      setBooks((await library.api.listBooks()).books);
      setConnectionOpen(false);
    });
  }

  function upload() {
    if (!library) return;
    void run("Opening book…", async () => {
      try {
        const [file] = await pick({
          type: [
            types.pdf,
            "application/epub+zip",
            "application/x-mobipocket-ebook",
            "application/octet-stream",
          ],
        });
        if (!file.name || !/\.(pdf|epub|mobi)$/i.test(file.name))
          throw new Error("Choose a PDF, EPUB, or DRM-free MOBI file.");
        if (file.size !== null && file.size > 100 * 1024 * 1024)
          throw new Error("Choose a book smaller than 100 MB.");
        const [copy] = await keepLocalCopy({
          files: [{ uri: file.uri, fileName: file.name }],
          destination: "cachesDirectory",
        });
        if (copy.status !== "success")
          throw new Error("Android couldn't read the selected book.");
        const added = await library.api.uploadBook({
          uri: copy.localUri,
          name: file.name,
          type: file.type ?? undefined,
        });
        setBooks((current) => [
          added,
          ...current.filter(({ id }) => id !== added.id),
        ]);
        setBook(added);
      } catch (failure) {
        if (
          isErrorWithCode(failure) &&
          failure.code === errorCodes.OPERATION_CANCELED
        )
          return;
        throw failure;
      }
    });
  }

  function openBook(item: Book) {
    if (!library) return;
    void run("Opening book…", async () => {
      setBook(await library.api.getBook(item.id));
    });
  }

  const api = book?.id === demoBook.id ? undefined : library?.api;
  const connected = !!library && canRead(library.config);
  const needsLogin = !!library && !connected;
  return (
    <SafeAreaView style={layout.screen}>
      <StatusBar barStyle="dark-content" />
      {book ? (
        <Reader
          key={book.id}
          book={book}
          api={api}
          onClose={(index) => {
            setBook(null);
            if (api) {
              setBooks((current) =>
                current.map((item) =>
                  item.id === book.id ? { ...item, initialPage: index } : item,
                ),
              );
            }
          }}
        />
      ) : (
        <>
          <View style={layout.topBar}>
            <Image
              source={require("./assets/leaf.png")}
              style={layout.mark}
              accessible={false}
            />
            <Text style={layout.wordmark}>Chessleaf</Text>
            <Button onPress={() => setConnectionOpen(!connectionOpen)}>
              {connectionOpen ? "Done" : "Library connection"}
            </Button>
          </View>
          <ScrollView
            contentContainerStyle={layout.scroll}
            keyboardShouldPersistTaps="handled"
          >
            {connectionOpen && (
              <View style={layout.form}>
                <Text accessibilityRole="header" style={styles.section}>
                  Connect to Chessleaf
                </Text>
                <Text style={styles.body}>
                  Use the hosted library or enter the address of your Chessleaf
                  server.
                </Text>
                <TextInput
                  accessibilityLabel="Server address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardType="url"
                  style={styles.input}
                  value={address}
                  onChangeText={setAddress}
                  returnKeyType="go"
                  onSubmitEditing={() => {
                    manuallyConnected.current = true;
                    void run("Connecting…", () => connect(address));
                  }}
                />
                <Button
                  primary
                  disabled={!!busy}
                  onPress={() => {
                    manuallyConnected.current = true;
                    void run("Connecting…", () => connect(address));
                  }}
                >
                  Connect
                </Button>
                {needsLogin && (
                  <>
                    <Text accessibilityRole="header" style={styles.section}>
                      Sign in to your library
                    </Text>
                    {library.config.accounts && (
                      <TextInput
                        accessibilityLabel="Email or username"
                        placeholder="Email or username"
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="username"
                        style={styles.input}
                        value={login}
                        onChangeText={setLogin}
                      />
                    )}
                    <TextInput
                      accessibilityLabel="Password"
                      placeholder="Password"
                      secureTextEntry
                      autoComplete="current-password"
                      style={styles.input}
                      value={password}
                      onChangeText={setPassword}
                      onSubmitEditing={signIn}
                    />
                    <Button
                      primary
                      disabled={
                        !!busy ||
                        !password ||
                        (!!library.config.accounts && !login.trim())
                      }
                      onPress={signIn}
                    >
                      Sign in
                    </Button>
                  </>
                )}
                {library?.config.hosted && library.config.authenticated && (
                  <Button
                    disabled={!!busy}
                    onPress={() =>
                      void run("Signing out…", async () => {
                        await library.api.signOut();
                        setLibrary({
                          ...library,
                          config: await library.api.libraryConfig(),
                        });
                        setBooks([]);
                        setLogin("");
                        setPassword("");
                      })
                    }
                  >
                    Sign out
                  </Button>
                )}
              </View>
            )}
            {busy && (
              <View style={styles.row}>
                <ActivityIndicator color={color.accent} />
                <Text style={styles.body}>{busy}</Text>
              </View>
            )}
            {!!error && <Notice error>{error}</Notice>}
            <View style={layout.study}>
              <Text accessibilityRole="header" style={styles.title}>
                Chessleaf Studies
              </Text>
              <Text style={styles.body}>
                Two sample pages with playable diagrams and variations.
              </Text>
              <View style={styles.row}>
                <Button primary onPress={() => setBook(demoBook)}>
                  Read sample book
                </Button>
              </View>
            </View>
            <View style={layout.library}>
              <View style={layout.headingRow}>
                <Text accessibilityRole="header" style={styles.section}>
                  Your books
                </Text>
                {connected && (
                  <Button onPress={upload} disabled={!!busy}>
                    Add a book
                  </Button>
                )}
              </View>
              {connected ? (
                books.length > 0 ? (
                  books.map((item) => (
                    <Pressable
                      key={item.id}
                      accessibilityRole="button"
                      onPress={() => openBook(item)}
                      disabled={!!busy}
                      style={layout.book}
                    >
                      <Text style={layout.bookTitle}>{item.title}</Text>
                      <Text style={styles.body}>
                        {item.format ? `${item.format.toUpperCase()} · ` : ""}
                        {(item.initialPage ?? 0) > 0
                          ? `Page ${item.initialPage! + 1} of ${item.pageCount}`
                          : `${item.pageCount} pages`}
                      </Text>
                    </Pressable>
                  ))
                ) : (
                  <Text style={styles.body}>
                    Choose a PDF, EPUB, or DRM-free MOBI from this device to add
                    it to your library.
                  </Text>
                )
              ) : (
                <>
                  <Text style={styles.body}>
                    Connect to a Chessleaf library to open your own books.
                  </Text>
                  {!connectionOpen && (
                    <View style={styles.row}>
                      <Button onPress={() => setConnectionOpen(true)}>
                        Connect library
                      </Button>
                    </View>
                  )}
                </>
              )}
            </View>
          </ScrollView>
        </>
      )}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <LibraryApp />
    </SafeAreaProvider>
  );
}

const layout = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.canvas },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 14,
    backgroundColor: color.surface,
    borderBottomWidth: 1,
    borderColor: color.border,
  },
  mark: { width: 30, height: 30 },
  wordmark: { flex: 1, fontFamily: "serif", fontSize: 24, color: color.ink },
  scroll: {
    padding: 18,
    gap: 20,
    width: "100%",
    maxWidth: 820,
    alignSelf: "center",
  },
  study: {
    backgroundColor: "#e1ebeb",
    borderLeftWidth: 4,
    borderColor: color.accent,
    padding: 16,
    gap: 10,
  },
  form: {
    gap: 10,
    padding: 14,
    backgroundColor: color.surface,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 6,
  },
  library: { gap: 10 },
  headingRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
    gap: 8,
  },
  book: {
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderTopWidth: 1,
    borderColor: color.border,
  },
  bookTitle: {
    fontSize: 18,
    lineHeight: 23,
    color: color.ink,
    fontWeight: "600",
  },
});
