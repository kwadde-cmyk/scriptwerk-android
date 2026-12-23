import { isMobileUA, isNativeCapacitor } from "../platform.ts";

type CapacitorHttpPlugin = {
  request: (opts: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    data?: unknown;
    connectTimeout?: number;
    readTimeout?: number;
    responseType?: "text" | "json" | "blob" | "arraybuffer";
  }) => Promise<{ data: unknown; status: number; headers: Record<string, string> }>;
};

function headerMap(init?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!init) return out;
  const headers = new Headers(init);
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

export function withDeadline<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

/** Capacitor rejects with Error, a string, or a plain object that still carries the Java text. */
export function nativeHttpErrorText(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === "string" && err.trim()) return err;
  if (err && typeof err === "object") {
    const o = err as Record<string, unknown>;
    for (const key of ["message", "errorMessage", "error", "detail", "code"]) {
      const v = o[key];
      if (typeof v === "string" && v.trim()) return v;
    }
  }
  const fallback = String(err ?? "").trim();
  return fallback && fallback !== "[object Object]" ? fallback : "";
}

/**
 * Map a native HTTP failure to a node.err.* code.
 * Already-classified codes pass through so a later classifyFetchError cannot hide 401/TLS.
 */
export function classifyNativeHttpError(err: unknown): Error {
  const msg = nativeHttpErrorText(err);
  if (/^node\.err\.[A-Za-z]+$/.test(msg.trim())) {
    return err instanceof Error ? err : new Error(msg.trim());
  }
  if (/\b401\b/.test(msg) || /unauthorized|auth(entication)? failed/i.test(msg)) {
    return new Error("node.err.auth");
  }
  if (/abort|timeout|timed out|deadline|SocketTimeoutException/i.test(msg)) {
    return new Error("node.err.unreachable");
  }
  if (/cert|ssl|tls|handshake|trust anchor|unable to verify|CERT_|CertPathValidator/i.test(msg)) {
    return new Error("node.err.tls");
  }
  if (
    /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ECONNRESET|failed to connect|connection refused|network is unreachable|host unreachable|unable to resolve host|unknown host|cleartext/i.test(
      msg,
    )
  ) {
    return new Error("node.err.unreachable");
  }
  return new Error("node.err.unreachable");
}

/** Android WebView fetch is CORS-bound. CapacitorHttp talks to LAN Core without a tab-bridge. */
export async function nativeHttp(url: string, init: RequestInit = {}): Promise<Response> {
  const { CapacitorHttp } = (await import("@capacitor/core")) as unknown as { CapacitorHttp: CapacitorHttpPlugin };
  const headers = headerMap(init.headers);
  let data: unknown = init.body ?? undefined;
  if (typeof data === "string" && /json/i.test(headers["Content-Type"] || headers["content-type"] || "")) {
    try {
      data = JSON.parse(data);
    } catch {
      /* send as text */
    }
  }
  let res: { data: unknown; status: number; headers: Record<string, string> };
  try {
    res = await withDeadline(
      CapacitorHttp.request({
        url,
        method: init.method || "GET",
        headers,
        data,
        connectTimeout: 8000,
        readTimeout: 8000,
        responseType: "text",
      }),
      10000,
      "node.err.unreachable",
    );
  } catch (err) {
    throw classifyNativeHttpError(err);
  }
  const status = Number(res.status) || 0;
  if (status < 200 || status > 599) throw classifyNativeHttpError(nativeHttpErrorText(res.data) || "node.err.unreachable");
  const raw =
    typeof res.data === "string" ? res.data : res.data == null ? "" : JSON.stringify(res.data);
  return new Response(raw, {
    status,
    headers: res.headers || {},
  });
}

export function nativeRpcAvailable(): boolean {
  return isNativeCapacitor();
}

/** Bookmarklet / Node-Tab bridge is unusable on a phone. Native APK uses CapacitorHttp instead. */
export function skipNodeBridge(): boolean {
  return isNativeCapacitor() || isMobileUA();
}
