import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const EXCLUDED = [
  "scripts/brand-check.test.mjs",
  "scripts/check-auth-invariant.test.mjs",
  "scripts/with-app-env.test.mjs",
  "scripts/write-atomic.test.mjs",
];

test("Android npm test skips .grok-dependent startos script tests", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const sync = readFileSync(join(root, "scripts/sync-from-web.mjs"), "utf8");
  const testScript = pkg.scripts?.test || "";

  assert.equal(testScript.includes("scripts/**/*.test.mjs"), false);
  for (const file of EXCLUDED) {
    assert.equal(testScript.includes(file), false, file);
    assert.equal(sync.includes(`"${file}"`), true, `sync lists ${file}`);
  }
  assert.equal(testScript.includes("scripts/grok-pwa-plugin.test.mjs"), true);
  assert.equal(testScript.includes("src/lib/native-file-save.test.ts"), true);
  assert.equal(testScript.includes("src/lib/bitcoind/native-electrum.test.ts"), true);
  assert.equal(testScript.includes("scripts/electrum-scan.test.mjs"), true);
  assert.match(sync, /src\/lib\/bitcoind\/native-electrum\.test\.ts/);
  assert.match(sync, /function warnAndroidScriptDrift/);
  assert.match(sync, /function withAndroidTests/);
  assert.match(sync, /function withoutExcludedScriptTests/);
  assert.match(sync, /assertAndroidTestScript/);
});
