#!/usr/bin/env node
/**
 * Pull feature code from scriptwerk-startos (web) and keep Android-only adapters.
 *
 * Web is the source of truth for UI / policy / wallet.
 * Android keeps native HTTP, Electrum TLS, USB polyfill, and Capacitor wiring.
 *
 * Overlay files (exist in both trees, Android wins): listed in OVERLAY.
 * Android-only files matching native-* / usb-polyfill* / usb-util.ts are auto-kept.
 */
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const WEB = process.env.WEB_REPO || "https://github.com/kwadde-cmyk/scriptwerk-startos.git";
const WEB_REF = process.env.WEB_REF || "main";
const FORCE = process.env.FORCE_SYNC === "1";

const SHARED = ["src", "public", "migrations"];
const OVERLAY = [
  "src/lib/platform.ts",
  "src/lib/platform.test.ts",
  "src/lib/bitcoind/native-http.ts",
  "src/lib/bitcoind/native-electrum.ts",
  "src/lib/bitcoind/esplora.test.ts",
  "src/lib/hw/native-usb.ts",
  "src/lib/hw/usb-polyfill.ts",
  "src/lib/hw/usb-polyfill.test.ts",
  "src/lib/hw/usb-util.ts",
];

function sh(cmd, args, cwd = root) {
  return execFileSync(cmd, args, { cwd, encoding: "utf8" }).trim();
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === ".git") continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function copyTree(from, to) {
  rmSync(to, { recursive: true, force: true });
  for (const file of walk(from)) {
    const rel = relative(from, file);
    const dest = join(to, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(file, dest);
  }
}

function keepName(rel) {
  if (OVERLAY.includes(rel)) return true;
  const base = rel.replace(/^.*\//, "");
  return /^(native-.*|usb-polyfill.*|usb-util\.ts)$/.test(base);
}

function insertOnce(src, marker, haystack, replacement) {
  if (src.includes(marker)) return src;
  if (!src.includes(haystack)) return src;
  return src.replace(haystack, replacement);
}

function assertContains(file, needles) {
  const src = readFileSync(file, "utf8");
  const missing = needles.filter((n) => !src.includes(n));
  if (missing.length) {
    throw new Error(`[sync] ${relative(root, file)} missing: ${missing.join(", ")}`);
  }
}

function assertNotContains(file, needles) {
  const src = readFileSync(file, "utf8");
  const found = needles.filter((n) => src.includes(n));
  if (found.length) {
    throw new Error(`[sync] ${relative(root, file)} still has: ${found.join(", ")}`);
  }
}

const OLD_CLASSIFY_FETCH_ERROR = `function classifyFetchError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (/abort|timeout/i.test(msg)) return new Error("node.err.unreachable");
  return new Error("node.err.blocked");
}`;

function classifyFetchErrorFn(exported) {
  return `${exported ? "export " : ""}function classifyFetchError(err: unknown): Error {
  const msg = err instanceof Error ? err.message : String(err);
  if (/^node\\.err\\.[A-Za-z]+$/.test(msg.trim())) {
    return err instanceof Error ? err : new Error(msg.trim());
  }
  if (/abort|timeout|timed out|deadline/i.test(msg)) return new Error("node.err.unreachable");
  if (/cert|ssl|tls|handshake|trust anchor|unable to verify|CERT_/i.test(msg)) {
    return new Error("node.err.tls");
  }
  if (
    /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ECONNRESET|failed to connect|connection refused|network is unreachable|host unreachable/i.test(
      msg,
    )
  ) {
    return new Error("node.err.unreachable");
  }
  return new Error("node.err.blocked");
}`;
}

/** Keep startos PR classifyFetchError; upgrade the old timeout-or-blocked mapper. */
function classifyFetchErrorKeepsCodes(src) {
  return src.includes("/^node\\.err\\.[A-Za-z]+$/") || src.includes("Already-classified codes pass through");
}

function patchClassifyFetchError(src) {
  if (classifyFetchErrorKeepsCodes(src)) return src;
  if (src.includes(`export ${OLD_CLASSIFY_FETCH_ERROR}`)) {
    return src.replace(`export ${OLD_CLASSIFY_FETCH_ERROR}`, classifyFetchErrorFn(true));
  }
  if (src.includes(OLD_CLASSIFY_FETCH_ERROR)) {
    return src.replace(OLD_CLASSIFY_FETCH_ERROR, classifyFetchErrorFn(true));
  }
  return src;
}

function patchRpc(src) {
  let out = src;
  out = insertOnce(
    out,
    "nativeRpcAvailable",
    `export async function nodeFetch(url: string, init: RequestInit): Promise<Response> {
  const space = addressSpace(url);`,
    `export async function nodeFetch(url: string, init: RequestInit): Promise<Response> {
  const { nativeRpcAvailable, nativeHttp } = await import("./native-http.ts");
  if (nativeRpcAvailable()) {
    try {
      return await nativeHttp(url, init);
    } catch (err) {
      throw classifyFetchError(err);
    }
  }
  const space = addressSpace(url);`,
  );
  if (!out.includes("function classifyFetchError")) {
    out = insertOnce(
      out,
      "function classifyFetchError",
      `    throw first;
  }
}`,
      `    throw first;
  }
}

${classifyFetchErrorFn(true)}`,
    );
  }
  out = patchClassifyFetchError(out);

  out = insertOnce(
    out,
    "nativeElectrumDeriveLookup",
    `async function electrumLookup(
  groups: { desc: string; from: number; to: number; addresses?: string[] }[],
  server: string,
): Promise<UtxoScanResult & { groups: string[][]; used: boolean[][]; more: boolean }> {
  const ready = groups.every((g) => g.addresses && g.addresses.length > 0);
  const res = await fetch("/electrum", {`,
    `async function electrumLookup(
  groups: { desc: string; from: number; to: number; addresses?: string[] }[],
  server: string,
): Promise<UtxoScanResult & { groups: string[][]; used: boolean[][]; more: boolean }> {
  if (!server.trim()) throw new Error("hw.utxo.needElectrum");
  const { nativeRpcAvailable } = await import("./native-http.ts");
  if (nativeRpcAvailable()) {
    const { nativeElectrumDeriveLookup } = await import("./native-electrum.ts");
    return nativeElectrumDeriveLookup(groups, server);
  }
  const ready = groups.every((g) => g.addresses && g.addresses.length > 0);
  const res = await fetch("/electrum", {`,
  );

  out = insertOnce(
    out,
    "nativeElectrumPing",
    `export async function fetchElectrumTip(server?: string): Promise<number> {
  const res = await fetch("/electrum", {`,
    `export async function probeElectrum(server: string, sniFallback?: string): Promise<{ version: string; host: string; port: number; cert?: string }> {
  const raw = server.trim();
  if (!raw) throw new Error("hw.utxo.needElectrum");
  const { nativeRpcAvailable, withDeadline } = await import("./native-http.ts");
  if (nativeRpcAvailable()) {
    const { nativeElectrumPing } = await import("./native-electrum.ts");
    return nativeElectrumPing(raw, sniFallback);
  }
  const res = await withDeadline(
    fetch("/electrum", {
      method: "POST",
      headers: { "content-type": "application/json" },
      cache: "no-store",
      body: JSON.stringify({ ping: true, server: raw }),
    }),
    8000,
    "hw.utxo.unreachable",
  );
  const body = (await res.json().catch(() => null)) as {
    result?: { version?: string; host?: string; port?: number };
    error?: { message?: string };
  } | null;
  if (body?.error?.message) throw new Error(body.error.message);
  if (!res.ok || !body?.result) throw new Error(body?.error?.message || "hw.utxo.needElectrum");
  return {
    version: String(body.result.version || "server.version"),
    host: String(body.result.host || raw),
    port: Number(body.result.port) || 0,
  };
}

export async function fetchElectrumTip(server?: string): Promise<number> {
  const raw = (server ?? "").trim();
  if (!raw) throw new Error("hw.utxo.needElectrum");
  const { nativeRpcAvailable } = await import("./native-http.ts");
  if (nativeRpcAvailable()) {
    const { nativeElectrumTip } = await import("./native-electrum.ts");
    return nativeElectrumTip(raw);
  }
  const res = await fetch("/electrum", {`,
  );
  return out;
}

function patchPsbt(src) {
  return insertOnce(
    src,
    "nativeExpandSpots",
    `export async function expandSpots(
  descriptor: string,
  spots: { change: number; index: number }[],
): Promise<ScriptSpot[]> {
  const res = await fetch("/electrum", {`,
    `export async function expandSpots(
  descriptor: string,
  spots: { change: number; index: number }[],
): Promise<ScriptSpot[]> {
  const { nativeRpcAvailable } = await import("../bitcoind/native-http.ts");
  if (nativeRpcAvailable()) {
    const { nativeExpandSpots } = await import("../bitcoind/native-electrum.ts");
    return nativeExpandSpots(descriptor, spots);
  }
  const res = await fetch("/electrum", {`,
  );
}

function patchElectrum(src) {
  if (src.includes("nativeIndexerHostAllowed")) return src;
  return `${src.trimEnd()}

export function isLoopbackHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\\[|\\]$/g, "");
  return h === "localhost" || h === "127.0.0.1" || h === "::1" || h === "0.0.0.0";
}

export function isPrivateIpv4(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\\[|\\]$/g, "");
  if (/^10(?:\\.\\d{1,3}){3}$/.test(h)) return true;
  if (/^192\\.168(?:\\.\\d{1,3}){2}$/.test(h)) return true;
  if (/^172\\.(1[6-9]|2\\d|3[01])(?:\\.\\d{1,3}){2}$/.test(h)) return true;
  return false;
}

export function isPublicIndexerHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\\[|\\]$/g, "").replace(/\\.$/, "");
  if (!h) return false;
  return (
    h === "mempool.space" ||
    h.endsWith(".mempool.space") ||
    h === "blockstream.info" ||
    h.endsWith(".blockstream.info")
  );
}

export function indexerHostAllowed(host: string, envUrl = ""): boolean {
  return electrumHostAllowed(host, envUrl) && !isPublicIndexerHost(host);
}

export function nativeIndexerHostAllowed(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/^\\[|\\]$/g, "");
  if (!h) return false;
  if (isPublicIndexerHost(h) || isLoopbackHost(h)) return false;
  if (/^\\d{1,3}(?:\\.\\d{1,3}){3}$/.test(h)) return isPrivateIpv4(h);
  return true;
}

export function formatElectrumVersion(raw: unknown): string {
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean).join(" ");
  if (raw == null) return "";
  return String(raw);
}
`;
}

function patchTypes(src) {
  let out = src;
  if (!out.includes("hasWebHid")) {
    out = insertOnce(
      out,
      'from "../platform.ts"',
      `import type { Bip388Policy } from "@/lib/miniscript/bip388";`,
      `import type { Bip388Policy } from "@/lib/miniscript/bip388";
import { hasWebHid, isFramed } from "../platform.ts";`,
    );
    out = insertOnce(
      out,
      "hasWebHid()",
      `export function detectHid(): HidSupport {
  if (typeof navigator === "undefined" || !("hid" in navigator) || !navigator.hid) return "missing";
  try {
    if (window.self !== window.top) return "iframe";
  } catch {
    return "iframe";
  }
  return "ok";
}`,
      `export function detectHid(): HidSupport {
  if (typeof window === "undefined") return "missing";
  if (isFramed()) return "iframe";
  if (hasWebHid()) return "ok";
  if (typeof navigator === "undefined" || !("hid" in navigator) || !navigator.hid) return "missing";
  try {
    if (window.self !== window.top) return "iframe";
  } catch {
    return "iframe";
  }
  return "ok";
}`,
    );
  }
  return out;
}

function patchHwImport(src) {
  let out = src;
  if (!out.includes("installNativeUsbPolyfill")) {
    out = insertOnce(
      out,
      "installNativeUsbPolyfill",
      `from "./types.ts";`,
      `from "./types.ts";
import { installNativeUsbPolyfill } from "./native-usb.ts";`,
    );
  }
  out = insertOnce(
    out,
    "await installNativeUsbPolyfill()",
    `  await ensureBuffer();\n`,
    `  await ensureBuffer();\n  await installNativeUsbPolyfill();\n`,
  );
  out = insertOnce(
    out,
    "await installNativeUsbPolyfill()",
    `  const bitbox: BitboxMod = await import("bitbox-api");`,
    `  await installNativeUsbPolyfill();\n  const bitbox: BitboxMod = await import("bitbox-api");`,
  );
  return out;
}

function patchRoot(src) {
  let out = src;
  if (!out.includes('from "@/components/native-safe-area"')) {
    out = insertOnce(
      out,
      "native-safe-area",
      `import { StudioShell } from "@/components/studio-shell";`,
      `import { StudioShell } from "@/components/studio-shell";
import { NativeSafeArea } from "@/components/native-safe-area";`,
    );
  }
  if (!out.includes("<NativeSafeArea />")) {
    out = insertOnce(
      out,
      "<NativeSafeArea />",
      `<PreviewHostBridge />`,
      `<NativeSafeArea />
        <PreviewHostBridge />`,
    );
  }
  return out;
}

function patchLedgerTimeout(src) {
  if (src.includes("openLedgerSessionInner")) {
    return src.replace(/withTimeout\(openLedgerSessionInner\(\),\s*\d+\)/, "withTimeout(openLedgerSessionInner(), 45000)");
  }
  if (!src.includes("export async function openLedgerSession(): Promise<HwSession> {")) return src;
  const wrapped = src.replace(
    "export async function openLedgerSession(): Promise<HwSession> {",
    "async function openLedgerSessionInner(): Promise<HwSession> {",
  );
  return `function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("hw.err.quiet")), ms);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

export async function openLedgerSession(): Promise<HwSession> {
  return await withTimeout(openLedgerSessionInner(), 45000);
}

${wrapped}`;
}

function patchDiagnose(src) {
  if (src.includes("nativeRpcAvailable")) return src;
  return insertOnce(
    src,
    "nativeRpcAvailable",
    `  try {
    await nodeFetch(url, {`,
    `  const { nativeRpcAvailable } = await import("./native-http.ts");
  const native = nativeRpcAvailable();
  if (native) {
    steps.push({ id: "http", status: "ok", detail: "nativer HTTP — kein CORS, keine Brücke" });
  }

  try {
    await nodeFetch(url, {`,
  );
}

function patchStore(src) {
  let out = src;
  if (!out.includes("skipNodeBridge")) {
    out = insertOnce(
      out,
      "skipNodeBridge",
      `        if (await hostProxyAvailable()) {`,
      `        const { nativeRpcAvailable, skipNodeBridge, withDeadline } = await import("@/lib/bitcoind/native-http");
        if (skipNodeBridge()) {
          const native = nativeRpcAvailable();
          const nodeUrl = normalizeRpcUrl(creds.url, network);
          try {
            const probe = await withDeadline(
              probeNode({ url: nodeUrl, username: creds.username, password: creds.password }),
              10000,
              native ? "node.err.unreachable" : "node.err.phoneNoBridge",
            );
            set({
              status: "ready",
              probe,
              demo: false,
              error: null,
              bridge: "off",
              trace: {
                url: nodeUrl,
                origin: typeof location !== "undefined" ? location.origin : "",
                space: "local",
                ok: true,
                probe,
                steps: [
                  { id: "url", status: "ok", detail: nodeUrl },
                  { id: "http", status: "ok", detail: native ? "nativer HTTP" : "direkt (keine Brücke)" },
                  { id: "rpc", status: "ok", detail: probe.subversion || "getnetworkinfo" },
                ],
              },
            });
            return;
          } catch (e) {
            const fallback = native ? "node.err.unreachable" : "node.err.phoneNoBridge";
            const msg = e instanceof Error && e.message ? e.message : fallback;
            set({
              status: "error",
              probe: null,
              bridge: "off",
              error: msg,
            });
            return;
          }
        }
        if (await hostProxyAvailable()) {`,
    );
  }
  return out;
}

function upsertI18n(src, key, de, en, beforeKey) {
  const needle = `  "${beforeKey}":`;
  const first = src.indexOf(needle);
  const second = first >= 0 ? src.indexOf(needle, first + needle.length) : -1;
  if (first < 0 || second < 0) return src;
  const lineRe = new RegExp(`  "${key.replace(/\\./g, "\\\\.")}": ".*",\\n`, "g");
  let out = src.replace(lineRe, "");
  const f = out.indexOf(needle);
  const s = out.indexOf(needle, f + needle.length);
  if (f < 0 || s < 0) return src;
  out = out.slice(0, s) + `  "${key}": "${en}",\n` + out.slice(s);
  out = out.slice(0, f) + `  "${key}": "${de}",\n` + out.slice(f);
  return out;
}

const I18N_HW = [
  [
    "hw.utxo.noPublic",
    "Kein öffentlicher Indexer. Fulcrum oder Electrs im Heimnetz.",
    "No public indexer. Use Fulcrum or Electrs on the LAN.",
  ],
  [
    "hw.utxo.plugin",
    "Electrum-Plugin antwortet nicht. APK deinstallieren und neu sideloaden.",
    "Electrum plugin did not answer. Uninstall the APK and sideload again.",
  ],
  [
    "hw.utxo.loopback",
    "127.0.0.1 ist das Telefon, nicht Fulcrum. LAN-IP der Box eintragen.",
    "127.0.0.1 is the phone, not Fulcrum. Enter the box LAN IP.",
  ],
];
const I18N_LEDGER = [
  [
    "hw.err.quiet",
    "Ledger antwortet nicht. Bitcoin-App offen, Ledger Live zu, Kabel direkt ins Telefon.",
    "Ledger did not answer. Bitcoin app open, Ledger Live closed, cable straight into the phone.",
  ],
  [
    "hw.waitLedger",
    "USB erlauben. Die App spricht danach den Ledger an. Bitcoin-App offen, Ledger Live zu.",
    "Allow USB. The app then talks to the Ledger. Bitcoin app open, Ledger Live closed.",
  ],
];
const I18N_NODE = [
  [
    "node.err.blockedPhone",
    "Node nicht erreichbar. LAN-IP der Core eintragen (nicht 127.0.0.1). StartOS: .local und Root-CA auf dem Telefon.",
    "Node unreachable. Enter the Core LAN IP (not 127.0.0.1). StartOS: .local address and root CA on the phone.",
  ],
  [
    "node.err.phoneNoBridge",
    "Direktverbindung ohne Brücke fehlgeschlagen.",
    "Direct connection without a bridge failed.",
  ],
  [
    "node.err.tls",
    "TLS/Zertifikat fehlgeschlagen. Bei https mit eigenem Zertifikat die Root-CA vertrauen, dann erneut verbinden.",
    "TLS/certificate failed. For https with a custom certificate, trust the root CA, then connect again.",
  ],
];

function patchI18n(src) {
  let out = src;
  for (const [key, de, en] of I18N_HW) out = upsertI18n(out, key, de, en, "hw.utxo.needElectrum");
  for (const [key, de, en] of I18N_LEDGER) out = upsertI18n(out, key, de, en, "hw.err.hid");
  for (const [key, de, en] of I18N_NODE) out = upsertI18n(out, key, de, en, "node.err.blocked");
  return out;
}

/** Every Android i18n entry must be present in both the de and the en table. */
function i18nNeedles() {
  const out = [];
  for (const [key, de, en] of [...I18N_HW, ...I18N_LEDGER, ...I18N_NODE]) {
    out.push(`  "${key}": "${de}",`, `  "${key}": "${en}",`);
  }
  return out;
}

function mergePackage(webPkg, androidPkg) {
  const capDeps = {};
  const capDev = {};
  for (const [k, v] of Object.entries(androidPkg.dependencies || {})) {
    if (k.startsWith("@capacitor/")) capDeps[k] = v;
  }
  for (const [k, v] of Object.entries(androidPkg.devDependencies || {})) {
    if (k.startsWith("@capacitor/")) capDev[k] = v;
  }
  return {
    ...webPkg,
    name: androidPkg.name || webPkg.name,
    scripts: {
      ...webPkg.scripts,
      test: withAndroidTests(webPkg.scripts?.test || androidPkg.scripts?.test),
      "build:apk-web": "node scripts/with-app-env.mjs npx vite build --config vite.apk.config.ts",
      "build:apk": "node scripts/build-apk.mjs",
      "sync:web": "node scripts/sync-from-web.mjs",
    },
    dependencies: { ...webPkg.dependencies, ...capDeps },
    devDependencies: { ...webPkg.devDependencies, ...capDev },
  };
}

const ANDROID_TEST_FILES = ["src/lib/native-file-save.test.ts", "src/lib/bitcoind/native-electrum.test.ts"];

/**
 * startos tests that read `.grok/` (skills + app-env.json). This repo gitignores
 * `.grok/` and the sync never copies it, so those files are absent on Android.
 * Exclude those test files from `scripts.test` so the synced test sources stay
 * untouched and startos can keep asserting its own tree.
 */
const ANDROID_EXCLUDED_SCRIPT_TESTS = [
  "scripts/brand-check.test.mjs",
  "scripts/check-auth-invariant.test.mjs",
  "scripts/with-app-env.test.mjs",
  "scripts/write-atomic.test.mjs",
];

const SCRIPT_TEST_GLOB = /(['"]?)scripts\/\*\*\/\*\.test\.mjs\1/g;

function androidScriptTests() {
  const dir = join(root, "scripts");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.endsWith(".test.mjs"))
    .map((name) => `scripts/${name}`)
    .filter((rel) => !ANDROID_EXCLUDED_SCRIPT_TESTS.includes(rel))
    .sort();
}

/** Drop `.grok`-dependent startos script tests from the copied `scripts.test`. */
function withoutExcludedScriptTests(testScript) {
  let out = testScript.replace(SCRIPT_TEST_GLOB, androidScriptTests().join(" "));
  for (const file of ANDROID_EXCLUDED_SCRIPT_TESTS) {
    out = out.split(` ${file}`).join("").split(file).join("");
  }
  return out.replace(/[ \t]{2,}/g, " ").replace(/ +&&/g, " &&").trim();
}

/** Hourly sync copies startos scripts.test; keep Android-only unit tests on the command. */
function withAndroidTests(testScript) {
  if (!testScript) return testScript;
  let out = withoutExcludedScriptTests(testScript);
  for (const file of ANDROID_TEST_FILES) {
    if (out.includes(file)) continue;
    if (out.includes("--experimental-strip-types --test")) out = `${out} ${file}`;
    else out = `${out} && node --experimental-strip-types --test ${file}`;
  }
  return out;
}

function assertAndroidTestScript(pkg) {
  const testScript = pkg?.scripts?.test || "";
  const missing = ANDROID_TEST_FILES.filter((file) => !testScript.includes(file));
  const leaked = ANDROID_EXCLUDED_SCRIPT_TESTS.filter((file) => testScript.includes(file));
  if (missing.length || leaked.length || testScript.includes("scripts/**/*.test.mjs")) {
    throw new Error(
      `[sync] package.json scripts.test is not Android-safe:` +
        (missing.length ? ` missing ${missing.join(", ")}` : "") +
        (leaked.length ? ` still runs ${leaked.join(", ")}` : "") +
        (testScript.includes("scripts/**/*.test.mjs") ? " still uses the startos scripts glob" : ""),
    );
  }
}

const DEP_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];

/** Android-only packages that startos does not carry. */
function androidOnlyDep(name) {
  return name.startsWith("@capacitor/");
}

/** startos deps that are missing or pinned differently in the merged android package.json. */
function webDepMismatches(webPkg, pkg) {
  const out = [];
  for (const field of ["dependencies", "devDependencies"]) {
    for (const [name, range] of Object.entries(webPkg[field] || {})) {
      if (androidOnlyDep(name)) continue;
      const have = pkg.dependencies?.[name] ?? pkg.devDependencies?.[name];
      if (have === undefined) out.push(`${field} ${name}@${range}: missing`);
      else if (have !== range) out.push(`${field} ${name}: startos ${range}, android ${have}`);
    }
  }
  return out;
}

/** Differences between package.json and the root entry of package-lock.json (what `npm ci` rejects). */
function lockMismatches(pkg, lock) {
  const rootEntry = lock?.packages?.[""] ?? {};
  const out = [];
  for (const field of DEP_FIELDS) {
    const want = pkg[field] || {};
    const have = rootEntry[field] || {};
    for (const name of new Set([...Object.keys(want), ...Object.keys(have)])) {
      if (want[name] === have[name]) continue;
      if (have[name] === undefined) out.push(`${field} ${name}@${want[name]}: not in lock`);
      else if (want[name] === undefined) out.push(`${field} ${name}: in lock only (${have[name]})`);
      else out.push(`${field} ${name}: package.json ${want[name]}, lock ${have[name]}`);
    }
  }
  return out;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

/**
 * package.json follows startos on every sync, the lock did not — `npm ci` then fails in CI.
 * Re-resolve only what changed (`--package-lock-only` keeps existing pins) and fail loudly
 * if the lock still disagrees. SYNC_LOCK=0 turns the re-resolve off (check only).
 */
function npmCiRejects() {
  // `npm ci --dry-run` applies the same lock/package.json validation as the real install,
  // including `overrides`, which the root-entry comparison above cannot see.
  try {
    execFileSync("npm", ["ci", "--dry-run", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: root, stdio: "pipe" });
    return "";
  } catch (e) {
    return String(e.stderr || e.message).split("\n").filter((l) => /Invalid|Missing|error/.test(l)).join("\n  ") || "npm ci rejected the lock";
  }
}

function syncLockfile() {
  const pkgPath = join(root, "package.json");
  const lockPath = join(root, "package-lock.json");
  let diff = existsSync(lockPath) ? lockMismatches(readJson(pkgPath), readJson(lockPath)) : ["package-lock.json missing"];
  if (!diff.length) {
    const rejected = npmCiRejects();
    if (rejected) diff = [rejected];
  }
  if (!diff.length) return;
  console.log(`[sync] package-lock.json out of date:\n  ${diff.join("\n  ")}`);
  if (process.env.SYNC_LOCK === "0") {
    throw new Error("[sync] package-lock.json does not match package.json (run: npm install --package-lock-only)");
  }
  console.log("[sync] npm install --package-lock-only");
  execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], {
    cwd: root,
    stdio: "inherit",
  });
  diff = lockMismatches(readJson(pkgPath), readJson(lockPath));
  const rejected = diff.length ? "" : npmCiRejects();
  if (rejected) diff = [rejected];
  if (diff.length) {
    throw new Error(`[sync] package-lock.json still differs from package.json:\n  ${diff.join("\n  ")}`);
  }
}

/** Non-breaking: scripts/ is not copied from startos, so warn when Android overlays lag. */
function warnAndroidScriptDrift() {
  const checks = [
    [
      "scripts/electrum-proxy.mjs",
      [
        "function hostAllowed",
        "export async function expandDescriptorSpots",
        "blockchain.scripthash.get_history",
        "export async function lookupElectrumPing",
        "hw.utxo.lanOnly",
      ],
    ],
    ["scripts/bitcoind-proxy.mjs", ["ALLOWED_METHODS", "method not allowed"]],
    [
      "src/lib/bitcoind/native-electrum.ts",
      ["mapElectrumScan", "groupUsedFlags", "tapInternal", "blockchain.scripthash.get_history"],
    ],
  ];
  for (const [rel, needles] of checks) {
    const file = join(root, rel);
    if (!existsSync(file)) {
      console.warn(`[sync] overlay drift: missing ${rel}`);
      continue;
    }
    const src = readFileSync(file, "utf8");
    const missing = needles.filter((n) => !src.includes(n));
    if (missing.length) console.warn(`[sync] overlay drift in ${rel}: missing ${missing.join(", ")}`);
  }
}

function readPrevSha() {
  const p = join(root, ".web-upstream");
  if (!existsSync(p)) return "";
  return readFileSync(p, "utf8").trim().split("\n")[0] || "";
}

function webVersion(webRoot) {
  const pkgPath = join(webRoot, "deploy/startos/package.json");
  if (existsSync(pkgPath)) {
    const v = JSON.parse(readFileSync(pkgPath, "utf8")).version;
    if (typeof v === "string" && v.trim()) return v.trim().split(":")[0];
  }
  try {
    const msg = sh("git", ["log", "-1", "--pretty=%s"], webRoot);
    const m = msg.match(/^(\d+\.\d+\.\d+)/);
    if (m) return m[1];
  } catch {
    /* ignore */
  }
  return "0.0.0";
}

function bumpAndroidVersion(versionName, shaChanged) {
  const gradle = join(root, "android/app/build.gradle");
  if (!existsSync(gradle)) return { code: 0, name: versionName };
  let g = readFileSync(gradle, "utf8");
  const m = g.match(/versionCode\s+(\d+)/);
  const current = m ? Number(m[1]) : 1;
  const code = shaChanged ? current + 1 : current;
  g = g.replace(/versionCode\s+\d+/, `versionCode ${code}`);
  g = g.replace(/versionName\s+"[^"]+"/, `versionName "${versionName}"`);
  writeFileSync(gradle, g);
  return { code, name: versionName };
}

const tmp = mkdtempSync(join(tmpdir(), "scriptwerk-web-"));
try {
  console.log(`[sync] clone ${WEB} @ ${WEB_REF}`);
  sh("git", ["clone", "--depth", "1", "--branch", WEB_REF, WEB, tmp]);
  const webSha = sh("git", ["rev-parse", "HEAD"], tmp);
  const prevSha = readPrevSha();
  const shaChanged = webSha !== prevSha;
  if (!shaChanged && !FORCE) {
    console.log(`[sync] already at web ${webSha.slice(0, 7)} — nothing to do`);
    // Same SHA still rewrites scripts.test: a previous Android checkout may
    // still carry the startos glob, which would re-run the .grok-dependent files.
    const pkgPath = join(root, "package.json");
    const pkg = readJson(pkgPath);
    const nextTest = withAndroidTests(pkg.scripts?.test);
    if (pkg.scripts?.test !== nextTest) {
      pkg.scripts = { ...pkg.scripts, test: nextTest };
      writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
    }
    assertAndroidTestScript(readJson(pkgPath));
    warnAndroidScriptDrift();
    syncLockfile();
    process.exit(0);
  }

  const overlayDir = join(tmp, ".android-overlay");
  mkdirSync(overlayDir, { recursive: true });
  const keep = new Set(OVERLAY);
  for (const dir of SHARED) {
    const localDir = join(root, dir);
    for (const file of walk(localDir)) {
      const rel = join(dir, relative(localDir, file));
      if (keepName(rel)) keep.add(rel);
    }
  }
  for (const rel of keep) {
    const src = join(root, rel);
    if (!existsSync(src)) continue;
    const dest = join(overlayDir, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
  }

  for (const dir of SHARED) {
    const from = join(tmp, dir);
    if (!existsSync(from)) continue;
    console.log(`[sync] copy ${dir}/`);
    copyTree(from, join(root, dir));
  }

  for (const rel of keep) {
    const src = join(overlayDir, rel);
    if (!existsSync(src)) continue;
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
  }

  const rpcPath = join(root, "src/lib/bitcoind/rpc.ts");
  writeFileSync(rpcPath, patchRpc(readFileSync(rpcPath, "utf8")));
  const psbtPath = join(root, "src/lib/tx/psbt.ts");
  if (existsSync(psbtPath)) writeFileSync(psbtPath, patchPsbt(readFileSync(psbtPath, "utf8")));
  const elPath = join(root, "src/lib/electrum.ts");
  writeFileSync(elPath, patchElectrum(readFileSync(elPath, "utf8")));
  const typesPath = join(root, "src/lib/hw/types.ts");
  if (existsSync(typesPath)) writeFileSync(typesPath, patchTypes(readFileSync(typesPath, "utf8")));
  for (const f of ["src/lib/hw/ledger.ts", "src/lib/hw/bitbox.ts"]) {
    const p = join(root, f);
    if (!existsSync(p)) continue;
    let next = patchHwImport(readFileSync(p, "utf8"));
    if (f.endsWith("ledger.ts")) next = patchLedgerTimeout(next);
    writeFileSync(p, next);
  }
  const diag = join(root, "src/lib/bitcoind/diagnose.ts");
  if (existsSync(diag)) writeFileSync(diag, patchDiagnose(readFileSync(diag, "utf8")));
  const store = join(root, "src/store/bitcoind.ts");
  if (existsSync(store)) writeFileSync(store, patchStore(readFileSync(store, "utf8")));
  const i18n = join(root, "src/lib/i18n.ts");
  if (existsSync(i18n)) writeFileSync(i18n, patchI18n(readFileSync(i18n, "utf8")));
  const rootTsx = join(root, "src/routes/__root.tsx");
  if (existsSync(rootTsx)) writeFileSync(rootTsx, patchRoot(readFileSync(rootTsx, "utf8")));

  const webPkg = JSON.parse(readFileSync(join(tmp, "package.json"), "utf8"));
  const androidPkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const mergedPkg = mergePackage(webPkg, androidPkg);
  writeFileSync(join(root, "package.json"), `${JSON.stringify(mergedPkg, null, 2)}\n`);
  assertAndroidTestScript(mergedPkg);
  const depDiff = webDepMismatches(webPkg, mergedPkg);
  if (depDiff.length) {
    throw new Error(`[sync] package.json lost startos deps (Capacitor excluded):\n  ${depDiff.join("\n  ")}`);
  }
  syncLockfile();
  if (existsSync(join(tmp, "tsconfig.json"))) {
    copyFileSync(join(tmp, "tsconfig.json"), join(root, "tsconfig.json"));
  }

  const versionName = webVersion(tmp);
  const ver = bumpAndroidVersion(versionName, shaChanged);
  writeFileSync(join(root, ".web-upstream"), `${webSha}\n${WEB_REF}\n`);

  // Every patch above is insert-if-anchor-found; a changed anchor in startos makes it a
  // silent no-op. These asserts turn that into a failed sync (nothing gets committed).
  assertContains(rpcPath, [
    "nativeRpcAvailable",
    "nativeElectrumDeriveLookup",
    "nativeElectrumPing",
    "nativeElectrumTip",
    "function classifyFetchError",
    "export function classifyFetchError",
    "throw classifyFetchError(err)",
    "/^node\\.err\\.[A-Za-z]+$/",
    "node.err.tls",
  ]);
  assertContains(join(root, "src/lib/tx/psbt.ts"), ["nativeExpandSpots"]);
  assertContains(elPath, ["export function nativeIndexerHostAllowed", "export function formatElectrumVersion"]);
  assertContains(join(root, "src/store/bitcoind.ts"), [
    "skipNodeBridge",
    "error: msg,",
    'native ? "node.err.unreachable" : "node.err.phoneNoBridge"',
  ]);
  assertNotContains(join(root, "src/store/bitcoind.ts"), ['error: native ? "node.err.blockedPhone" : msg']);
  assertContains(join(root, "src/lib/hw/types.ts"), ["hasWebHid()", 'from "../platform.ts"']);
  assertContains(join(root, "src/lib/hw/ledger.ts"), [
    'import { installNativeUsbPolyfill } from "./native-usb.ts"',
    "await installNativeUsbPolyfill()",
    "async function openLedgerSessionInner(): Promise<HwSession>",
    "withTimeout(openLedgerSessionInner(), 45000)",
  ]);
  assertContains(join(root, "src/lib/hw/bitbox.ts"), [
    'import { installNativeUsbPolyfill } from "./native-usb.ts"',
    "await installNativeUsbPolyfill()",
  ]);
  assertContains(diag, ["nativeRpcAvailable"]);
  assertContains(i18n, i18nNeedles());
  assertContains(join(root, "src/routes/__root.tsx"), [
    'from "@/components/native-safe-area"',
    "<NativeSafeArea />",
  ]);
  assertContains(join(root, "src/components/native-safe-area.tsx"), [
    'from "@/lib/native-file-save"',
    "installNativeFileSave()",
  ]);
  for (const rel of [
    "src/lib/hw/usb-util.ts",
    "src/lib/hw/usb-polyfill.ts",
    "src/lib/bitcoind/native-http.ts",
    "src/lib/native-safe-area.ts",
    "src/lib/native-file-save.ts",
    "src/lib/native-file-save.test.ts",
    "src/lib/bitcoind/native-electrum.ts",
    "src/lib/bitcoind/native-electrum.test.ts",
    "src/components/native-safe-area.tsx",
    "android/app/src/main/java/app/scriptwerk/android/FileSavePlugin.java",
  ]) {
    if (!existsSync(join(root, rel))) throw new Error(`[sync] overlay missing after restore: ${rel}`);
  }

  warnAndroidScriptDrift();
  console.log(
    `[sync] web ${webSha.slice(0, 7)} → APK ${ver.name} (${ver.code})${shaChanged ? "" : " [same sha, versionCode kept]"}`,
  );
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
