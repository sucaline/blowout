/* Falling snow overlay with real surface accumulation and smooth cursor wiping.
 * - Gathers crisp frosty snow along the top rims of visible UI panels, cards, pills, and inputs
 * - Follows rounded border-radius corners cleanly and stays locked during scroll/resize
 * - Moving your cursor parts falling flakes gently and wipes gathered snow into tumbling powder
 * - Auto-pauses when disabled, window hidden, or in Calm mode
 */
(() => {
  const STEP = 3;         // horizontal heightmap bucket width (px)
  const BRUSH_R = 28;     // cursor wipe radius (px)
  const WAKE_R = 48;      // falling-flake cursor air-wake radius (px)

  const SURFACE_SELECTORS = [
    '.stage',
    '.panel',
    '.address-field',
    '.rack-pill',
    '.link-badge',
    '.circle-btn',
    '.source-pill',
    '.art',
    '.card',
    '.meter',
    '.pill-btn',
    '.ghost-pill',
    '.btn',
    '.now-buttons .round-big',
    '.brand-mark',
    '.ytm-card',
    '.ytm-mini',
    '.ytm-signin-card',
    '.ytm-tab',
    '.ytm-search-box',
    '.ytm-pl-art',
    '.yt-card',
    '.yt-mini',
    '.yt-tab',
    '.yt-search-box',
    '.yt-info-card',
    '.yt-upnext-card',
  ].join(',');

  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

  window.createSnowOverlay = function createSnowOverlay(canvas) {
    if (!canvas) return null;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) return null;

    let enabled = false;
    let paused = false;
    let raf = 0;
    let lastTs = 0;
    let lastScan = 0;
    let width = 0;
    let height = 0;

    let flakes = [];
    let powder = []; // wiped-off snow particles that tumble and can re-land below!
    let surfaces = [];
    const surfaceStore = new WeakMap(); // el -> { bins: Float32Array, caps: Float32Array, seed: number, hasSnow: bool }

    // Generate an organic uneven max-depth profile (gentle natural drifts & dips, never a flat bar)
    function makeCapProfile(count, baseDepth, seed) {
      const caps = new Float32Array(count);
      const p1 = seed * 6.283;
      const p2 = seed * 17.13 + 1.4;
      const p3 = seed * 31.7 + 2.9;
      for (let i = 0; i < count; i++) {
        const u = count > 1 ? i / (count - 1) : 0.5;
        // Layered low + mid frequency waves for natural drifting snowbanks
        const wave =
          Math.sin(u * Math.PI * (2.2 + (seed % 1) * 1.8) + p1) * 0.28 +
          Math.sin(u * Math.PI * 5.7 + p2) * 0.17 +
          Math.cos(u * Math.PI * 11.3 + p3) * 0.09;
        // Smooth zero-taper at left/right corners so snow never forms vertical cliffs or spikes at edges
        const edge = Math.min(1, (i + 0.35) / 4.2, (count - 0.65 - i) / 4.2);
        const factor = clamp(0.95 + wave, 0.42, 1.45);
        caps[i] = Math.max(0.35, baseDepth * factor * edge);
      }
      return caps;
    }

    // Frame-synced cursor state (eliminates bursty pointermove delta spikes)
    const cursor = {
      inside: false,
      x: -9999,
      y: -9999,
      lastX: -9999,
      lastY: -9999,
      vx: 0,
      vy: 0,
      speed: 0,
    };

    function spawnFlake(randomY = false) {
      const r = 0.85 + Math.random() * 1.45;
      return {
        x: Math.random() * Math.max(width, 1),
        y: randomY ? Math.random() * Math.max(height, 1) : -4 - Math.random() * 28,
        r,
        baseVy: 0.45 + r * 0.34 + Math.random() * 0.22,
        vx: 0,
        vy: 0.45 + r * 0.34,
        phase: Math.random() * Math.PI * 2,
        swayFreq: 0.65 + Math.random() * 0.65,
        swayAmp: 0.14 + Math.random() * 0.24,
        alpha: 0.42 + Math.random() * 0.52,
        // Per-flake settle roll so snow lands evenly across top AND lower surfaces
        landRoll: Math.random(),
      };
    }

    function ensureFlakes() {
      const target = clamp(Math.round((width * height) / 7200), 110, 220);
      while (flakes.length < target) flakes.push(spawnFlake(true));
      if (flakes.length > target) flakes.length = target;
    }

    function resize() {
      const w = Math.max(1, window.innerWidth);
      const h = Math.max(1, window.innerHeight);
      if (w !== width || h !== height) {
        width = w;
        height = h;
        canvas.width = w;
        canvas.height = h;
        ensureFlakes();
      }
      scanSurfaces(true);
    }

    // Compute subtle downward Y-offset along rounded top-left / top-right corners
    function cornerY(surf, x) {
      const r = surf.radius;
      if (r <= 1) return surf.top;
      const dl = x - surf.boxLeft;
      if (dl < r) {
        const dx = r - Math.max(0, dl);
        return surf.top + (r - Math.sqrt(Math.max(0, r * r - dx * dx)));
      }
      const dr = surf.boxRight - x;
      if (dr < r) {
        const dx = r - Math.max(0, dr);
        return surf.top + (r - Math.sqrt(Math.max(0, r * r - dx * dx)));
      }
      return surf.top;
    }

    function scanSurfaces(force = false) {
      const now = performance.now();
      if (!force && now - lastScan < 1200) return;
      lastScan = now;

      const nodes = document.querySelectorAll(SURFACE_SELECTORS);
      const next = [];
      const seenRects = [];

      for (let i = 0; i < nodes.length; i++) {
        const el = nodes[i];
        const r = el.getBoundingClientRect();
        if (r.width < 22 || r.height < 14) continue;
        if (r.top < 2 || r.top > height - 4 || r.right <= 2 || r.left >= width - 2) continue;

        const cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) < 0.15) continue;

        // Skip elements clipped outside a scrolled container (Settings cards, Lyrics, YTM scroll area)
        const scrollParent = el.closest('.pane-settings, .lyrics, .ytm-body, .yt-body');
        if (scrollParent) {
          const sr = scrollParent.getBoundingClientRect();
          if (r.top < sr.top + 8 || r.top > sr.bottom - 4) continue;
        }

        // Deduplicate nearly identical top rims (e.g., nested wrapper at exact same top/left)
        let dup = false;
        for (let k = 0; k < seenRects.length; k++) {
          const o = seenRects[k];
          if (Math.abs(o.top - r.top) < 3 && Math.abs(o.left - r.left) < 4 && Math.abs(o.right - r.right) < 4) {
            dup = true;
            break;
          }
        }
        if (dup) continue;
        seenRects.push(r);

        const rawRadius = parseFloat(cs.borderTopLeftRadius) || 0;
        const radius = Math.min(rawRadius, r.width * 0.4, r.height * 0.5, 24);
        // Keep snow neatly inside the curved shoulders of rounded corners
        const inset = Math.min(radius * 0.32, r.width * 0.16);
        const left = r.left + inset;
        const right = r.right - inset;
        const span = right - left;
        if (span < 12) continue;

        const count = Math.max(4, Math.ceil(span / STEP));
        const maxDepth = r.width >= 220 ? 6.8 : r.width >= 90 ? 5.2 : 4.0;
        // Larger top-level panels let some flakes pass through so inner cards & pills also get snow
        const catchProb = r.width >= 300 ? 0.48 : 0.78;

        let stored = surfaceStore.get(el);
        if (!stored || Math.abs(stored.bins.length - count) > 2) {
          const seed = stored ? stored.seed : Math.random() * 100;
          const bins = new Float32Array(count);
          const caps = makeCapProfile(count, maxDepth, seed);
          if (stored && stored.hasSnow) {
            const old = stored.bins;
            for (let b = 0; b < count; b++) {
              const idx = Math.min(old.length - 1, Math.floor((b / count) * old.length));
              bins[b] = Math.min(caps[b], old[idx]);
            }
          }
          stored = { bins, caps, seed, hasSnow: stored ? stored.hasSnow : false };
          surfaceStore.set(el, stored);
        }

        next.push({
          el,
          boxLeft: r.left,
          boxRight: r.right,
          left,
          right,
          top: r.top,
          radius,
          maxDepth,
          catchProb,
          bins: stored.bins,
          caps: stored.caps,
          store: stored,
        });
      }

      // Sort top-to-bottom so upper surfaces intercept first
      next.sort((a, b) => a.top - b.top);
      surfaces = next;
    }

    function spawnEdgeSpill(surf, dir) {
      if (powder.length >= 130) return;
      const edgeX = dir < 0 ? surf.left - 1 : surf.right + 1;
      const edgeY = cornerY(surf, dir < 0 ? surf.left : surf.right);
      powder.push({
        x: edgeX + dir * Math.random() * 2,
        y: edgeY + Math.random() * 1.5,
        vx: dir * (0.35 + Math.random() * 0.75),
        vy: 0.25 + Math.random() * 0.45,
        r: 0.85 + Math.random() * 1.1,
        life: 0.95,
        decay: 0.011 + Math.random() * 0.012,
        canReland: true,
        fromSurf: surf,
      });
    }

    function depositSnow(surf, x, amount) {
      const bins = surf.bins;
      const caps = surf.caps;
      const n = bins.length;
      const idx = Math.floor((x - surf.left) / STEP);
      if (idx < 0 || idx >= n) return;

      // Drop snow with a narrow organic center so uneven hills form naturally
      bins[idx] += amount * (0.75 + Math.random() * 0.5);
      if (idx > 0) bins[idx - 1] += amount * 0.25;
      if (idx + 1 < n) bins[idx + 1] += amount * 0.25;

      // Cascade sideways whenever a pile exceeds its uneven local cap OR gets steeper than repose angle
      const SLOPE_MAX = 0.78;
      const lo = Math.max(0, idx - 10);
      const hi = Math.min(n - 1, idx + 10);
      for (let pass = 0; pass < 4; pass++) {
        for (let j = lo; j <= hi; j++) {
          // 1. Overflow above the local uneven drift height slides outward to lower sides
          if (bins[j] > caps[j]) {
            const overflow = bins[j] - caps[j];
            bins[j] = caps[j];
            const leftSpace = j > 0 ? Math.max(0, caps[j - 1] - bins[j - 1]) : 0;
            const rightSpace = j + 1 < n ? Math.max(0, caps[j + 1] - bins[j + 1]) : 0;

            if (leftSpace + rightSpace > 0.05) {
              const totalSpace = leftSpace + rightSpace;
              const give = Math.min(overflow, totalSpace);
              if (j > 0) bins[j - 1] += give * (leftSpace / totalSpace);
              if (j + 1 < n) bins[j + 1] += give * (rightSpace / totalSpace);
              const leftover = overflow - give;
              if (leftover > 0.18 && (j <= 3 || j >= n - 4)) {
                spawnEdgeSpill(surf, j < n * 0.5 ? -1 : 1);
              }
            } else {
              // Both neighbors are full: spill off the nearer edge instead of stacking a spike!
              const dir = j < n * 0.5 ? -1 : 1;
              if (overflow > 0.16) spawnEdgeSpill(surf, dir);
            }
          }

          // 2. Angle-of-repose slumping so steep mounds slope down smoothly to left/right
          if (j > 0) {
            const diffL = bins[j] - bins[j - 1];
            if (diffL > SLOPE_MAX) {
              const move = Math.min((diffL - SLOPE_MAX) * 0.4, Math.max(0, caps[j - 1] - bins[j - 1]));
              bins[j] -= move;
              bins[j - 1] += move;
            }
          }
          if (j + 1 < n) {
            const diffR = bins[j] - bins[j + 1];
            if (diffR > SLOPE_MAX) {
              const move = Math.min((diffR - SLOPE_MAX) * 0.4, Math.max(0, caps[j + 1] - bins[j + 1]));
              bins[j] -= move;
              bins[j + 1] += move;
            }
          }
        }
      }

      // Hard invariant: no bucket can EVER exceed its local cap (prevents edge spikes completely)
      for (let j = Math.max(0, lo - 1); j <= Math.min(n - 1, hi + 1); j++) {
        if (bins[j] > caps[j]) {
          const excess = bins[j] - caps[j];
          bins[j] = caps[j];
          if (excess > 0.15 && (j <= 3 || j >= n - 4)) {
            spawnEdgeSpill(surf, j < n * 0.5 ? -1 : 1);
          }
        }
      }

      surf.store.hasSnow = true;
    }

    function spawnPowder(x, y, vx, vy, fromSurf = null) {
      if (powder.length >= 160) return;
      const pushX = clamp(vx * 0.34, -4.2, 4.2) + (Math.random() - 0.5) * 1.1;
      const pushY = clamp(vy * 0.22, -3.2, 1.4) - 0.5 - Math.random() * 0.7;
      powder.push({
        x: x + (Math.random() - 0.5) * 4,
        y: y - Math.random() * 2,
        vx: pushX,
        vy: pushY,
        r: 0.95 + Math.random() * 1.35,
        life: 1,
        decay: 0.008 + Math.random() * 0.01,
        canReland: true,
        fromSurf,
      });
    }

    function wipeSegment(x0, y0, x1, y1, vx, vy) {
      if (!surfaces.length) return;
      const dist = Math.hypot(x1 - x0, y1 - y0);
      const steps = clamp(Math.ceil(dist / 10), 1, 8);
      const rSq = BRUSH_R * BRUSH_R;
      const pushDir = Math.abs(vx) > 0.2 ? (vx > 0 ? 1 : -1) : 0;
      const flickUp = vy < -2.4;

      for (let st = 1; st <= steps; st++) {
        const t = st / steps;
        const cx = x0 + (x1 - x0) * t;
        const cy = y0 + (y1 - y0) * t;

        for (let s = 0; s < surfaces.length; s++) {
          const surf = surfaces[s];
          if (!surf.store.hasSnow) continue;
          const dy = cy - surf.top;
          if (dy < -BRUSH_R - surf.maxDepth || dy > BRUSH_R) continue;
          if (cx + BRUSH_R < surf.left || cx - BRUSH_R > surf.right) continue;

          const bins = surf.bins;
          const caps = surf.caps;
          const n = bins.length;
          const bStart = Math.max(0, Math.floor((cx - BRUSH_R - surf.left) / STEP));
          const bEnd = Math.min(n - 1, Math.ceil((cx + BRUSH_R - surf.left) / STEP));
          let moved = 0;
          let pushedMass = 0;

          for (let i = bStart; i <= bEnd; i++) {
            const cur = bins[i];
            if (cur <= 0.05) continue;
            const bx = surf.left + (i + 0.5) * STEP;
            const by = cornerY(surf, bx) - cur * 0.5;
            const dx = bx - cx;
            const ddy = by - cy;
            const d2 = dx * dx + ddy * ddy;
            if (d2 >= rSq) continue;

            const norm = 1 - Math.sqrt(d2) / BRUSH_R;
            const take = cur * Math.min(1, norm * 1.45);
            bins[i] = cur - take < 0.08 ? 0 : cur - take;
            moved += take;

            if (flickUp) {
              // Flicking upward tosses real snow into the air so it arcs and lands again
              if (take > 0.18) spawnPowder(bx, by, vx, vy, surf);
            } else {
              // Plow snow sideways with the cursor instead of erasing it
              pushedMass += take;
              if (take > 0.35 && Math.random() < 0.3) {
                spawnPowder(bx, by, vx, vy, surf);
              }
            }
          }

          // Deposit plowed snow right ahead of the cursor (or spill it off the card edge!)
          if (pushedMass > 0.05) {
            const dir = pushDir !== 0 ? pushDir : (cx < (surf.left + surf.right) * 0.5 ? -1 : 1);
            const frontIdx = dir > 0 ? bEnd + 1 : bStart - 1;
            const maxPlowCap = (j) => Math.min(surf.maxDepth * 1.65, caps[j] * 1.35 + 1.2);
            let rem = pushedMass * 0.92;

            // Spread the bulldozed snow mound across the leading edge ahead of the cursor
            for (let k = 0; k < 5 && rem > 0.05; k++) {
              const j = frontIdx + dir * k;
              if (j < 0 || j >= n) {
                // Reached the end of the surface: spill the plowed snow right off the side!
                const spills = clamp(Math.ceil(rem / 1.1), 1, 5);
                for (let sp = 0; sp < spills; sp++) {
                  const ex = dir < 0 ? surf.left - 1 : surf.right + 1;
                  const ey = cornerY(surf, dir < 0 ? surf.left : surf.right);
                  spawnPowder(ex, ey, vx * 1.1 + dir * 1.2, vy * 0.6 - 0.3, surf);
                }
                rem = 0;
                break;
              }
              const capJ = maxPlowCap(j);
              const room = Math.max(0, capJ - bins[j]);
              const put = Math.min(rem * (k === 0 ? 0.5 : 0.65), room);
              bins[j] += put;
              rem -= put;
            }
            // Any extra snow that didn't fit tumbles over the pile as real snow crumbs
            if (rem > 0.25) {
              const tipIdx = clamp(frontIdx, 0, n - 1);
              const tx = surf.left + (tipIdx + 0.5) * STEP;
              const ty = cornerY(surf, tx) - bins[tipIdx];
              spawnPowder(tx, ty, vx + dir * 1.4, vy - 0.6, surf);
            }
          }

          if (moved > 0) {
            // Smoothly relax the plowed snowbank so it stays organic and never forms vertical spikes
            const rLo = Math.max(1, bStart - 6);
            const rHi = Math.min(n - 2, bEnd + 6);
            for (let pass = 0; pass < 2; pass++) {
              for (let i = rLo; i <= rHi; i++) {
                const dl = bins[i] - bins[i - 1];
                if (dl > 1.05) { const m = (dl - 1.05) * 0.38; bins[i] -= m; bins[i - 1] += m; }
                const dr = bins[i] - bins[i + 1];
                if (dr > 1.05) { const m = (dr - 1.05) * 0.38; bins[i] -= m; bins[i + 1] += m; }
              }
            }
            // Keep corners cleanly tapered
            bins[0] = Math.min(bins[0], caps[0]);
            bins[n - 1] = Math.min(bins[n - 1], caps[n - 1]);

            let any = false;
            for (let i = 0; i < n; i++) {
              if (bins[i] > 0.08) { any = true; break; }
            }
            surf.store.hasSnow = any;
          }
        }
      }
    }

    function drawSurfaceSnow(surf) {
      if (!surf.store.hasSnow) return;
      const bins = surf.bins;
      const n = bins.length;

      let i = 0;
      while (i < n) {
        while (i < n && bins[i] <= 0.1) i++;
        if (i >= n) break;
        const start = i;
        while (i < n && bins[i] > 0.1) i++;
        const end = i - 1;

        const x0 = surf.left + start * STEP;
        const xEnd = surf.left + (end + 1) * STEP;
        const baseStart = cornerY(surf, x0) + 0.8;
        const baseEnd = cornerY(surf, xEnd) + 0.8;

        // Filled snow cap hugging the surface top edge (and rounded corners!)
        ctx.beginPath();
        ctx.moveTo(x0, baseStart);
        for (let b = start; b <= end; b++) {
          const x = surf.left + (b + 0.5) * STEP;
          const y = cornerY(surf, x) + 0.8 - bins[b];
          if (b === start) {
            ctx.quadraticCurveTo(x0, y, x, y);
          } else {
            const px = surf.left + (b - 0.5) * STEP;
            const py = cornerY(surf, px) + 0.8 - bins[b - 1];
            ctx.quadraticCurveTo(px, py, (px + x) * 0.5, (py + y) * 0.5);
          }
        }
        const lastX = surf.left + (end + 0.5) * STEP;
        const lastY = cornerY(surf, lastX) + 0.8 - bins[end];
        ctx.quadraticCurveTo(xEnd, lastY, xEnd, baseEnd);
        // Trace back along the curved bottom edge so it hugs border-radius
        for (let b = end; b >= start; b--) {
          const x = surf.left + (b + 0.5) * STEP;
          ctx.lineTo(x, cornerY(surf, x) + 0.8);
        }
        ctx.closePath();

        ctx.fillStyle = 'rgba(232, 240, 250, 0.86)';
        ctx.fill();

        // Crisp white icy crest highlight
        ctx.beginPath();
        ctx.moveTo(x0 + 0.5, baseStart - bins[start] * 0.55);
        for (let b = start; b <= end; b++) {
          const x = surf.left + (b + 0.5) * STEP;
          const y = cornerY(surf, x) + 0.8 - bins[b];
          if (b === start) ctx.lineTo(x, y);
          else {
            const px = surf.left + (b - 0.5) * STEP;
            const py = cornerY(surf, px) + 0.8 - bins[b - 1];
            ctx.quadraticCurveTo(px, py, (px + x) * 0.5, (py + y) * 0.5);
          }
        }
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }

    const ALPHA_STYLES = [
      'rgba(242, 246, 255, 0.50)',
      'rgba(242, 246, 255, 0.72)',
      'rgba(242, 246, 255, 0.92)',
    ];
    const buckets = [[], [], []];

    function step(now) {
      raf = 0;
      if (!enabled || paused || document.hidden) return;
      raf = requestAnimationFrame(step);

      // Run at the display's native refresh rate (60Hz / 120Hz / 144Hz / 240Hz+) with dt-normalized physics
      const dt = lastTs ? clamp((now - lastTs) / 16.667, 0.05, 2.5) : 1;
      lastTs = now;

      scanSurfaces(false);

      // Update smooth per-frame cursor velocity & wipe any touched surface snow
      if (cursor.inside) {
        if (cursor.lastX < -5000) {
          cursor.lastX = cursor.x;
          cursor.lastY = cursor.y;
        }
        const rawVx = (cursor.x - cursor.lastX) / dt;
        const rawVy = (cursor.y - cursor.lastY) / dt;
        const cKeep = Math.pow(0.45, dt);
        cursor.vx = cursor.vx * cKeep + clamp(rawVx, -18, 18) * (1 - cKeep);
        cursor.vy = cursor.vy * cKeep + clamp(rawVy, -18, 18) * (1 - cKeep);
        cursor.speed = Math.hypot(cursor.vx, cursor.vy);

        if (cursor.speed > 0.35) {
          wipeSegment(cursor.lastX, cursor.lastY, cursor.x, cursor.y, cursor.vx, cursor.vy);
        }
        cursor.lastX = cursor.x;
        cursor.lastY = cursor.y;
      } else {
        const outDamp = Math.pow(0.7, dt);
        cursor.vx *= outDamp;
        cursor.vy *= outDamp;
        cursor.speed = 0;
      }

      ctx.clearRect(0, 0, width, height);
      const timeSec = now * 0.001;
      const wakeActive = cursor.inside && cursor.speed > 0.6;
      const wakeRSq = WAKE_R * WAKE_R;

      // 1. Update & batch-draw falling snowflakes (3 fill calls instead of 200+)
      buckets[0].length = 0;
      buckets[1].length = 0;
      buckets[2].length = 0;
      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        const prevY = f.y;

        // Smooth air wake around moving cursor (parts flakes gently, never flings them)
        if (wakeActive) {
          const dx = f.x - cursor.x;
          const dy = f.y - cursor.y;
          const d2 = dx * dx + dy * dy;
          if (d2 < wakeRSq && d2 > 0.5) {
            const d = Math.sqrt(d2);
            const falloff = (1 - d / WAKE_R) * (1 - d / WAKE_R);
            const push = Math.min(1, cursor.speed / 12) * falloff;
            // Gentle radial parting + slight drag in cursor direction (scaled by dt)
            f.vx += ((dx / d) * 0.42 + cursor.vx * 0.045) * push * dt;
            f.vy += ((dy / d) * 0.22 + cursor.vy * 0.03) * push * dt;
          }
        }

        // Clamp and damp back to calm snowfall velocity
        f.vx = clamp(f.vx, -2.6, 2.6) * Math.pow(0.92, dt);
        f.vy = clamp(f.vy, -1.2, 2.8);
        f.vy += (f.baseVy - f.vy) * (1 - Math.pow(0.92, dt));

        const sway = Math.sin(timeSec * f.swayFreq + f.phase) * f.swayAmp;
        f.x += (f.vx + sway) * dt;
        f.y += f.vy * dt;

        // Check surface landing (only while descending)
        let landed = false;
        if (f.vy > 0 && surfaces.length) {
          for (let s = 0; s < surfaces.length; s++) {
            const surf = surfaces[s];
            if (f.x < surf.left || f.x > surf.right) continue;
            const rimY = cornerY(surf, f.x);
            if (prevY <= rimY + 2 && f.y >= rimY - 1) {
              // Use per-flake roll against surface catch probability so lower cards also gather snow
              if (f.landRoll < surf.catchProb) {
                depositSnow(surf, f.x, 1.45 + f.r * 0.65);
                landed = true;
                break;
              }
              // Reroll once passed so it can catch on a lower surface
              f.landRoll = Math.random();
            }
          }
        }

        if (landed || f.y > height + 6) {
          flakes[i] = spawnFlake(false);
          continue;
        }
        if (f.x < -8) f.x = width + 6;
        else if (f.x > width + 8) f.x = -6;

        const tier = f.alpha < 0.6 ? 0 : f.alpha < 0.8 ? 1 : 2;
        buckets[tier].push(f);
      }
      for (let t = 0; t < 3; t++) {
        const list = buckets[t];
        if (!list.length) continue;
        ctx.fillStyle = ALPHA_STYLES[t];
        ctx.beginPath();
        for (let i = 0; i < list.length; i++) {
          const f = list[i];
          ctx.moveTo(f.x + f.r, f.y);
          ctx.arc(f.x, f.y, f.r, 0, Math.PI * 2);
        }
        ctx.fill();
      }

      // 2. Draw gathered snow caps on UI surfaces
      for (let s = 0; s < surfaces.length; s++) {
        drawSurfaceSnow(surfaces[s]);
      }

      // 3. Update & draw brushed-off snow powder + edge-spill snow (can re-land on surfaces below!)
      for (let i = powder.length - 1; i >= 0; i--) {
        const p = powder[i];
        const prevY = p.y;
        p.vx *= Math.pow(0.94, dt);
        p.vy = Math.min(2.4, p.vy + 0.055 * dt);
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.life -= p.decay * dt;

        // Spilled snow tumbling off an upper card can catch on a lower surface
        if (p.canReland && p.vy > 0 && surfaces.length) {
          let relanded = false;
          for (let s = 0; s < surfaces.length; s++) {
            const surf = surfaces[s];
            if (surf === p.fromSurf) continue;
            if (p.x < surf.left || p.x > surf.right) continue;
            const rimY = cornerY(surf, p.x);
            if (prevY <= rimY + 2 && p.y >= rimY - 1) {
              depositSnow(surf, p.x, 0.9 + p.r * 0.4);
              relanded = true;
              break;
            }
          }
          if (relanded) {
            powder.splice(i, 1);
            continue;
          }
        }

        if (p.life <= 0 || p.y > height + 8) {
          powder.splice(i, 1);
          continue;
        }
        ctx.fillStyle = `rgba(244, 248, 255, ${(p.life * 0.85).toFixed(2)})`;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    function onPointerMove(e) {
      cursor.inside = true;
      cursor.x = e.clientX;
      cursor.y = e.clientY;
    }

    function onPointerLeave() {
      cursor.inside = false;
      cursor.lastX = -9999;
      cursor.lastY = -9999;
    }

    function syncLoop() {
      const shouldRun = enabled && !paused && !document.hidden;
      canvas.hidden = !shouldRun;
      if (shouldRun && !raf) {
        resize();
        lastTs = 0;
        raf = requestAnimationFrame(step);
      } else if (!shouldRun && raf) {
        cancelAnimationFrame(raf);
        raf = 0;
        ctx.clearRect(0, 0, width, height);
      }
    }

    let scrollScanRaf = 0;
    let lastScrollScan = 0;
    function scheduleScrollScan() {
      if (!enabled || paused || scrollScanRaf) return;
      scrollScanRaf = requestAnimationFrame(() => {
        scrollScanRaf = 0;
        const now = performance.now();
        if (now - lastScrollScan < 80) return;
        lastScrollScan = now;
        if (enabled && !paused) scanSurfaces(true);
      });
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerleave', onPointerLeave, { passive: true });
    window.addEventListener('blur', onPointerLeave, { passive: true });
    window.addEventListener('resize', () => { if (enabled) resize(); }, { passive: true });
    window.addEventListener('scroll', scheduleScrollScan, { passive: true, capture: true });
    document.addEventListener('visibilitychange', syncLoop);

    return {
      setEnabled(on) {
        enabled = Boolean(on);
        if (!enabled) {
          powder.length = 0;
          surfaces = [];
        }
        syncLoop();
      },
      setPaused(p) {
        paused = Boolean(p);
        syncLoop();
      },
      rescan() {
        if (enabled && !paused) scanSurfaces(true);
      },
    };
  };
})();
