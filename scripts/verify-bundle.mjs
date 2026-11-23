import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(__dirname, "..", "dist");
const bundlePath = path.join(distDir, "src", "app.html");
const vendorDir = path.join(distDir, "vendor");
const manifestPath = path.join(vendorDir, "manifest.json");

const MAX_SHELL_BYTES = 1.5 * 1024 * 1024; // Strictly under 2 MiB upstream proxy limit
const MAX_CHUNK_BYTES = 500 * 1024; // Strictly under 1 MiB tool cap & 2 MiB proxy limit

const html = fs.readFileSync(bundlePath, "utf-8");
const shellBytes = Buffer.byteLength(html, "utf-8");
const shellKB = Math.round(shellBytes / 1024);

assert(
  shellBytes < MAX_SHELL_BYTES,
  `Shell HTML too large: ${shellKB} KB (must stay under 1.5 MiB / 2 MiB proxy limit)`
);
assert(
  !html.includes("<script type=\"importmap\">"),
  "Shell should not contain external esm.sh importmap"
);
assert(
  !html.includes("@import url(\"https://esm.sh"),
  "Shell should not contain remote render-blocking CSS @import"
);
assert(
  !/from\s*["']https:\/\/esm\.sh\//.test(html) &&
    !/import\(\s*["']https:\/\/esm\.sh\//.test(html),
  "Shell should not import JS modules from esm.sh"
);
assert(html.includes("Select Project"), "Shell is missing simplified project picker");
assert(
  !html.includes("选择画板存放位置") && !html.includes("添加其他项目路径"),
  "Shell still contains removed picker elements"
);

// Verify chunked local Excalidraw vendor bundle
assert(fs.existsSync(manifestPath), "Missing dist/vendor/manifest.json");
const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf-8"));
assert(manifest.totalChunks >= 1, "Expected at least 1 vendor chunk");

let b64Joined = "";
for (const chunk of manifest.chunks) {
  const data = fs.readFileSync(path.join(vendorDir, chunk.file), "utf-8");
  const chunkBytes = Buffer.byteLength(data, "utf-8");
  assert(
    chunkBytes <= MAX_CHUNK_BYTES,
    `Vendor chunk ${chunk.file} too large: ${chunkBytes} bytes`
  );
  b64Joined += data;
}

const rawVendorJs = zlib.gunzipSync(Buffer.from(b64Joined, "base64")).toString("utf-8");
assert(
  rawVendorJs.includes("__ED_EXCALIDRAW_MODULE__"),
  "Vendor IIFE missing __ED_EXCALIDRAW_MODULE__ export"
);
assert(
  rawVendorJs.includes("重置画布") || rawVendorJs.includes("清空画布"),
  "Vendor bundle missing zh-CN localization strings"
);
assert(
  !rawVendorJs.includes("cytoscape"),
  "Vendor bundle should not include heavy mermaid/cytoscape dependencies"
);

console.log(
  `BUNDLE_VERIFIED: shell=${shellKB} KB (<1.5 MiB), vendor=${manifest.totalChunks} chunks (gzip ${(manifest.gzipBytes / 1024).toFixed(0)} KB, raw ${(manifest.rawBytes / 1024 / 1024).toFixed(2)} MiB), zero remote JS/CSS, zh-CN intact.`
);
