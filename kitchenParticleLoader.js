/**
 * WebGL 3D Particle Sphere Renderer for Kitchen Portal Boot Sequence
 * Renders an aesthetic dual-hemisphere stardust sphere in pure black space
 * (warm amber/gold upper crown, alabaster silver lower pole, tranquil equator)
 * with an automatic HTML5 2D canvas projection fallback if WebGL is unavailable.
 */

const PARTICLE_COUNT_DEFAULT = 9200;
const PARTICLE_COUNT_REDUCED = 2600;

const VERTEX_SHADER_SRC = `
  attribute vec3 aPos;
  attribute vec3 aColor;
  attribute vec3 aSeed;

  uniform float uTime;
  uniform float uProgress;
  uniform float uIntro;
  uniform float uBurst;
  uniform float uPointScale;
  uniform float uAspect;

  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    float phase = aSeed.x;
    float sizeMul = aSeed.y;
    float twinkleSpd = aSeed.z;

    // Gentle Y rotation + subtle horizontal horizon breathing
    float rotY = uTime * 0.24 + uProgress * 0.9 + uBurst * 0.45;
    float rotX = 0.05 + sin(uTime * 0.35) * 0.03;

    float cy = cos(rotY);
    float sy = sin(rotY);
    float cx = cos(rotX);
    float sx = sin(rotX);

    // Subtle organic stardust shimmer while keeping clean spherical silhouette
    float shimmer = sin(uTime * 1.55 + phase) * 0.016;
    float introScale = mix(1.30, 1.0, uIntro);
    float burstScale = 1.0 + uBurst * (0.48 + 0.32 * fract(phase * 1.37));
    vec3 p = aPos * (introScale * burstScale + shimmer);

    // Rotate around Y first (keeps upper/lower hemisphere split horizontal), then tiny X tilt
    vec3 pY = vec3(p.x * cy - p.z * sy, p.y, p.x * sy + p.z * cy);
    vec3 pRot = vec3(pY.x, pY.y * cx - pY.z * sx, pY.y * sx + pY.z * cx);

    // Perspective projection filling stage majestically
    float camZ = 2.95;
    float zDist = camZ - pRot.z;
    float persp = 2.02 / max(0.65, zDist);

    vec2 proj = vec2(pRot.x * persp / uAspect, pRot.y * persp);
    gl_Position = vec4(proj, clamp((pRot.z + 1.5) * 0.25, -0.95, 0.95), 1.0);

    // Depth-attenuated crisp point size
    gl_PointSize = clamp(sizeMul * uPointScale * persp, 1.35, 9.0);

    // Polar luminescence & gentle twinkle
    float polarGlow = pow(clamp(abs(aPos.y), 0.0, 1.0), 0.65);
    float depthFade = smoothstep(-1.15, 1.05, pRot.z) * 0.52 + 0.48;
    float twinkle = 0.76 + 0.24 * sin(uTime * twinkleSpd + phase * 3.1);
    float progressLift = 0.85 + 0.15 * uProgress;

    vColor = aColor * (0.95 + 0.22 * polarGlow);
    vAlpha = clamp((0.24 + 0.62 * polarGlow) * depthFade * twinkle * progressLift * uIntro * (1.0 - uBurst * 0.96), 0.0, 0.88);
  }
`;

const FRAGMENT_SHADER_SRC = `
  precision mediump float;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 uv = gl_PointCoord - vec2(0.5);
    float d2 = dot(uv, uv);
    if (d2 > 0.25) discard;

    // Luminous pinpoint core + silky soft stardust halo
    float core = exp(-d2 * 13.5);
    float halo = smoothstep(0.25, 0.0, d2) * 0.55;
    float intensity = clamp(core + halo, 0.0, 1.0);

    gl_FragColor = vec4(vColor, vAlpha * intensity);
  }
`;

function generateSphereParticles(count) {
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const hemi = i % 2 === 0 ? 1 : -1;
    // Polar concentration: dense radiant poles fading gently into quiet equatorial horizon
    const polarBias = Math.pow(Math.random(), 0.48);
    const yUnit = hemi * (0.032 + 0.968 * polarBias);
    const ringR = Math.sqrt(Math.max(0, 1 - yUnit * yUnit));
    const theta = Math.random() * Math.PI * 2;

    // Subtle shell thickness & occasional delicate outer wisps
    const isWisp = Math.random() < 0.1;
    const rad = isWisp ? (1.0 + Math.random() * 0.13) : (0.955 + Math.random() * 0.07);

    const x = Math.cos(theta) * ringR * rad;
    const y = yUnit * rad;
    const z = Math.sin(theta) * ringR * rad;

    const i3 = i * 3;
    positions[i3] = x;
    positions[i3 + 1] = y;
    positions[i3 + 2] = z;

    const lat = Math.min(1, Math.abs(yUnit));
    if (hemi > 0) {
      // Upper hemisphere: deep olive-amber near horizon -> rich saffron gold -> warm peach-amber pole
      if (lat > 0.72) {
        const t = (lat - 0.72) / 0.28;
        colors[i3] = 0.98 + 0.02 * t;
        colors[i3 + 1] = 0.58 + 0.14 * t;
        colors[i3 + 2] = 0.18 + 0.16 * t;
      } else if (lat > 0.32) {
        const t = (lat - 0.32) / 0.40;
        colors[i3] = 0.80 + 0.18 * t;
        colors[i3 + 1] = 0.46 + 0.12 * t;
        colors[i3 + 2] = 0.10 + 0.08 * t;
      } else {
        const t = lat / 0.32;
        colors[i3] = 0.28 + 0.52 * t;
        colors[i3 + 1] = 0.32 + 0.14 * t;
        colors[i3 + 2] = 0.08 + 0.02 * t;
      }
    } else {
      // Lower hemisphere: slate mist near horizon -> pearl silver -> luminous alabaster pole
      if (lat > 0.72) {
        const t = (lat - 0.72) / 0.28;
        colors[i3] = 0.86 + 0.14 * t;
        colors[i3 + 1] = 0.88 + 0.12 * t;
        colors[i3 + 2] = 0.92 + 0.08 * t;
      } else if (lat > 0.32) {
        const t = (lat - 0.32) / 0.40;
        colors[i3] = 0.54 + 0.32 * t;
        colors[i3 + 1] = 0.57 + 0.31 * t;
        colors[i3 + 2] = 0.63 + 0.29 * t;
      } else {
        const t = lat / 0.32;
        colors[i3] = 0.28 + 0.26 * t;
        colors[i3 + 1] = 0.30 + 0.27 * t;
        colors[i3 + 2] = 0.36 + 0.27 * t;
      }
    }

    seeds[i3] = Math.random() * Math.PI * 2;
    seeds[i3 + 1] = isWisp ? (0.7 + Math.random() * 0.8) : (0.85 + Math.random() * 1.55);
    seeds[i3 + 2] = 0.7 + Math.random() * 1.65;
  }

  return { positions, colors, seeds };
}

function compileShader(gl, type, src) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, src);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

export function createKitchenParticleRenderer(canvas, { reducedMotion = false } = {}) {
  if (!canvas) return null;

  const count = reducedMotion ? PARTICLE_COUNT_REDUCED : PARTICLE_COUNT_DEFAULT;
  const { positions, colors, seeds } = generateSphereParticles(count);

  let gl = null;
  try {
    const ctxOpts = { alpha: true, antialias: true, powerPreference: 'high-performance', premultipliedAlpha: false };
    gl = canvas.getContext('webgl2', ctxOpts) || canvas.getContext('webgl', ctxOpts) || canvas.getContext('experimental-webgl', ctxOpts);
  } catch {
    gl = null;
  }

  let running = false;
  let rafId = null;
  let startTime = 0;
  let targetProgress = 0;
  let targetBurst = 0;
  let currentWidth = 300;
  let currentHeight = 300;
  let currentDpr = 1;

  // Shared resize helper
  function resize() {
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const w = Math.max(120, Math.round(rect.width || canvas.clientWidth || 320));
    const h = Math.max(120, Math.round(rect.height || canvas.clientHeight || 320));
    const dpr = Math.min(2, (typeof window !== 'undefined' && window.devicePixelRatio) ? window.devicePixelRatio : 1);
    currentWidth = w;
    currentHeight = h;
    currentDpr = dpr;
    const targetW = Math.round(w * dpr);
    const targetH = Math.round(h * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    if (gl) {
      gl.viewport(0, 0, targetW, targetH);
    }
  }

  // Try WebGL path first
  let glResources = null;
  if (gl) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
    const program = (vs && fs) ? gl.createProgram() : null;
    if (program) {
      gl.attachShader(program, vs);
      gl.attachShader(program, fs);
      gl.linkProgram(program);
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
        const posBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
        gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);

        const colBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, colBuf);
        gl.bufferData(gl.ARRAY_BUFFER, colors, gl.STATIC_DRAW);

        const seedBuf = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, seedBuf);
        gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);

        glResources = {
          program,
          vs,
          fs,
          posBuf,
          colBuf,
          seedBuf,
          aPos: gl.getAttribLocation(program, 'aPos'),
          aColor: gl.getAttribLocation(program, 'aColor'),
          aSeed: gl.getAttribLocation(program, 'aSeed'),
          uTime: gl.getUniformLocation(program, 'uTime'),
          uProgress: gl.getUniformLocation(program, 'uProgress'),
          uIntro: gl.getUniformLocation(program, 'uIntro'),
          uBurst: gl.getUniformLocation(program, 'uBurst'),
          uPointScale: gl.getUniformLocation(program, 'uPointScale'),
          uAspect: gl.getUniformLocation(program, 'uAspect')
        };
      } else {
        gl.deleteProgram(program);
        gl = null;
      }
    } else {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      gl = null;
    }
  }

  // Fallback 2D canvas context if WebGL is unavailable
  const ctx2d = (!glResources) ? canvas.getContext('2d') : null;

  function renderWebGL(elapsedSec, intro) {
    if (!gl || !glResources) return;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);
    gl.useProgram(glResources.program);

    gl.bindBuffer(gl.ARRAY_BUFFER, glResources.posBuf);
    gl.enableVertexAttribArray(glResources.aPos);
    gl.vertexAttribPointer(glResources.aPos, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, glResources.colBuf);
    gl.enableVertexAttribArray(glResources.aColor);
    gl.vertexAttribPointer(glResources.aColor, 3, gl.FLOAT, false, 0, 0);

    gl.bindBuffer(gl.ARRAY_BUFFER, glResources.seedBuf);
    gl.enableVertexAttribArray(glResources.aSeed);
    gl.vertexAttribPointer(glResources.aSeed, 3, gl.FLOAT, false, 0, 0);

    const minDim = Math.min(currentWidth, currentHeight);
    const pointScale = (minDim / 320) * 2.85 * currentDpr;

    gl.uniform1f(glResources.uTime, elapsedSec);
    gl.uniform1f(glResources.uProgress, targetProgress);
    gl.uniform1f(glResources.uIntro, intro);
    gl.uniform1f(glResources.uBurst, targetBurst);
    gl.uniform1f(glResources.uPointScale, pointScale);
    gl.uniform1f(glResources.uAspect, currentWidth / Math.max(1, currentHeight));

    gl.drawArrays(gl.POINTS, 0, count);
  }

  function renderFallback2D(elapsedSec, intro) {
    if (!ctx2d) return;
    const w = canvas.width;
    const h = canvas.height;
    ctx2d.clearRect(0, 0, w, h);
    ctx2d.globalCompositeOperation = 'lighter';

    const rotY = elapsedSec * 0.24 + targetProgress * 0.85 + targetBurst * 0.45;
    const rotX = 0.06 + Math.sin(elapsedSec * 0.35) * 0.035;
    const cy = Math.cos(rotY);
    const sy = Math.sin(rotY);
    const cx = Math.cos(rotX);
    const sx = Math.sin(rotX);
    const minDim = Math.min(w, h);
    const scale = minDim * 0.28;
    const halfW = w * 0.5;
    const halfH = h * 0.5;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const px = positions[i3];
      const py = positions[i3 + 1];
      const pz = positions[i3 + 2];
      const phase = seeds[i3];
      const sizeMul = seeds[i3 + 1];

      const introScale = 1.32 - 0.32 * intro;
      const burstScale = 1.0 + targetBurst * 0.55;
      const m = introScale * burstScale;
      const x = px * m;
      const y = py * m;
      const z = pz * m;

      const x1 = x * cy - z * sy;
      const z1 = x * sy + z * cy;
      const y2 = y * cx - z1 * sx;
      const z2 = y * sx + z1 * cx;

      const persp = 2.9 / Math.max(0.8, 3.15 - z2);
      const sx2d = halfW + x1 * persp * scale;
      const sy2d = halfH - y2 * persp * scale;

      const polarGlow = Math.pow(Math.min(1, Math.abs(py)), 0.72);
      const alpha = Math.max(0, Math.min(1, (0.18 + 0.82 * polarGlow) * intro * (1 - targetBurst * 0.95)));
      if (alpha < 0.02) continue;

      const r = Math.round(colors[i3] * 255);
      const g = Math.round(colors[i3 + 1] * 255);
      const b = Math.round(colors[i3 + 2] * 255);
      const radius = Math.max(0.7, sizeMul * 0.9 * persp * currentDpr * 0.55);

      ctx2d.fillStyle = `rgba(${r},${g},${b},${alpha.toFixed(3)})`;
      ctx2d.beginPath();
      ctx2d.arc(sx2d, sy2d, radius, 0, Math.PI * 2);
      ctx2d.fill();
    }
    ctx2d.globalCompositeOperation = 'source-over';
  }

  function frame(nowMs) {
    if (!running) return;
    if (!startTime) startTime = nowMs;
    const elapsedSec = reducedMotion ? 0 : (nowMs - startTime) * 0.001;
    const intro = reducedMotion ? 1 : Math.min(1, 1 - Math.pow(1 - Math.min(1, (nowMs - startTime) / 680), 3));

    if (glResources) {
      renderWebGL(elapsedSec, intro);
    } else if (ctx2d) {
      renderFallback2D(elapsedSec, intro);
    }

    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(frame);
    }
  }

  function handleWindowResize() {
    resize();
  }

  return {
    start() {
      resize();
      targetProgress = 0;
      targetBurst = 0;
      startTime = 0;
      if (running) return;
      running = true;
      if (typeof window !== 'undefined') {
        window.addEventListener('resize', handleWindowResize, { passive: true });
      }
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(frame);
      }
    },
    update({ progress = 0, burst = 0 } = {}) {
      targetProgress = Math.max(0, Math.min(1, Number(progress) || 0));
      targetBurst = Math.max(0, Math.min(1, Number(burst) || 0));
    },
    resize,
    stop() {
      running = false;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', handleWindowResize);
      }
    },
    destroy() {
      this.stop();
      if (gl && glResources) {
        try {
          gl.deleteBuffer(glResources.posBuf);
          gl.deleteBuffer(glResources.colBuf);
          gl.deleteBuffer(glResources.seedBuf);
          gl.deleteProgram(glResources.program);
          gl.deleteShader(glResources.vs);
          gl.deleteShader(glResources.fs);
        } catch {}
        glResources = null;
      }
    }
  };
}
