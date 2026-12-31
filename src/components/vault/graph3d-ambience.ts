/**
 * Light around the 3D graph: a halo behind each document, pulses that travel along the links in
 * their direction, a reticle around the selected document and faint dust behind everything.
 * Decoration only: it is never picked, takes its colours from the theme and can be turned off.
 * The movement is worked out in the shaders from one clock, so a frame costs a few draw calls.
 */
import type * as Three from "three";
import { pulseLinks } from "@/domain/vault/graph-motion";
import type { Rgba } from "./graph-paint";

/** Links with a pulse at a time, and points in the tail of each. */
const PULSES = 420;
const TAIL = 14;
/** The reticle is never smaller than this on screen (pixels from its centre). */
const RETICLE = 22;
const DUST = 700;

const FRAGMENT = `
  varying vec3 vColor;
  varying float vAlpha;
  uniform float sharp;
  void main() {
    float away = length(gl_PointCoord - 0.5) * 2.0;
    if (away >= 1.0 || vAlpha <= 0.0) discard;
    float glow = pow(1.0 - away, sharp);
    gl_FragColor = vec4(vColor, glow * vAlpha);
    #include <colorspace_fragment>
  }`;

const HALO = `
  attribute vec3 tint;
  attribute float size;
  attribute float phase;
  uniform float time;
  uniform float scale;
  uniform float ratio;
  uniform float strength;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vec4 seen = modelViewMatrix * vec4(position, 1.0);
    float breath = 0.5 + 0.5 * sin(time * 0.9 + phase);
    vColor = tint;
    vAlpha = size > 0.0 ? strength * (0.75 + 0.25 * breath) : 0.0;
    gl_PointSize = clamp(size * (9.0 + 1.2 * breath) * scale / max(1.0, -seen.z), 26.0 * ratio, 300.0);
    gl_Position = projectionMatrix * seen;
  }`;

const PULSE = `
  attribute vec3 finish;
  attribute vec3 tint;
  attribute vec3 beat;
  uniform float time;
  uniform float scale;
  uniform float ratio;
  uniform float strength;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    // beat: when it leaves, how fast it goes, and its place in the tail (0 leads, 1 ends).
    float way = fract(time * beat.y + beat.x) * 1.25 - beat.z * 0.24;
    vec4 seen = modelViewMatrix * vec4(mix(position, finish, clamp(way, 0.0, 1.0)), 1.0);
    float inside = smoothstep(0.0, 0.08, way) * (1.0 - smoothstep(0.92, 1.0, way));
    vColor = tint;
    vAlpha = strength * inside * pow(1.0 - beat.z, 1.6);
    gl_PointSize = clamp((6.5 - 4.0 * beat.z) * scale / max(1.0, -seen.z), (5.5 - 3.5 * beat.z) * ratio, 24.0 * ratio);
    gl_Position = projectionMatrix * seen;
  }`;

const SPECK = `
  attribute float size;
  uniform vec3 tone;
  uniform float strength;
  uniform float ratio;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = tone;
    vAlpha = strength * (0.35 + 0.65 * size);
    gl_PointSize = (1.6 + 2.4 * size) * ratio;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;

export type Ambience = ReturnType<typeof createAmbience>;

export function createAmbience(THREE: typeof Three, scene: Three.Scene) {
  const root = new THREE.Group();
  scene.add(root);
  const clock = { value: 0 };
  const scale = { value: 1 };
  const ratio = { value: 1 };

  const points = (vertexShader: string, sharp: number, order: number) => {
    const geometry = new THREE.BufferGeometry();
    const material = new THREE.ShaderMaterial({
      vertexShader,
      fragmentShader: FRAGMENT,
      transparent: true,
      depthWrite: false,
      uniforms: {
        time: clock,
        scale,
        ratio,
        sharp: { value: sharp },
        strength: { value: 1 },
        tone: { value: new THREE.Color() },
      },
    });
    const object = new THREE.Points(geometry, material);
    object.frustumCulled = false;
    object.renderOrder = order;
    root.add(object);
    return { geometry, material, object };
  };
  const dust = points(SPECK, 1, -3);
  const halos = points(HALO, 2.2, -2);
  const pulses = points(PULSE, 1.4, 3);

  // Dust fills a shell around what is looked at, and turns very slowly.
  const specks = new Float32Array(DUST * 3);
  const speckSizes = new Float32Array(DUST);
  for (let at = 0; at < DUST; at += 1) {
    const height = Math.random() * 2 - 1;
    const turn = Math.random() * Math.PI * 2;
    const flat = Math.sqrt(1 - height * height);
    const away = 1.1 + Math.random() * 2.2;
    specks.set([Math.cos(turn) * flat * away, height * away, Math.sin(turn) * flat * away], at * 3);
    speckSizes[at] = Math.random() ** 3;
  }
  dust.geometry.setAttribute("position", new THREE.BufferAttribute(specks, 3));
  dust.geometry.setAttribute("size", new THREE.BufferAttribute(speckSizes, 1));

  // The reticle: two broken rings that face the camera and turn against each other.
  const reticle = new THREE.Group();
  const reticleMaterial = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    side: THREE.DoubleSide,
  });
  const ring = (radius: number, width: number, arcs: number, open: number) => {
    const group = new THREE.Group();
    const step = (Math.PI * 2) / arcs;
    for (let arc = 0; arc < arcs; arc += 1) {
      const shape = new THREE.RingGeometry(radius, radius + width, 28, 1, arc * step, step - open);
      const mesh = new THREE.Mesh(shape, reticleMaterial);
      mesh.renderOrder = 4;
      group.add(mesh);
    }
    reticle.add(group);
    return group;
  };
  const outer = ring(2.5, 0.1, 3, 0.55);
  const inner = ring(2.05, 0.06, 2, 1.5);
  reticle.visible = false;
  root.add(reticle);

  let ends: Int32Array = new Int32Array(0);
  let carrying: number[] = [];
  let starts = new Float32Array(0);
  let finishes = new Float32Array(0);
  let selected: number | undefined;
  let selectedAt = 0;

  const dynamic = (array: Float32Array, axes: number) => {
    const attribute = new THREE.BufferAttribute(array, axes);
    attribute.setUsage(THREE.DynamicDrawUsage);
    return attribute;
  };
  const touch = (geometry: Three.BufferGeometry, ...names: string[]) => {
    for (const name of names) {
      const attribute = geometry.getAttribute(name);
      if (attribute) attribute.needsUpdate = true;
    }
  };

  return {
    /** The arrays the graph is drawn from: they are shared, not copied. */
    share(positions: Float32Array, sizes: Float32Array, tints: Float32Array) {
      const { geometry } = halos;
      if (geometry.getAttribute("position")?.array !== positions)
        geometry.setAttribute("position", dynamic(positions, 3));
      if (geometry.getAttribute("size")?.array !== sizes) {
        geometry.setAttribute("size", dynamic(sizes, 1));
        const phases = Float32Array.from(sizes, () => Math.random() * Math.PI * 2);
        geometry.setAttribute("phase", new THREE.BufferAttribute(phases, 1));
      }
      if (geometry.getAttribute("tint")?.array !== tints)
        geometry.setAttribute("tint", dynamic(tints, 3));
      const known = Math.min(positions.length / 3, sizes.length, tints.length / 3);
      geometry.setDrawRange(0, known);
    },

    /** Documents or links moved or changed size. */
    moved(positions: Float32Array) {
      touch(halos.geometry, "position", "size");
      if (positions.length === 0) return;
      carrying.forEach((link, pulse) => {
        const a = ends[link * 2]! * 3;
        const b = ends[link * 2 + 1]! * 3;
        for (let part = 0; part < TAIL; part += 1) {
          const out = (pulse * TAIL + part) * 3;
          for (let axis = 0; axis < 3; axis += 1) {
            starts[out + axis] = positions[a + axis]!;
            finishes[out + axis] = positions[b + axis]!;
          }
        }
      });
      touch(pulses.geometry, "position", "finish");
    },

    tinted() {
      touch(halos.geometry, "tint");
    },

    /** Colours of the theme, and which links and document stand out. */
    paint(options: {
      links: Int32Array;
      tints: Float32Array;
      active: number | undefined;
      route: number[] | null;
      /** Others are highlighted (orphans, bridges): the pulses would distract from them. */
      quiet: boolean;
      accent: Rgba;
      fg: Rgba;
      light: boolean;
    }) {
      const { links, tints, active, route, quiet, light } = options;
      const linear = (color: Rgba) =>
        new THREE.Color().setRGB(color[0], color[1], color[2], THREE.SRGBColorSpace);
      const accent = linear(options.accent);
      ends = links;
      carrying = quiet ? [] : pulseLinks(links, PULSES, active, route);
      const size = carrying.length * TAIL;
      starts = new Float32Array(size * 3);
      finishes = new Float32Array(size * 3);
      const colors = new Float32Array(size * 3);
      const beats = new Float32Array(size * 3);
      const chosen = route !== null || active !== undefined;
      carrying.forEach((link, pulse) => {
        // The same link keeps its rhythm when the colours change.
        const chance = Math.abs(Math.sin(link * 12.9898) * 43758.5453) % 1;
        const from = links[link * 2]! * 3;
        for (let part = 0; part < TAIL; part += 1) {
          const out = (pulse * TAIL + part) * 3;
          if (chosen) colors.set([accent.r, accent.g, accent.b], out);
          else colors.set([tints[from]!, tints[from + 1]!, tints[from + 2]!], out);
          beats.set([chance, 0.16 + 0.14 * ((chance * 7) % 1), part / TAIL], out);
        }
      });
      pulses.geometry.setAttribute("position", dynamic(starts, 3));
      pulses.geometry.setAttribute("finish", dynamic(finishes, 3));
      pulses.geometry.setAttribute("tint", new THREE.BufferAttribute(colors, 3));
      pulses.geometry.setAttribute("beat", new THREE.BufferAttribute(beats, 3));
      pulses.geometry.setDrawRange(0, size);
      pulses.object.visible = size > 0;
      // Light adds up on a dark page; on a light one it would wash out, so it tints instead.
      for (const { material } of [halos, pulses]) {
        const blending = light ? THREE.NormalBlending : THREE.AdditiveBlending;
        if (material.blending === blending) continue;
        material.blending = blending;
        material.needsUpdate = true;
      }
      halos.material.uniforms.strength!.value = light ? 0.34 : 0.55;
      dust.material.uniforms.strength!.value = light ? 0.3 : 0.6;
      (dust.material.uniforms.tone!.value as Three.Color).copy(linear(options.fg));
      reticleMaterial.color.copy(accent);
      if (active !== selected) selectedAt = clock.value;
      selected = active;
    },

    /** One frame. `around` is what the camera looks at, from `distance`. */
    tick(
      now: number,
      camera: Three.PerspectiveCamera,
      around: Three.Vector3,
      distance: number,
      height: number,
      pixelRatio: number,
      positions: Float32Array,
      sizes: Float32Array,
    ) {
      clock.value = now / 1000;
      ratio.value = pixelRatio;
      scale.value = (height * pixelRatio) / (2 * Math.tan((camera.fov * Math.PI) / 360));
      dust.object.position.copy(around);
      dust.object.scale.setScalar(distance);
      dust.object.rotation.y = clock.value * 0.012;
      const at = selected === undefined ? -1 : selected * 3;
      reticle.visible = at >= 0 && at + 2 < positions.length && (sizes[at / 3] ?? 0) > 0;
      if (!reticle.visible) return;
      reticle.position.set(positions[at]!, positions[at + 1]!, positions[at + 2]!);
      reticle.quaternion.copy(camera.quaternion);
      // It closes in on the document when it is chosen.
      const since = Math.min(1, (clock.value - selectedAt) / 0.55);
      const rest = (1 - since) ** 3;
      const pixel = (reticle.position.distanceTo(camera.position) * pixelRatio) / scale.value;
      const size = Math.max(sizes[selected!]!, (RETICLE * pixel) / 2.5);
      reticle.scale.setScalar(size * (1 + rest * 1.6));
      reticleMaterial.opacity = 0.9 * since;
      outer.rotation.z = clock.value * 0.35 + rest * 2;
      inner.rotation.z = -clock.value * 0.55 - rest * 3;
    },

    show(on: boolean) {
      root.visible = on;
    },

    dispose() {
      scene.remove(root);
      for (const { geometry, material } of [dust, halos, pulses]) {
        geometry.dispose();
        material.dispose();
      }
      for (const group of [outer, inner])
        for (const mesh of group.children) (mesh as Three.Mesh).geometry.dispose();
      reticleMaterial.dispose();
    },
  };
}
