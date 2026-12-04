# Chessleaf local-first plan

## Status, 2026-12-04

What was built differs from the plan below in these ways (details in `HANDOFF.md`):

- **One app, two installs.** The React reader ships in Tauri 2 on Windows and Android instead of a separate React Native reader. Book processing was ported from Python to TypeScript on WebAssembly (MuPDF, OpenCV, ONNX Runtime) and runs on each device; on the 78 test PDFs it reads every board exactly as the Python pipeline did.
- **Nothing to migrate.** The only reader was testing, so export and import of hosted libraries are dropped.
- **Sync on home Wi-Fi.** The computer listens while phone sync is on; the phone enters its address and a 12-letter code once (no QR or PeerJS yet). Later change wins per record (a book's progress, one corrected diagram, one diagram's analysis, one saved passage), with deletions kept as tombstones. Conflicting corrections are not yet kept side by side.
- **Books copy automatically** during sync, checked against their hash, rather than on request. A per-book "Download from device" choice is still open if phone storage needs it.
- **App build only.** The on-device passage and AI port replaced the remaining Python routes. The hosted service, web installation paths, and Python tooling were removed from the checkout.
- **Still open:** timing on a physical phone, MOBI testing, QR pairing, and keeping both sides of a conflict.

The plan below records the original design. See the [README](../README.md) for current build and sync instructions.

## The experience

Install Chessleaf on Windows and Android. Import a chess book, play on its printed diagrams, save study lines, and pick up where you left off. Each device owns its library and can read, process, and save books offline. The apps work without a Chessleaf account or a hosted Chessleaf service.

Pair your devices once with a QR code. Sync the library entries, reading places, learned piece artwork, diagram corrections, linked passages, and saved analysis. A book can appear on both devices even if the original is only on one. On the other device, select **Link my copy** or **Download from device**. A downloaded book and its study data stay usable after the sending device goes offline.

## Get both readers working offline

- **Windows.** Package the existing React reader and Python processing pipeline in an installable app. Start by running the bundled worker through private local IPC or an authenticated loopback connection scoped to the app. It should start and stop with the app, with no separate Python setup from the reader. Keep PDF, EPUB, and DRM-free MOBI support and reuse the working browser Stockfish build.
- **Android.** Extend the existing React Native reader with app-owned storage and a native processing worker. Start with scanned PDFs. Try Android’s PDF renderer and ONNX Runtime with the existing recognition models, then port the image preprocessing and original-artwork recovery needed to match the desktop result. Process the open page first and learn per-book artwork in the background with bounded memory. Add local Stockfish, passage linking, and the other formats in stages. [Android PDF rendering](https://developer.android.com/reference/android/graphics/pdf/PdfRenderer.Page) · [ONNX Runtime on mobile](https://onnxruntime.ai/docs/tutorials/mobile/)
- **Early Android test.** On a physical Pixel in airplane mode, import a substantial scanned PDF, open representative pages, play with the printed pieces, correct one position, save a line, force-stop the app, and reopen it at the saved page. Compare diagram detection, artwork, time to the first playable page, and peak memory with the desktop reference on a small set of clean, hatched, and degraded scans. Measure before setting release thresholds. If phone processing needs longer, test letting Windows share a versioned set of recognized diagrams and artwork as an interim option for a matching local book. Keep independent phone import as the goal.
- **Distribution.** Verify that the installer can ship the renderer, engine, and model with their source and notices requirements satisfied. Chessleaf is already AGPL-licensed. PyMuPDF and MuPDF offer AGPL and commercial licensing. [Chessleaf notices](../THIRD_PARTY_NOTICES.md) · [PyMuPDF licensing](https://pymupdf.readthedocs.io/en/latest/about.html#license-and-copyright)

## Keep books and study data portable

| Data | Default behavior |
| --- | --- |
| Library entry | Sync the title, format, edition identity, and reading place. Show whether the original file is available here or on another paired device. |
| Original file | Copy only on request. Verify the SHA-256 hash when linking an existing copy or finishing a transfer. Identical bytes can match even when renamed. Keep a different scan or edition separate until there is a tested way to map it. |
| Learned pieces | Sync the compact cutouts and the versioned recognition data needed to reuse them. Reference images by content hash so they transfer once. Keep user corrections separate from generated output. |
| Study data | Sync position corrections, linked passages, and saved analysis. A study record identifies its edition, page or layout version, diagram location, and starting position. Keep a record available for review if reprocessing leaves its diagram match ambiguous. |
| Temporary data | Rebuild page images and disposable caches on each device. Keep device keys and AI credentials on the device where they were configured. |

Reuse the existing book hash and diagram-location registry when migrating saved work. Store new local records and sync changes transactionally. Use stable IDs and acknowledge changes only after they are saved. A book keeps a recent reading place per device. On opening it, offer the latest deliberate move to a page, including a move backward, and retain the other device’s place as a fallback. Receiving an update must never turn the page you are currently reading.

Merge additions and independent edits. If both devices change the same correction before reconnecting, preserve both and surface the choice. Keep distinct analysis branches. **Remove local file** frees storage on one device. An explicit **Delete from library** sends a deletion record so an older copy cannot resurrect it. Keep deletion records until paired devices have caught up or been removed, including devices that were offline for a long time.

## Reuse the Rolling PPL pairing approach

Prototype the existing QR pairing flow and reuse compatible sync, device identity, and conflict-handling code after checking the React Native integration. Rolling PPL uses PeerJS Cloud for signaling and Google’s public STUN service to help peers connect. The study records and requested files would travel through the encrypted peer connection. The setup services see connection information such as addresses. Rolling PPL’s default configuration has no TURN relay, so a connection can fail on restrictive networks. Verify the transport with Windows and a physical Android device before choosing it for release. [PeerJS connection setup](https://peerjs.com/client/faq)

Keep the sync protocol independent of the connection method. If we want pairing and sync on Wi-Fi with no internet, or if the existing transport is a poor fit for React Native, try authenticated local discovery and a one-time QR invitation. Test with internet access disabled and handle Android’s local-network permission. Both devices should be open and reachable for the first release. Show pending changes, the last successful sync, and which device has the book. [Android local-network access](https://developer.android.com/reference/android/net/nsd/NsdManager)

Run explicit file downloads separately from small study updates. Stream into a temporary file, allow cancellation and resumption, and publish the copy to the library only after its hash matches. Pairing should expire, authenticate the devices, and allow either device to revoke future access.

Defer OneDrive or another user-owned destination until there is a need to sync when devices are rarely online together. A future adapter can store encrypted sync updates for a device to fetch later. Manual export and restore will already cover backups, with an explicit option to include originals.

## Preserve existing libraries

Add a versioned export for signed-in hosted users and an importer for existing local libraries. Export study records and compatible learned artwork, with originals available by explicit choice. Preserve old book and diagram identifiers so saved moves stay on the correct page and diagram. Verify a round trip into a fresh desktop install, repeat the import to check for duplicates, and open the migrated library offline. Rehearse on a copy before making any change to the hosted service. Retire hosting only after readers have a verified way to take their library with them. [Current hosting and recovery](hosting.md#saves-and-recovery)

## Optional AI

Add direct OpenAI or Anthropic calls after the offline reader works. Use the device’s secure credential storage for user-supplied keys. When a reader asks for help with a passage, show the selected excerpt and starting position that will be sent. Review the returned transcription or variations and replay the moves for legality before saving. Local book processing and Stockfish work offline.

## Build order and release checks

1. **Prove the offline reader.** Package Windows and run the scanned-PDF test on Android early. Design the portable library format against existing reading progress, corrections, and analysis.
2. **Prove the handoff.** Pair Windows and Android, sync a library entry and learned pieces, link an identical book, and resume the last page. Repeat with no file on Android and use **Download from device**. Disconnect halfway and confirm that the resumed copy passes the hash check and opens offline.
3. **Prove that edits survive.** Edit a correction and add analysis on each device while offline. Reconnect in either order. Check that the library converges, both versions of a conflicting correction survive, and an older device cannot resurrect a deleted book. Reprocess a page and verify its saved work still points to the right diagram.
4. **Prove migration before retiring hosting.** Export, re-import, and compare progress, corrections, linked passages, saved analysis, and artwork. After that, prioritize format and engine parity and optional AI. Revisit background sync, cloud storage, and additional platforms when their use is clear.

Opus 5.5 reviewed the architecture proposal at high effort. Its strongest recommendations were to test Android processing on real scans early, version the recognition output independently of user corrections, and make hosted export and import verifiable before a shutdown. The implementation sequence uses the Rolling PPL connection as a first experiment and keeps local Wi-Fi pairing available as a transport decision.
