// Only static entry imports belong to the shell; engines and WASM stay lazy.
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const manifest = JSON.parse(await readFile("dist/.vite/manifest.json", "utf8"));
const assets = new Set([
  "/leaf.svg",
  "/manifest.webmanifest",
  "/icon-192.png",
  "/icon-512.png",
  "/icon-maskable-512.png",
  "/apple-touch-icon.png",
]);
const visited = new Set();
function visit(key) {
  if (visited.has(key)) return;
  visited.add(key);
  const entry = manifest[key];
  assets.add("/" + entry.file);
  for (const css of entry.css ?? []) assets.add("/" + css);
  for (const dependency of entry.imports ?? []) visit(dependency);
}
visit("index.html");
const template = await readFile("public/sw.js", "utf8");
const html = (await readFile("dist/index.html", "utf8")).replace(
  "</head>",
  `<meta name="chessleaf-shell" content="${encodeURIComponent(JSON.stringify([...assets]))}" />\n  </head>`,
);
await writeFile("dist/index.html", html);
const version = createHash("sha256")
  .update(template)
  .update(html)
  .update(JSON.stringify([...assets]))
  .digest("hex")
  .slice(0, 16);
await writeFile(
  "dist/sw.js",
  template
    .replace('"__BUILD_VERSION__"', JSON.stringify(version))
    .replace('"__SHELL_ASSETS__"', JSON.stringify([...assets])),
);
