import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const vendorDir = path.resolve(__dirname, "..", "dist", "vendor");
const iifePath = path.join(vendorDir, "excalidraw.iife.js");
const CHUNK_CHAR_SIZE = 440_000; // ~430 KB per base64 chunk (well under 1 MiB tool cap & 2 MiB proxy cap)

if (!fs.existsSync(iifePath)) {
  throw new Error(`Missing built vendor file: ${iifePath}`);
}

const rawBuf = fs.readFileSync(iifePath);
const gzipBuf = zlib.gzipSync(rawBuf, { level: 9 });
const b64 = gzipBuf.toString("base64");
const hash = crypto.createHash("sha256").update(gzipBuf).digest("hex").slice(0, 12);

const chunks = [];
for (let offset = 0; offset < b64.length; offset += CHUNK_CHAR_SIZE) {
  const idx = chunks.length;
  const filename = `chunk-${idx}.b64`;
  const slice = b64.slice(offset, offset + CHUNK_CHAR_SIZE);
  fs.writeFileSync(path.join(vendorDir, filename), slice, "utf-8");
  chunks.push({ index: idx, file: filename, bytes: Buffer.byteLength(slice, "utf-8") });
}

const manifest = {
  version: hash,
  rawBytes: rawBuf.length,
  gzipBytes: gzipBuf.length,
  base64Bytes: b64.length,
  totalChunks: chunks.length,
  chunks,
};

fs.writeFileSync(
  path.join(vendorDir, "manifest.json"),
  JSON.stringify(manifest, null, 2) + "\n",
  "utf-8"
);

// Remove intermediate uncompressed JS file so dist/vendor stays lean
fs.unlinkSync(iifePath);

console.log(
  `VENDOR_CHUNKED: raw=${(rawBuf.length / 1024 / 1024).toFixed(2)} MiB, gzip=${(gzipBuf.length / 1024 / 1024).toFixed(2)} MiB, chunks=${chunks.length} (max ~${Math.round(CHUNK_CHAR_SIZE / 1024)} KB each)`
);
