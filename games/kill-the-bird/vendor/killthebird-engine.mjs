// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Game.ts
import {
  NeutralToneMapping,
  PCFShadowMap,
  Raycaster,
  Scene,
  Vector2 as Vector22,
  Vector3 as Vector37,
  WebGLRenderer
} from "three";

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/AdaptiveResolution.ts
var ADAPTIVE_DEFAULTS = {
  step: 0.1,
  slowMs: 20,
  fastMs: 18,
  windowMs: 1e3,
  slowWindows: 2,
  fastWindows: 5,
  warmupMs: 2e3,
  settleMs: 500,
  spikeMs: 100,
  maxFrameMs: 1e3,
  failWindowMs: 1e4,
  lockoutMs: 15e3,
  fillShare: 0.3,
  uselessSteps: 3,
  tolerance: 0.1,
  giveUpMs: 3e4,
  maxBackoff: 4
};
var MIN_PIXEL_RATIO = 0.75;
function minScaleFor(basePixelRatio) {
  if (basePixelRatio <= MIN_PIXEL_RATIO) return 1;
  return Math.max(MIN_PIXEL_RATIO, basePixelRatio * 0.5) / basePixelRatio;
}
var AdaptiveResolution = class {
  s;
  /** Available scales, index 0 = full resolution. */
  levels = [1];
  level = 0;
  /** Measured frame time; the controller's clock for lockouts and pauses. */
  clock = 0;
  ignoreMs;
  wasActive = false;
  winTime = 0;
  winFrames = 0;
  spikeTime = 0;
  spikes = 0;
  /** Mean frame times of the last completed windows since the last change. */
  windows = [];
  /** Consecutive fast windows since the last change. */
  fastRun = 0;
  upAt = -Infinity;
  /** Per level: how often stepping up to it failed, and until when it is locked out. */
  lockouts = /* @__PURE__ */ new Map();
  /** The current series of steps down (to check that they help). */
  descent = null;
  giveUps = 0;
  pausedUntil = 0;
  /** `basePixelRatio`: devicePixelRatio capped by maxPixelRatio. */
  constructor(basePixelRatio, settings = {}) {
    this.s = { ...ADAPTIVE_DEFAULTS, ...settings };
    this.ignoreMs = this.s.warmupMs;
    const min = minScaleFor(basePixelRatio);
    while (this.levels[this.levels.length - 1] > min + 1e-6) {
      const next = 1 - this.levels.length * this.s.step;
      this.levels.push(Math.max(min, Math.round(next * 1e3) / 1e3));
    }
  }
  /** Factor for the base pixel ratio, 1 = full resolution. */
  get scale() {
    return this.levels[this.level] ?? 1;
  }
  /** Restarts the warm-up, e.g. after a resize or when the tab becomes visible again. */
  reset() {
    this.ignoreMs = this.s.warmupMs;
    this.descent = null;
    this.clearWindows();
  }
  /**
   * Feeds the time since the previous frame. `active` is false while frames are
   * not representative (loading, paused). Returns true when the scale changed.
   */
  update(dtMs, active) {
    if (!active) {
      this.wasActive = false;
      return false;
    }
    if (!this.wasActive) {
      this.wasActive = true;
      this.reset();
      return false;
    }
    if (!(dtMs > 0)) return false;
    if (this.ignoreMs > 0) {
      this.ignoreMs -= Math.min(dtMs, this.s.spikeMs);
      return false;
    }
    const ms = Math.min(dtMs, this.s.maxFrameMs);
    this.clock += ms;
    if (dtMs > this.s.spikeMs) {
      this.spikeTime += ms;
      this.spikes++;
    } else {
      this.winTime += ms;
      this.winFrames++;
    }
    if (this.winTime + this.spikeTime < this.s.windowMs) return false;
    const frameMs = this.spikes > 1 ? (this.winTime + this.spikeTime) / (this.winFrames + this.spikes) : this.winFrames > 0 ? this.winTime / this.winFrames : null;
    this.clearWindow();
    if (frameMs === null) return false;
    this.windows.push(frameMs);
    return this.decide();
  }
  decide() {
    const s = this.s;
    const w = this.windows;
    this.fastRun = w[w.length - 1] < s.fastMs ? this.fastRun + 1 : 0;
    if (w.length > s.slowWindows) w.shift();
    if (w.length === s.slowWindows) {
      const recent = mean(w);
      const d = this.descent;
      if (d?.pending) {
        d.pending = false;
        d.samples.push({ level: this.level, ms: recent });
        const result = this.checkDescent(d, recent);
        if (result !== null) return result;
      }
      if (recent > s.slowMs && this.level < this.levels.length - 1 && this.clock >= this.pausedUntil) {
        if (this.clock - this.upAt < s.failWindowMs) {
          const failures = this.lockouts.get(this.level)?.failures ?? 0;
          const until = this.clock + s.lockoutMs * 2 ** Math.min(failures, s.maxBackoff);
          this.lockouts.set(this.level, { failures: failures + 1, until });
        }
        this.upAt = -Infinity;
        if (this.descent) this.descent.pending = true;
        else this.descent = { samples: [{ level: this.level, ms: recent }], pending: true };
        return this.setLevel(this.level + 1);
      }
    }
    const target = this.level - 1;
    if (target >= 0 && this.fastRun >= s.fastWindows && this.clock >= (this.lockouts.get(target)?.until ?? 0)) {
      this.upAt = this.clock;
      this.descent = null;
      return this.setLevel(target);
    }
    return false;
  }
  /**
   * Checks after each step down whether the descent made frames faster. Single
   * steps may show no gain on vsync displays (frame times are quantised), so
   * the gain is measured from the start of the descent. Returns null to go on.
   */
  checkDescent(d, recent) {
    const s = this.s;
    const start = d.samples[0];
    const pixels = 1 - (this.scale / (this.levels[start.level] ?? 1)) ** 2;
    const helping = 1 - recent / start.ms >= s.fillShare * pixels;
    const atFloor = this.level === this.levels.length - 1;
    const steps = d.samples.length - 1;
    if (!atFloor && (helping || steps < s.uselessSteps)) return null;
    this.descent = null;
    let level = start.level;
    if (helping) {
      const best = Math.min(...d.samples.map((x) => x.ms));
      level = d.samples.find((x) => x.ms <= best * (1 + s.tolerance)).level;
    }
    if (level === this.level) return false;
    this.pausedUntil = this.clock + s.giveUpMs * 2 ** Math.min(this.giveUps++, s.maxBackoff);
    return this.setLevel(level);
  }
  setLevel(level) {
    const changed = level !== this.level;
    this.level = level;
    this.clearWindows();
    if (changed) this.ignoreMs = this.s.settleMs;
    return changed;
  }
  clearWindow() {
    this.winTime = 0;
    this.winFrames = 0;
    this.spikeTime = 0;
    this.spikes = 0;
  }
  clearWindows() {
    this.clearWindow();
    this.windows = [];
    this.fastRun = 0;
  }
};
function mean(values) {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Audio.ts
var SOUND_IDS = ["shot", "reload", "empty", "hit", "bonus", "music", "end"];
var AUDIO_EXTENSION = "mp3";
var MP3_PADDING = 0.03;
var downloads = /* @__PURE__ */ new Map();
function download(url) {
  let promise = downloads.get(url);
  if (!promise) {
    promise = fetch(url).then((res) => res.ok ? res.arrayBuffer() : null).catch(() => null);
    downloads.set(url, promise);
  }
  return promise;
}
var GameAudio = class {
  constructor(baseUrl, options) {
    this.options = options;
    this.muted = options.muted;
    if (typeof fetch === "undefined") return;
    for (const id of SOUND_IDS) this.downloads.set(id, download(`${baseUrl}audio/${id}.${AUDIO_EXTENSION}`));
  }
  ctx = null;
  master = null;
  sfx = null;
  music = null;
  musicSource = null;
  wantMusic = false;
  downloads = /* @__PURE__ */ new Map();
  buffers = /* @__PURE__ */ new Map();
  muted;
  disposed = false;
  /** Call from a user gesture (click / key press). */
  unlock() {
    if (this.disposed) return;
    if (!this.ctx) {
      const Ctor = globalThis.AudioContext ?? globalThis.webkitAudioContext;
      if (!Ctor) return;
      this.ctx = new Ctor();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.muted ? 0 : 1;
      this.master.connect(this.ctx.destination);
      this.sfx = this.ctx.createGain();
      this.sfx.gain.value = this.options.sfxVolume;
      this.sfx.connect(this.master);
      this.music = this.ctx.createGain();
      this.music.gain.value = this.options.musicVolume;
      this.music.connect(this.master);
      void this.decodeAll();
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
  }
  async decodeAll() {
    await Promise.all(
      [...this.downloads].map(async ([id, download2]) => {
        const data = await download2;
        if (!data || !this.ctx || this.disposed) return;
        try {
          this.buffers.set(id, await this.ctx.decodeAudioData(data.slice(0)));
          if (id === "music" && this.wantMusic) this.startMusic();
        } catch {
        }
      })
    );
  }
  play(id, volume = 1, rate = 1) {
    const buffer = this.buffers.get(id);
    if (!this.ctx || !this.sfx || !buffer) return;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    source.connect(gain).connect(this.sfx);
    source.start();
  }
  startMusic() {
    this.wantMusic = true;
    const buffer = this.buffers.get("music");
    if (!this.ctx || !this.music || !buffer || this.musicSource) return;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    if (buffer.duration > 1) {
      source.loopStart = MP3_PADDING;
      source.loopEnd = buffer.duration - MP3_PADDING;
    }
    this.music.gain.cancelScheduledValues(this.ctx.currentTime);
    this.music.gain.setValueAtTime(0, this.ctx.currentTime);
    this.music.gain.linearRampToValueAtTime(this.options.musicVolume, this.ctx.currentTime + 1.2);
    source.connect(this.music);
    source.start();
    this.musicSource = source;
  }
  stopMusic(fade = 0.6) {
    this.wantMusic = false;
    const source = this.musicSource;
    if (!source || !this.ctx || !this.music) return;
    this.musicSource = null;
    const t = this.ctx.currentTime;
    this.music.gain.cancelScheduledValues(t);
    this.music.gain.setValueAtTime(this.music.gain.value, t);
    this.music.gain.linearRampToValueAtTime(0, t + fade);
    source.stop(t + fade + 0.05);
  }
  setMuted(muted) {
    this.muted = muted;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.02);
  }
  suspend() {
    if (this.ctx?.state === "running") void this.ctx.suspend();
  }
  resume() {
    if (this.ctx?.state === "suspended") void this.ctx.resume();
  }
  dispose() {
    this.disposed = true;
    this.musicSource?.stop();
    this.musicSource = null;
    void this.ctx?.close();
    this.ctx = null;
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Assets.ts
import { Box3, Vector3 as Vector32 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js";

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/materials.ts
import { Color, MeshStandardMaterial } from "three";

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/shaders/common.ts
import { Vector2, Vector3 } from "three";
var globalUniforms = {
  uTime: { value: 0 },
  /** Horizontal wind direction (normalised, xz). */
  uWindDir: { value: new Vector2(1, 0.3).normalize() },
  /** 0 = calm, 1 = normal breeze. */
  uWindStrength: { value: 1 },
  /** Direction towards the sun (normalised). Matches the sky's sun disc. */
  uSunDir: { value: new Vector3(-0.55, 0.42, -0.72).normalize() }
};
var NOISE_GLSL = (
  /* glsl */
  `
float ktbHash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float ktbNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(ktbHash(i), ktbHash(i + vec2(1.0, 0.0)), u.x),
             mix(ktbHash(i + vec2(0.0, 1.0)), ktbHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float ktbFbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * ktbNoise(p);
    p = p * 2.03 + 17.1;
    a *= 0.5;
  }
  return v;
}
`
);
var ATMOSPHERE_GLSL = (
  /* glsl */
  `
#ifdef USE_FOG
vec3 ktbAtmosphere(vec3 color, vec3 worldPos, float depth) {
  #ifdef FOG_EXP2
    float f = 1.0 - exp(-fogDensity * fogDensity * depth * depth);
  #else
    float f = smoothstep(fogNear, fogFar, depth);
  #endif
  // extra haze close to the ground (never less than the distance fog)
  float lowGround = exp(-max(worldPos.y - 1.0, 0.0) * 0.04);
  f = clamp(f * (1.0 + 0.3 * lowGround), 0.0, 1.0);
  vec3 view = normalize(worldPos - cameraPosition);
  float sun = pow(max(dot(view, uSunDir), 0.0), 5.0);
  vec3 tint = mix(fogColor, fogColor * vec3(1.16, 1.05, 0.84) + vec3(0.05, 0.035, 0.0), sun);
  return mix(color, tint, f);
}
#endif
`
);

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/shaders/patch.ts
var WIND_VERTEX = (
  /* glsl */
  `
{
  vec4 kw = modelMatrix * vec4(transformed, 1.0);
  float ph = uTime * 1.7 + kw.x * 0.21 + kw.z * 0.13;
  float gust = 0.55 + 0.45 * sin(uTime * 0.37 + kw.x * 0.02 + kw.z * 0.01);
  float sway = (sin(ph) * 0.65 + sin(ph * 2.13 + 1.3) * 0.25 + 0.45) * gust * uWindStrength;
  vec2 d = uWindDir * sway * aWind;
  // leaf flutter
  d += vec2(sin(uTime * 7.3 + kw.y * 3.1 + kw.x), cos(uTime * 6.1 + kw.z * 2.7 + kw.y)) * 0.12 * aWind;
  transformed.x += d.x;
  transformed.z += d.y;
  transformed.y -= dot(d, d) * 0.25;
}
`
);
var WORLD_POS_VERTEX = (
  /* glsl */
  `
{
  vec4 kp = vec4(transformed, 1.0);
  #ifdef USE_INSTANCING
    kp = instanceMatrix * kp;
  #endif
  vKtbWorld = (modelMatrix * kp).xyz;
}
`
);
var GROUND_DETAIL = (
  /* glsl */
  `
{
  vec2 gp = vKtbWorld.xz;
  float n1 = ktbFbm(gp * 0.08);
  float n2 = ktbNoise(gp * 1.7);
  float n3 = ktbNoise(gp * 6.5);
  diffuseColor.rgb *= 0.8 + 0.32 * n1 + 0.1 * n2 + 0.07 * n3;
  float dry = smoothstep(0.56, 0.8, ktbFbm(gp * 0.035 + 7.0));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.2, 1.08, 0.72), dry * 0.55);
}
`
);
var RIM = (
  /* glsl */
  `
{
  vec3 kv = normalize(vViewPosition);
  float rim = pow(1.0 - clamp(dot(normal, kv), 0.0, 1.0), 3.0);
  float skyward = clamp(normal.y * 0.6 + 0.5, 0.0, 1.0);
  outgoingLight += vec3(0.62, 0.68, 0.75) * rim * skyward * 0.28;
}
`
);
var PATCHED = Symbol("ktbPatched");
function patchMaterial(material, options = {}) {
  const tagged = material;
  const key = `ktb:${options.wind ? "w" : ""}${options.groundDetail ? "g" : ""}${options.rim ? "r" : ""}`;
  if (tagged[PATCHED] === key) return material;
  tagged[PATCHED] = key;
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = globalUniforms.uTime;
    shader.uniforms.uWindDir = globalUniforms.uWindDir;
    shader.uniforms.uWindStrength = globalUniforms.uWindStrength;
    shader.uniforms.uSunDir = globalUniforms.uSunDir;
    shader.vertexShader = shader.vertexShader.replace(
      "#include <common>",
      `#include <common>
varying vec3 vKtbWorld;
${options.wind ? "attribute float aWind;\nuniform float uTime;\nuniform vec2 uWindDir;\nuniform float uWindStrength;" : ""}`
    ).replace("#include <begin_vertex>", `#include <begin_vertex>
${options.wind ? WIND_VERTEX : ""}`).replace("#include <project_vertex>", `#include <project_vertex>
${WORLD_POS_VERTEX}`);
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>
varying vec3 vKtbWorld;
uniform vec3 uSunDir;
${NOISE_GLSL}`).replace("#include <fog_pars_fragment>", `#include <fog_pars_fragment>
${ATMOSPHERE_GLSL}`).replace("#include <color_fragment>", `#include <color_fragment>
${options.groundDetail ? GROUND_DETAIL : ""}`).replace("#include <opaque_fragment>", `${options.rim ? RIM : ""}
#include <opaque_fragment>`).replace(
      "#include <fog_fragment>",
      `#ifdef USE_FOG
  gl_FragColor.rgb = ktbAtmosphere(gl_FragColor.rgb, vKtbWorld, vFogDepth);
#endif`
    );
  };
  material.customProgramCacheKey = () => key;
  material.needsUpdate = true;
  return material;
}
var variants = /* @__PURE__ */ new WeakMap();
function materialVariant(base, options) {
  let byKey = variants.get(base);
  if (!byKey) variants.set(base, byKey = /* @__PURE__ */ new Map());
  const key = JSON.stringify(options);
  let variant = byKey.get(key);
  if (!variant) {
    variant = patchMaterial(base.clone(), options);
    variant.name = `${base.name}+${Object.keys(options).filter((k) => options[k]).join("+")}`;
    byKey.set(key, variant);
  }
  return variant;
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/materials.ts
var PALETTE = {
  grass: 8228668,
  grass_dry: 11049557,
  heather: 8018538,
  leaf: 5603120,
  leaf_dark: 3824939,
  leaf_autumn: 12875821,
  bark: 5979946,
  wood: 9398851,
  wood_dark: 6178352,
  stone: 9276035,
  roof: 10108719,
  wall: 14734781,
  white: 15854818,
  pumpkin: 14710303,
  stem: 5139242,
  straw: 14202976,
  cloth: 5073548,
  cloth_red: 11024946,
  chicken_body: 8079915,
  chicken_wing: 6174496,
  chicken_belly: 12618320,
  beak: 15378482,
  comb: 13381416,
  eye: 1315860,
  mountain: 8292246,
  snow: 15988217,
  cloud: 16777215
};
var registry = /* @__PURE__ */ new Map();
function styleCloud(material) {
  material.fog = false;
  material.emissive.set(14674162);
  material.emissiveIntensity = 0.55;
}
function styleLit(material, name) {
  if (name === "cloud") styleCloud(material);
  else patchMaterial(material, { rim: true });
}
function createPaletteMaterial(name, color) {
  const material = new MeshStandardMaterial({
    name,
    color: new Color(color),
    roughness: 0.92,
    metalness: 0,
    flatShading: true
  });
  styleLit(material, name);
  return material;
}
function paletteMaterial(name) {
  let material = registry.get(name);
  if (!material) {
    material = createPaletteMaterial(name, PALETTE[name]);
    registry.set(name, material);
  }
  return material;
}
function canonicalizeMaterials(root) {
  root.traverse((obj) => {
    const mesh = obj;
    if (!mesh.isMesh) return;
    const swap = (m) => {
      const key = m.name || m.uuid;
      const existing = registry.get(key);
      if (existing) return existing;
      if (m instanceof MeshStandardMaterial) {
        m.flatShading = true;
        m.roughness = Math.max(m.roughness, 0.85);
        m.metalness = 0;
        styleLit(m, key);
        m.needsUpdate = true;
      }
      registry.set(key, m);
      return m;
    };
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(swap) : swap(mesh.material);
  });
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/models.ts
var MODEL_NAMES = [
  "chicken",
  "tree_pine",
  "tree_pine_far",
  "tree_oak",
  "tree_oak_far",
  "tree_birch",
  "bush",
  "grass",
  "heather",
  "reeds",
  "fence",
  "stump",
  "rock",
  "haybale",
  "log_pile",
  "deer_stand",
  "signpost",
  "scarecrow",
  "windmill",
  "barn",
  "church",
  "pumpkin",
  "mountains",
  "cloud"
];
var WIND_AMPLITUDE = {
  grass: 0.14,
  reeds: 0.18,
  heather: 0.04,
  bush: 0.05,
  tree_birch: 0.16,
  tree_oak: 0.11,
  tree_pine: 0.08,
  tree_oak_far: 0.06,
  tree_pine_far: 0.04
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/placeholders.ts
import {
  AnimationClip,
  BoxGeometry,
  ConeGeometry,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  Mesh,
  NumberKeyframeTrack,
  Object3D,
  QuaternionKeyframeTrack,
  Quaternion,
  Euler
} from "three";
function part(geometry, material, x = 0, y = 0, z = 0, name) {
  const mesh = new Mesh(geometry, paletteMaterial(material));
  mesh.position.set(x, y, z);
  if (name) mesh.name = name;
  return mesh;
}
function group(name, ...children) {
  const g = new Group();
  g.name = name;
  g.add(...children);
  return g;
}
function chicken() {
  const body = part(new IcosahedronGeometry(0.3, 0), "chicken_body", 0, 0, 0, "Body");
  body.scale.set(1.35, 0.9, 0.9);
  const head = part(new IcosahedronGeometry(0.15, 0), "chicken_body", 0.38, 0.17, 0);
  const beak = part(new ConeGeometry(0.05, 0.14, 4), "beak", 0.54, 0.15, 0);
  beak.rotation.z = -Math.PI / 2;
  const comb = part(new BoxGeometry(0.12, 0.08, 0.03), "comb", 0.38, 0.32, 0);
  const tail = part(new ConeGeometry(0.12, 0.28, 4), "chicken_wing", -0.42, 0.1, 0);
  tail.rotation.z = Math.PI / 2 + 0.5;
  const wingGeo = new BoxGeometry(0.34, 0.04, 0.5);
  wingGeo.translate(0, 0, 0.25);
  const wingL = part(wingGeo, "chicken_wing", 0, 0.1, 0.14, "WingL");
  const wingRGeo = wingGeo.clone();
  wingRGeo.translate(0, 0, -0.5);
  const wingR = part(wingRGeo, "chicken_wing", 0, 0.1, -0.14, "WingR");
  const scene = group("chicken", body, head, beak, comb, tail, wingL, wingR);
  const times = [0, 0.15, 0.3];
  const q = (x) => new Quaternion().setFromEuler(new Euler(x, 0, 0)).toArray();
  const flapL = new QuaternionKeyframeTrack("WingL.quaternion", times, [...q(-0.9), ...q(0.7), ...q(-0.9)]);
  const flapR = new QuaternionKeyframeTrack("WingR.quaternion", times, [...q(0.9), ...q(-0.7), ...q(0.9)]);
  const bob = new NumberKeyframeTrack("Body.position[y]", times, [0, 0.04, 0]);
  return { scene, animations: [new AnimationClip("fly", 0.3, [flapL, flapR, bob])] };
}
function pine() {
  return group(
    "tree_pine",
    part(new CylinderGeometry(0.12, 0.18, 1.2, 5), "bark", 0, 0.6, 0),
    part(new ConeGeometry(1.1, 2, 6), "leaf_dark", 0, 1.9, 0),
    part(new ConeGeometry(0.8, 1.6, 6), "leaf_dark", 0, 2.9, 0),
    part(new ConeGeometry(0.5, 1.2, 6), "leaf_dark", 0, 3.7, 0)
  );
}
function oak() {
  return group(
    "tree_oak",
    part(new CylinderGeometry(0.18, 0.28, 2.2, 6), "bark", 0, 1.1, 0),
    part(new IcosahedronGeometry(1.4, 0), "leaf", 0, 3, 0),
    part(new IcosahedronGeometry(0.9, 0), "leaf_autumn", 0.8, 2.6, 0.4),
    part(new IcosahedronGeometry(0.9, 0), "leaf", -0.8, 2.7, -0.2)
  );
}
function windmill() {
  const blades = new Group();
  blades.name = "Blades";
  for (let i = 0; i < 4; i++) {
    const arm = new Group();
    arm.rotation.z = i * Math.PI / 2;
    arm.add(part(new BoxGeometry(0.5, 3.2, 0.06), "white", 0, 1.8, 0));
    blades.add(arm);
  }
  blades.add(part(new CylinderGeometry(0.2, 0.2, 0.3, 8), "wood_dark", 0, 0, 0).rotateX(Math.PI / 2));
  blades.position.set(0, 5.6, 1.05);
  return group(
    "windmill",
    part(new CylinderGeometry(0.9, 1.4, 5.6, 8), "wall", 0, 2.8, 0),
    part(new ConeGeometry(1.25, 1.6, 8), "roof", 0, 6.4, 0),
    blades
  );
}
function deerStand() {
  const legs = [-0.6, 0.6].flatMap(
    (x) => [-0.6, 0.6].map((z) => part(new BoxGeometry(0.12, 3, 0.12), "wood_dark", x, 1.5, z))
  );
  const peek = new Object3D();
  peek.name = "Peek";
  peek.position.set(0, 3.55, 0.75);
  return group(
    "deer_stand",
    ...legs,
    part(new BoxGeometry(1.5, 0.1, 1.5), "wood", 0, 3, 0),
    part(new BoxGeometry(1.5, 0.7, 0.08), "wood", 0, 3.4, 0.72),
    part(new BoxGeometry(1.7, 0.1, 1.7), "roof", 0, 4.4, 0),
    part(new BoxGeometry(0.1, 1.4, 1.5), "wood", -0.72, 3.7, 0),
    part(new BoxGeometry(0.1, 1.4, 1.5), "wood", 0.72, 3.7, 0),
    peek
  );
}
function scarecrow() {
  const hat = group("Hat", part(new CylinderGeometry(0.42, 0.42, 0.05, 10), "straw", 0, 0, 0), part(new CylinderGeometry(0.2, 0.24, 0.32, 10), "straw", 0, 0.18, 0));
  hat.position.set(0, 2.2, 0);
  return group(
    "scarecrow",
    part(new BoxGeometry(0.1, 2, 0.1), "wood_dark", 0, 1, 0),
    part(new BoxGeometry(1.6, 0.1, 0.1), "wood_dark", 0, 1.55, 0),
    part(new BoxGeometry(0.6, 0.8, 0.3), "cloth", 0, 1.35, 0),
    part(new IcosahedronGeometry(0.22, 0), "straw", 0, 1.95, 0),
    hat
  );
}
function signpost() {
  const sign = group("Sign", part(new BoxGeometry(1.1, 0.25, 0.05), "wood", 0.3, 0, 0), part(new BoxGeometry(0.9, 0.22, 0.05), "wood", -0.25, -0.35, 0.02));
  sign.position.set(0, 1.6, 0);
  return group("signpost", part(new BoxGeometry(0.12, 1.9, 0.12), "wood_dark", 0, 0.95, 0), sign);
}
function barn() {
  const roof = part(new ConeGeometry(3.2, 1.8, 4), "roof", 0, 3.4, 0);
  roof.rotation.y = Math.PI / 4;
  roof.scale.set(1, 1, 0.75);
  return group("barn", part(new BoxGeometry(4.2, 2.5, 3), "cloth_red", 0, 1.25, 0), roof, part(new BoxGeometry(1.2, 1.6, 0.05), "wood_dark", 0, 0.8, 1.52));
}
function church() {
  return group(
    "church",
    part(new BoxGeometry(4, 3, 6), "wall", 0, 1.5, 0),
    part(new ConeGeometry(3.3, 2, 4).rotateY(Math.PI / 4), "roof", 0, 4, 0),
    part(new BoxGeometry(1.6, 6, 1.6), "wall", 0, 3, 3),
    part(new ConeGeometry(1.2, 3, 4).rotateY(Math.PI / 4), "roof", 0, 7.5, 3)
  );
}
function mountains() {
  const g = new Group();
  g.name = "mountains";
  const peaks = [
    [-40, 70, 60],
    [0, 95, 70],
    [45, 80, 65]
  ];
  for (const [x, h, r] of peaks) {
    g.add(part(new ConeGeometry(r, h, 7), "mountain", x, h / 2, 0));
    g.add(part(new ConeGeometry(r * 0.3, h * 0.3, 7), "snow", x, h * 0.86, 0));
  }
  return g;
}
function cloud() {
  return group(
    "cloud",
    part(new IcosahedronGeometry(4, 0), "cloud", 0, 0, 0),
    part(new IcosahedronGeometry(3, 0), "cloud", 4, -0.8, 0.5),
    part(new IcosahedronGeometry(2.8, 0), "cloud", -4.2, -1, -0.3)
  );
}
function birch() {
  return group(
    "tree_birch",
    part(new CylinderGeometry(0.06, 0.12, 4.2, 6), "white", 0, 2.1, 0),
    part(new IcosahedronGeometry(0.8, 0), "leaf_autumn", 0, 4.2, 0),
    part(new IcosahedronGeometry(0.6, 0), "leaf", 0.4, 3.6, 0.2)
  );
}
var builders = {
  chicken: () => chicken().scene,
  tree_pine: pine,
  tree_pine_far: pine,
  tree_oak: oak,
  tree_oak_far: oak,
  tree_birch: birch,
  heather: () => group("heather", part(new IcosahedronGeometry(0.4, 0).scale(1, 0.6, 1), "heather", 0, 0.2, 0)),
  reeds: () => {
    const g = new Group();
    g.name = "reeds";
    for (let i = 0; i < 6; i++) g.add(part(new ConeGeometry(0.03, 1.5, 3), "grass_dry", (i - 3) * 0.1, 0.75, i % 2 * 0.1));
    return g;
  },
  haybale: () => group("haybale", part(new CylinderGeometry(0.6, 0.6, 1.2, 10).rotateZ(Math.PI / 2), "straw", 0, 0.6, 0)),
  log_pile: () => group("log_pile", part(new BoxGeometry(2, 0.9, 1.4), "wood", 0, 0.45, 0)),
  bush: () => group("bush", part(new IcosahedronGeometry(0.7, 0), "leaf_dark", 0, 0.45, 0), part(new IcosahedronGeometry(0.5, 0), "leaf", 0.5, 0.35, 0.2)),
  grass: () => {
    const g = new Group();
    g.name = "grass";
    for (let i = 0; i < 5; i++) {
      const blade = part(new ConeGeometry(0.06, 0.7, 3), i % 2 ? "grass" : "grass_dry", (i - 2) * 0.09, 0.35, i % 3 * 0.05);
      blade.rotation.z = (i - 2) * 0.18;
      g.add(blade);
    }
    return g;
  },
  fence: () => group("fence", part(new BoxGeometry(0.1, 1, 0.1), "wood_dark", -1, 0.5, 0), part(new BoxGeometry(0.1, 1, 0.1), "wood_dark", 1, 0.5, 0), part(new BoxGeometry(2.2, 0.12, 0.05), "wood", 0, 0.75, 0), part(new BoxGeometry(2.2, 0.12, 0.05), "wood", 0, 0.4, 0)),
  stump: () => group("stump", part(new CylinderGeometry(0.4, 0.5, 0.6, 7), "bark", 0, 0.3, 0)),
  rock: () => group("rock", part(new IcosahedronGeometry(0.5, 0), "stone", 0, 0.25, 0)),
  deer_stand: deerStand,
  signpost,
  scarecrow,
  windmill,
  barn,
  church,
  pumpkin: () => group("pumpkin", part(new IcosahedronGeometry(0.35, 1).scale(1, 0.75, 1), "pumpkin", 0, 0.26, 0), part(new CylinderGeometry(0.04, 0.05, 0.15, 5), "stem", 0, 0.58, 0)),
  mountains,
  cloud
};
function buildPlaceholder(name) {
  if (name === "chicken") return chicken();
  return { scene: builders[name](), animations: [] };
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Assets.ts
var cache = /* @__PURE__ */ new Map();
var loader = null;
function getLoader() {
  if (!loader) {
    loader = new GLTFLoader();
    loader.setMeshoptDecoder(MeshoptDecoder);
  }
  return loader;
}
function loadModel(url, name) {
  let promise = cache.get(url);
  if (!promise) {
    promise = getLoader().loadAsync(url).then((gltf) => {
      canonicalizeMaterials(gltf.scene);
      return { scene: gltf.scene, animations: gltf.animations, placeholder: false };
    }).catch(() => {
      cache.delete(url);
      const fallback = buildPlaceholder(name);
      return { ...fallback, placeholder: true };
    });
    cache.set(url, promise);
  }
  return promise;
}
async function loadModels(baseUrl, onProgress) {
  let done = 0;
  const entries = await Promise.all(
    MODEL_NAMES.map(async (name) => {
      const asset = await loadModel(`${baseUrl}models/${name}.glb`, name);
      done++;
      onProgress(done / MODEL_NAMES.length);
      return [name, asset];
    })
  );
  const library = Object.fromEntries(entries);
  const missing = entries.filter(([, a]) => a.placeholder).map(([n]) => n);
  if (missing.length > 0) {
    console.warn(
      `[killthebird] ${missing.length} model(s) not found under ${baseUrl}models/, using built-in stand-ins: ${missing.join(", ")}. Did you run \`npx killthebird copy-assets\` and set assetsBaseUrl?`
    );
  }
  return library;
}
function instantiate(asset) {
  return asset.scene.clone(true);
}
function fitToLength(model, length, anchor) {
  model.updateMatrixWorld(true);
  const box = new Box3().setFromObject(model);
  const size = box.getSize(new Vector32());
  const k = length / Math.max(size.x, 1e-3);
  model.scale.multiplyScalar(k);
  const c = box.getCenter(new Vector32()).multiplyScalar(k);
  model.position.x -= c.x;
  model.position.z -= c.z;
  model.position.y -= anchor === "center" ? c.y : box.min.y * k;
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/CameraController.ts
import { PerspectiveCamera } from "three";

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/config.ts
var DEFAULT_OPTIONS = {
  assetsBaseUrl: "/killthebird/",
  duration: 90,
  shells: 8,
  reloadTime: 1.1,
  difficulty: "normal",
  muted: false,
  musicVolume: 0.45,
  sfxVolume: 0.9,
  seed: 7,
  autoStart: false,
  debug: false,
  maxPixelRatio: 2,
  adaptiveQuality: true
};
function resolveOptions(options = {}) {
  const defined = Object.fromEntries(
    Object.entries(options).filter(([, v]) => v !== void 0)
  );
  const merged = { ...DEFAULT_OPTIONS, ...defined };
  if (!merged.assetsBaseUrl.endsWith("/")) merged.assetsBaseUrl += "/";
  return merged;
}
var FIRE_COOLDOWN = 0.22;
var CAMERA = {
  /** Eye height above the ground. */
  height: 2.2,
  /** Vertical field of view in degrees for landscape screens. */
  fov: 45,
  /** Upward pitch in degrees. */
  pitch: 3,
  /** Camera travels between -range and +range on x. */
  range: 40,
  /** Width of the scroll zone at each side, as a fraction of the viewport width. */
  edge: 0.18,
  /** Maximum scroll speed in world units per second. */
  maxSpeed: 42,
  /** Small pointer-follow rotation (degrees) to make the scene feel 3D. */
  lookYaw: 1.6,
  lookPitch: 1.2
};
var BIRD_LAYERS = {
  near: { zMin: -16, zMax: -10, points: 5, scale: 1.7, elevMin: -4, elevMax: 19, angularSpeed: 0.4, weight: 0.36 },
  mid: { zMin: -44, zMax: -26, points: 10, scale: 2.5, elevMin: 1, elevMax: 19, angularSpeed: 0.3, weight: 0.4 },
  far: { zMin: -92, zMax: -66, points: 25, scale: 2.9, elevMin: 7, elevMax: 19, angularSpeed: 0.22, weight: 0.24 }
};
var DIFFICULTY = {
  easy: { maxBirds: 8, spawnMin: 0.9, spawnMax: 1.8, speed: 0.7 },
  normal: { maxBirds: 11, spawnMin: 0.6, spawnMax: 1.4, speed: 1 },
  hard: { maxBirds: 14, spawnMin: 0.4, spawnMax: 1, speed: 1.35 }
};
var BIRD_POOL_SIZE = 16;
var BONUS_POINTS = {
  windmill: 25,
  scarecrow: 15,
  signpost: 10,
  pumpkin: 15,
  peekaboo: 50
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/scroll.ts
function edgeScrollFactor(u, edge) {
  if (edge <= 0) return 0;
  const x = Math.min(1, Math.max(0, u));
  if (x < edge) {
    const t = (edge - x) / edge;
    return -(t * t);
  }
  if (x > 1 - edge) {
    const t = (x - (1 - edge)) / edge;
    return t * t;
  }
  return 0;
}
function stepScroll(state, targetVelocity, dt, range2, out = { x: 0, velocity: 0 }, responsiveness = 9) {
  const blend = 1 - Math.exp(-responsiveness * dt);
  let velocity = state.velocity + (targetVelocity - state.velocity) * blend;
  let x = state.x + velocity * dt;
  if (x < -range2) {
    x = -range2;
    velocity = 0;
  } else if (x > range2) {
    x = range2;
    velocity = 0;
  }
  out.x = x;
  out.velocity = velocity;
  return out;
}
function halfWidthAtDepth(depth, verticalFovDeg, aspect) {
  return Math.abs(depth) * Math.tan(verticalFovDeg / 2 * Math.PI / 180) * aspect;
}
function fovForAspect(baseFovDeg, aspect, referenceAspect = 1.35) {
  if (aspect >= referenceAspect) return baseFovDeg;
  const halfTan = Math.tan(baseFovDeg / 2 * Math.PI / 180) * (referenceAspect / aspect);
  return Math.min(80, Math.atan(halfTan) * 360 / Math.PI);
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/CameraController.ts
var DEG = Math.PI / 180;
var CameraController = class {
  camera;
  scroll = { x: 0, velocity: 0 };
  shake = 0;
  lookU = 0.5;
  lookV = 0.5;
  constructor() {
    this.camera = new PerspectiveCamera(CAMERA.fov, 16 / 9, 0.1, 1600);
    this.camera.rotation.order = "YXZ";
    this.apply();
  }
  get x() {
    return this.scroll.x;
  }
  get fov() {
    return this.camera.fov;
  }
  get aspect() {
    return this.camera.aspect;
  }
  resize(width, height) {
    const aspect = width / Math.max(1, height);
    this.camera.aspect = aspect;
    this.camera.fov = fovForAspect(CAMERA.fov, aspect);
    this.camera.updateProjectionMatrix();
  }
  kick(strength = 1) {
    this.shake = Math.max(this.shake, 0.12 * strength);
  }
  update(dt, pointer, scrollEnabled) {
    let target = 0;
    if (scrollEnabled) {
      const edge = pointer.inside ? edgeScrollFactor(pointer.u, CAMERA.edge) : 0;
      target = (pointer.keyDirection !== 0 ? pointer.keyDirection : edge) * CAMERA.maxSpeed;
    }
    stepScroll(this.scroll, target, dt, CAMERA.range, this.scroll);
    const follow = 1 - Math.exp(-4 * dt);
    const u = pointer.inside ? pointer.u : 0.5;
    const v = pointer.inside ? pointer.v : 0.5;
    this.lookU += (u - this.lookU) * follow;
    this.lookV += (v - this.lookV) * follow;
    this.shake = Math.max(0, this.shake - dt);
    this.apply();
  }
  reset() {
    this.scroll.x = 0;
    this.scroll.velocity = 0;
    this.apply();
  }
  apply() {
    const s = this.shake;
    const jitter = s > 0 ? s * s * 6 : 0;
    this.camera.position.set(
      this.scroll.x + (Math.random() - 0.5) * jitter,
      CAMERA.height + (Math.random() - 0.5) * jitter,
      0
    );
    this.camera.rotation.set(
      (CAMERA.pitch + (0.5 - this.lookV) * 2 * CAMERA.lookPitch + s * 6) * DEG,
      -(this.lookU - 0.5) * 2 * CAMERA.lookYaw * DEG,
      0
    );
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Effects.ts
import {
  Color as Color2,
  DoubleSide,
  DynamicDrawUsage,
  InstancedMesh,
  Matrix4,
  MeshLambertMaterial,
  PlaneGeometry,
  Quaternion as Quaternion2,
  Euler as Euler2,
  Vector3 as Vector33
} from "three";
var BURSTS = {
  feathers: { colors: [8079915, 6174496, 12618320, 15854818], count: 22, size: 0.16, speed: 3.2, gravity: 1.6, drag: 2.6, life: 1.8, flutter: 2.4, aspect: 0.35 },
  dust: { colors: [9402965, 7298885, 10852986], count: 10, size: 0.12, speed: 2.2, gravity: 6, drag: 3, life: 0.7, flutter: 0, aspect: 1 },
  wood: { colors: [9398851, 6178352], count: 12, size: 0.14, speed: 3, gravity: 9, drag: 1.5, life: 0.9, flutter: 0, aspect: 0.45 },
  pumpkin: { colors: [14710303, 15768122, 5139242], count: 26, size: 0.18, speed: 4.5, gravity: 11, drag: 1.2, life: 1.1, flutter: 0, aspect: 1 },
  straw: { colors: [14202976, 13215296], count: 16, size: 0.16, speed: 2.6, gravity: 3, drag: 2.2, life: 1.3, flutter: 1.6, aspect: 0.2 },
  splash: { colors: [15266548, 12375772, 10469576], count: 24, size: 0.11, speed: 4.2, gravity: 12, drag: 1.2, life: 0.8, flutter: 0, aspect: 0.7 }
};
var MAX_PARTICLES = 480;
var Effects = class {
  mesh;
  pos = new Float32Array(MAX_PARTICLES * 3);
  vel = new Float32Array(MAX_PARTICLES * 3);
  rot = new Float32Array(MAX_PARTICLES * 3);
  spin = new Float32Array(MAX_PARTICLES * 3);
  life = new Float32Array(MAX_PARTICLES);
  maxLife = new Float32Array(MAX_PARTICLES);
  size = new Float32Array(MAX_PARTICLES * 2);
  params = new Float32Array(MAX_PARTICLES * 3);
  // gravity, drag, flutter
  cursor = 0;
  alive = 0;
  /** Live slots lie within [low, top); slots at or above `top` are not drawn. */
  low = MAX_PARTICLES;
  top = 0;
  time = 0;
  m = new Matrix4();
  q = new Quaternion2();
  e = new Euler2();
  p = new Vector33();
  s = new Vector33();
  c = new Color2();
  constructor(scene) {
    const geometry = new PlaneGeometry(1, 1);
    const material = new MeshLambertMaterial({ side: DoubleSide });
    this.mesh = new InstancedMesh(geometry, material, MAX_PARTICLES);
    this.mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.name = "effects";
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.mesh.setMatrixAt(i, this.m);
      this.mesh.setColorAt(i, this.c.set(16777215));
    }
    this.mesh.count = 0;
    this.mesh.visible = false;
    scene.add(this.mesh);
  }
  burst(at, preset, scale = 1) {
    const first = this.cursor;
    for (let n = 0; n < preset.count; n++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % MAX_PARTICLES;
      const theta = Math.random() * Math.PI * 2;
      const phi = Math.acos(Math.random() * 2 - 1);
      const speed = preset.speed * scale * (0.4 + Math.random() * 0.8);
      this.pos.set([at.x, at.y, at.z], i * 3);
      this.vel.set(
        [
          Math.sin(phi) * Math.cos(theta) * speed,
          Math.abs(Math.cos(phi)) * speed * 0.9 + speed * 0.3,
          Math.sin(phi) * Math.sin(theta) * speed
        ],
        i * 3
      );
      this.rot.set([Math.random() * 6.3, Math.random() * 6.3, Math.random() * 6.3], i * 3);
      this.spin.set([(Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10], i * 3);
      const life = preset.life * (0.7 + Math.random() * 0.6);
      if (this.life[i] <= 0) this.alive++;
      if (i < this.low) this.low = i;
      if (i >= this.top) this.top = i + 1;
      this.life[i] = life;
      this.maxLife[i] = life;
      const size = preset.size * scale * (0.7 + Math.random() * 0.6);
      this.size[i * 2] = size * preset.aspect;
      this.size[i * 2 + 1] = size;
      this.params.set([preset.gravity * scale, preset.drag, preset.flutter * scale], i * 3);
      const color = preset.colors[Math.floor(Math.random() * preset.colors.length)];
      this.mesh.setColorAt(i, this.c.set(color));
    }
    const colors = this.mesh.instanceColor;
    if (colors) {
      const wrapped = Math.max(0, first + preset.count - MAX_PARTICLES);
      colors.addUpdateRange(first * 3, (preset.count - wrapped) * 3);
      if (wrapped > 0) colors.addUpdateRange(0, wrapped * 3);
      colors.needsUpdate = true;
    }
    this.mesh.count = this.top;
    this.mesh.visible = this.top > 0;
  }
  update(dt) {
    this.time += dt;
    if (this.alive === 0) return;
    const start = this.low;
    const end = this.top;
    let alive = 0;
    let low = MAX_PARTICLES;
    let top = 0;
    for (let i = start; i < end; i++) {
      if (this.life[i] <= 0) continue;
      const life = this.life[i] -= dt;
      const i3 = i * 3;
      if (life <= 0) {
        this.m.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.m);
        continue;
      }
      alive++;
      if (i < low) low = i;
      top = i + 1;
      const gravity = this.params[i3];
      const damping = Math.exp(-this.params[i3 + 1] * dt);
      const flutter = this.params[i3 + 2];
      this.vel[i3] *= damping;
      this.vel[i3 + 1] = this.vel[i3 + 1] * damping - gravity * dt;
      this.vel[i3 + 2] *= damping;
      const sway = flutter * Math.sin(this.time * 6 + i) * dt;
      this.pos[i3] = this.pos[i3] + this.vel[i3] * dt + sway;
      this.pos[i3 + 1] = this.pos[i3 + 1] + this.vel[i3 + 1] * dt;
      this.pos[i3 + 2] = this.pos[i3 + 2] + this.vel[i3 + 2] * dt;
      for (let k = 0; k < 3; k++) this.rot[i3 + k] = this.rot[i3 + k] + this.spin[i3 + k] * dt;
      const fade = Math.min(1, life / (this.maxLife[i] * 0.3));
      this.p.set(this.pos[i3], this.pos[i3 + 1], this.pos[i3 + 2]);
      this.q.setFromEuler(this.e.set(this.rot[i3], this.rot[i3 + 1], this.rot[i3 + 2]));
      this.s.set(this.size[i * 2] * fade, this.size[i * 2 + 1] * fade, 1);
      this.m.compose(this.p, this.q, this.s);
      this.mesh.setMatrixAt(i, this.m);
    }
    this.alive = alive;
    this.low = low;
    this.top = top;
    const matrices = this.mesh.instanceMatrix;
    matrices.addUpdateRange(start * 16, (end - start) * 16);
    matrices.needsUpdate = true;
    this.mesh.count = top;
    this.mesh.visible = top > 0;
  }
  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/entities/Bird.ts
import {
  AnimationMixer,
  Group as Group2,
  Mesh as Mesh2,
  MeshBasicMaterial
} from "three";
var HIT_LAYER = 1;
var DISABLED_LAYER = 31;
var BIRD_LENGTH = 0.8;
var FLASH_MATERIAL = new MeshBasicMaterial({ color: 16777215, fog: false });
var FLASH_TIME = 0.09;
var Bird = class {
  root = new Group2();
  hitbox;
  state = "idle";
  layer = "near";
  mixer;
  action;
  spawn;
  t = 0;
  baseY = 0;
  vy = 0;
  vx = 0;
  spinX = 0;
  spinZ = 0;
  landedTime = 0;
  zBand = [0, 0];
  pupils;
  crossEyes;
  flashMeshes = [];
  flash = 0;
  constructor(asset, hitGeometry, hitMaterial) {
    const model = instantiate(asset);
    fitToLength(model, BIRD_LENGTH, "center");
    this.root.add(model);
    this.pupils = model.getObjectByName("Pupils") ?? null;
    this.crossEyes = model.getObjectByName("XEyes") ?? null;
    if (this.crossEyes) this.crossEyes.visible = false;
    model.traverse((o) => {
      const mesh = o;
      if (mesh.isMesh) this.flashMeshes.push({ mesh, material: mesh.material });
    });
    this.mixer = new AnimationMixer(model);
    const clip = asset.animations.find((c) => c.name === "fly") ?? asset.animations[0];
    this.action = clip ? this.mixer.clipAction(clip) : null;
    this.action?.play();
    this.hitbox = new Mesh2(hitGeometry, hitMaterial);
    this.hitbox.layers.set(DISABLED_LAYER);
    this.hitbox.userData.shootable = this;
    this.root.add(this.hitbox);
    this.root.visible = false;
    this.root.name = "bird";
  }
  get active() {
    return this.state !== "idle";
  }
  get alive() {
    return this.state === "flying";
  }
  get points() {
    return BIRD_LAYERS[this.layer].points;
  }
  get scale() {
    return this.root.scale.x;
  }
  activate(spawn) {
    this.spawn = spawn;
    this.layer = spawn.layer;
    this.state = "flying";
    this.t = 0;
    this.baseY = spawn.y;
    const cfg = BIRD_LAYERS[spawn.layer];
    this.zBand[0] = cfg.zMin;
    this.zBand[1] = cfg.zMax;
    this.root.position.set(spawn.x, spawn.y, spawn.z);
    this.root.scale.setScalar(spawn.scale);
    this.root.rotation.set(0, spawn.dir > 0 ? -0.35 : Math.PI + 0.35, 0);
    this.root.visible = true;
    this.hitbox.layers.set(HIT_LAYER);
    this.setEyes(false);
    this.setFlash(false);
    if (this.action) {
      this.action.timeScale = 0.9 + Math.random() * 0.5;
      this.action.time = Math.random() * this.action.getClip().duration;
      this.action.paused = false;
    }
  }
  /** Rescales the flight speed, e.g. after a difficulty change. */
  scaleSpeed(factor) {
    if (this.state === "flying") this.spawn.speed *= factor;
  }
  hit() {
    if (this.state !== "flying") return;
    this.state = "falling";
    this.hitbox.layers.set(DISABLED_LAYER);
    const depth = Math.abs(this.root.position.z);
    this.vy = depth * 0.12;
    this.vx = this.spawn.dir * this.spawn.speed * 0.25;
    this.spinX = (Math.random() - 0.5) * 8;
    this.spinZ = (Math.random() < 0.5 ? -1 : 1) * (6 + Math.random() * 6);
    if (this.action) this.action.timeScale = 3.5;
    this.setEyes(true);
    this.setFlash(true);
    this.flash = FLASH_TIME;
  }
  /** Knocked-out cross eyes while falling. */
  setEyes(knockedOut) {
    if (this.pupils) this.pupils.visible = !knockedOut;
    if (this.crossEyes) this.crossEyes.visible = knockedOut;
  }
  setFlash(on) {
    for (const { mesh, material } of this.flashMeshes) mesh.material = on ? FLASH_MATERIAL : material;
  }
  deactivate() {
    this.state = "idle";
    this.root.visible = false;
    this.hitbox.layers.set(DISABLED_LAYER);
  }
  /** Returns false when the bird should go back to the pool. */
  update(dt, bound, height) {
    if (this.state === "idle") return false;
    this.mixer.update(dt);
    const p = this.root.position;
    const s = this.spawn;
    if (this.state === "flying") {
      this.t += dt;
      p.x += s.dir * s.speed * dt;
      p.z += s.zDrift * dt;
      if (p.z < this.zBand[0] || p.z > this.zBand[1]) {
        s.zDrift = -s.zDrift;
        p.z = Math.min(this.zBand[1], Math.max(this.zBand[0], p.z));
      }
      const w = s.bobFreq * Math.PI * 2;
      p.y = this.baseY + Math.sin(s.phase + this.t * w) * s.bobAmp;
      this.root.rotation.z = Math.cos(s.phase + this.t * w) * 0.22 * s.dir;
      return s.dir > 0 ? p.x < bound : p.x > -bound;
    }
    if (this.flash > 0) {
      this.flash -= dt;
      if (this.flash <= 0) this.setFlash(false);
    }
    if (this.state === "falling") {
      const depth = Math.abs(p.z);
      this.vy -= depth * 0.9 * dt;
      p.x += this.vx * dt;
      p.y += this.vy * dt;
      this.root.rotation.x += this.spinX * dt;
      this.root.rotation.z += this.spinZ * dt;
      if (this.action) this.action.timeScale = Math.max(0, this.action.timeScale - dt * 3);
      const ground = height(p.x, p.z) + 0.25 * this.scale;
      if (p.y <= ground) {
        p.y = ground;
        this.state = "landed";
        this.landedTime = 0;
        this.root.rotation.set(0, this.root.rotation.y, Math.PI * 0.5 * Math.sign(this.spinZ));
      }
      return true;
    }
    this.landedTime += dt;
    if (this.landedTime > 0.7) {
      const k = Math.max(0, 1 - (this.landedTime - 0.7) / 0.3);
      this.root.scale.setScalar(s.scale * k);
      if (k === 0) return false;
    }
    return true;
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/entities/BirdManager.ts
import { Group as Group3, MeshBasicMaterial as MeshBasicMaterial2, SphereGeometry } from "three";

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/rng.ts
function createRng(seed) {
  let a = seed >>> 0;
  return () => {
    a = a + 1831565813 >>> 0;
    let t = a;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function range(rng, min, max) {
  return min + (max - min) * rng();
}
function pick(rng, items) {
  return items[Math.floor(rng() * items.length) % items.length];
}
function weightedPick(rng, weights) {
  const entries = Object.entries(weights);
  const total = entries.reduce((sum, [, w]) => sum + w, 0);
  let r = rng() * total;
  for (const [key, w] of entries) {
    r -= w;
    if (r < 0) return key;
  }
  return entries[entries.length - 1][0];
}
function createNoise2D(seed) {
  const perm = new Uint8Array(512);
  const rng = createRng(seed);
  const p = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 255; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [p[i], p[j]] = [p[j], p[i]];
  }
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];
  const values = Float32Array.from({ length: 256 }, () => rng() * 2 - 1);
  const lattice = (ix, iy) => values[perm[perm[ix & 255] + iy & 255]];
  const fade = (t) => t * t * (3 - 2 * t);
  return (x, y) => {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const fx = fade(x - ix);
    const fy = fade(y - iy);
    const a = lattice(ix, iy);
    const b = lattice(ix + 1, iy);
    const c = lattice(ix, iy + 1);
    const d = lattice(ix + 1, iy + 1);
    return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
  };
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/entities/spawn.ts
var SpawnScheduler = class {
  constructor(rng, difficulty) {
    this.rng = rng;
    this.difficulty = difficulty;
  }
  timer = 0.4;
  setDifficulty(difficulty) {
    this.difficulty = difficulty;
  }
  /** Returns true when a bird should be spawned this frame. */
  update(dt, aliveBirds) {
    this.timer -= dt;
    if (this.timer > 0) return false;
    this.timer = range(this.rng, this.difficulty.spawnMin, this.difficulty.spawnMax);
    return aliveBirds < this.difficulty.maxBirds;
  }
  reset() {
    this.timer = 0.4;
  }
};
var deg = Math.PI / 180;
function planBirdSpawn(rng, ctx) {
  const layer = weightedPick(rng, {
    near: BIRD_LAYERS.near.weight,
    mid: BIRD_LAYERS.mid.weight,
    far: BIRD_LAYERS.far.weight
  });
  const cfg = BIRD_LAYERS[layer];
  const z = range(rng, cfg.zMax, cfg.zMin);
  const depth = Math.abs(z);
  const elevation = range(rng, cfg.elevMin, cfg.elevMax) * deg;
  const y = ctx.cameraY + depth * Math.tan(elevation);
  const halfW = halfWidthAtDepth(depth, ctx.fov, 16 / 9);
  const dir = rng() < 0.5 ? 1 : -1;
  const extra = rng() < 0.25 ? range(rng, 0, halfW * 1.5) : 0;
  const x = -dir * (halfW + cfg.scale * 1.5 + extra);
  const speed = depth * cfg.angularSpeed * range(rng, 0.8, 1.25) * ctx.speedMultiplier;
  return {
    layer,
    x,
    y,
    z,
    dir,
    speed,
    scale: cfg.scale * range(rng, 0.9, 1.1),
    bobAmp: depth * range(rng, 4e-3, 0.018),
    bobFreq: range(rng, 1.2, 2.6),
    phase: range(rng, 0, Math.PI * 2),
    zDrift: range(rng, -0.08, 0.08) * depth * 0.15
  };
}
function despawnBound(z, cameraRange, fov, aspect, scale) {
  return cameraRange + halfWidthAtDepth(z, fov, aspect) + scale * 4;
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/entities/BirdManager.ts
var BirdManager = class {
  constructor(asset, rng, difficulty, height) {
    this.rng = rng;
    this.difficulty = difficulty;
    this.height = height;
    this.root.name = "birds";
    this.scheduler = new SpawnScheduler(rng, difficulty);
    for (let i = 0; i < BIRD_POOL_SIZE; i++) {
      const bird = new Bird(asset, this.hitGeometry, this.hitMaterial);
      this.birds.push(bird);
      this.root.add(bird.root);
    }
  }
  root = new Group3();
  birds = [];
  scheduler;
  hitGeometry = new SphereGeometry(0.55, 10, 8);
  hitMaterial = new MeshBasicMaterial2();
  /** Reused for every spawn so the frame loop does not allocate. */
  spawnCtx = { cameraX: 0, cameraY: CAMERA.height, fov: 0, aspect: 1, speedMultiplier: 1 };
  get activeCount() {
    let n = 0;
    for (const bird of this.birds) if (bird.alive) n++;
    return n;
  }
  setDifficulty(difficulty) {
    const factor = difficulty.speed / this.difficulty.speed;
    this.difficulty = difficulty;
    this.scheduler.setDifficulty(difficulty);
    for (const bird of this.birds) bird.scaleSpeed(factor);
  }
  update(dt, cameraX, fov, aspect, spawning) {
    if (spawning && this.scheduler.update(dt, this.activeCount)) {
      const free = this.birds.find((b) => !b.active);
      if (free) {
        const ctx = this.spawnCtx;
        ctx.cameraX = cameraX;
        ctx.fov = fov;
        ctx.aspect = aspect;
        ctx.speedMultiplier = this.difficulty.speed;
        free.activate(planBirdSpawn(this.rng, ctx));
      }
    }
    for (const bird of this.birds) {
      if (!bird.active) continue;
      const bound = despawnBound(bird.root.position.z, CAMERA.range, fov, aspect, bird.scale);
      if (!bird.update(dt, bound, this.height)) bird.deactivate();
    }
  }
  clear() {
    for (const bird of this.birds) bird.deactivate();
    this.scheduler.reset();
  }
  dispose() {
    this.hitGeometry.dispose();
    this.hitMaterial.dispose();
    this.root.removeFromParent();
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/entities/BonusTarget.ts
import { AnimationMixer as AnimationMixer2, Object3D as Object3D2 } from "three";
function enableHits(node) {
  node.traverse((o) => {
    if (o.isMesh) o.layers.enable(HIT_LAYER);
  });
}
function setHittable(node, on) {
  node.traverse((o) => {
    if (o.isMesh) {
      if (on) o.layers.enable(HIT_LAYER);
      else o.layers.disable(HIT_LAYER);
    }
  });
}
var easeOutCubic = (t) => 1 - (1 - t) ** 3;
var easeOutBack = (t) => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2;
var BonusTarget = class {
  constructor(asset, placement, effects) {
    this.effects = effects;
    this.root = instantiate(asset);
    this.root.position.set(placement.x, placement.y, placement.z);
    this.root.scale.setScalar(placement.scale);
    this.root.rotation.y = placement.rotY;
    this.root.traverse((o) => {
      o.castShadow = true;
      o.receiveShadow = true;
    });
    enableHits(this.root);
  }
  root;
  cooldown = 0;
  get points() {
    return BONUS_POINTS[this.kind];
  }
  get hittable() {
    return this.cooldown <= 0;
  }
  /** Marks the sub-tree that counts as a bonus hit (the rest only blocks shots). */
  markShootable(node) {
    node.userData.shootable = this;
  }
  hit(point) {
    this.effects.burst(point, this.burst, Math.max(1, this.root.scale.x));
    this.onHit(point);
  }
  update(dt) {
    this.cooldown = Math.max(0, this.cooldown - dt);
  }
  /** Called when a new round starts. */
  reset() {
    this.cooldown = 0;
  }
};
function requireNode(root, name) {
  const node = root.getObjectByName(name);
  if (!node) throw new Error(`[killthebird] model "${root.name}" has no node "${name}"`);
  return node;
}
var WindmillTarget = class extends BonusTarget {
  kind = "windmill";
  burst = BURSTS.wood;
  blades;
  boost = 0;
  constructor(asset, placement, effects) {
    super(asset, placement, effects);
    this.blades = requireNode(this.root, "Blades");
    this.markShootable(this.blades);
  }
  onHit() {
    this.boost = 9;
    this.cooldown = 3.5;
  }
  update(dt) {
    super.update(dt);
    this.boost = Math.max(0, this.boost - dt * 2.4);
    this.blades.rotation.z -= (0.45 + this.boost) * dt;
  }
};
var ScarecrowTarget = class extends BonusTarget {
  kind = "scarecrow";
  burst = BURSTS.straw;
  hat;
  hatRest;
  vy = 0;
  spin = 0;
  flying = false;
  constructor(asset, placement, effects) {
    super(asset, placement, effects);
    this.hat = requireNode(this.root, "Hat");
    this.hatRest = this.hat.position.clone();
    this.markShootable(this.hat);
  }
  onHit() {
    this.flying = true;
    this.vy = 6.5;
    this.spin = (Math.random() < 0.5 ? -1 : 1) * 9;
    this.cooldown = 2.6;
  }
  update(dt) {
    super.update(dt);
    if (!this.flying) return;
    this.vy -= 14 * dt;
    this.hat.position.y += this.vy * dt;
    this.hat.rotation.x += this.spin * dt;
    this.hat.rotation.z += this.spin * 0.4 * dt;
    if (this.hat.position.y <= this.hatRest.y && this.vy < 0) {
      this.flying = false;
      this.hat.position.copy(this.hatRest);
      this.hat.rotation.set(0, this.hat.rotation.y + 0.3, 0);
    }
  }
};
var SignpostTarget = class extends BonusTarget {
  kind = "signpost";
  burst = BURSTS.wood;
  sign;
  spinT = -1;
  startY = 0;
  constructor(asset, placement, effects) {
    super(asset, placement, effects);
    this.sign = requireNode(this.root, "Sign");
    this.markShootable(this.sign);
  }
  onHit() {
    this.spinT = 0;
    this.startY = this.sign.rotation.y;
    this.cooldown = 1.6;
  }
  update(dt) {
    super.update(dt);
    if (this.spinT < 0) return;
    this.spinT = Math.min(1, this.spinT + dt / 1.4);
    this.sign.rotation.y = this.startY + easeOutCubic(this.spinT) * Math.PI * 4;
    if (this.spinT === 1) this.spinT = -1;
  }
};
var PumpkinTarget = class extends BonusTarget {
  kind = "pumpkin";
  burst = BURSTS.pumpkin;
  regrow = -1;
  baseScale;
  constructor(asset, placement, effects) {
    super(asset, placement, effects);
    this.baseScale = placement.scale;
    this.markShootable(this.root);
  }
  onHit() {
    this.cooldown = 12;
    this.root.visible = false;
    setHittable(this.root, false);
    this.regrow = -1;
  }
  update(dt) {
    super.update(dt);
    if (!this.root.visible && this.cooldown < 0.6) {
      this.root.visible = true;
      this.regrow = 0;
    }
    if (this.regrow >= 0) {
      this.regrow = Math.min(1, this.regrow + dt / 0.6);
      this.root.scale.setScalar(this.baseScale * Math.max(0.01, easeOutBack(this.regrow)));
      if (this.regrow === 1) {
        this.regrow = -1;
        setHittable(this.root, true);
      }
    }
  }
  reset() {
    super.reset();
    this.root.visible = true;
    this.root.scale.setScalar(this.baseScale);
    setHittable(this.root, true);
    this.regrow = -1;
  }
};
var PEEK_LENGTH = 1.05;
var PeekabooTarget = class extends BonusTarget {
  kind = "peekaboo";
  burst = BURSTS.feathers;
  chicken;
  pupils;
  crossEyes;
  mixer;
  phase = "hidden";
  timer = 4;
  upY;
  downY;
  constructor(asset, chickenAsset, placement, effects) {
    super(asset, placement, effects);
    const anchor = this.root.getObjectByName("Peek") ?? this.root;
    const chicken2 = instantiate(chickenAsset);
    fitToLength(chicken2, PEEK_LENGTH, "bottom");
    this.pupils = chicken2.getObjectByName("Pupils") ?? null;
    this.crossEyes = chicken2.getObjectByName("XEyes") ?? null;
    if (this.crossEyes) this.crossEyes.visible = false;
    const holder = new Object3D2();
    holder.name = "PeekChicken";
    holder.add(chicken2);
    holder.rotation.y = -Math.PI / 2 + 0.6;
    anchor.add(holder);
    this.chicken = holder;
    this.upY = 0.78;
    this.downY = 0;
    holder.position.y = this.downY;
    holder.visible = false;
    holder.traverse((o) => o.castShadow = true);
    enableHits(holder);
    this.markShootable(holder);
    const idle = chickenAsset.animations.find((c) => c.name === "idle");
    this.mixer = idle ? new AnimationMixer2(chicken2) : null;
    if (this.mixer && idle) this.mixer.clipAction(idle).play();
    setHittable(holder, false);
  }
  get hittable() {
    return this.phase === "up" || this.phase === "rising";
  }
  onHit() {
    this.phase = "ducking";
    this.timer = 0.3;
    setHittable(this.chicken, false);
    this.setKnockedOut(true);
  }
  setKnockedOut(on) {
    if (this.pupils) this.pupils.visible = !on;
    if (this.crossEyes) this.crossEyes.visible = on;
  }
  update(dt) {
    super.update(dt);
    this.mixer?.update(dt);
    this.timer -= dt;
    const c = this.chicken;
    switch (this.phase) {
      case "hidden":
        if (this.timer <= 0) {
          this.setKnockedOut(false);
          this.phase = "rising";
          this.timer = 0.35;
          c.visible = true;
          setHittable(c, true);
        }
        break;
      case "rising":
        c.position.y = this.downY + (this.upY - this.downY) * easeOutCubic(1 - Math.max(0, this.timer) / 0.35);
        if (this.timer <= 0) {
          this.phase = "up";
          this.timer = 1.4 + Math.random() * 0.8;
        }
        break;
      case "up":
        c.rotation.z = Math.sin(this.timer * 9) * 0.08;
        if (this.timer <= 0) {
          this.phase = "ducking";
          this.timer = 0.3;
          setHittable(c, false);
        }
        break;
      case "ducking":
        c.position.y = this.downY + (this.upY - this.downY) * Math.max(0, this.timer) / 0.3;
        if (this.timer <= 0) {
          this.phase = "hidden";
          this.timer = 5 + Math.random() * 6;
          c.visible = false;
        }
        break;
    }
  }
  reset() {
    super.reset();
    this.phase = "hidden";
    this.timer = 3 + Math.random() * 3;
    this.chicken.visible = false;
    this.chicken.position.y = this.downY;
    setHittable(this.chicken, false);
  }
};
function createBonusTarget(placement, models, effects) {
  switch (placement.kind) {
    case "windmill":
      return new WindmillTarget(models.windmill, placement, effects);
    case "scarecrow":
      return new ScarecrowTarget(models.scarecrow, placement, effects);
    case "signpost":
      return new SignpostTarget(models.signpost, placement, effects);
    case "pumpkin":
      return new PumpkinTarget(models.pumpkin, placement, effects);
    case "peekaboo":
      return new PeekabooTarget(models.deer_stand, models.chicken, placement, effects);
  }
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/events.ts
var Emitter = class {
  listeners = /* @__PURE__ */ new Map();
  on(event, listener) {
    let set = this.listeners.get(event);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      this.listeners.set(event, set);
    }
    set.add(listener);
    return () => set.delete(listener);
  }
  emit(event, payload) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const listener of set) {
      try {
        listener(payload);
      } catch (err) {
        console.error("[killthebird] event listener failed:", err);
      }
    }
  }
  clear() {
    this.listeners.clear();
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/fullscreen.ts
function fullscreenSupported(element) {
  const doc = document;
  const enabled = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? false;
  const el = element;
  return enabled && typeof (el.requestFullscreen ?? el.webkitRequestFullscreen) === "function";
}
function isFullscreen(element) {
  const doc = document;
  return (doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null) === element;
}
function requestFullscreen(element) {
  const el = element;
  const request = el.requestFullscreen ?? el.webkitRequestFullscreen;
  try {
    const result = request?.call(el, { navigationUI: "hide" });
    if (result && typeof result.catch === "function") result.catch(() => {
    });
  } catch {
  }
}
function exitFullscreen() {
  const doc = document;
  const exit = doc.exitFullscreen ?? doc.webkitExitFullscreen;
  try {
    const result = exit?.call(doc);
    if (result && typeof result.catch === "function") result.catch(() => {
    });
  } catch {
  }
}
function onFullscreenChange(listener) {
  document.addEventListener("fullscreenchange", listener);
  document.addEventListener("webkitfullscreenchange", listener);
  return () => {
    document.removeEventListener("fullscreenchange", listener);
    document.removeEventListener("webkitfullscreenchange", listener);
  };
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Input.ts
var Input = class {
  constructor(container, surface, handlers) {
    this.container = container;
    this.handlers = handlers;
    if (!container.hasAttribute("tabindex")) container.tabIndex = 0;
    container.style.outline = "none";
    this.listen(container, "pointermove", (e) => this.track(e));
    this.listen(container, "pointerenter", (e) => this.track(e));
    this.listen(container, "pointerleave", () => {
      this.inside = false;
    });
    this.listen(container, "contextmenu", (e) => e.preventDefault());
    this.listen(surface, "pointerdown", (e) => this.press(e));
    this.listen(container, "keydown", (e) => this.keyDown(e));
    this.listen(container, "keyup", (e) => this.keyUp(e));
    this.listen(container, "blur", () => {
      this.keys.clear();
      this.updateKeyDirection();
    });
  }
  /** Pointer position in CSS pixels relative to the container. */
  x = 0;
  y = 0;
  /** Normalised pointer position, 0..1. */
  u = 0.5;
  v = 0.5;
  inside = false;
  /** -1, 0 or 1 from arrow keys / A, D. */
  keyDirection = 0;
  keys = /* @__PURE__ */ new Set();
  cleanup = [];
  listen(target, type, fn) {
    target.addEventListener(type, fn);
    this.cleanup.push(() => target.removeEventListener(type, fn));
  }
  track(e) {
    const rect = this.container.getBoundingClientRect();
    this.x = e.clientX - rect.left;
    this.y = e.clientY - rect.top;
    this.u = rect.width > 0 ? this.x / rect.width : 0.5;
    this.v = rect.height > 0 ? this.y / rect.height : 0.5;
    this.inside = e.pointerType !== "touch";
  }
  press(e) {
    this.track(e);
    if (e.pointerType === "touch") this.inside = false;
    this.container.focus({ preventScroll: true });
    if (e.button === 0) {
      e.preventDefault();
      this.handlers.shoot();
    } else if (e.button === 2) {
      e.preventDefault();
      this.handlers.reload();
    }
  }
  keyDown(e) {
    if (isFormControl(e.target)) return;
    switch (e.code) {
      case "Space":
      case "KeyR":
        e.preventDefault();
        if (!e.repeat) this.handlers.reload();
        return;
      case "Escape":
      case "KeyP":
        if (!e.repeat) this.handlers.togglePause();
        return;
      case "KeyF":
        if (!e.repeat) this.handlers.toggleFullscreen();
        return;
      case "ArrowLeft":
      case "ArrowRight":
      case "KeyA":
      case "KeyD":
        e.preventDefault();
        this.keys.add(e.code);
        this.updateKeyDirection();
        return;
    }
  }
  keyUp(e) {
    this.keys.delete(e.code);
    this.updateKeyDirection();
  }
  updateKeyDirection() {
    const left = this.keys.has("ArrowLeft") || this.keys.has("KeyA");
    const right = this.keys.has("ArrowRight") || this.keys.has("KeyD");
    this.keyDirection = (right ? 1 : 0) - (left ? 1 : 0);
  }
  dispose() {
    for (const fn of this.cleanup) fn();
    this.cleanup.length = 0;
  }
};
function isFormControl(target) {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || target.tagName === "SELECT" || target.tagName === "INPUT" || target.tagName === "TEXTAREA";
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Overlay.ts
var CROSSHAIR_SIZE = 56;
var CROSSHAIR_SVG = `
<svg xmlns="http://www.w3.org/2000/svg" width="${CROSSHAIR_SIZE}" height="${CROSSHAIR_SIZE}" viewBox="0 0 56 56">
  <g fill="none" stroke-linecap="round">
    <g stroke="rgba(0,0,0,.55)" stroke-width="4.5">
      <circle cx="28" cy="28" r="17"/>
      <path d="M28 4v12M28 40v12M4 28h12M40 28h12"/>
    </g>
    <g stroke="#fff" stroke-width="2">
      <circle cx="28" cy="28" r="17"/>
      <path d="M28 4v12M28 40v12M4 28h12M40 28h12"/>
    </g>
  </g>
  <circle cx="28" cy="28" r="2.4" fill="#e3342f" stroke="#000" stroke-opacity=".5"/>
</svg>`;
var Overlay = class {
  root;
  crosshair;
  crosshairInner;
  debugEl = null;
  // Last written crosshair state; style writes are skipped when nothing changed.
  crosshairVisible = false;
  crosshairX = NaN;
  crosshairY = NaN;
  constructor(parent) {
    this.root = document.createElement("div");
    Object.assign(this.root.style, {
      position: "absolute",
      inset: "0",
      pointerEvents: "none",
      overflow: "hidden",
      userSelect: "none"
    });
    this.crosshair = document.createElement("div");
    Object.assign(this.crosshair.style, {
      position: "absolute",
      left: "0",
      top: "0",
      width: `${CROSSHAIR_SIZE}px`,
      height: `${CROSSHAIR_SIZE}px`,
      marginLeft: `${-CROSSHAIR_SIZE / 2}px`,
      marginTop: `${-CROSSHAIR_SIZE / 2}px`,
      display: "none",
      willChange: "transform",
      zIndex: "3"
    });
    this.crosshairInner = document.createElement("div");
    this.crosshairInner.innerHTML = CROSSHAIR_SVG;
    this.crosshair.appendChild(this.crosshairInner);
    this.root.appendChild(this.crosshair);
    parent.appendChild(this.root);
  }
  setCrosshair(x, y, visible) {
    if (visible !== this.crosshairVisible) {
      this.crosshairVisible = visible;
      this.crosshair.style.display = visible ? "block" : "none";
    }
    if (!visible || x === this.crosshairX && y === this.crosshairY) return;
    this.crosshairX = x;
    this.crosshairY = y;
    this.crosshair.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }
  kick() {
    this.crosshairInner.animate?.(
      [{ transform: "scale(1.35) rotate(6deg)" }, { transform: "scale(1) rotate(0)" }],
      { duration: 160, easing: "ease-out" }
    );
  }
  popup(x, y, text, color = "#ffe14d", big = false) {
    const el = document.createElement("div");
    el.textContent = text;
    Object.assign(el.style, {
      position: "absolute",
      left: `${x}px`,
      top: `${y}px`,
      transform: "translate(-50%, -50%)",
      font: `900 ${big ? 34 : 26}px/1 system-ui, -apple-system, "Segoe UI", sans-serif`,
      color,
      textShadow: "0 2px 0 #000, 0 0 6px rgba(0,0,0,.6)",
      whiteSpace: "nowrap",
      zIndex: "2"
    });
    this.root.appendChild(el);
    const animation = el.animate?.(
      [
        { transform: "translate(-50%, -50%) scale(.6)", opacity: 0 },
        { transform: "translate(-50%, -90%) scale(1.15)", opacity: 1, offset: 0.18 },
        { transform: "translate(-50%, -220%) scale(1)", opacity: 0 }
      ],
      { duration: 1e3, easing: "ease-out" }
    );
    if (animation) animation.onfinish = () => el.remove();
    else setTimeout(() => el.remove(), 1e3);
  }
  debug(text) {
    if (!this.debugEl) {
      this.debugEl = document.createElement("div");
      Object.assign(this.debugEl.style, {
        position: "absolute",
        left: "50%",
        top: "8px",
        transform: "translateX(-50%)",
        padding: "4px 6px",
        font: "11px/1.3 ui-monospace, monospace",
        color: "#0f0",
        background: "rgba(0,0,0,.6)",
        whiteSpace: "pre",
        zIndex: "4"
      });
      this.root.appendChild(this.debugEl);
    }
    this.debugEl.textContent = text;
  }
  dispose() {
    this.root.remove();
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Weapon.ts
var Weapon = class {
  constructor(capacity, reloadTime, cooldown) {
    this.capacity = capacity;
    this.reloadTime = reloadTime;
    this.cooldown = cooldown;
    this.shells = capacity;
  }
  shells;
  reloadLeft = 0;
  cooldownLeft = 0;
  get reloading() {
    return this.reloadLeft > 0;
  }
  fire() {
    if (this.reloading) return "reloading";
    if (this.shells <= 0) return "empty";
    if (this.cooldownLeft > 0) return "cooldown";
    this.shells--;
    this.cooldownLeft = this.cooldown;
    return "fired";
  }
  /** Returns true when a reload was started. */
  reload() {
    if (this.reloading || this.shells >= this.capacity) return false;
    this.reloadLeft = this.reloadTime;
    return true;
  }
  /** Advances timers. Returns true in the frame the reload completes. */
  update(dt) {
    this.cooldownLeft = Math.max(0, this.cooldownLeft - dt);
    if (!this.reloading) return false;
    this.reloadLeft -= dt;
    if (this.reloadLeft > 0) return false;
    this.reloadLeft = 0;
    this.shells = this.capacity;
    return true;
  }
  reset() {
    this.shells = this.capacity;
    this.reloadLeft = 0;
    this.cooldownLeft = 0;
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Session.ts
var emptyHits = () => ({ near: 0, mid: 0, far: 0, bonus: 0 });
var UPDATE_RESULTS = [
  Object.freeze({ reloaded: false, ended: false }),
  Object.freeze({ reloaded: true, ended: false }),
  Object.freeze({ reloaded: false, ended: true }),
  Object.freeze({ reloaded: true, ended: true })
];
var updateResult = (reloaded, ended) => UPDATE_RESULTS[(reloaded ? 1 : 0) + (ended ? 2 : 0)];
var Session = class {
  constructor(options) {
    this.options = options;
    this.timeLeft = options.duration;
    this.weapon = new Weapon(options.shells, options.reloadTime, FIRE_COOLDOWN);
  }
  state = "loading";
  score = 0;
  hits = 0;
  shots = 0;
  timeLeft;
  elapsed = 0;
  hitsByLayer = emptyHits();
  weapon;
  stateBeforePause = "playing";
  /** Assets are loaded; show the start screen. */
  setReady() {
    if (this.state === "loading") this.state = "ready";
  }
  setError() {
    this.state = "error";
  }
  start() {
    if (this.state !== "ready" && this.state !== "ended") return false;
    this.score = 0;
    this.hits = 0;
    this.shots = 0;
    this.elapsed = 0;
    this.hitsByLayer = emptyHits();
    this.timeLeft = this.options.duration;
    this.weapon.reset();
    this.state = "playing";
    return true;
  }
  pause() {
    if (this.state !== "playing") return false;
    this.stateBeforePause = this.state;
    this.state = "paused";
    return true;
  }
  resume() {
    if (this.state !== "paused") return false;
    this.state = this.stateBeforePause;
    return true;
  }
  /** Back to the start screen without reporting a result. */
  reset() {
    if (this.state === "loading" || this.state === "error") return false;
    this.state = "ready";
    this.timeLeft = this.options.duration;
    this.score = 0;
    this.weapon.reset();
    return true;
  }
  fire() {
    if (this.state !== "playing") return "inactive";
    const result = this.weapon.fire();
    if (result === "fired") this.shots++;
    return result;
  }
  reload() {
    return this.state === "playing" && this.weapon.reload();
  }
  registerHit(points, layer) {
    if (this.state !== "playing") return;
    this.score += points;
    this.hits++;
    this.hitsByLayer[layer]++;
  }
  /**
   * Advances the round. Returns flags for things that happened this frame.
   */
  update(dt) {
    if (this.state !== "playing") return updateResult(false, false);
    const reloaded = this.weapon.update(dt);
    this.elapsed += Math.min(dt, this.timeLeft);
    this.timeLeft = Math.max(0, this.timeLeft - dt);
    if (this.timeLeft === 0) {
      this.state = "ended";
      return updateResult(reloaded, true);
    }
    return updateResult(reloaded, false);
  }
  result() {
    return {
      score: this.score,
      hits: this.hits,
      shots: this.shots,
      accuracy: this.shots === 0 ? 0 : this.hits / this.shots,
      durationMs: Math.round(this.elapsed * 1e3),
      hitsByLayer: { ...this.hitsByLayer }
    };
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/shaders/impacts.ts
import { AdditiveBlending, Color as Color3, Group as Group4, Mesh as Mesh3, PlaneGeometry as PlaneGeometry2, ShaderMaterial } from "three";
var POOL = 10;
var AGE_EPSILON = 1e-3;
var vertexShader = (
  /* glsl */
  `
  uniform float uScale;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    // Camera-facing billboard around the object's origin
    vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    mv.xy += position.xy * uScale;
    gl_Position = projectionMatrix * mv;
  }`
);
var fragmentShader = (
  /* glsl */
  `
  uniform float uTime;
  uniform float uStart;
  uniform float uLife;
  uniform vec3 uColor;
  varying vec2 vUv;
  void main() {
    float age = (uTime - uStart) / uLife;
    if (age < 0.0 || age > 1.0) discard;
    float d = length(vUv * 2.0 - 1.0);
    float radius = 0.15 + age * 0.8;
    float ring = smoothstep(radius - 0.14, radius, d) * (1.0 - smoothstep(radius, radius + 0.04, d));
    float flash = (1.0 - smoothstep(0.0, 0.45, d)) * (1.0 - smoothstep(0.0, 0.3, age));
    // four short sparks
    float a = atan(vUv.y - 0.5, vUv.x - 0.5);
    float sparks = pow(abs(cos(a * 2.0 + 0.6)), 24.0) * (1.0 - smoothstep(radius * 0.6, radius * 1.1, d)) * (1.0 - age);
    float alpha = (ring * 0.85 + flash * 1.2 + sparks * 0.7) * (1.0 - age * age);
    gl_FragColor = vec4(uColor * alpha, alpha);
  }`
);
var IMPACT_COLORS = {
  bird: new Color3(1, 0.92, 0.7),
  bonus: new Color3(0.5, 0.95, 1),
  ground: new Color3(0.95, 0.85, 0.65),
  water: new Color3(0.85, 0.95, 1)
};
var Impacts = class {
  group = new Group4();
  meshes = [];
  next = 0;
  geometry = new PlaneGeometry2(1, 1);
  constructor() {
    this.group.name = "impacts";
    for (let i = 0; i < POOL; i++) {
      const material = new ShaderMaterial({
        name: "ktb-impact",
        uniforms: {
          uTime: globalUniforms.uTime,
          uStart: { value: -100 },
          uLife: { value: 0.45 },
          uScale: { value: 1 },
          uColor: { value: new Color3() }
        },
        vertexShader,
        fragmentShader,
        transparent: true,
        depthWrite: false,
        blending: AdditiveBlending,
        toneMapped: false
      });
      const mesh = new Mesh3(this.geometry, material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 10;
      mesh.visible = false;
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
  }
  /** `size` is the flash diameter in world units. */
  spawn(at, color, size, life = 0.45) {
    const mesh = this.meshes[this.next];
    this.next = (this.next + 1) % POOL;
    mesh.position.copy(at);
    const u = mesh.material.uniforms;
    u.uStart.value = globalUniforms.uTime.value;
    u.uLife.value = life;
    u.uScale.value = size;
    u.uColor.value.copy(color);
    mesh.visible = true;
  }
  /**
   * Hides finished flashes so idle pool entries cost no draw call. Call once per
   * frame after `globalUniforms.uTime` is set; mirrors the fragment shader's discard.
   */
  update() {
    const now = globalUniforms.uTime.value;
    for (const mesh of this.meshes) {
      if (!mesh.visible) continue;
      const u = mesh.material.uniforms;
      const age = (now - u.uStart.value) / u.uLife.value;
      mesh.visible = age >= 0 && age <= 1 + AGE_EPSILON;
    }
  }
  dispose() {
    this.geometry.dispose();
    for (const m of this.meshes) m.material.dispose();
    this.group.removeFromParent();
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/shaders/screen.ts
import { Mesh as Mesh4, PlaneGeometry as PlaneGeometry3, ShaderMaterial as ShaderMaterial2 } from "three";
var ScreenOverlay = class {
  mesh;
  constructor() {
    const material = new ShaderMaterial2({
      name: "ktb-screen",
      uniforms: {
        uTime: globalUniforms.uTime,
        uAspect: { value: 16 / 9 },
        uVignette: { value: 0.42 },
        uGrain: { value: 0.045 },
        uFlash: { value: 0 }
      },
      vertexShader: (
        /* glsl */
        `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }`
      ),
      fragmentShader: (
        /* glsl */
        `
        uniform float uTime;
        uniform float uAspect;
        uniform float uVignette;
        uniform float uGrain;
        uniform float uFlash;
        varying vec2 vUv;
        ${NOISE_GLSL}
        void main() {
          vec2 c = vUv - 0.5;
          c.x *= mix(1.0, uAspect, 0.6);
          float d = length(c);
          float vignette = smoothstep(0.38, 0.95, d) * uVignette;
          float flash = uFlash * (0.55 + 0.45 * smoothstep(0.6, 0.0, d));
          float grain = (ktbHash(vUv * vec2(1733.0, 977.0) + fract(uTime * 7.31) * 113.0) - 0.5) * uGrain;
          float alpha = clamp(vignette + flash * 0.22 + abs(grain), 0.0, 1.0);
          vec3 dark = vec3(0.06, 0.04, 0.02);
          vec3 warm = vec3(1.0, 0.86, 0.6);
          vec3 color = mix(dark, warm, clamp(flash * 0.22 / max(alpha, 1e-3), 0.0, 1.0));
          color = mix(color, vec3(step(0.0, grain)), abs(grain) / max(alpha, 1e-3));
          gl_FragColor = vec4(color, alpha);
        }`
      ),
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });
    this.mesh = new Mesh4(new PlaneGeometry3(2, 2), material);
    this.mesh.name = "screen-overlay";
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1e3;
  }
  setAspect(aspect) {
    this.mesh.material.uniforms.uAspect.value = aspect;
  }
  flash() {
    this.mesh.material.uniforms.uFlash.value = 1;
  }
  update(dt) {
    const u = this.mesh.material.uniforms.uFlash;
    u.value = Math.max(0, u.value - dt * 9);
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.removeFromParent();
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/World.ts
import {
  BufferAttribute as BufferAttribute3,
  BufferGeometry as BufferGeometry2,
  Color as Color7,
  DirectionalLight,
  Fog,
  Group as Group6,
  HemisphereLight,
  Mesh as Mesh9,
  MeshStandardMaterial as MeshStandardMaterial2
} from "three";

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/terrain.ts
var HILLS_START = 46;
var HILLS_FULL = 125;
var POND = { x: -4, z: -19.5, rx: 7, rz: 3.4, level: -0.28, depth: 1 };
function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
function pondDistance(x, z) {
  return Math.hypot((x - POND.x) / POND.rx, (z - POND.z) / POND.rz);
}
function createTerrain(seed) {
  const n1 = createNoise2D(seed * 31 + 1);
  const n2 = createNoise2D(seed * 31 + 2);
  const n3 = createNoise2D(seed * 31 + 3);
  const height = (x, z) => {
    const d = -z;
    let h = n3(x * 0.15, z * 0.15) * 0.12;
    const ramp = smoothstep(HILLS_START, HILLS_FULL, d);
    if (ramp > 0) {
      const big = 0.5 + 0.5 * n1(x * 0.011, z * 0.018);
      const mid = n2(x * 0.035, z * 0.04);
      h += ramp * (6 + 16 * big + 3 * mid) + smoothstep(150, 260, d) * 18;
    }
    const pd = pondDistance(x, z);
    if (pd < 1.35) h -= (1 - smoothstep(0.5, 1.28, pd)) * POND.depth;
    return h;
  };
  return { height, noise: (x, z) => n2(x * 0.08 + 100, z * 0.08 + 100) };
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/level.ts
function layerExtent(depth) {
  return CAMERA.range + Math.abs(depth) * 1 + 4;
}
var Occupancy = class {
  spots = [];
  add(x, z, r) {
    this.spots.push({ x, z, r });
  }
  free(x, z, r) {
    return this.spots.every((s) => Math.hypot(s.x - x, (s.z - z) * 0.6) > s.r + r);
  }
};
function generateLevel(seed, height) {
  const rng = createRng(seed);
  const props = [];
  const bonuses = [];
  const occupied = new Occupancy();
  const place = (model, layer, x, z, scale, rotY = range(rng, -0.4, 0.4)) => {
    props.push({ model, layer, x, y: height(x, z), z, scale, rotY });
  };
  const bonus = (kind, x, z, scale = 1, rotY = 0) => {
    bonuses.push({ kind, x, y: height(x, z), z, scale, rotY });
    occupied.add(x, z, kind === "windmill" ? 5 : 2.2);
  };
  bonus("peekaboo", -17, -15, 1.15, 0.15);
  bonus("signpost", 7, -10.5, 1.1, -0.2);
  bonus("scarecrow", 27, -13, 1.15, -0.1);
  bonus("pumpkin", -20.5, -10.5, 1.4);
  bonus("pumpkin", 15.5, -12.5, 1.3);
  bonus("pumpkin", 4.5, -15, 1.3);
  bonus("windmill", 46, -40, 1.6, -0.35);
  place("barn", "mid", -31, -41, 1.7, 0.35);
  occupied.add(-31, -41, 6);
  place("church", "far", -58, -104, 2.2, 0.5);
  occupied.add(-58, -104, 6);
  place("haybale", "mid", -24.5, -38.5, 1.2, 0.25);
  place("haybale", "mid", -22.8, -40.6, 1.15, 1.4);
  place("haybale", "mid", -25.6, -42.3, 1.1, -0.4);
  place("log_pile", "mid", -37.5, -38.2, 1.15, -0.3);
  occupied.add(-24, -40.5, 3);
  occupied.add(-37.5, -38.2, 2);
  occupied.add(POND.x, POND.z, POND.rx + 1.5);
  for (let i = 0; i < 14; i++) {
    const a = i / 14 * Math.PI * 2 + range(rng, -0.15, 0.15);
    const front = Math.sin(a) > 0.35;
    if (front && rng() < 0.7) continue;
    const rim = range(rng, 0.98, 1.12);
    const x = POND.x + Math.cos(a) * POND.rx * rim;
    const z = POND.z + Math.sin(a) * POND.rz * rim;
    place("reeds", "mid", x, z, range(rng, 0.9, 1.3), range(rng, 0, 6.3));
  }
  const fg = layerExtent(7);
  for (let x = -fg; x < fg; x += range(rng, 1.1, 2.4)) {
    place("grass", "foreground", x, range(rng, -4.6, -7.4), range(rng, 1.1, 1.9), range(rng, 0, Math.PI * 2));
  }
  for (let x = -fg; x < fg; x += range(rng, 6, 12)) {
    place("heather", "foreground", x, range(rng, -5.5, -7.8), range(rng, 1, 1.5), range(rng, 0, Math.PI * 2));
  }
  for (let x = -fg; x < fg; x += range(rng, 5, 9)) {
    place("bush", "foreground", x, range(rng, -5.2, -7.2), range(rng, 0.9, 1.4), range(rng, 0, Math.PI * 2));
  }
  for (const x of [-36, -9, 21, 44]) place("stump", "foreground", x + range(rng, -2, 2), range(rng, -5.5, -7), range(rng, 0.9, 1.2));
  for (const x of [-46, -26, 2, 33]) place("rock", "foreground", x + range(rng, -2, 2), range(rng, -5, -7), range(rng, 0.8, 1.3), range(rng, 0, 6));
  fenceRun(-30, 5, -8.6);
  fenceRun(12, 6, -8.9);
  function fenceRun(startX, segments, z) {
    for (let i = 0; i < segments; i++) place("fence", "foreground", startX + i * 2.1, z + range(rng, -0.08, 0.08), 1, range(rng, -0.05, 0.05));
  }
  const nearExt = layerExtent(17);
  for (let x = -nearExt; x < nearExt; x += range(rng, 1.6, 3.2)) {
    const z = range(rng, -9.5, -17);
    if (occupied.free(x, z, 0.4)) place("grass", "near", x, z, range(rng, 1, 1.6), range(rng, 0, 6.3));
  }
  for (let x = -nearExt; x < nearExt; x += range(rng, 3, 7)) {
    const z = range(rng, -10, -18);
    if (occupied.free(x, z, 0.8)) place("heather", "near", x, z, range(rng, 1.1, 1.8), range(rng, 0, 6.3));
  }
  for (let x = -nearExt; x < nearExt; x += range(rng, 4, 8)) {
    const z = range(rng, -11, -17);
    if (occupied.free(x, z, 1)) place(rng() < 0.75 ? "bush" : "rock", "near", x, z, range(rng, 1, 1.6), range(rng, 0, 6.3));
  }
  for (const [x, z] of [
    [-41, -17],
    [13, -19],
    [-55, -16],
    [59, -17]
  ]) {
    place("tree_oak", "near", x, z, range(rng, 1.5, 1.8), range(rng, 0, 6.3));
    occupied.add(x, z, 3);
  }
  const midExt = layerExtent(50);
  for (let x = -midExt; x < midExt; x += range(rng, 4, 9)) {
    const groveSize = rng() < 0.3 ? 0 : 1 + Math.floor(rng() * 3);
    for (let i = 0; i < groveSize; i++) {
      const tx = x + range(rng, -2.5, 2.5);
      const tz = range(rng, -24, -50);
      if (!occupied.free(tx, tz, 1.6)) continue;
      const kind = rng();
      place(kind < 0.5 ? "tree_pine" : kind < 0.8 ? "tree_oak" : "tree_birch", "mid", tx, tz, range(rng, 1.2, 1.9), range(rng, 0, 6.3));
      occupied.add(tx, tz, 1.2);
    }
  }
  for (let x = -midExt; x < midExt; x += range(rng, 3, 6)) {
    const z = range(rng, -22, -48);
    if (occupied.free(x, z, 1)) place(pick(rng, ["bush", "bush", "rock", "heather", "heather"]), "mid", x, z, range(rng, 1.2, 2), range(rng, 0, 6.3));
  }
  const farExt = layerExtent(130);
  for (let x = -farExt; x < farExt; x += range(rng, 1.6, 3.4)) {
    const belt = Math.sin(x * 0.035 + seed) + Math.sin(x * 0.09 + seed * 2);
    if (belt < -0.4) continue;
    const rows = belt > 0.8 ? 3 : belt > 0.2 ? 2 : 1;
    for (let r = 0; r < rows; r++) {
      const z = range(rng, -64, -128);
      if (!occupied.free(x, z, 1.5)) continue;
      place(rng() < 0.8 ? "tree_pine_far" : "tree_oak_far", "far", x, z, range(rng, 2.2, 3.4), range(rng, 0, 6.3));
    }
  }
  for (let x = -460; x <= 460; x += range(rng, 150, 190)) {
    props.push({ model: "mountains", layer: "sky", x, y: -8, z: range(rng, -360, -400), scale: range(rng, 1.05, 1.45), rotY: range(rng, -0.3, 0.3) });
  }
  const clouds = [];
  for (let i = 0; i < 14; i++) {
    clouds.push({
      x: range(rng, -360, 360),
      y: range(rng, 55, 105),
      z: range(rng, -200, -270),
      scale: range(rng, 1.2, 2.4),
      speed: range(rng, 0.8, 2.2)
    });
  }
  return { props, bonuses, clouds };
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/merge.ts
import { BufferAttribute, BufferGeometry, Mesh as Mesh5, Vector3 as Vector35 } from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
var tmp = new Vector35();
function toWorldGeometry(mesh, source, withColor) {
  const geo = mesh.geometry;
  const pos = geo.getAttribute("position");
  if (!pos) return new BufferGeometry();
  let nrm = geo.getAttribute("normal");
  if (!nrm) {
    const t = geo.clone();
    t.computeVertexNormals();
    nrm = t.getAttribute("normal");
  }
  const col = geo.getAttribute("color");
  const index = geo.getIndex();
  const count = index ? index.count : pos.count;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = withColor ? new Float32Array(count * 3) : null;
  for (let i = 0; i < count; i++) {
    const v = index ? index.getX(i) : i;
    positions.set([pos.getX(v), pos.getY(v), pos.getZ(v)], i * 3);
    normals.set([nrm.getX(v), nrm.getY(v), nrm.getZ(v)], i * 3);
    if (colors) colors.set(col ? [col.getX(v), col.getY(v), col.getZ(v)] : [1, 1, 1], i * 3);
  }
  const out = new BufferGeometry();
  out.setAttribute("position", new BufferAttribute(positions, 3));
  out.setAttribute("normal", new BufferAttribute(normals, 3));
  if (colors) out.setAttribute("color", new BufferAttribute(colors, 3));
  out.applyMatrix4(mesh.matrixWorld);
  const wind = new Float32Array(count);
  if (source.wind > 0) {
    const scale = source.object.scale.y;
    const baseY = source.object.getWorldPosition(tmp).y;
    const height = Math.max(source.height * scale, 0.01);
    for (let i = 0; i < count; i++) {
      const hn = Math.min(1, Math.max(0, (positions[i * 3 + 1] - baseY) / height));
      wind[i] = source.wind * scale * Math.pow(hn, 1.6);
    }
  }
  out.setAttribute("aWind", new BufferAttribute(wind, 1));
  return out;
}
var WIND_REACH = 2.2;
function mergeStatic(sources, options = {}) {
  const groups = /* @__PURE__ */ new Map();
  const leftovers = [];
  const tileWidth = options.tileWidth ?? 0;
  for (const source of sources) {
    source.object.updateMatrixWorld(true);
    const tile = tileWidth > 0 ? Math.floor(source.object.getWorldPosition(tmp).x / tileWidth) : 0;
    source.object.traverse((child) => {
      const mesh = child;
      if (!mesh.isMesh) return;
      if (Array.isArray(mesh.material)) {
        const copy = mesh.clone();
        mesh.matrixWorld.decompose(copy.position, copy.quaternion, copy.scale);
        leftovers.push(copy);
        return;
      }
      const material = mesh.material;
      let tiles = groups.get(material);
      if (!tiles) groups.set(material, tiles = /* @__PURE__ */ new Map());
      let list = tiles.get(tile);
      if (!list) tiles.set(tile, list = []);
      list.push(toWorldGeometry(mesh, source, material.vertexColors === true));
    });
  }
  const meshes = [];
  for (const [material, tiles] of groups) {
    for (const [, geometries] of [...tiles].sort(([a], [b]) => a - b)) {
      const merged = mergeGeometries(geometries, false);
      for (const g of geometries) g.dispose();
      if (!merged) continue;
      computeSwayBounds(merged);
      const mesh = new Mesh5(merged, material);
      mesh.name = `merged:${material.name}`;
      meshes.push(mesh);
    }
  }
  return { meshes, leftovers };
}
function tileGrid(grid, cols, tileCols, tileRows = Infinity) {
  const index = grid.getIndex();
  if (!index) throw new Error("tileGrid needs an indexed grid");
  const stride = cols + 1;
  const rows = grid.getAttribute("position").count / stride - 1;
  if (!Number.isInteger(rows) || rows < 1 || cols < 1 || tileCols < 1 || tileRows < 1) {
    throw new Error(`tileGrid: bad grid (${cols} cols, ${rows} rows) or tile size`);
  }
  const rowsPer = Math.min(rows, tileRows);
  const tx = Math.ceil(cols / tileCols);
  const ty = Math.ceil(rows / rowsPer);
  const c0 = (x) => x * tileCols;
  const c1 = (x) => Math.min(cols, (x + 1) * tileCols);
  const r0 = (y) => y * rowsPer;
  const r1 = (y) => Math.min(rows, (y + 1) * rowsPer);
  const indices = Array.from({ length: tx * ty }, () => []);
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i);
    const b = index.getX(i + 1);
    const c = index.getX(i + 2);
    const x = Math.floor(Math.min(a % stride, b % stride, c % stride) / tileCols);
    const y = Math.floor(Math.floor(Math.min(a, b, c) / stride) / rowsPer);
    const w = c1(x) - c0(x) + 1;
    const list = indices[y * tx + x];
    list.push(
      (Math.floor(a / stride) - r0(y)) * w + a % stride - c0(x),
      (Math.floor(b / stride) - r0(y)) * w + b % stride - c0(x),
      (Math.floor(c / stride) - r0(y)) * w + c % stride - c0(x)
    );
  }
  const tiles = [];
  for (let y = 0; y < ty; y++) {
    for (let x = 0; x < tx; x++) {
      const w = c1(x) - c0(x) + 1;
      const tile = new BufferGeometry();
      for (const [name, attr] of Object.entries(grid.attributes)) {
        if (!(attr instanceof BufferAttribute)) throw new Error(`tileGrid: interleaved attribute ${name}`);
        const size = attr.itemSize;
        const src = attr.array;
        const dst = new src.constructor(w * (r1(y) - r0(y) + 1) * size);
        for (let r = r0(y); r <= r1(y); r++) {
          dst.set(src.subarray((r * stride + c0(x)) * size, (r * stride + c1(x) + 1) * size), (r - r0(y)) * w * size);
        }
        tile.setAttribute(name, new BufferAttribute(dst, size, attr.normalized));
      }
      tile.setIndex(indices[y * tx + x]);
      tile.computeBoundingBox();
      tile.computeBoundingSphere();
      tiles.push(tile);
    }
  }
  return tiles;
}
function computeSwayBounds(geometry) {
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  const wind = geometry.getAttribute("aWind");
  let max = 0;
  if (wind) for (let i = 0; i < wind.count; i++) max = Math.max(max, wind.getX(i));
  if (max <= 0) return;
  geometry.boundingBox.expandByScalar(max * WIND_REACH);
  geometry.boundingSphere.radius += max * WIND_REACH;
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/shaders/grass.ts
import {
  Box3 as Box32,
  BufferAttribute as BufferAttribute2,
  Color as Color4,
  DoubleSide as DoubleSide2,
  Group as Group5,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh as Mesh6,
  ShaderMaterial as ShaderMaterial3,
  Sphere,
  Uint16BufferAttribute,
  UniformsLib,
  UniformsUtils,
  Vector3 as Vector36
} from "three";
var WIND_LEAN = 0.55;
var NATURAL_LEAN = 0.22;
var MAX_WIND_STRENGTH = 1.5;
var MAX_LEAN = WIND_LEAN * MAX_WIND_STRENGTH + NATURAL_LEAN;
var BLADE_PAD = 0.05;
var GrassField = class extends Group5 {
  constructor(material) {
    super();
    this.material = material;
    this.name = "grass-field";
  }
  get tiles() {
    return this.children;
  }
  dispose() {
    for (const tile of this.tiles) tile.geometry.dispose();
    this.material.dispose();
  }
};
function bladeAttributes() {
  const levels = [
    [0, 1],
    [0.38, 0.78],
    [0.72, 0.45]
  ];
  const pos = [];
  for (const [t, w] of levels) pos.push(-0.5 * w, t, 0, 0.5 * w, t, 0);
  pos.push(0, 1, 0);
  return {
    position: new BufferAttribute2(new Float32Array(pos), 3),
    index: new Uint16BufferAttribute([0, 1, 3, 0, 3, 2, 2, 3, 5, 2, 5, 4, 4, 5, 6], 1)
  };
}
var vertexShader2 = (
  /* glsl */
  `
  #include <common>
  #include <fog_pars_vertex>
  attribute vec3 aOffset;
  attribute vec4 aParams; // height, width, angle, dryness
  attribute float aRand;
  uniform float uTime;
  uniform vec2 uWindDir;
  uniform float uWindStrength;
  varying float vT;
  varying float vDry;
  varying float vRand;
  varying vec3 vWorld;

  void main() {
    float t = position.y;
    float h = aParams.x;
    vec3 p = vec3(position.x * aParams.y, t * h, 0.0);
    float c = cos(aParams.z);
    float s = sin(aParams.z);
    p = vec3(p.x * c, p.y, p.x * s);

    // Wind: travelling waves across the field plus slow gusts
    float ph = uTime * 2.1 - dot(aOffset.xz, uWindDir) * 0.35 + aRand * 1.5;
    float gust = 0.55 + 0.45 * sin(uTime * 0.43 - aOffset.x * 0.03);
    float sway = (0.3 + 0.7 * (sin(ph) * 0.5 + 0.5)) * gust * uWindStrength;
    float bend = t * t * h;
    vec2 natural = vec2(cos(aParams.z * 2.7), sin(aParams.z * 2.7)) * ${NATURAL_LEAN};
    vec2 lean = uWindDir * sway * ${WIND_LEAN} + natural;
    p.xz += lean * bend;
    p.y -= dot(lean, lean) * bend * 0.35;

    vec3 world = aOffset + p;
    vWorld = world;
    vT = t;
    vDry = aParams.w;
    vRand = aRand;
    vec4 mvPosition = viewMatrix * vec4(world, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`
);
var fragmentShader2 = (
  /* glsl */
  `
  #include <common>
  #include <fog_pars_fragment>
  uniform vec3 uSunDir;
  ${ATMOSPHERE_GLSL}
  uniform vec3 uRoot;
  uniform vec3 uTip;
  uniform vec3 uDry;
  uniform vec3 uSunColor;
  uniform vec3 uAmbient;
  varying float vT;
  varying float vDry;
  varying float vRand;
  varying vec3 vWorld;

  void main() {
    vec3 base = mix(uRoot, uTip, smoothstep(0.0, 1.0, vT));
    base = mix(base, uDry * (0.75 + 0.45 * vT), vDry);
    base *= 0.82 + 0.36 * vRand;
    float ao = mix(0.38, 1.0, smoothstep(0.0, 0.65, vT));
    vec3 view = normalize(vWorld - cameraPosition);
    float backlight = pow(max(dot(view, uSunDir), 0.0), 3.0) * vT;
    vec3 color = base * (uAmbient + uSunColor) * ao + uSunColor * base * backlight * 0.9;
    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #ifdef USE_FOG
      gl_FragColor.rgb = ktbAtmosphere(gl_FragColor.rgb, vWorld, vFogDepth);
    #endif
  }`
);
function createGrassField(options) {
  const { rng } = options;
  const tileWidth = options.tileWidth ?? 10;
  if (!(tileWidth > 0)) throw new RangeError(`grass tileWidth must be positive, got ${tileWidth}`);
  const buckets = /* @__PURE__ */ new Map();
  const corner = new Vector36();
  for (const [b, band] of options.bands.entries()) {
    const zMid = (band.zNear + band.zFar) / 2;
    const half = options.halfWidth(zMid);
    const area = 2 * half * Math.abs(band.zFar - band.zNear);
    const candidates = Math.round(area * band.density);
    for (let i = 0; i < candidates; i++) {
      const x = range(rng, -half, half);
      const z = range(rng, band.zNear, band.zFar);
      const keep = 0.25 + 0.75 * Math.max(0, options.clump(x, z) * 0.5 + 0.5);
      if (rng() > keep || options.blocked(x, z)) continue;
      const key = `${b}:${Math.floor(x / tileWidth)}`;
      let bucket = buckets.get(key);
      if (!bucket) buckets.set(key, bucket = { offsets: [], params: [], rands: [], box: new Box32() });
      const y = options.height(x, z) - 0.03;
      bucket.offsets.push(x, y, z);
      const dry = rng() < 0.18 ? range(rng, 0.6, 1) : 0;
      const h = range(rng, band.minHeight, band.maxHeight) * (0.75 + keep * 0.35);
      bucket.params.push(h, range(rng, 0.045, 0.085), range(rng, 0, Math.PI * 2), dry);
      bucket.rands.push(rng());
      const r = h * MAX_LEAN + BLADE_PAD;
      bucket.box.expandByPoint(corner.set(x - r, y - BLADE_PAD, z - r));
      bucket.box.expandByPoint(corner.set(x + r, y + h + BLADE_PAD, z + r));
    }
  }
  const material = new ShaderMaterial3({
    name: "ktb-grass",
    side: DoubleSide2,
    fog: true,
    uniforms: UniformsUtils.merge([
      UniformsLib.fog,
      {
        uRoot: { value: new Color4(4018722) },
        uTip: { value: new Color4(10134600) },
        uDry: { value: new Color4(12100188) },
        uSunColor: { value: new Color4(16773334).multiplyScalar(0.62) },
        uAmbient: { value: new Color4(12176608).multiplyScalar(0.42) }
      }
    ]),
    vertexShader: vertexShader2,
    fragmentShader: fragmentShader2
  });
  material.uniforms.uTime = globalUniforms.uTime;
  material.uniforms.uWindDir = globalUniforms.uWindDir;
  material.uniforms.uWindStrength = globalUniforms.uWindStrength;
  material.uniforms.uSunDir = globalUniforms.uSunDir;
  const field = new GrassField(material);
  const { position, index } = bladeAttributes();
  for (const bucket of buckets.values()) {
    const geometry = new InstancedBufferGeometry();
    geometry.setAttribute("position", position);
    geometry.setIndex(index);
    geometry.setAttribute("aOffset", new InstancedBufferAttribute(new Float32Array(bucket.offsets), 3));
    geometry.setAttribute("aParams", new InstancedBufferAttribute(new Float32Array(bucket.params), 4));
    geometry.setAttribute("aRand", new InstancedBufferAttribute(new Float32Array(bucket.rands), 1));
    geometry.instanceCount = bucket.rands.length;
    geometry.boundingBox = bucket.box;
    geometry.boundingSphere = bucket.box.getBoundingSphere(new Sphere());
    const tile = new Mesh6(geometry, material);
    tile.name = "grass-tile";
    field.add(tile);
  }
  return field;
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/shaders/sky.ts
import { BackSide, Color as Color5, Mesh as Mesh7, ShaderMaterial as ShaderMaterial4, SphereGeometry as SphereGeometry2 } from "three";
function createSky(colors) {
  const material = new ShaderMaterial4({
    name: "ktb-sky",
    side: BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZenith: { value: new Color5(colors.zenith) },
      uHorizon: { value: new Color5(colors.horizon) },
      uSunDir: globalUniforms.uSunDir,
      uTime: globalUniforms.uTime
    },
    vertexShader: (
      /* glsl */
      `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        vec4 p = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        gl_Position = p.xyww; // on the far plane
      }`
    ),
    fragmentShader: (
      /* glsl */
      `
      uniform vec3 uZenith;
      uniform vec3 uHorizon;
      uniform vec3 uSunDir;
      uniform float uTime;
      varying vec3 vDir;
      ${NOISE_GLSL}
      void main() {
        vec3 dir = normalize(vDir);
        float h = dir.y;
        float s = max(dot(dir, uSunDir), 0.0);

        vec3 col = mix(uHorizon, uZenith, pow(smoothstep(-0.02, 0.6, h), 0.75));
        // warm haze band along the horizon, strongest towards the sun
        float band = pow(1.0 - clamp(abs(h), 0.0, 1.0), 7.0);
        col = mix(col, uHorizon * vec3(1.12, 1.0, 0.86), band * (0.25 + 0.55 * pow(s, 3.0)));

        // high cirrus, projected onto a plane above the camera
        if (h > 0.0) {
          vec2 uv = dir.xz / (h + 0.15);
          uv += vec2(uTime * 0.006, uTime * 0.002);
          float c = ktbFbm(uv * 1.6 + vec2(3.0, 9.0));
          float streak = ktbFbm(vec2(uv.x * 0.6, uv.y * 3.2) + 11.0);
          c = smoothstep(0.5, 0.85, c * 0.6 + streak * 0.5);
          c *= smoothstep(0.03, 0.22, h) * (1.0 - smoothstep(0.55, 0.95, h));
          vec3 cloud = mix(vec3(1.0, 0.99, 0.97), vec3(1.0, 0.9, 0.76), pow(s, 6.0));
          col = mix(col, cloud, c * 0.5);
        }

        // sun: glare, corona and a crisp disc
        col += vec3(1.0, 0.86, 0.62) * (pow(s, 6.0) * 0.16 + pow(s, 48.0) * 0.32 + pow(s, 500.0) * 1.1);
        col = mix(col, vec3(1.0, 0.98, 0.9), smoothstep(0.9993, 0.9996, s));

        col += (ktbHash(gl_FragCoord.xy) - 0.5) / 255.0;
        gl_FragColor = vec4(col, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
    )
  });
  const sky = new Mesh7(new SphereGeometry2(1200, 32, 16), material);
  sky.name = "sky";
  sky.renderOrder = 100;
  sky.frustumCulled = false;
  return sky;
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/shaders/water.ts
import { CircleGeometry, Color as Color6, Mesh as Mesh8, ShaderMaterial as ShaderMaterial5, UniformsLib as UniformsLib2, UniformsUtils as UniformsUtils2, Vector4 } from "three";
var MAX_RIPPLES = 4;
var vertexShader3 = (
  /* glsl */
  `
  #include <common>
  #include <fog_pars_vertex>
  varying vec3 vWorld;
  varying vec2 vLocal;
  void main() {
    vLocal = position.xz * 1.25; // 1.0 = bowl rim
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }`
);
var fragmentShader3 = (
  /* glsl */
  `
  #include <common>
  #include <fog_pars_fragment>
  uniform vec3 uSunDir;
  uniform float uTime;
  uniform vec3 uDeep;
  uniform vec3 uShallow;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec4 uRipples[${MAX_RIPPLES}];
  varying vec3 vWorld;
  varying vec2 vLocal;
  ${NOISE_GLSL}
  ${ATMOSPHERE_GLSL}

  float waves(vec2 p) {
    return sin(p.x * 1.4 + uTime * 1.2) * 0.35
         + sin(p.y * 2.1 - uTime * 0.9 + p.x * 0.4) * 0.25
         + ktbNoise(p * 2.3 + vec2(uTime * 0.35, -uTime * 0.2)) * 0.6;
  }

  float ripples(vec2 p) {
    float sum = 0.0;
    for (int i = 0; i < ${MAX_RIPPLES}; i++) {
      vec4 r = uRipples[i];
      float age = uTime - r.z;
      if (age < 0.0 || age > 2.4) continue;
      float d = length(p - r.xy);
      float front = age * 2.4;
      sum += sin((d - front) * 9.0) * exp(-abs(d - front) * 2.5) * (1.0 - age / 2.4) * r.w;
    }
    return sum;
  }

  void main() {
    vec2 p = vWorld.xz;
    float e = 0.12;
    float h0 = waves(p) + ripples(p);
    float hx = waves(p + vec2(e, 0.0)) + ripples(p + vec2(e, 0.0));
    float hz = waves(p + vec2(0.0, e)) + ripples(p + vec2(0.0, e));
    vec3 n = normalize(vec3((h0 - hx) / e * 0.18, 1.0, (h0 - hz) / e * 0.18));

    vec3 v = normalize(cameraPosition - vWorld);
    float fresnel = 0.03 + 0.97 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
    vec3 refl = reflect(-v, n);
    vec3 sky = mix(uHorizon, uZenith, clamp(refl.y * 1.8, 0.0, 1.0));
    float spec = pow(max(dot(refl, uSunDir), 0.0), 220.0) * 4.0 + pow(max(dot(refl, uSunDir), 0.0), 18.0) * 0.12;

    float r = length(vLocal);
    vec3 body = mix(uDeep, uShallow, smoothstep(0.35, 1.0, r));
    vec3 color = mix(body, sky, fresnel) + vec3(1.0, 0.94, 0.8) * spec;
    float foam = smoothstep(0.86, 0.98, r) * (0.55 + 0.45 * sin(uTime * 1.4 + atan(vLocal.y, vLocal.x) * 7.0));
    color = mix(color, vec3(0.9, 0.92, 0.88), foam * 0.4);

    gl_FragColor = vec4(color, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    #ifdef USE_FOG
      gl_FragColor.rgb = ktbAtmosphere(gl_FragColor.rgb, vWorld, vFogDepth);
    #endif
  }`
);
var Pond = class {
  constructor(shape, sky) {
    this.shape = shape;
    const geometry = new CircleGeometry(1, 64);
    geometry.rotateX(-Math.PI / 2);
    const material = new ShaderMaterial5({
      name: "ktb-water",
      fog: true,
      uniforms: UniformsUtils2.merge([
        UniformsLib2.fog,
        {
          uDeep: { value: new Color6(2046778) },
          uShallow: { value: new Color6(5204810) },
          uZenith: { value: new Color6(sky.zenith) },
          uHorizon: { value: new Color6(sky.horizon) },
          uRipples: { value: Array.from({ length: MAX_RIPPLES }, () => new Vector4(0, 0, -100, 0)) }
        }
      ]),
      vertexShader: vertexShader3,
      fragmentShader: fragmentShader3
    });
    material.uniforms.uTime = globalUniforms.uTime;
    material.uniforms.uSunDir = globalUniforms.uSunDir;
    this.mesh = new Mesh8(geometry, material);
    this.mesh.name = "pond";
    this.mesh.position.set(shape.x, shape.level, shape.z);
    this.mesh.scale.set(shape.rx * 1.25, 1, shape.rz * 1.25);
    this.mesh.userData.water = true;
  }
  mesh;
  next = 0;
  /** Starts an expanding ripple ring at a world position. */
  ripple(x, z, strength = 1) {
    const slot = this.mesh.material.uniforms.uRipples.value[this.next];
    slot.set(x, z, globalUniforms.uTime.value, strength);
    this.next = (this.next + 1) % MAX_RIPPLES;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
};

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/World.ts
var SKY = {
  zenith: 5214160,
  horizon: 13952234,
  fogNear: 50,
  fogFar: 420
};
var SHADOW_LAYERS = /* @__PURE__ */ new Set(["foreground", "near", "mid"]);
var PROP_TILE = { foreground: 24, near: 32, mid: 48, far: 96 };
var GROUND = {
  grass: new Color7(PALETTE.grass),
  dry: new Color7(PALETTE.grass_dry),
  heather: new Color7(PALETTE.heather),
  peat: new Color7(4868650)
};
var World = class {
  constructor(scene, models, seed, effects) {
    this.scene = scene;
    this.root.name = "world";
    scene.add(this.root);
    scene.fog = new Fog(SKY.horizon, SKY.fogNear, SKY.fogFar);
    const terrain = createTerrain(seed);
    this.height = terrain.height;
    this.sky = createSky(SKY);
    scene.add(this.sky);
    this.owned.push(this.sky.geometry, this.sky.material);
    const hemi = new HemisphereLight(14872575, 7166520, 1.5);
    this.root.add(hemi);
    this.sun = new DirectionalLight(16773334, 2.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const sc = this.sun.shadow.camera;
    sc.left = -60;
    sc.right = 60;
    sc.top = 40;
    sc.bottom = -40;
    sc.near = 1;
    sc.far = 200;
    this.sun.shadow.bias = -4e-4;
    this.sun.shadow.normalBias = 0.03;
    this.root.add(this.sun, this.sun.target);
    for (const ground of this.createGround(terrain.noise)) this.root.add(ground);
    this.pond = new Pond(POND, SKY);
    this.pond.mesh.layers.enable(HIT_LAYER);
    this.root.add(this.pond.mesh);
    this.owned.push(this.pond);
    const grass = createGrassField({
      rng: createRng(seed * 101 + 5),
      height: this.height,
      clump: (x, z) => terrain.noise(x * 1.7, z * 1.7),
      halfWidth: (z) => layerExtent(z),
      blocked: (x, z) => pondDistance(x, z) < 1.08,
      bands: [
        { zNear: -3.2, zFar: -9, density: 12, minHeight: 0.28, maxHeight: 0.55 },
        { zNear: -9, zFar: -20, density: 7, minHeight: 0.35, maxHeight: 0.7 },
        { zNear: -20, zFar: -36, density: 2.2, minHeight: 0.5, maxHeight: 0.95 }
      ]
    });
    this.root.add(grass);
    this.owned.push(grass);
    const level = generateLevel(seed, this.height);
    const byLayer = /* @__PURE__ */ new Map();
    for (const p of level.props) {
      const asset = models[p.model];
      const obj = instantiate(asset);
      obj.position.set(p.x, p.y, p.z);
      obj.scale.setScalar(p.scale);
      obj.rotation.y = p.rotY;
      let list = byLayer.get(p.layer);
      if (!list) byLayer.set(p.layer, list = []);
      list.push({ object: obj, wind: WIND_AMPLITUDE[p.model] ?? 0, height: modelHeight(asset.scene) });
    }
    for (const [layer, sources] of byLayer) {
      const { meshes, leftovers } = mergeStatic(sources, { tileWidth: PROP_TILE[layer] });
      const swaying = layer !== "sky" && sources.some((s) => s.wind > 0);
      for (const mesh of meshes) {
        if (swaying && mesh.material instanceof MeshStandardMaterial2) {
          mesh.material = materialVariant(mesh.material, { wind: true, rim: true });
        }
        mesh.castShadow = SHADOW_LAYERS.has(layer);
        mesh.receiveShadow = layer !== "sky";
        if (layer !== "sky") mesh.layers.enable(HIT_LAYER);
        mesh.userData.layer = layer;
        this.root.add(mesh);
        this.owned.push(mesh.geometry);
      }
      for (const obj of leftovers) this.root.add(obj);
    }
    for (const placement of level.bonuses) {
      const target = createBonusTarget(placement, models, effects);
      this.bonuses.push(target);
      this.root.add(target.root);
    }
    for (const c of level.clouds) {
      const cloud2 = instantiate(models.cloud);
      cloud2.position.set(c.x, c.y, c.z);
      cloud2.scale.setScalar(c.scale);
      this.clouds.push({ object: cloud2, speed: c.speed });
      this.root.add(cloud2);
    }
  }
  root = new Group6();
  bonuses = [];
  height;
  pond;
  clouds = [];
  sun;
  sky;
  owned = [];
  groundColor(x, z, noise, out) {
    const n = noise(x, z);
    const n2 = noise(x * 0.37 + 50, z * 0.37 - 20);
    out.copy(GROUND.grass).lerp(GROUND.dry, Math.max(0, n) * 0.9);
    out.lerp(GROUND.heather, Math.max(0, n2 - 0.15) * 1.1);
    const pd = pondDistance(x, z);
    if (pd < 1.7) out.lerp(GROUND.peat, (1 - Math.min(1, Math.max(0, (pd - 0.9) / 0.8))) * 0.75);
    return out;
  }
  /**
   * Two grids: 1.25 m cells in the play area, 5 m cells behind. The near grid's
   * last row is interpolated from the coarse grid so the seam has no cracks.
   */
  createGround(noise) {
    const material = patchMaterial(
      new MeshStandardMaterial2({ vertexColors: true, flatShading: true, roughness: 1, name: "ground" }),
      { groundDetail: true }
    );
    this.owned.push(material);
    const color = new Color7();
    const seamZ = -62;
    const build = (x0, x1, z0, z1, step, tile, heightAt) => {
      const cols = Math.round((x1 - x0) / step);
      const rows = Math.round((z0 - z1) / step);
      const positions = new Float32Array((cols + 1) * (rows + 1) * 3);
      const colors = new Float32Array((cols + 1) * (rows + 1) * 3);
      for (let r = 0; r <= rows; r++) {
        const z = z0 - r * step;
        for (let c = 0; c <= cols; c++) {
          const x = x0 + c * step;
          const i = (r * (cols + 1) + c) * 3;
          positions.set([x, heightAt(x, z), z], i);
          this.groundColor(x, z, noise, color);
          colors.set([color.r, color.g, color.b], i);
        }
      }
      const index = [];
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          const a = r * (cols + 1) + c;
          const b = a + 1;
          const d = a + cols + 1;
          const e = d + 1;
          index.push(a, b, d, b, e, d);
        }
      }
      const geometry = new BufferGeometry2();
      geometry.setAttribute("position", new BufferAttribute3(positions, 3));
      geometry.setAttribute("color", new BufferAttribute3(colors, 3));
      geometry.setIndex(index);
      geometry.computeVertexNormals();
      const tiles = tileGrid(geometry, cols, ...tile);
      geometry.dispose();
      return tiles.map((part2) => {
        this.owned.push(part2);
        const mesh = new Mesh9(part2, material);
        mesh.receiveShadow = true;
        mesh.layers.enable(HIT_LAYER);
        mesh.name = "ground";
        return mesh;
      });
    };
    const coarse = 5;
    const seamHeight = (x) => {
      const xa = Math.floor(x / coarse) * coarse;
      const t = (x - xa) / coarse;
      return this.height(xa, seamZ) * (1 - t) + this.height(xa + coarse, seamZ) * t;
    };
    const near = build(-110, 110, 5.5, seamZ, 1.25, [48, 27], (x, z) => z <= seamZ + 1e-6 ? seamHeight(x) : this.height(x, z));
    const far = build(-520, 520, seamZ, -482, coarse, [52, 42], this.height);
    return [...near, ...far];
  }
  update(dt, cameraX) {
    this.sky.position.set(cameraX, 0, 0);
    this.sun.target.position.set(cameraX, 0, -24);
    this.sun.position.set(cameraX - 30, 48, 22);
    for (const target of this.bonuses) target.update(dt);
    for (const cloud2 of this.clouds) {
      const p = cloud2.object.position;
      p.x += cloud2.speed * dt;
      if (p.x > 420) p.x -= 840;
    }
  }
  resetTargets() {
    for (const target of this.bonuses) target.reset();
  }
  dispose() {
    this.scene.remove(this.sky);
    this.root.removeFromParent();
    this.sun.dispose();
    for (const o of this.owned) o.dispose();
    this.owned.length = 0;
  }
};
var heights = /* @__PURE__ */ new WeakMap();
function modelHeight(scene) {
  let h = heights.get(scene);
  if (h === void 0) {
    let max = 0;
    scene.updateMatrixWorld(true);
    scene.traverse((o) => {
      const mesh = o;
      if (!mesh.isMesh) return;
      mesh.geometry.computeBoundingBox();
      const box = mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
      max = Math.max(max, box.max.y);
    });
    h = Math.max(max, 0.01);
    heights.set(scene, h);
  }
  return h;
}

// ../../../AppData/Local/Temp/killthebird-src/packages/killthebird/src/engine/Game.ts
function findShootable(object) {
  for (let o = object; o; o = o.parent) {
    const s = o.userData.shootable;
    if (s) return s;
  }
  return null;
}
function setKey(key, i, value) {
  if (key[i] === value) return 0;
  key[i] = value;
  return 1;
}
var Game = class {
  constructor(container, options = {}) {
    this.container = container;
    this.options = resolveOptions(options);
    this.muted = this.options.muted;
    this.difficulty = this.options.difficulty;
    this.basePixelRatio = Math.min(globalThis.devicePixelRatio || 1, this.options.maxPixelRatio);
    this.adaptive = this.options.adaptiveQuality ? new AdaptiveResolution(this.basePixelRatio) : null;
    this.session = new Session({
      duration: this.options.duration,
      shells: this.options.shells,
      reloadTime: this.options.reloadTime
    });
    if (getComputedStyle(container).position === "static") container.style.position = "relative";
    this.wrapper = document.createElement("div");
    Object.assign(this.wrapper.style, {
      position: "absolute",
      inset: "0",
      overflow: "hidden",
      touchAction: "none",
      userSelect: "none",
      webkitUserSelect: "none"
    });
    container.insertBefore(this.wrapper, container.firstChild);
    this.overlay = new Overlay(this.wrapper);
    this.input = new Input(container, this.wrapper, {
      shoot: () => this.shoot(),
      reload: () => this.reload(),
      togglePause: () => this.session.state === "paused" ? this.resume() : this.pause(),
      toggleFullscreen: () => this.toggleFullscreen()
    });
    this.audio = new GameAudio(this.options.assetsBaseUrl, this.options);
    this.raycaster.layers.set(HIT_LAYER);
    try {
      this.renderer = new WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    } catch (err) {
      this.fail(new Error("WebGL is not available in this browser.", { cause: err }), "webgl");
      return;
    }
    const r = this.renderer;
    r.setPixelRatio(this.basePixelRatio);
    r.toneMapping = NeutralToneMapping;
    r.toneMappingExposure = 1.05;
    r.shadowMap.enabled = true;
    r.shadowMap.type = PCFShadowMap;
    Object.assign(r.domElement.style, { display: "block", width: "100%", height: "100%" });
    this.wrapper.insertBefore(r.domElement, this.overlay.root);
    this.observe();
    this.resize();
    this.effects = new Effects(this.scene);
    this.scene.add(this.impacts.group, this.screen.mesh);
    this.lastFrame = performance.now();
    this.raf = requestAnimationFrame(this.frame);
    if (this.options.debug) globalThis.__killthebird = this;
    void this.load();
  }
  options;
  emitter = new Emitter();
  session;
  wrapper;
  overlay;
  input;
  audio;
  cameraController = new CameraController();
  scene = new Scene();
  raycaster = new Raycaster();
  ndc = new Vector22();
  tmp = new Vector37();
  renderer = null;
  /** devicePixelRatio capped by maxPixelRatio; adaptive quality scales it down. */
  basePixelRatio;
  adaptive;
  adaptiveLast = 0;
  effects = null;
  impacts = new Impacts();
  screen = new ScreenOverlay();
  world = null;
  birds = null;
  muted;
  difficulty;
  loadProgress = 0;
  error = null;
  errorCode = null;
  raf = 0;
  lastFrame = 0;
  visible = true;
  destroyed = false;
  /** Values emitHud last reported, for change detection without a key string. */
  hudKey = [];
  cursorPlaying = null;
  fps = { frames: 0, time: 0, value: 0 };
  cleanup = [];
  get state() {
    return this.session.state;
  }
  on(event, listener) {
    return this.emitter.on(event, listener);
  }
  // --- lifecycle -------------------------------------------------------------
  async load() {
    try {
      const models = await loadModels(this.options.assetsBaseUrl, (p) => {
        this.loadProgress = p;
        this.emitHud();
      });
      if (this.destroyed) return;
      const rng = createRng(this.options.seed * 7919 + 13);
      this.world = new World(this.scene, models, this.options.seed, this.effects);
      this.birds = new BirdManager(models.chicken, rng, DIFFICULTY[this.difficulty], this.world.height);
      this.scene.add(this.birds.root);
      this.renderer?.compile(this.scene, this.cameraController.camera);
      this.session.setReady();
      this.emitState();
      if (this.options.autoStart) this.start();
    } catch (err) {
      this.fail(err instanceof Error ? err : new Error(String(err)));
    }
  }
  fail(err, code = "load") {
    console.error("[killthebird]", err);
    this.error = err.message;
    this.errorCode = code;
    this.session.setError();
    this.emitter.emit("error", err);
    this.emitState();
  }
  observe() {
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(this.container);
    this.cleanup.push(() => ro.disconnect());
    const io = new IntersectionObserver((entries) => {
      this.visible = entries.some((e) => e.isIntersecting);
      if (!this.visible) this.pause();
      this.adaptive?.reset();
    });
    io.observe(this.container);
    this.cleanup.push(() => io.disconnect());
    const onVisibility = () => {
      if (document.hidden) this.pause();
      this.adaptive?.reset();
    };
    document.addEventListener("visibilitychange", onVisibility);
    this.cleanup.push(() => document.removeEventListener("visibilitychange", onVisibility));
    this.cleanup.push(
      onFullscreenChange(() => {
        if (isFullscreen(this.container)) this.container.focus({ preventScroll: true });
        this.resize();
        this.emitHud();
      })
    );
  }
  resize() {
    if (!this.renderer) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(width, height, false);
    this.cameraController.resize(width, height);
    this.screen.setAspect(width / height);
    this.adaptive?.reset();
  }
  start() {
    if (this.destroyed) return;
    this.audio.unlock();
    if (!this.session.start()) return;
    this.world?.resetTargets();
    this.audio.startMusic();
    this.container.focus({ preventScroll: true });
    this.emitter.emit("start", void 0);
    this.emitState();
  }
  pause() {
    if (!this.session.pause()) return;
    this.audio.suspend();
    this.emitState();
  }
  resume() {
    this.audio.unlock();
    if (!this.session.resume()) return;
    this.audio.resume();
    this.container.focus({ preventScroll: true });
    this.emitState();
  }
  reset() {
    if (!this.session.reset()) return;
    this.audio.resume();
    this.audio.stopMusic();
    this.world?.resetTargets();
    this.cameraController.reset();
    this.emitState();
  }
  setMuted(muted) {
    this.muted = muted;
    this.audio.setMuted(muted);
    this.emitHud();
  }
  setDifficulty(difficulty) {
    if (this.destroyed || difficulty === this.difficulty || !(difficulty in DIFFICULTY)) return;
    this.difficulty = difficulty;
    this.birds?.setDifficulty(DIFFICULTY[difficulty]);
    this.emitHud();
  }
  setFullscreen(on) {
    if (this.destroyed || on === isFullscreen(this.container)) return;
    if (on) requestFullscreen(this.container);
    else exitFullscreen();
  }
  toggleFullscreen() {
    this.setFullscreen(!isFullscreen(this.container));
  }
  setPan(direction) {
    this.input.keyDirection = Math.max(-1, Math.min(1, Math.sign(direction || 0)));
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    cancelAnimationFrame(this.raf);
    for (const fn of this.cleanup) fn();
    if (isFullscreen(this.container)) exitFullscreen();
    this.input.dispose();
    this.audio.dispose();
    this.birds?.dispose();
    this.world?.dispose();
    this.effects?.dispose();
    this.impacts.dispose();
    this.screen.dispose();
    this.overlay.dispose();
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer.forceContextLoss();
    }
    this.wrapper.remove();
    this.emitter.clear();
  }
  // --- gameplay ----------------------------------------------------------------
  shoot() {
    const result = this.session.fire();
    if (result === "inactive" || result === "cooldown") return;
    if (result === "empty" || result === "reloading") {
      this.audio.play("empty");
      return;
    }
    this.audio.play("shot", 1, 0.95 + Math.random() * 0.1);
    this.cameraController.kick();
    this.overlay.kick();
    this.screen.flash();
    const camera = this.cameraController.camera;
    const width = this.container.clientWidth || 1;
    const height = this.container.clientHeight || 1;
    this.ndc.set(this.input.x / width * 2 - 1, -(this.input.y / height) * 2 + 1);
    this.raycaster.setFromCamera(this.ndc, camera);
    const hits = this.raycaster.intersectObject(this.scene, true);
    const first = hits[0];
    const target = first ? findShootable(first.object) : null;
    let hit = false;
    if (target instanceof Bird && target.alive) {
      hit = true;
      const points = target.points;
      target.hit();
      this.effects?.burst(target.root.position, BURSTS.feathers, target.scale);
      this.impacts.spawn(target.root.position, IMPACT_COLORS.bird, target.scale * 2.2);
      this.audio.play("hit", 0.9, 0.9 + Math.random() * 0.25);
      this.scoreHit(points, target.layer, "bird", target.root.position);
    } else if (target instanceof BonusTarget && target.hittable && first) {
      hit = true;
      target.hit(first.point);
      this.impacts.spawn(first.point, IMPACT_COLORS.bonus, first.distance * 0.09);
      this.audio.play("bonus");
      this.scoreHit(target.points, "bonus", target.kind, first.point);
    } else if (first?.object.userData.water && this.world) {
      this.effects?.burst(first.point, BURSTS.splash, Math.max(0.8, first.distance / 14));
      this.world.pond.ripple(first.point.x, first.point.z);
      this.impacts.spawn(first.point, IMPACT_COLORS.water, first.distance * 0.06, 0.35);
    } else if (first) {
      const distance = first.distance;
      this.effects?.burst(first.point, BURSTS.dust, Math.max(0.6, distance / 12));
      this.impacts.spawn(first.point, IMPACT_COLORS.ground, distance * 0.05, 0.3);
    }
    this.emitter.emit("shot", { hit, shellsLeft: this.session.weapon.shells });
    this.emitHud();
  }
  scoreHit(points, layer, target, at) {
    this.session.registerHit(points, layer);
    const screen = this.toScreen(at);
    this.overlay.popup(screen.x, screen.y, `+${points}`, layer === "bonus" ? "#7cf3ff" : "#ffe14d", points >= 25);
    this.emitter.emit("hit", {
      points,
      layer,
      target,
      totalScore: this.session.score,
      screenX: screen.x,
      screenY: screen.y
    });
  }
  reload() {
    if (this.session.reload()) {
      this.audio.play("reload");
      this.emitter.emit("reload", void 0);
      this.emitHud();
    }
  }
  toScreen(world) {
    const p = this.tmp.copy(world).project(this.cameraController.camera);
    return {
      x: (p.x + 1) / 2 * this.container.clientWidth,
      y: (1 - p.y) / 2 * this.container.clientHeight
    };
  }
  endRound() {
    this.audio.stopMusic(1.2);
    this.audio.play("end");
    const result = this.session.result();
    this.emitter.emit("end", result);
    this.emitState();
  }
  // --- frame loop ----------------------------------------------------------------
  frame = (now) => {
    this.raf = requestAnimationFrame(this.frame);
    const dt = Math.min(0.05, Math.max(0, (now - this.lastFrame) / 1e3));
    this.lastFrame = now;
    if (!this.visible || !this.renderer) return;
    globalUniforms.uTime.value = now / 1e3 % 3600;
    this.screen.update(dt);
    this.impacts.update();
    const state = this.session.state;
    if (state !== "paused") {
      const { ended } = this.session.update(dt);
      if (ended) this.endRound();
      const playing2 = this.session.state === "playing";
      this.cameraController.update(dt, this.input, playing2);
      const camX = this.cameraController.x;
      this.world?.update(dt, camX);
      const cam = this.cameraController;
      this.birds?.update(dt, camX, cam.fov, cam.aspect, state !== "loading" && state !== "error");
      this.effects?.update(dt);
    }
    const playing = this.session.state === "playing";
    this.overlay.setCrosshair(this.input.x, this.input.y, playing && this.input.inside);
    if (playing !== this.cursorPlaying) {
      this.cursorPlaying = playing;
      this.wrapper.style.cursor = playing ? "none" : "default";
    }
    this.renderer.render(this.scene, this.cameraController.camera);
    if (this.adaptive) this.adapt(this.adaptive, this.renderer, now);
    if (this.options.debug) this.updateDebug(dt);
    this.emitHud();
  };
  /** Feeds the frame time to the adaptive resolution and applies a new pixel ratio. */
  adapt(adaptive, renderer, now) {
    const state = this.session.state;
    const active = state === "ready" || state === "playing" || state === "ended";
    if (adaptive.update(now - this.adaptiveLast, active)) {
      renderer.setPixelRatio(this.basePixelRatio * adaptive.scale);
    }
    this.adaptiveLast = now;
  }
  updateDebug(dt) {
    this.fps.frames++;
    this.fps.time += dt;
    if (this.fps.time < 0.5) return;
    this.fps.value = Math.round(this.fps.frames / this.fps.time);
    this.fps.frames = 0;
    this.fps.time = 0;
    const info = this.renderer.info.render;
    this.overlay.debug(
      `${this.fps.value} fps
${info.calls} draw calls
${(info.triangles / 1e3).toFixed(1)}k tris
${this.renderer.getPixelRatio().toFixed(2)} px ratio
cam x ${this.cameraController.x.toFixed(1)}`
    );
  }
  // --- HUD -----------------------------------------------------------------------
  getHud() {
    const s = this.session;
    return {
      state: s.state,
      score: s.score,
      shells: s.weapon.shells,
      maxShells: s.weapon.capacity,
      reloading: s.weapon.reloading,
      timeLeft: s.timeLeft,
      duration: this.options.duration,
      loadProgress: this.loadProgress,
      muted: this.muted,
      difficulty: this.difficulty,
      fullscreen: isFullscreen(this.container),
      fullscreenSupported: fullscreenSupported(this.container),
      lastResult: s.state === "ended" ? s.result() : null,
      error: this.error,
      errorCode: this.errorCode
    };
  }
  emitHud() {
    const s = this.session;
    const k = this.hudKey;
    const changed = setKey(k, 0, s.state) | setKey(k, 1, s.score) | setKey(k, 2, s.weapon.shells) | setKey(k, 3, s.weapon.reloading) | setKey(k, 4, Math.ceil(s.timeLeft)) | setKey(k, 5, Math.round(this.loadProgress * 100)) | setKey(k, 6, this.muted) | setKey(k, 7, this.difficulty) | setKey(k, 8, isFullscreen(this.container)) | setKey(k, 9, this.error);
    if (!changed) return;
    this.emitter.emit("hud", this.getHud());
  }
  emitState() {
    this.emitter.emit("state", this.session.state);
    this.emitHud();
  }
};
function createGame(container, options) {
  return new Game(container, options);
}
export {
  BIRD_LAYERS,
  BONUS_POINTS,
  DEFAULT_OPTIONS,
  createGame
};
