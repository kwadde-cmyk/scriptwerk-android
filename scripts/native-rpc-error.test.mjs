import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

function read(rel) {
  return readFileSync(join(root, rel), "utf8");
}

test("Android store keeps the real native RPC error instead of blockedPhone", () => {
  const store = read("src/store/bitcoind.ts");
  const sync = read("scripts/sync-from-web.mjs");
  assert.equal(store.includes('error: native ? "node.err.blockedPhone" : msg'), false);
  assert.match(store, /error: msg,/);
  assert.match(store, /native \? "node.err.unreachable" : "node.err.phoneNoBridge"/);
  assert.match(sync, /error: msg,/);
  assert.match(sync, /native \? "node.err.unreachable" : "node.err.phoneNoBridge"/);
  assert.match(sync, /assertNotContains\(join\(root, "src\/store\/bitcoind.ts"\), \['error: native \? "node.err.blockedPhone" : msg'\]\)/);
});

test("sync upgrades classifyFetchError so node.err codes and TLS survive", () => {
  const sync = read("scripts/sync-from-web.mjs");
  const rpc = read("src/lib/bitcoind/rpc.ts");
  assert.match(sync, /patchClassifyFetchError/);
  assert.match(sync, /\/\^node\\\\\.err\\\\\.\[A-Za-z\]\+\$\//);
  assert.match(rpc, /\/\^node\\.err\\.\[A-Za-z\]\+\$\//);
  assert.match(rpc, /node\.err\.tls/);
  assert.match(rpc, /node\.err\.auth/);
});

test("native HTTP maps Capacitor failures to auth, TLS, timeout, and unreachable", () => {
  const snippet = `
    import assert from "node:assert/strict";
    import { classifyNativeHttpError, nativeHttpErrorText } from ${JSON.stringify(pathToFileURL(join(root, "src/lib/bitcoind/native-http.ts")).href)};

    assert.equal(nativeHttpErrorText({ errorMessage: "SSLHandshakeException: Trust anchor for certification path not found" }), "SSLHandshakeException: Trust anchor for certification path not found");
    assert.equal(classifyNativeHttpError(new Error("node.err.auth")).message, "node.err.auth");
    assert.equal(classifyNativeHttpError(new Error("HTTP 401 Unauthorized")).message, "node.err.auth");
    assert.equal(classifyNativeHttpError(new Error("node.err.unreachable")).message, "node.err.unreachable");
    assert.equal(classifyNativeHttpError(new Error("The operation was aborted due to timeout")).message, "node.err.unreachable");
    assert.equal(classifyNativeHttpError({ message: "java.net.SocketTimeoutException: timeout" }).message, "node.err.unreachable");
    assert.equal(classifyNativeHttpError(new Error("SSLHandshakeException: Trust anchor for certification path not found")).message, "node.err.tls");
    assert.equal(classifyNativeHttpError({ errorMessage: "CertPathValidatorException: certificate" }).message, "node.err.tls");
    assert.equal(classifyNativeHttpError(new Error("failed to connect to /192.168.1.20:8332")).message, "node.err.unreachable");
    assert.equal(classifyNativeHttpError({}).message, "node.err.unreachable");
  `;
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", snippet], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});

test("classifyFetchError keeps auth and maps TLS once native errors are classified", () => {
  const snippet = `
    import assert from "node:assert/strict";

    const { classifyFetchError } = await import(${JSON.stringify(pathToFileURL(join(root, "src/lib/bitcoind/rpc.ts")).href)});

    assert.equal(classifyFetchError(new Error("node.err.auth")).message, "node.err.auth");
    assert.equal(classifyFetchError(new Error("node.err.tls")).message, "node.err.tls");
    assert.equal(classifyFetchError(new Error("node.err.unreachable")).message, "node.err.unreachable");
    assert.equal(classifyFetchError(new Error("node.err.http")).message, "node.err.http");
    assert.equal(classifyFetchError(new Error("SSLHandshakeException: certificate")).message, "node.err.tls");
    assert.equal(classifyFetchError(new Error("failed to connect to /192.168.1.20:8332")).message, "node.err.unreachable");
    assert.equal(classifyFetchError(new Error("Failed to fetch")).message, "node.err.blocked");
    assert.equal(classifyFetchError(new Error("Method not found")).message, "node.err.blocked");
  `;
  const result = spawnSync(process.execPath, ["--experimental-strip-types", "--input-type=module", "-e", snippet], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
