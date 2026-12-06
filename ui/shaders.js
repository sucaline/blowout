// Lightweight WebGL1 fullscreen background shader engine based on the 21st.dev Shader Builder
// ("Waves", "Mesh Drift", "Silk / Verdant Swirl") with perceptual OKLab mixing and custom color palettes.
(function (root) {
  'use strict';

  const VERT = `attribute vec2 a_position;
void main() { gl_Position = vec4(a_position, 0.0, 1.0); }`;

  const COMMON_HEAD = `#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec3 u_colors[4];
uniform vec4 u_scene;     // res.xy, time, intensity
uniform vec4 u_params;    // scale, warp, drift, grain
#define u_res u_scene.xy
#define u_time u_scene.z
#define u_intensity u_scene.w
#define u_scale u_params.x
#define u_warp u_params.y
#define u_drift u_params.z
#define u_grain u_params.w

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}
float grainHash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(hash21(i), hash21(i + vec2(1.0, 0.0)), u.x),
    mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), u.x),
    u.y);
}
float fbm(vec2 p) {
  float v = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * noise(p);
    p = p * 2.03 + vec2(17.0, 9.2);
    a *= 0.5;
  }
  return v;
}
vec3 srgbToLinear(vec3 c) {
  return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c));
}
vec3 linearToSrgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
vec3 linToOklab(vec3 c) {
  float l = pow(max(0.4122214708 * c.r + 0.5363325363 * c.g + 0.0514459929 * c.b, 0.0), 1.0 / 3.0);
  float m = pow(max(0.2119034982 * c.r + 0.6806995451 * c.g + 0.1073969566 * c.b, 0.0), 1.0 / 3.0);
  float s = pow(max(0.0883024619 * c.r + 0.2817188376 * c.g + 0.6299787005 * c.b, 0.0), 1.0 / 3.0);
  return vec3(
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s);
}
vec3 oklabToLin(vec3 c) {
  float l = c.x + 0.3963377774 * c.y + 0.2158037573 * c.z;
  float m = c.x - 0.1055613458 * c.y - 0.0638541728 * c.z;
  float s = c.x - 0.0894841775 * c.y - 1.2914855480 * c.z;
  l = l * l * l; m = m * m * m; s = s * s * s;
  return vec3(
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s);
}
vec3 mixOklab(vec3 a, vec3 b, float t) {
  return clamp(linearToSrgb(oklabToLin(mix(linToOklab(srgbToLinear(a)), linToOklab(srgbToLinear(b)), t))), 0.0, 1.0);
}
vec3 palette(float x) {
  float f = clamp(x, 0.0, 1.0) * 3.0;
  vec3 c = mixOklab(u_colors[0], u_colors[1], smoothstep(0.0, 1.0, clamp(f, 0.0, 1.0)));
  c = mixOklab(c, u_colors[2], smoothstep(0.0, 1.0, clamp(f - 1.0, 0.0, 1.0)));
  c = mixOklab(c, u_colors[3], smoothstep(0.0, 1.0, clamp(f - 2.0, 0.0, 1.0)));
  return c;
}
`;

  const MODES = {
    waves: {
      params: [1.32, 0.16, 0.32, 0.045],
      speed: 0.45,
      intensity: 0.48,
      shade: `vec3 shade(vec2 uv, vec2 p, float t) {
        float y = uv.y
          + sin(uv.x * (3.0 + u_intensity * 8.0) + t * 0.8) * 0.09
          + (fbm(p * 2.0 + t * 0.12) - 0.5) * u_intensity * 0.62;
        return palette(y);
      }`,
    },
    mesh: {
      params: [1.15, 0.22, 0.28, 0.04],
      speed: 0.42,
      intensity: 0.55,
      shade: `vec3 shade(vec2 uv, vec2 p, float t) {
        vec3 acc = u_colors[0] * 0.28;
        float total = 0.28;
        for (int i = 0; i < 4; i++) {
          float fi = float(i);
          vec2 c = vec2(
            sin(t * (0.24 + fi * 0.08) + fi * 2.3 + 1.4),
            cos(t * (0.19 + fi * 0.09) + fi * 1.7)) * (0.42 + u_intensity * 0.34);
          float w = exp(-dot(p - c, p - c) * 4.4);
          acc += u_colors[i] * w;
          total += w;
        }
        return acc / total;
      }`,
    },
    silk: {
      params: [1.25, 0.12, 0.22, 0.04],
      speed: 0.36,
      intensity: 0.45,
      shade: `vec3 shade(vec2 uv, vec2 p, float t) {
        vec2 q = p * 1.45;
        float amp = 0.25 + u_intensity * 0.72;
        for (float i = 1.0; i < 5.0; i += 1.0) {
          q.x += amp / i * cos(i * 2.2 * q.y + t * 0.7 + 1.1);
          q.y += amp / i * cos(i * 1.6 * q.x + t * 0.55);
        }
        return palette(0.5 + 0.5 * sin(q.x + q.y));
      }`,
    },
  };

  const COMMON_MAIN = `
void main() {
  vec2 uv = gl_FragCoord.xy / u_res.xy;
  vec2 screenUv = uv;
  vec2 p = (gl_FragCoord.xy - 0.5 * u_res.xy) / min(u_res.x, u_res.y);
  p *= u_scale;
  p += u_drift * vec2(sin(u_time * 0.29), cos(u_time * 0.21));
  if (u_warp > 0.0) {
    p += u_warp * (vec2(fbm(p * 1.6 + 2.1), fbm(p * 1.6 + vec2(5.2, 1.3))) - 0.5);
  }
  vec3 col = shade(uv, p, u_time);
  float vd = length(screenUv - 0.5) * 1.41421356;
  col *= 1.0 - 0.42 * smoothstep(0.25, 1.05, vd);
  col += (grainHash(gl_FragCoord.xy + vec2(17.0, 31.0)) - 0.5) * u_grain;
  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}`;

  function rgb01(hex) {
    const clean = String(hex || '#689794').replace('#', '').trim();
    const full = clean.length === 3 ? clean.replace(/(.)/g, '$1$1') : clean.padEnd(6, '0').slice(0, 6);
    const n = parseInt(full, 16) || 0x689794;
    return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
  }

  // Build a calm, dark-mode-safe 4-stop palette from one user-selected hex color using HCT.
  function paletteFromHex(hex) {
    if (root.MaterialHCT) {
      const hct = root.MaterialHCT.hctFromHex(hex);
      const c = Math.max(24, Math.min(72, hct.chroma));
      const h2 = (hct.hue + 28) % 360;
      return [
        ...rgb01(root.MaterialHCT.hctToHex(hct.hue, 12, 6)),
        ...rgb01(root.MaterialHCT.hctToHex(hct.hue, c * 0.72, 16)),
        ...rgb01(root.MaterialHCT.hctToHex(h2, c * 0.88, 30)),
        ...rgb01(root.MaterialHCT.hctToHex(hct.hue, c, 46)),
      ];
    }
    const [r, g, b] = rgb01(hex);
    return [
      r * 0.08, g * 0.08, b * 0.09,
      r * 0.22, g * 0.22, b * 0.24,
      r * 0.48, g * 0.46, b * 0.52,
      r * 0.72, g * 0.72, b * 0.76,
    ];
  }

  function createShaderBg(canvas) {
    let gl = null;
    let vs = null;
    let buf = null;
    const programs = {};

    function ensureGl() {
      if (gl) return gl;
      gl = canvas.getContext('webgl', { antialias: false, depth: false, stencil: false, alpha: false, powerPreference: 'low-power' });
      if (!gl) return null;
      vs = gl.createShader(gl.VERTEX_SHADER);
      gl.shaderSource(vs, VERT);
      gl.compileShader(vs);
      buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      return gl;
    }

    function getProgram(name) {
      if (programs[name]) return programs[name];
      if (!ensureGl()) return null;
      const spec = MODES[name];
      if (!spec) return null;
      const fs = gl.createShader(gl.FRAGMENT_SHADER);
      gl.shaderSource(fs, COMMON_HEAD + spec.shade + COMMON_MAIN);
      gl.compileShader(fs);
      const prog = gl.createProgram();
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      const loc = {
        pos: gl.getAttribLocation(prog, 'a_position'),
        colors: gl.getUniformLocation(prog, 'u_colors'),
        scene: gl.getUniformLocation(prog, 'u_scene'),
        params: gl.getUniformLocation(prog, 'u_params'),
      };
      programs[name] = { prog, loc, spec };
      return programs[name];
    }

    let mode = 'off';
    let colorHex = '#689794';
    let colors = new Float32Array(paletteFromHex(colorHex));
    let bass = 0;
    let paused = false;
    let raf = 0;
    let simTime = 0;
    let lastTs = 0;

    function renderFrame(ts) {
      raf = 0;
      if (mode === 'off' || paused || document.hidden) return;
      // Cap shader updates to ~30fps for low GPU overhead while staying silky smooth
      if (lastTs && ts - lastTs < 30) {
        raf = requestAnimationFrame(renderFrame);
        return;
      }
      const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0.016;
      lastTs = ts;

      const entry = getProgram(mode);
      if (!entry) return;
      const { prog, loc, spec } = entry;

      // Render at half DPR (max 1.0x) — soft organic shaders look identical at 1/4th the GPU cost!
      const scale = Math.min(1, (window.devicePixelRatio || 1) * 0.65);
      const w = Math.max(2, Math.round(canvas.clientWidth * scale));
      const h = Math.max(2, Math.round(canvas.clientHeight * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      simTime += dt * (spec.speed + bass * 0.65);
      gl.viewport(0, 0, w, h);
      gl.useProgram(prog);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.enableVertexAttribArray(loc.pos);
      gl.vertexAttribPointer(loc.pos, 2, gl.FLOAT, false, 0, 0);
      gl.uniform3fv(loc.colors, colors);
      gl.uniform4f(loc.scene, w, h, simTime, spec.intensity + bass * 0.25);
      gl.uniform4f(loc.params, spec.params[0], spec.params[1], spec.params[2], spec.params[3]);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      raf = requestAnimationFrame(renderFrame);
    }

    function sync() {
      const active = mode !== 'off';
      canvas.hidden = !active;
      if (!active || paused || document.hidden) {
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        lastTs = 0;
        return;
      }
      if (!raf) raf = requestAnimationFrame(renderFrame);
    }

    document.addEventListener('visibilitychange', sync);

    return {
      set(nextMode, nextColor) {
        if (nextMode !== undefined) mode = MODES[nextMode] ? nextMode : 'off';
        if (nextColor) {
          colorHex = nextColor;
          colors = new Float32Array(paletteFromHex(colorHex));
        }
        sync();
      },
      setBass(v) { bass = v; },
      setPaused(p) { paused = Boolean(p); sync(); },
    };
  }

  root.createShaderBg = createShaderBg;
})(typeof window !== 'undefined' ? window : globalThis);
