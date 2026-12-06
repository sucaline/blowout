// Material 3 HCT color engine (CAM16 hue & chroma + CIE L* tone) and tonal-spot scheme generator.
// Ported from MSMaterialColor.cpp (Material 3 reference). Works in browser and Node.
(function (root) {
  'use strict';

  const PI = Math.PI;
  const rad = (deg) => (deg * PI) / 180;
  const deg = (r) => (r * 180) / PI;
  const sanitizeDeg = (v) => {
    const w = v % 360;
    return w < 0 ? w + 360 : w;
  };
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  function linearized(ch) {
    const n = ch / 255;
    return n <= 0.040449936 ? (n / 12.92) * 100 : Math.pow((n + 0.055) / 1.055, 2.4) * 100;
  }

  function delinearized(c) {
    const n = c / 100;
    const e = n <= 0.0031308 ? n * 12.92 : 1.055 * Math.pow(n, 1 / 2.4) - 0.055;
    return clamp(Math.round(e * 255), 0, 255);
  }

  function lstarFromY(y) {
    const ratio = y / 100;
    const eps = 216 / 24389;
    const kappa = 24389 / 27;
    return ratio <= eps ? kappa * ratio : 116 * Math.cbrt(ratio) - 16;
  }

  function yFromLstar(lstar) {
    const eps = 216 / 24389;
    const kappa = 24389 / 27;
    const fy = (lstar + 16) / 116;
    const cubed = fy * fy * fy;
    return cubed > eps ? cubed * 100 : (lstar / kappa) * 100;
  }

  function xyzFromRgb(r8, g8, b8) {
    const r = linearized(r8);
    const g = linearized(g8);
    const b = linearized(b8);
    return [
      0.41233895 * r + 0.35762064 * g + 0.18051042 * b,
      0.2126 * r + 0.7152 * g + 0.0722 * b,
      0.01932141 * r + 0.11916382 * g + 0.95034478 * b,
    ];
  }

  function rgbFromXyz(x, y, z) {
    const r = 3.2413774792388685 * x - 1.5376652402851851 * y - 0.49885366846268053 * z;
    const g = -0.9691452513005321 * x + 1.8758853451067872 * y + 0.04156585616912061 * z;
    const b = 0.05562093689691305 * x - 0.20395524564742123 * y + 1.0571799111220335 * z;
    return [delinearized(r), delinearized(g), delinearized(b)];
  }

  function inGamut(x, y, z) {
    const r = 3.2413774792388685 * x - 1.5376652402851851 * y - 0.49885366846268053 * z;
    const g = -0.9691452513005321 * x + 1.8758853451067872 * y + 0.04156585616912061 * z;
    const b = 0.05562093689691305 * x - 0.20395524564742123 * y + 1.0571799111220335 * z;
    const room = 0.05;
    return r >= -room && r <= 100 + room && g >= -room && g <= 100 + room && b >= -room && b <= 100 + room;
  }

  // Standard Material CAM16 viewing conditions (D65 white, L_A = 11.72 cd/m2, average surround)
  const V = (() => {
    const wx = 95.047, wy = 100.0, wz = 108.883;
    const la = (200 / PI) * yFromLstar(50) / 100;
    const n = yFromLstar(50) / wy;
    const rw = wx * 0.401288 + wy * 0.650173 + wz * -0.051461;
    const gw = wx * -0.250268 + wy * 1.204414 + wz * 0.045854;
    const bw = wx * -0.002079 + wy * 0.048952 + wz * 0.953127;
    const f = 1.0;
    const c = 0.69;
    const d = clamp(f * (1 - (1 / 3.6) * Math.exp((-la - 42) / 92)), 0, 1);
    const nc = f;
    const rgbD = [d * (100 / rw) + 1 - d, d * (100 / gw) + 1 - d, d * (100 / bw) + 1 - d];
    const k = 1 / (5 * la + 1);
    const k4 = k * k * k * k;
    const k4f = 1 - k4;
    const fl = k4 * la + 0.1 * k4f * k4f * Math.cbrt(5 * la);
    const z = 1.48 + Math.sqrt(n);
    const nbb = 0.725 / Math.pow(n, 0.2);
    const ncb = nbb;
    const factors = [
      Math.pow((fl * rgbD[0] * rw) / 100, 0.42),
      Math.pow((fl * rgbD[1] * gw) / 100, 0.42),
      Math.pow((fl * rgbD[2] * bw) / 100, 0.42),
    ];
    const adapted = factors.map((fv) => (400 * fv) / (fv + 27.13));
    const aw = ((40 * adapted[0] + 20 * adapted[1] + adapted[2]) / 20) * nbb;
    return { n, c, nc, rgbD, fl, z, nbb, ncb, aw };
  })();

  function camFromXyz(x, y, z) {
    const rc = 0.401288 * x + 0.650173 * y - 0.051461 * z;
    const gc = -0.250268 * x + 1.204414 * y + 0.045854 * z;
    const bc = -0.002079 * x + 0.048952 * y + 0.953127 * z;
    const rd = V.rgbD[0] * rc;
    const gd = V.rgbD[1] * gc;
    const bd = V.rgbD[2] * bc;
    const raf = Math.pow((V.fl * Math.abs(rd)) / 100, 0.42);
    const gaf = Math.pow((V.fl * Math.abs(gd)) / 100, 0.42);
    const baf = Math.pow((V.fl * Math.abs(bd)) / 100, 0.42);
    const ra = (rd < 0 ? -1 : 1) * (400 * raf) / (raf + 27.13);
    const ga = (gd < 0 ? -1 : 1) * (400 * gaf) / (gaf + 27.13);
    const ba = (bd < 0 ? -1 : 1) * (400 * baf) / (baf + 27.13);
    const a = (11 * ra - 12 * ga + ba) / 11;
    const b = (ra + ga - 2 * ba) / 9;
    const u = (20 * ra + 20 * ga + 21 * ba) / 20;
    const p2 = (40 * ra + 20 * ga + ba) / 20;
    const hue = sanitizeDeg(deg(Math.atan2(b, a)));
    const ac = p2 * V.nbb;
    const j = 100 * Math.pow(ac / V.aw, V.c * V.z);
    const hp = hue < 20.14 ? hue + 360 : hue;
    const eHue = 0.25 * (Math.cos(rad(hp) + 2) + 3.8);
    const p1 = (50000 / 13) * eHue * V.nc * V.ncb;
    const t = (p1 * Math.hypot(a, b)) / (u + 0.305);
    const alpha = Math.pow(t, 0.9) * Math.pow(1.64 - Math.pow(0.29, V.n), 0.73);
    const chroma = alpha * Math.sqrt(j / 100);
    return { hue, chroma, j };
  }

  function xyzFromCam(hue, chroma, j) {
    const alpha = chroma === 0 || j === 0 ? 0 : chroma / Math.sqrt(j / 100);
    const t = Math.pow(alpha / Math.pow(1.64 - Math.pow(0.29, V.n), 0.73), 1 / 0.9);
    const hRad = rad(hue);
    const eHue = 0.25 * (Math.cos(hRad + 2) + 3.8);
    const ac = V.aw * Math.pow(j / 100, 1 / V.c / V.z);
    const p1 = eHue * (50000 / 13) * V.nc * V.ncb;
    const p2 = ac / V.nbb;
    const hSin = Math.sin(hRad);
    const hCos = Math.cos(hRad);
    const gamma = (23 * (p2 + 0.305) * t) / (23 * p1 + 11 * t * hCos + 108 * t * hSin);
    const a = gamma * hCos;
    const b = gamma * hSin;
    const ra = (460 * p2 + 451 * a + 288 * b) / 1403;
    const ga = (460 * p2 - 891 * a - 261 * b) / 1403;
    const ba = (460 * p2 - 220 * a - 6300 * b) / 1403;
    const unadapt = (val) => {
      const base = Math.max(0, (27.13 * Math.abs(val)) / (400 - Math.abs(val)));
      return (val < 0 ? -1 : 1) * (100 / V.fl) * Math.pow(base, 1 / 0.42);
    };
    const rf = unadapt(ra) / V.rgbD[0];
    const gf = unadapt(ga) / V.rgbD[1];
    const bf = unadapt(ba) / V.rgbD[2];
    return [
      1.86206786 * rf - 1.01125463 * gf + 0.14918677 * bf,
      0.38752654 * rf + 0.62144744 * gf - 0.00897398 * bf,
      -0.0158415 * rf - 0.03412294 * gf + 1.04996444 * bf,
    ];
  }

  function rgbFromLstar(lstar) {
    const c = delinearized(yFromLstar(lstar));
    return [c, c, c];
  }

  function lstarFromRgb(r, g, b) {
    return lstarFromY(xyzFromRgb(r, g, b)[1]);
  }

  function findByJ(hue, chroma, tone) {
    let low = 0, high = 100, bestDist = 1000, best = null;
    while (high - low > 0.01) {
      const mid = (low + high) / 2;
      const xyz = xyzFromCam(hue, chroma, mid);
      const clipped = rgbFromXyz(xyz[0], xyz[1], xyz[2]);
      const clippedTone = lstarFromRgb(clipped[0], clipped[1], clipped[2]);
      const toneErr = Math.abs(tone - clippedTone);
      if (toneErr < 0.2 && inGamut(xyz[0], xyz[1], xyz[2])) {
        const backXyz = xyzFromRgb(clipped[0], clipped[1], clipped[2]);
        const back = camFromXyz(backXyz[0], backXyz[1], backXyz[2]);
        const hueErr = Math.abs(sanitizeDeg(back.hue - hue + 180) - 180);
        const chromaErr = Math.abs(back.chroma - chroma);
        const dist = toneErr + chromaErr * 0.1 + hueErr * 0.05;
        if (dist < bestDist && chromaErr < 1.0) {
          bestDist = dist;
          best = clipped;
        }
      }
      if (clippedTone < tone) low = mid;
      else high = mid;
    }
    return best;
  }

  function hexFromRgb(rgb) {
    return '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');
  }

  function rgbFromHex(hex) {
    const clean = String(hex || '#689794').replace('#', '').trim();
    const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean.padEnd(6, '0').slice(0, 6);
    const n = parseInt(full, 16);
    if (Number.isNaN(n)) return [104, 151, 148];
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function hctFromHex(hex) {
    const [r, g, b] = rgbFromHex(hex);
    const xyz = xyzFromRgb(r, g, b);
    const cam = camFromXyz(xyz[0], xyz[1], xyz[2]);
    return { hue: cam.hue, chroma: cam.chroma, tone: lstarFromY(xyz[1]) };
  }

  function hctToHex(hue, chroma, tone) {
    tone = clamp(tone, 0, 100);
    if (chroma < 0.0001 || tone < 0.0001 || tone > 99.9999) {
      return hexFromRgb(rgbFromLstar(tone));
    }
    hue = sanitizeDeg(hue);
    let low = 0, high = chroma, mid = chroma, answer = null;
    while (high - low >= 0.4) {
      const candidate = findByJ(hue, mid, tone);
      if (candidate) {
        answer = candidate;
        low = mid;
      } else {
        high = mid;
      }
      mid = (low + high) / 2;
    }
    return hexFromRgb(answer || rgbFromLstar(tone));
  }

  function materialScheme(seedHex, dark = true) {
    const seed = hctFromHex(seedHex);
    const p = (t) => hctToHex(seed.hue, Math.max(48, seed.chroma), t);
    const s = (t) => hctToHex(seed.hue, 16, t);
    const te = (t) => hctToHex(sanitizeDeg(seed.hue + 60), 24, t);
    const n = (t) => hctToHex(seed.hue, 6, t);
    const nv = (t) => hctToHex(seed.hue, 8, t);
    const e = (t) => hctToHex(25, 84, t);

    if (dark) {
      return {
        primary: p(80),
        onPrimary: p(20),
        primaryContainer: p(30),
        onPrimaryContainer: p(90),
        secondary: s(80),
        onSecondary: s(20),
        secondaryContainer: s(30),
        onSecondaryContainer: s(90),
        tertiary: te(80),
        onTertiary: te(20),
        tertiaryContainer: te(30),
        onTertiaryContainer: te(90),
        error: e(80),
        onError: e(20),
        errorContainer: e(30),
        onErrorContainer: e(90),
        surface: n(6),
        onSurface: n(90),
        surfaceVariant: nv(30),
        onSurfaceVariant: nv(80),
        outline: nv(60),
        outlineVariant: nv(30),
        surfaceContainerLowest: n(4),
        surfaceContainerLow: n(10),
        surfaceContainer: n(12),
        surfaceContainerHigh: n(17),
        surfaceContainerHighest: n(22),
        inverseSurface: n(90),
        inverseOnSurface: n(20),
        inversePrimary: p(40),
      };
    }

    return {
      primary: p(40),
      onPrimary: p(100),
      primaryContainer: p(90),
      onPrimaryContainer: p(10),
      secondary: s(40),
      onSecondary: s(100),
      secondaryContainer: s(90),
      onSecondaryContainer: s(10),
      tertiary: te(40),
      onTertiary: te(100),
      tertiaryContainer: te(90),
      onTertiaryContainer: te(10),
      error: e(40),
      onError: e(100),
      errorContainer: e(90),
      onErrorContainer: e(10),
      surface: n(98),
      onSurface: n(10),
      surfaceVariant: nv(90),
      onSurfaceVariant: nv(30),
      outline: nv(50),
      outlineVariant: nv(80),
      surfaceContainerLowest: n(100),
      surfaceContainerLow: n(96),
      surfaceContainer: n(94),
      surfaceContainerHigh: n(92),
      surfaceContainerHighest: n(90),
      inverseSurface: n(20),
      inverseOnSurface: n(95),
      inversePrimary: p(80),
    };
  }

  const api = { hctFromHex, hctToHex, materialScheme };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.MaterialHCT = api;
})(typeof window !== 'undefined' ? window : globalThis);
