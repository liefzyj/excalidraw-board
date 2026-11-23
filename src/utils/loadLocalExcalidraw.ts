import type { App } from "@modelcontextprotocol/ext-apps";

export interface LocalExcalidrawModule {
  Excalidraw: any;
  CaptureUpdateAction: any;
  convertToExcalidrawElements: (
    els: any[],
    opts?: { regenerateIds?: boolean }
  ) => any[];
}

let inFlightLoad: Promise<LocalExcalidrawModule> | null = null;

function base64ToUint8Array(base64: string): Uint8Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function gunzipToString(gzipBytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(gzipBytes.byteLength);
  copy.set(gzipBytes);
  const ds = new DecompressionStream("gzip");
  const stream = new Blob([copy]).stream().pipeThrough(ds);
  return await new Response(stream).text();
}

/**
 * Fetch the locally prebuilt, gzipped Excalidraw IIFE bundle in <500 KB chunks over the
 * app-only MCP tool (`get_vendor_chunk`), decompress in browser, and execute inline.
 * Zero overseas CDN JS download; works on both desktop and remote web Antigravity.
 */
export function loadLocalExcalidraw(app: App): Promise<LocalExcalidrawModule> {
  const existing = (window as any).__ED_EXCALIDRAW_MODULE__ as
    | LocalExcalidrawModule
    | undefined;
  if (existing?.Excalidraw) {
    return Promise.resolve(existing);
  }
  if (inFlightLoad) {
    return inFlightLoad;
  }

  inFlightLoad = (async () => {
    try {
      const firstRes: any = await app.callServerTool({
        name: "get_vendor_chunk",
        arguments: { index: 0 },
      });
      const firstSc = firstRes?.structuredContent;
      if (!firstSc || typeof firstSc.data !== "string" || !firstSc.total_chunks) {
        throw new Error(
          firstSc?.error || "Failed to fetch Excalidraw chunk from local server"
        );
      }

      const totalChunks: number = firstSc.total_chunks;
      const parts = new Array<string>(totalChunks);
      parts[0] = firstSc.data;

      // Fetch remaining chunks with max 2 concurrent calls (respects Antigravity's 4 in-flight cap)
      const remaining: number[] = [];
      for (let i = 1; i < totalChunks; i++) {
        remaining.push(i);
      }
      const workers = Array.from({ length: Math.min(2, remaining.length) }, async () => {
        while (remaining.length > 0) {
          const idx = remaining.shift()!;
          const res: any = await app.callServerTool({
            name: "get_vendor_chunk",
            arguments: { index: idx },
          });
          const sc = res?.structuredContent;
          if (!sc || typeof sc.data !== "string") {
            throw new Error(sc?.error || `Failed to fetch chunk #${idx}`);
          }
          parts[idx] = sc.data;
        }
      });
      await Promise.all(workers);

      const gzipBytes = base64ToUint8Array(parts.join(""));
      const jsCode = await gunzipToString(gzipBytes);

      const script = document.createElement("script");
      script.textContent = jsCode;
      document.head.appendChild(script);
      script.remove();

      const loaded = (window as any).__ED_EXCALIDRAW_MODULE__ as
        | LocalExcalidrawModule
        | undefined;
      if (!loaded?.Excalidraw) {
        throw new Error(
          "Inline script did not initialize Excalidraw (possibly blocked by host CSP policy)"
        );
      }
      return loaded;
    } catch (err) {
      inFlightLoad = null;
      throw err;
    }
  })();

  return inFlightLoad;
}
