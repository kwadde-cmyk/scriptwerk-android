#!/usr/bin/env node
/**
 * Build the APK with Capacitor + the Android SDK.
 *
 * Debug (default):  npm run build:apk
 *   -> artifacts/Scriptwerk.apk (+ public/Scriptwerk.apk), debug-signed.
 * Release:          npm run build:apk -- --release   (or APK_RELEASE=1)
 *   -> artifacts/release/Scriptwerk-<versionName>-code<versionCode>.apk,
 *      signed via android/app/build.gradle (ANDROID_KEYSTORE_FILE + passwords,
 *      or keystore.properties). Fails if the result is unsigned.
 * App bundle:       npm run build:aab
 *   -> artifacts/release/Scriptwerk-<versionName>-code<versionCode>.aab,
 *      same signing. Not installable; this is the Play upload.
 */
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
function defaultJavaHome() {
  if (process.env.JAVA_HOME) return process.env.JAVA_HOME;
  for (const p of ["/usr/lib/jvm/java-21-openjdk-amd64", "/usr/lib/jvm/java-17-openjdk-amd64"]) {
    if (existsSync(p)) return p;
  }
  return "/usr/lib/jvm/java-17-openjdk-amd64";
}
const javaHome = defaultJavaHome();
const androidHome = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || "/tmp/android-sdk";
function latestBuildTools(home) {
  const dir = join(home, "build-tools");
  if (!existsSync(dir)) return join(dir, "36.0.0");
  const versions = readdirSync(dir)
    .filter((n) => existsSync(join(dir, n, "apksigner")))
    .sort((a, b) => {
      const pa = a.split(".").map(Number);
      const pb = b.split(".").map(Number);
      for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
        const d = (pb[i] || 0) - (pa[i] || 0);
        if (d) return d;
      }
      return 0;
    });
  return join(dir, versions[0] || "36.0.0");
}
const buildTools = latestBuildTools(androidHome);
const bundle = process.argv.includes("--bundle");
const release = bundle || process.argv.includes("--release") || process.env.APK_RELEASE === "1";
const outApk = join(root, "artifacts", "Scriptwerk.apk");

function env() {
  return {
    ...process.env,
    JAVA_HOME: javaHome,
    ANDROID_HOME: androidHome,
    ANDROID_SDK_ROOT: androidHome,
    PATH: `${javaHome}/bin:${androidHome}/cmdline-tools/latest/bin:${androidHome}/platform-tools:${buildTools}:${process.env.PATH}`,
  };
}

function gradleVersion() {
  const g = readFileSync(join(root, "android/app/build.gradle"), "utf8");
  const code = g.match(/versionCode\s+(\d+)/)?.[1];
  const name = g.match(/versionName\s+"([^"]+)"/)?.[1];
  if (!code || !name) {
    console.error("[apk] versionCode/versionName not found in android/app/build.gradle");
    process.exit(1);
  }
  return { code, name };
}

function run(cmd, args, opts = {}) {
  console.log(`$ ${cmd} ${args.join(" ")}`);
  const r = spawnSync(cmd, args, { cwd: opts.cwd || root, stdio: "inherit", env: env(), ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
}

function findWebDir() {
  const candidates = [
    join(root, "dist/client"),
    join(root, "dist/public"),
    join(root, ".output/public"),
    join(root, "dist"),
  ];
  for (const dir of candidates) {
    if (existsSync(join(dir, "index.html")) || existsSync(join(dir, "_shell.html"))) return dir;
  }
  return null;
}

function ensureIndexHtml(webDir) {
  const index = join(webDir, "index.html");
  const shell = join(webDir, "_shell.html");
  if (existsSync(shell)) copyFileSync(shell, index);
  if (!existsSync(index)) {
    console.error("[apk] no index.html in", webDir);
    process.exit(1);
  }
}

function patchAndroidManifest() {
  const manifestPath = join(root, "android/app/src/main/AndroidManifest.xml");
  if (!existsSync(manifestPath)) return;
  let xml = readFileSync(manifestPath, "utf8");
  const extras = [
    '    <uses-permission android:name="android.permission.CAMERA" />',
    '    <uses-permission android:name="android.permission.INTERNET" />',
    '    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />',
    '    <uses-permission android:name="android.permission.ACCESS_WIFI_STATE" />',
    '    <uses-feature android:name="android.hardware.camera" android:required="false" />',
    '    <uses-feature android:name="android.hardware.camera.autofocus" android:required="false" />',
    '    <uses-feature android:name="android.hardware.usb.host" android:required="false" />',
  ];
  const missing = extras.filter((line) => {
    const name = /android:name="([^"]+)"/.exec(line)?.[1];
    return Boolean(name) && !xml.includes(`android:name="${name}"`);
  });
  if (missing.length) {
    if (!xml.includes("<manifest")) {
      console.error("[apk] AndroidManifest.xml has no <manifest> tag");
      process.exit(1);
    }
    xml = xml.replace(/(<manifest\b[^>]*>)/, `$1\n${missing.join("\n")}\n`);
  }
  xml = xml.replace(
    /android:usesCleartextTraffic="false"/,
    'android:usesCleartextTraffic="true"',
  );
  if (!xml.includes("usesCleartextTraffic")) {
    xml = xml.replace(
      /<application\b/,
      '<application\n        android:usesCleartextTraffic="true"',
    );
  }
  if (!xml.includes("networkSecurityConfig")) {
    xml = xml.replace(
      /<application\b/,
      '<application\n        android:networkSecurityConfig="@xml/network_security_config"',
    );
  }
  if (!xml.includes("android.hardware.usb.action.USB_DEVICE_ATTACHED")) {
    xml = xml.replace(
      "</intent-filter>",
      `</intent-filter>
            <intent-filter>
                <action android:name="android.hardware.usb.action.USB_DEVICE_ATTACHED" />
            </intent-filter>
            <meta-data
                android:name="android.hardware.usb.action.USB_DEVICE_ATTACHED"
                android:resource="@xml/device_filter" />`,
    );
  }
  writeFileSync(manifestPath, xml);
  const xmlDir = join(root, "android/app/src/main/res/xml");
  mkdirSync(xmlDir, { recursive: true });
  writeFileSync(
    join(xmlDir, "device_filter.xml"),
    `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <usb-device vendor-id="11415" />
    <usb-device vendor-id="1003" />
    <usb-device vendor-id="4617" />
</resources>
`,
  );
  // Keep the committed network_security_config (cleartext only localhost/*.local).
}

function verifyApk(apk) {
  const aapt = join(buildTools, "aapt");
  if (!existsSync(aapt)) {
    console.warn("[apk] aapt missing, skip permission check");
    return;
  }
  const r = spawnSync(aapt, ["dump", "permissions", apk], { encoding: "utf8", env: env() });
  const out = `${r.stdout ?? ""}\n${r.stderr ?? ""}`;
  if (!out.includes("android.permission.CAMERA")) {
    console.error("[apk] CAMERA permission missing from packaged APK\n", out);
    process.exit(1);
  }
  const listed = spawnSync("unzip", ["-l", apk], { encoding: "utf8" });
  const files = listed.stdout ?? "";
  if (!files.includes("index.html")) {
    console.error("[apk] index.html missing from packaged APK");
    process.exit(1);
  }
  const dex = spawnSync(
    "python3",
    [
      "-c",
      "import zipfile,sys\nz=zipfile.ZipFile(sys.argv[1])\nprint(any(n.endswith('.dex') and b'ElectrumHost' in z.read(n) for n in z.namelist()))",
      apk,
    ],
    { encoding: "utf8", env: env() },
  );
  if (!String(dex.stdout ?? "").includes("True")) {
    console.error("[apk] ElectrumHost plugin missing from DEX");
    process.exit(1);
  }
  console.log("[apk] CAMERA + Electrum TCP + index.html present");
}

function writeAndroidReadme() {
  writeFileSync(
    join(root, "android/README.md"),
    `# Scriptwerk Android APK

Sideloadbare Debug-APK: \`artifacts/Scriptwerk.apk\` (Paket \`app.scriptwerk.android\`).

## Installieren

1. Datei aufs Telefon kopieren.
2. Einstellungen → Sicherheit → **Unbekannte Apps installieren** für den verwendeten Dateimanager/Browser erlauben.
3. APK antippen. Play Protect kann warnen — das ist eine Debug-Signatur, kein Play-Store-Build.

## Kamera

Die APK hat \`CAMERA\`. Beim ersten Scan fragt Android nach der Kamera. Live-QR und der Button **Foto** nutzen die Gerätekamera.

## Dateien speichern

Android WebView ignoriert \`<a download>\` mit \`blob:\`- oder \`data:\`-URLs. Export, PSBT, ZIP und QR-PNG öffnen deshalb den nativen Speicherdialog (Downloads, SD-Karte, USB-Stick). Es sind keine Speicher-Berechtigungen nötig.

## USB / Hardware-Wallets

Die APK spricht Ledger und BitBox02 **nativ** über USB-Host. Gerät einstecken, USB-Zugriff erlauben. Ledger: Bitcoin-App offen, Ledger Live zu. BitBox: entsperren.

## Bitcoin Core (kein Node-Tab)

Die App spricht Core **direkt** über HTTP — ohne Brücke, ohne Lesezeichen. LAN-IP eintragen (nicht 127.0.0.1), z. B. \`http://192.168.1.20:8332\`.

## Indexer (Fulcrum / Electrs)

UTXOs kommen **nicht** von mempool.space. Im Node-Dialog **Fulcrum oder Electrs** im Heimnetz eintragen, z. B. \`192.168.1.20:50001\` oder \`ssl://fulcrum.local:50002\`. Beim **Verbinden** schickt die App \`server.version\` per Electrum-TCP — im Fulcrum-Log muss eine Session erscheinen.

\`127.0.0.1\` ist das Telefon, nicht der Node. \`.local\` oft ohne mDNS — LAN-IP nutzen.

`,
  );
}

const publicApk = join(root, "public", "Scriptwerk.apk");
if (existsSync(publicApk)) rmSync(publicApk);
console.log(`[apk] mode ${bundle ? "bundle" : release ? "release" : "debug"}`);

run("npx", ["vite", "build", "--config", "vite.apk.config.ts"]);

const webDir = findWebDir();
if (!webDir) {
  console.error("[apk] SPA build produced no web directory");
  process.exit(1);
}
ensureIndexHtml(webDir);
console.log("[apk] webDir", webDir);

if (!existsSync(join(root, "android/app/build.gradle"))) {
  if (existsSync(join(root, "android"))) {
    const names = readdirSync(join(root, "android"));
    if (names.every((n) => n === "README.md" || n === ".gitkeep")) {
      rmSync(join(root, "android"), { recursive: true, force: true });
    }
  }
  run("npx", ["cap", "add", "android"]);
}

run("npx", ["cap", "sync", "android"]);
run("python3", ["scripts/android-icons.py"]);
patchAndroidManifest();
writeAndroidReadme();

writeFileSync(join(root, "android/local.properties"), `sdk.dir=${androidHome}\n`);

const gradle = join(root, "android/gradlew");

if (bundle) {
  run(gradle, ["bundleRelease", "--no-daemon"], { cwd: join(root, "android") });
  const outDir = join(root, "android/app/build/outputs/bundle/release");
  const signed = join(outDir, "app-release.aab");
  if (!existsSync(signed)) {
    const unsigned = existsSync(join(outDir, "app-release-unsigned.aab"));
    console.error(
      unsigned
        ? "[aab] bundle is unsigned — set ANDROID_KEYSTORE_FILE + ANDROID_KEYSTORE_PASSWORD (+ ANDROID_KEY_ALIAS / ANDROID_KEY_PASSWORD) or keystore.properties"
        : "[aab] gradle finished but app-release.aab is missing",
    );
    process.exit(1);
  }
  const { code, name } = gradleVersion();
  const relDir = join(root, "artifacts", "release");
  mkdirSync(relDir, { recursive: true });
  const relAab = join(relDir, `Scriptwerk-${name}-code${code}.aab`);
  copyFileSync(signed, relAab);
  const jarsigner = join(javaHome, "bin", "jarsigner");
  if (existsSync(jarsigner)) {
    run(jarsigner, ["-verify", "-certs", relAab]);
  } else {
    console.warn("[aab] jarsigner missing, skip signature check");
  }
  const mb = (statSync(relAab).size / (1024 * 1024)).toFixed(1);
  console.log(`[aab] wrote ${relAab} (${mb} MB)`);
  process.exit(0);
}

if (release) {
  run(gradle, ["assembleRelease", "--no-daemon"], { cwd: join(root, "android") });
  const outDir = join(root, "android/app/build/outputs/apk/release");
  const signed = join(outDir, "app-release.apk");
  if (!existsSync(signed)) {
    const unsigned = existsSync(join(outDir, "app-release-unsigned.apk"));
    console.error(
      unsigned
        ? "[apk] release APK is unsigned — set ANDROID_KEYSTORE_FILE + ANDROID_KEYSTORE_PASSWORD (+ ANDROID_KEY_ALIAS / ANDROID_KEY_PASSWORD) or keystore.properties"
        : "[apk] gradle finished but app-release.apk is missing",
    );
    process.exit(1);
  }
  const { code, name } = gradleVersion();
  const relDir = join(root, "artifacts", "release");
  rmSync(relDir, { recursive: true, force: true });
  mkdirSync(relDir, { recursive: true });
  const relApk = join(relDir, `Scriptwerk-${name}-code${code}.apk`);
  copyFileSync(signed, relApk);
  const apksigner = join(buildTools, "apksigner");
  if (existsSync(apksigner)) {
    run(apksigner, ["verify", "--verbose", "--print-certs", relApk]);
  } else {
    console.warn("[apk] apksigner missing, skip signature check");
  }
  verifyApk(relApk);
  const mb = (statSync(relApk).size / (1024 * 1024)).toFixed(1);
  console.log(`[apk] wrote ${relApk} (${mb} MB)`);
  process.exit(0);
}

run(gradle, ["assembleDebug", "--no-daemon"], { cwd: join(root, "android") });

const debugApk = join(root, "android/app/build/outputs/apk/debug/app-debug.apk");
if (!existsSync(debugApk)) {
  console.error("[apk] gradle finished but app-debug.apk is missing");
  process.exit(1);
}
mkdirSync(join(root, "artifacts"), { recursive: true });
copyFileSync(debugApk, outApk);
copyFileSync(debugApk, publicApk);
verifyApk(outApk);
const mb = (statSync(outApk).size / (1024 * 1024)).toFixed(1);
console.log(`[apk] wrote ${outApk} and ${publicApk} (${mb} MB)`);
