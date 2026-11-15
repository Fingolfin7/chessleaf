# Install a local library on your phone

For a hosted HTTPS library, use the browser install menu directly. The certificate instructions below apply only when your own computer serves the library.

## Local HTTPS and installation

On the PC, open `http://localhost:8766` in Chrome or Edge, then choose **Install Chessleaf** in Settings or Your books when offered (or the browser's install action). The installed app opens in its own window. Plain HTTP LAN addresses are not secure contexts and cannot run the service worker; for phone installation, start HTTPS:

```powershell
.\run.ps1 -Lan -Https
# run.bat -Lan -Https forwards the same options. Use -Port to change 8766.
```

The launcher prints the phone's `https://<computer-ip>:8766` addresses. On first use it creates a local certificate authority (CA) in the ignored `.chessleaf/tls/` folder, or `CHESSLEAF_DATA_DIR/tls/` when configured. `ca-key.pem` is the private CA key; `ca.crt` is its public certificate. `server-key.pem` and `server.pem` are the server identity. The CA is reused for ten years; the server certificate lasts at most 365 days and is renewed within 30 days of expiry or when a hostname/private IPv4 address is added. Restart after a network address changes. A stable Wi-Fi address (DHCP reservation) keeps the installed app pointing at the PC.

Trust the CA once on each phone, on your own trusted Wi-Fi:

1. Visit `https://<computer-ip>:8766/api/tls/ca.crt`. Accept the initial browser certificate warning to download **chessleaf-ca.crt**. This route serves only the public certificate. You can also transfer `.chessleaf/tls/ca.crt` from the PC directly if the browser will not download it.
2. **Android:** open Settings → Security & privacy → More security settings → Encryption & credentials → Install a certificate → **CA certificate**, then select the download and confirm with your device PIN. Names vary by manufacturer; see [Google's certificate instructions](https://support.google.com/pixelphone/answer/2844832?hl=en). Reopen the HTTPS address in Chrome and check that the certificate warning is gone. Choose **Install Chessleaf** in Settings, or Chrome's **Add to Home screen / Install app**.
3. **iPhone/iPad:** download in Safari, allow the profile, then open Settings → General → VPN & Device Management (or **Profile Downloaded**) and install it. Then Settings → General → About → Certificate Trust Settings → enable full trust for **Chessleaf local library CA**. [Apple requires this separate trust step](https://support.apple.com/en-ie/102390). Reopen the HTTPS address in Safari without a certificate warning, tap **Share**, then **Add to Home Screen** (enable **Open as Web App** if offered).

Anyone holding the CA private key could impersonate sites to a device that trusts it, so the key stays on the PC. The TLS folder is restricted to your Windows user (0700 directory / 0600 files on Unix); no key is served over HTTP or installed into any trust store by the launcher. Keep it private, including in backups. If you stop using this CA or suspect its key was copied, remove **Chessleaf local library CA** from the devices' trusted certificates. Deleting/replacing the TLS folder creates a different CA that must be trusted again. On the PC, continuing to use HTTP `localhost` avoids needing to trust this CA there; HTTPS `localhost` uses the same pairing flow once its CA is trusted.

The installed app caches its interface and icons; it can show a friendly **can't reach your library** message and **Retry** when the PC is off or unreachable. Books, page images and `/api/` responses are never cached by the service worker: reading, uploads, settings, and model requests still need the running PC on the same network. Engine workers and WASM, if used, are cached after first use. After a rebuild, the next online opening loads the new interface; worker updates wait until existing app windows/tabs close. Vite development mode does not register a worker.

Pairing stays in **session storage**. A phone may need to be paired again after the installed app closes; HTTP and HTTPS also have separate browser storage. Installation does not change access controls or add accounts.
