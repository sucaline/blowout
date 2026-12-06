// Trims unused cross-platform binaries, browser WASM bundles, source maps, and non-English
// Chromium locales from dist/BLOWOUT-win32-x64 before NSIS packaging.
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', 'dist', 'BLOWOUT-win32-x64');
const APP_NM = path.join(ROOT, 'resources', 'app', 'node_modules');

let savedBytes = 0;

function dirSize(p) {
  if (!fs.existsSync(p)) return 0;
  const st = fs.lstatSync(p);
  if (!st.isDirectory()) return st.size;
  let total = 0;
  for (const name of fs.readdirSync(p)) total += dirSize(path.join(p, name));
  return total;
}

function rm(target) {
  if (!fs.existsSync(target)) return;
  savedBytes += dirSize(target);
  fs.rmSync(target, { recursive: true, force: true });
}

// 1. Strip non-win32-x64 native ONNX runtime binaries (~223 MB)
const ortNapi = path.join(APP_NM, 'onnxruntime-node', 'bin', 'napi-v6');
rm(path.join(ortNapi, 'darwin'));
rm(path.join(ortNapi, 'linux'));
rm(path.join(ortNapi, 'win32', 'arm64'));

// 2. Strip unused browser WASM bundles & source maps in onnxruntime-web (~130 MB)
const ortWebDist = path.join(APP_NM, 'onnxruntime-web', 'dist');
if (fs.existsSync(ortWebDist)) {
  for (const f of fs.readdirSync(ortWebDist)) {
    if (/\.(wasm|map)$/i.test(f) || /^ort\.(webgl|all\.bundle|training)/i.test(f)) {
      rm(path.join(ortWebDist, f));
    }
  }
}

// 3. Strip unused image-processing packages (Whisper audio never uses sharp/@img, ~19 MB)
rm(path.join(APP_NM, '@img'));
rm(path.join(APP_NM, 'sharp'));

// 4. Strip non-English Chromium locale .pak files (~35 MB)
const locales = path.join(ROOT, 'locales');
if (fs.existsSync(locales)) {
  for (const f of fs.readdirSync(locales)) {
    if (f !== 'en-US.pak' && f !== 'en-GB.pak') rm(path.join(locales, f));
  }
}

// 5. Strip source maps, TypeScript definitions, and test/docs folders inside node_modules
function walkClean(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (/^(test|tests|__tests__|docs|example|examples)$/i.test(entry.name)) {
        rm(full);
      } else {
        walkClean(full);
      }
    } else if (/\.(map|d\.ts|d\.mts|d\.cts)$/i.test(entry.name)) {
      rm(full);
    }
  }
}
walkClean(APP_NM);

console.log(`Pruned ${(savedBytes / 1024 / 1024).toFixed(1)} MB of unused files from dist/BLOWOUT-win32-x64`);
