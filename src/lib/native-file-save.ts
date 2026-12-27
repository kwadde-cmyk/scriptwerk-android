import { registerPlugin } from "@capacitor/core";
import { isNativeCapacitor } from "./platform.ts";

export type FileSaveOptions = {
  filename: string;
  mimeType?: string;
  dataBase64: string;
};

export type FileSaveResult = {
  saved: boolean;
  cancelled?: boolean;
};

type FileSavePlugin = {
  saveFile(opts: FileSaveOptions): Promise<FileSaveResult>;
};

const FileSave = registerPlugin<FileSavePlugin>("FileSave");

const BASE64_CHUNK = 0x2000;
const DEFAULT_REVOKE_DELAY_MS = 60_000;

export type SerialQueue = <T>(task: () => Promise<T>) => Promise<T>;

export type FileSaveBridgeHost = {
  urlApi: {
    createObjectURL(obj: Blob | MediaSource): string;
    revokeObjectURL(url: string): void;
  };
  anchorProto: { click: (this: DownloadAnchor) => void };
  document?: {
    addEventListener(
      type: string,
      listener: (ev: Event) => void,
      options?: boolean | AddEventListenerOptions,
    ): void;
  };
  fetchBlob: (href: string) => Promise<Blob>;
  saveFile: (opts: FileSaveOptions) => Promise<FileSaveResult>;
  schedule?: (fn: () => void, ms: number) => unknown;
  revokeDelayMs?: number;
};

export type DownloadAnchor = {
  href: string;
  download?: string;
  hasAttribute?(name: string): boolean;
  getAttribute?(name: string): string | null;
};

let installed = false;

export function mimeTypeForFilename(filename: string, blobType = ""): string {
  const lower = filename.trim().toLowerCase();
  if (lower.endsWith(".zip")) return "application/zip";
  if (lower.endsWith(".psbt") || lower.endsWith(".txn")) return "application/octet-stream";
  if (lower.endsWith(".jsonl")) return "application/jsonl";
  if (lower.endsWith(".json")) return "application/json";
  if (lower.endsWith(".txt")) return "text/plain";
  if (lower.endsWith(".bsms")) return "text/plain";
  if (lower.endsWith(".png")) return "image/png";
  const fromBlob = blobType.split(";")[0]?.trim();
  if (fromBlob && fromBlob !== "application/octet-stream") return fromBlob;
  return "application/octet-stream";
}

/** Chunked so a large PSBT zip cannot blow the argument stack of String.fromCharCode. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + BASE64_CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function createSerialQueue(): SerialQueue {
  let tail: Promise<void> = Promise.resolve();
  return function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = tail.then(task, task);
    tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };
}

export function isDownloadHref(href: string): boolean {
  return href.startsWith("blob:") || href.startsWith("data:");
}

export function downloadFilename(anchor: DownloadAnchor): string {
  const attr = anchor.getAttribute?.("download");
  const raw = (attr ?? anchor.download ?? "").trim();
  return raw || "download";
}

export function isDownloadAnchor(anchor: DownloadAnchor | null | undefined): boolean {
  if (!anchor) return false;
  const hasDownload =
    typeof anchor.hasAttribute === "function" ? anchor.hasAttribute("download") : Boolean(anchor.download);
  if (!hasDownload) return false;
  return isDownloadHref(String(anchor.href || ""));
}

/**
 * Patch blob:/data: downloads so Android WebView, which ignores <a download>,
 * opens the Storage Access Framework picker instead.
 *
 * Web export code does `a.click(); URL.revokeObjectURL(url)` in the same turn.
 * The Blob is cached at createObjectURL, the click handler snapshots it before
 * returning, and revokeObjectURL is delayed until in-flight reads finish.
 */
export function installFileSaveBridge(host: FileSaveBridgeHost): void {
  const blobs = new Map<string, Blob>();
  const pendingReads = new Map<string, number>();
  const delayedRevokes = new Set<string>();
  const enqueue = createSerialQueue();
  const schedule = host.schedule ?? ((fn, ms) => setTimeout(fn, ms));
  const revokeDelayMs = host.revokeDelayMs ?? DEFAULT_REVOKE_DELAY_MS;
  const origCreate = host.urlApi.createObjectURL.bind(host.urlApi);
  const origRevoke = host.urlApi.revokeObjectURL.bind(host.urlApi);
  const origClick = host.anchorProto.click;

  const finishRead = (href: string) => {
    const next = (pendingReads.get(href) ?? 1) - 1;
    if (next > 0) {
      pendingReads.set(href, next);
      return;
    }
    pendingReads.delete(href);
    if (!delayedRevokes.has(href)) return;
    delayedRevokes.delete(href);
    blobs.delete(href);
    origRevoke(href);
  };

  const saveHref = async (href: string, filename: string, cached: Blob | undefined) => {
    try {
      const blob = cached ?? (await host.fetchBlob(href));
      const bytes = new Uint8Array(await blob.arrayBuffer());
      await host.saveFile({
        filename,
        mimeType: mimeTypeForFilename(filename, blob.type),
        dataBase64: bytesToBase64(bytes),
      });
    } finally {
      finishRead(href);
    }
  };

  const intercept = (anchor: DownloadAnchor) => {
    const href = String(anchor.href || "");
    const filename = downloadFilename(anchor);
    pendingReads.set(href, (pendingReads.get(href) ?? 0) + 1);
    const cached = blobs.get(href);
    void enqueue(() => saveHref(href, filename, cached)).catch((err) => {
      console.error("[FileSave]", err);
    });
  };

  host.urlApi.createObjectURL = (obj: Blob | MediaSource) => {
    const url = origCreate(obj);
    if (typeof Blob !== "undefined" && obj instanceof Blob) blobs.set(url, obj);
    return url;
  };

  host.urlApi.revokeObjectURL = (url: string) => {
    if ((pendingReads.get(url) ?? 0) > 0) {
      delayedRevokes.add(url);
      return;
    }
    delayedRevokes.add(url);
    schedule(() => {
      if ((pendingReads.get(url) ?? 0) > 0) return;
      if (!delayedRevokes.has(url)) return;
      delayedRevokes.delete(url);
      blobs.delete(url);
      origRevoke(url);
    }, revokeDelayMs);
  };

  host.anchorProto.click = function click(this: DownloadAnchor) {
    if (isDownloadAnchor(this)) {
      intercept(this);
      return;
    }
    return origClick.call(this);
  };

  host.document?.addEventListener(
    "click",
    (ev: Event) => {
      const target = ev.target;
      if (!target || typeof (target as { closest?: unknown }).closest !== "function") return;
      const anchor = (target as Element).closest("a");
      if (!anchor || !isDownloadAnchor(anchor)) return;
      ev.preventDefault();
      ev.stopPropagation();
      intercept(anchor);
    },
    true,
  );
}

export async function installNativeFileSave(): Promise<void> {
  if (installed) return;
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (!isNativeCapacitor()) return;
  installed = true;
  try {
    installFileSaveBridge({
      urlApi: URL,
      anchorProto: HTMLAnchorElement.prototype,
      document,
      fetchBlob: async (href) => {
        const res = await fetch(href);
        if (!res.ok && !href.startsWith("blob:") && !href.startsWith("data:")) {
          throw new Error(`download fetch failed (${res.status})`);
        }
        return await res.blob();
      },
      saveFile: (opts) => FileSave.saveFile(opts),
    });
  } catch (err) {
    installed = false;
    throw err;
  }
}
