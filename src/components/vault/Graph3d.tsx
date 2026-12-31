import { inferred, type DisplayEdge as Edge } from "@/domain/vault/discovery";
import { useEffect, useRef, useState, type MutableRefObject } from "react";
import type * as Three from "three";
import type { OrbitControls as Orbit } from "three/examples/jsm/controls/OrbitControls.js";
import { graphClickIntent, type GraphNode } from "@/domain/vault/graph";
import {
  appearDelays,
  approach,
  closing,
  followPace,
  placeNearNeighbours,
} from "@/domain/vault/graph-motion";
import type { NodeAnalysis } from "@/domain/graph-pack";
import { t } from "@/app/i18n";
import { useWindowInfo } from "@/app/window-context";
import type { GraphApi } from "./GraphGpu";
import { createAmbience } from "./graph3d-ambience";
import {
  discoveryColors,
  communityPalette,
  cssColor,
  readPaint,
  rgba,
  type Paint,
  type Rgba,
} from "./graph-paint";
import type { LayoutIn, LayoutOut } from "./graph3d.worker";

/**
 * The graph in 3D (three.js, WebGL). The force layout runs in a worker (graph3d.worker.ts) and
 * groups each community in its own region of space. Notes are spheres, files cubes and
 * portfolios octahedra, each kind one instanced mesh; every link is one segment of a single
 * line geometry, so a large vault is a handful of draw calls. Drag to orbit, right-drag or
 * Shift+drag to pan, wheel to zoom.
 *
 * What is drawn follows what was computed (domain/vault/graph-motion.ts): positions, sizes and
 * colours close part of the distance on every frame, and nothing is drawn once they arrive,
 * except with the effects on (graph3d-ambience.ts), which move while the graph is in view.
 */

const KINDS = ["markdown", "file", "portfolio"] as const;
/** Most labels drawn at once. */
const MAX_LABELS = 120;
/** How much a dimmed node or link keeps of its colour. */
const DIM = 0.22;
/** How fast sizes and colours change (ms to close 63 % of the way). */
const TINT_PACE = 90;
const GROW_PACE = 110;
/** How much the document under the pointer grows. */
const HOVER = 1.3;
/** The camera turns by itself after this long without touching the graph (ms). */
const IDLE = 6000;
const TOUCHES = ["pointermove", "pointerdown", "wheel"] as const;

export function Graph3d({
  nodes,
  edges,
  signature,
  activeId,
  apiRef,
  onZoom,
  onInspect,
  onOpen,
  analysis,
  path,
  marked,
  onPathTo,
  effects,
}: {
  nodes: GraphNode[];
  edges: Edge[];
  signature: string;
  activeId: string | null;
  apiRef: MutableRefObject<GraphApi>;
  onZoom: (percent: number) => void;
  onInspect: (id: string) => void;
  onOpen: (id: string) => void;
  analysis: Map<string, NodeAnalysis>;
  path: string[] | null;
  marked: string[] | null;
  onPathTo: (id: string) => void;
  /** Halos, pulses, the reticle and the slow turn of the camera. */
  effects: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const front = useWindowInfo().focused;
  const labelsRef = useRef<HTMLCanvasElement>(null);
  // The 3D code is fetched when first shown; after a new version is deployed an open tab can no
  // longer fetch it, and only reloading helps.
  const [failed, setFailed] = useState(false);
  const live = useRef({
    nodes,
    edges,
    activeId,
    analysis,
    path,
    marked,
    onZoom,
    onInspect,
    onOpen,
    onPathTo,
    effects,
    front,
    index: new Map<string, number>(),
    /** Where each document is drawn now. */
    positions: new Float32Array(0) as Float32Array,
    hover: -1,
    steered: false,
    lastClick: null as { id: string; at: number } | null,
    /** Set by the scene once it exists. */
    load: () => undefined as void,
    paint: () => undefined as void,
    frame: (_ids: string[] | null, _duration: number) => undefined as void,
    camera: {
      zoom: (_factor: number) => undefined as void,
      pan: (_dx: number, _dy: number) => undefined as void,
    },
    clusters: (_communities: Int32Array) => undefined as void,
  });
  const state = live.current;
  state.nodes = nodes;
  state.edges = edges;
  state.activeId = activeId;
  state.analysis = analysis;
  state.path = path;
  state.marked = marked;
  state.onZoom = onZoom;
  state.onInspect = onInspect;
  state.onOpen = onOpen;
  state.onPathTo = onPathTo;
  state.effects = effects;
  state.front = front;

  useEffect(() => {
    const host = hostRef.current;
    const labels = labelsRef.current;
    if (!host || !labels) return;
    let cancelled = false;
    let teardown = () => undefined as void;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    void Promise.all([import("three"), import("three/examples/jsm/controls/OrbitControls.js")])
      .then(([THREE, { OrbitControls }]) => {
        if (cancelled) return;
        teardown = buildScene(THREE, OrbitControls, host, labels, reduced);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
      teardown();
    };
    // One scene for the life of the view; data changes go through state.load().
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** The scene, its worker and its handlers; returns how to take it all down. */
  function buildScene(
    THREE: typeof Three,
    OrbitControls: typeof Orbit,
    host: HTMLDivElement,
    labels: HTMLCanvasElement,
    reduced: boolean,
  ): () => void {
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x000000, 0);
    host.appendChild(renderer.domElement);
    renderer.domElement.style.display = "block";
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 1, 200_000);
    camera.position.set(0, 0, 900);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !reduced;
    controls.dampingFactor = 0.12;
    controls.screenSpacePanning = true;
    scene.add(new THREE.AmbientLight(0xffffff, 1.6));
    const sun = new THREE.DirectionalLight(0xffffff, 1.4);
    sun.position.set(1, 1.2, 1.5);
    scene.add(sun);
    const ambience = createAmbience(THREE, scene);
    controls.autoRotateSpeed = 0.45;
    let touchedAt = performance.now();
    /** Whether the effects show now: never with less motion asked for. */
    const lively = () => state.effects && !reduced;
    ambience.show(lively());
    // Minimized or behind another window, the effects stand still: they would draw for nobody.
    let inSight = true;
    const sight = new IntersectionObserver((entries) => {
      inSight = entries.at(-1)!.isIntersecting;
    });
    sight.observe(host);

    const geometries = {
      markdown: new THREE.SphereGeometry(1, 14, 10),
      file: new THREE.BoxGeometry(1.5, 1.5, 1.5),
      portfolio: new THREE.OctahedronGeometry(1.45),
    };
    const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
    let meshes: { mesh: Three.InstancedMesh; nodes: number[] }[] = [];
    /** Where each node is: its mesh and instance. */
    let slots: { mesh: number; instance: number }[] = [];
    const lineGeometry = new THREE.BufferGeometry();
    const lineMaterial = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.85,
    });
    const lines = new THREE.LineSegments(lineGeometry, lineMaterial);
    scene.add(lines);
    let linkEnds = new Int32Array(0);
    let lineEnds = new Float32Array(0);
    // Nothing needs exact bounds: everything stays drawn, and picking recomputes its own.
    lines.frustumCulled = false;
    /** Where the layout wants each document; state.positions glides towards it. */
    let goal: Float32Array = new Float32Array(0);
    /** Sizes and colours wanted, and those drawn now. Colours are linear RGB. */
    let sizes = new Float32Array(0);
    let shownSizes = new Float32Array(0);
    let tints = new Float32Array(0);
    let shownTints = new Float32Array(0);
    let linkTints = new Float32Array(0);
    let shownLinkTints = new Float32Array(0);
    /** When each document may appear; empty once all have. */
    let delays: Float32Array | null = null;
    let appearedAt = 0;
    /** What is still on its way. */
    let gliding = false;
    let growing = false;
    let tinting = false;
    let pace = followPace(0);
    let tickAt = 0;
    let frameAt = 0;

    const worker = new Worker(new URL("./graph3d.worker.ts", import.meta.url), {
      type: "module",
    });
    let dirty = true;
    let raf = 0;
    let referenceDistance = 900;
    let fly: {
      from: Three.Vector3;
      to: Three.Vector3;
      target0: Three.Vector3;
      target1: Three.Vector3;
      start: number;
      duration: number;
    } | null = null;

    const resize = () => {
      const width = host.clientWidth;
      const height = host.clientHeight;
      if (width === 0 || height === 0) return;
      renderer.setSize(width, height, false);
      renderer.domElement.style.width = `${width}px`;
      renderer.domElement.style.height = `${height}px`;
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
      dirty = true;
    };
    const observer = new ResizeObserver(resize);
    observer.observe(host);
    resize();

    const paintColors = () => {
      const paint: Paint = readPaint();
      const background = rgba(cssColor("--color-bg", "#141210"));
      const palette = communityPalette();
      const active = state.activeId ? state.index.get(state.activeId) : undefined;
      const highlight = new Set<number>();
      const chain = state.path;
      for (const id of chain ?? state.marked ?? []) {
        const index = state.index.get(id);
        if (index !== undefined) highlight.add(index);
      }
      const dimming = highlight.size > 0;
      // Theme colours are sRGB; three.js works in linear light.
      // A handful of distinct colours: each is worked out once, not once per node or link.
      const mixed = new Map<string, Three.Color>();
      const mix = (color: Rgba, keep: number) => {
        const key = `${color[0]},${color[1]},${color[2]},${keep}`;
        let found = mixed.get(key);
        if (!found) {
          found = new THREE.Color().setRGB(
            color[0] * keep + background[0] * (1 - keep),
            color[1] * keep + background[1] * (1 - keep),
            color[2] * keep + background[2] * (1 - keep),
            THREE.SRGBColorSpace,
          );
          mixed.set(key, found);
        }
        return found;
      };
      sizes = new Float32Array(state.nodes.length);
      tints = new Float32Array(state.nodes.length * 3);
      state.nodes.forEach((node, index) => {
        const found = state.analysis.get(node.id);
        const tint =
          found && found.community >= 0 && found.community < palette.length
            ? palette[found.community]!
            : paint.faint;
        const base = found ? 2.2 + 3.8 * Math.sqrt(found.rank / 1000) : node.pinned ? 3.6 : 3;
        // Highlighted documents grow so they stand out in depth.
        const raised = dimming && highlight.has(index) ? base * 1.7 : base;
        sizes[index] = index === active ? Math.max(5, raised + 1) : raised;
        const color =
          index === active
            ? paint.accent
            : node.shared
              ? ([tint[0], tint[1], tint[2], 1] as Rgba)
              : tint;
        const keep =
          dimming && !highlight.has(index) && index !== active ? DIM : node.shared ? 0.6 : 1;
        const mixedColor = mix(color, keep);
        tints[index * 3] = mixedColor.r;
        tints[index * 3 + 1] = mixedColor.g;
        tints[index * 3 + 2] = mixedColor.b;
      });
      // Links: the active node's and the path's in the accent colour; the rest dim with a highlight.
      const steps = new Set<string>();
      if (chain) {
        for (let at = 1; at < chain.length; at += 1) {
          steps.add(`${chain[at - 1]}|${chain[at]}`);
          steps.add(`${chain[at]}|${chain[at - 1]}`);
        }
      }
      const colors = new Float32Array((linkEnds.length / 2) * 6);
      for (let at = 0; at < linkEnds.length / 2; at += 1) {
        const a = linkEnds[at * 2]!;
        const b = linkEnds[at * 2 + 1]!;
        const from = state.nodes[a]?.id;
        const to = state.nodes[b]?.id;
        const onPath = steps.has(`${from}|${to}`);
        const hot = onPath || (!chain && (a === active || b === active));
        const kind = state.edges[at]?.kind;
        const color = mix(
          kind && inferred(kind) ? rgba(discoveryColors[kind]) : hot ? paint.accent : paint.line,
          hot ? 1 : dimming ? DIM : 0.9,
        );
        const out = at * 6;
        colors[out] = colors[out + 3] = color.r;
        colors[out + 1] = colors[out + 4] = color.g;
        colors[out + 2] = colors[out + 5] = color.b;
      }
      linkTints = colors;
      // What was just built starts at its colour; links start in the page's and fade in.
      if (shownTints.length !== tints.length) shownTints = tints.slice();
      if (shownLinkTints.length !== colors.length) {
        const empty = mix(background, 1);
        shownLinkTints = new Float32Array(colors.length);
        for (let at = 0; at < colors.length; at += 3)
          shownLinkTints.set([empty.r, empty.g, empty.b], at);
      }
      const attribute = lineGeometry.getAttribute("color") as Three.BufferAttribute | undefined;
      if (attribute?.array !== shownLinkTints)
        lineGeometry.setAttribute("color", new THREE.BufferAttribute(shownLinkTints, 3));
      const route = chain
        ? chain.flatMap((id) => {
            const index = state.index.get(id);
            return index === undefined ? [] : [index];
          })
        : null;
      ambience.paint({
        links: linkEnds,
        tints,
        active,
        route,
        quiet: !chain && dimming,
        accent: paint.accent,
        fg: paint.fg,
        light: 0.2126 * background[0] + 0.7152 * background[1] + 0.0722 * background[2] > 0.5,
      });
      ambience.moved(state.positions);
      ambience.show(lively());
      // The links step back so that what travels along them stands out.
      lineMaterial.opacity = lively() ? 0.5 : 0.85;
      tinting = true;
      growing = true;
      dirty = true;
      drawLabels();
    };

    /** Put the colours drawn now on the instances and links. */
    const applyTints = () => {
      slots.forEach((slot, index) => {
        const colors = meshes[slot.mesh]?.mesh.instanceColor?.array;
        if (!colors) return;
        colors[slot.instance * 3] = shownTints[index * 3]!;
        colors[slot.instance * 3 + 1] = shownTints[index * 3 + 1]!;
        colors[slot.instance * 3 + 2] = shownTints[index * 3 + 2]!;
      });
      for (const { mesh } of meshes) if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      const attribute = lineGeometry.getAttribute("color");
      if (attribute) attribute.needsUpdate = true;
      ambience.tinted();
    };

    /** Sizes towards the wanted ones; returns whether any is still changing. */
    const grow = (now: number, part: number): boolean => {
      let moving = false;
      const since = now - appearedAt;
      for (let index = 0; index < sizes.length; index += 1) {
        if (delays && delays[index]! > since) {
          moving = true;
          continue;
        }
        const wanted = sizes[index]! * (index === state.hover ? HOVER : 1);
        const left = wanted - shownSizes[index]!;
        if (left === 0) continue;
        if (Math.abs(left) < 0.02) shownSizes[index] = wanted;
        else {
          shownSizes[index] = shownSizes[index]! + left * part;
          moving = true;
        }
      }
      if (!moving) delays = null;
      return moving;
    };

    /** One step of everything on its way, once per frame. */
    const animate = (now: number) => {
      // A tab left in the background resumes without a jump longer than a few frames.
      const elapsed = Math.min(80, now - frameAt);
      frameAt = now;
      if (state.positions.length === 0) return;
      const placed = gliding || growing;
      if (gliding)
        gliding = approach(state.positions, goal, reduced ? 1 : closing(elapsed, pace), 0.05);
      if (growing) growing = grow(now, reduced ? 1 : closing(elapsed, GROW_PACE));
      if (placed) placeNodes();
      // Links wait for the first documents.
      if (tinting && (reduced || !delays || now - appearedAt > 160)) {
        const part = reduced ? 1 : closing(elapsed, TINT_PACE);
        const nodesMoving = approach(shownTints, tints, part, 0.004);
        const linksMoving = approach(shownLinkTints, linkTints, part, 0.004);
        tinting = nodesMoving || linksMoving;
        applyTints();
        dirty = true;
      }
    };

    const position = new THREE.Vector3();
    /** Move every instance and link end to the latest positions. */
    const placeNodes = () => {
      const positions = state.positions;
      if (positions.length < state.nodes.length * 3) return;
      // Written straight into the matrices (no rotation): this runs on every frame of a layout.
      slots.forEach((slot, index) => {
        const array = meshes[slot.mesh]?.mesh.instanceMatrix.array;
        if (!array) return;
        const at = slot.instance * 16;
        array[at] = array[at + 5] = array[at + 10] = shownSizes[index] ?? 0;
        array[at + 12] = positions[index * 3]!;
        array[at + 13] = positions[index * 3 + 1]!;
        array[at + 14] = positions[index * 3 + 2]!;
        array[at + 15] = 1;
      });
      for (const { mesh } of meshes) {
        mesh.instanceMatrix.needsUpdate = true;
        // Recomputed only when a click needs it (pick), not on every layout step.
        mesh.boundingSphere = null;
      }
      const size = (linkEnds.length / 2) * 6;
      if (lineEnds.length !== size) {
        lineEnds = new Float32Array(size);
        lineGeometry.setAttribute("position", new THREE.BufferAttribute(lineEnds, 3));
      }
      const ends = lineEnds;
      for (let at = 0; at < linkEnds.length / 2; at += 1) {
        const a = linkEnds[at * 2]! * 3;
        const b = linkEnds[at * 2 + 1]! * 3;
        const out = at * 6;
        ends[out] = positions[a]!;
        ends[out + 1] = positions[a + 1]!;
        ends[out + 2] = positions[a + 2]!;
        ends[out + 3] = positions[b]!;
        ends[out + 4] = positions[b + 1]!;
        ends[out + 5] = positions[b + 2]!;
      }
      const attribute = lineGeometry.getAttribute("position");
      if (attribute) attribute.needsUpdate = true;
      ambience.share(positions, shownSizes, shownTints);
      ambience.moved(positions);
      dirty = true;
    };

    /** Frame some nodes (or all): the camera keeps its direction and moves to see them. */
    const frame = (ids: string[] | null, duration: number) => {
      // Where they are going, so the camera and the documents arrive together.
      const positions = goal;
      const list =
        ids && ids.length > 0
          ? ids
              .map((id) => state.index.get(id))
              .filter((index): index is number => index !== undefined)
          : state.nodes.map((_, index) => index);
      if (list.length === 0 || positions.length === 0) return;
      const center = new THREE.Vector3();
      for (const index of list)
        center.add(
          position.set(positions[index * 3]!, positions[index * 3 + 1]!, positions[index * 3 + 2]!),
        );
      center.divideScalar(list.length);
      // A minimum, so a handful of documents does not fill the screen.
      let radius = 45;
      for (const index of list) {
        position.set(positions[index * 3]!, positions[index * 3 + 1]!, positions[index * 3 + 2]!);
        radius = Math.max(radius, position.distanceTo(center));
      }
      const fov = (camera.fov * Math.PI) / 180;
      const distance = (radius * 1.25) / Math.sin(Math.min(fov, fov * camera.aspect) / 2);
      const direction = camera.position.clone().sub(controls.target).normalize();
      if (direction.lengthSq() === 0) direction.set(0, 0, 1);
      const to = center.clone().add(direction.multiplyScalar(distance));
      // The zoom reads 100 % right after each framing.
      referenceDistance = distance;
      if (reduced || duration <= 0) {
        camera.position.copy(to);
        controls.target.copy(center);
        fly = null;
        dirty = true;
        return;
      }
      fly = {
        from: camera.position.clone(),
        to,
        target0: controls.target.clone(),
        target1: center,
        start: performance.now(),
        duration,
      };
    };

    let zoomShown = 0;
    let zoomAt = 0;
    let zoomTimer = 0;
    const publishZoom = () => {
      const distance = camera.position.distanceTo(controls.target) || 1;
      const percent = Math.round((referenceDistance / distance) * 100);
      if (percent === zoomShown) return;
      const send = () => {
        zoomShown = percent;
        zoomAt = performance.now();
        state.onZoom(percent);
      };
      window.clearTimeout(zoomTimer);
      if (performance.now() - zoomAt > 120) send();
      else zoomTimer = window.setTimeout(send, 120);
    };

    const drawLabels = () => {
      const context = labels.getContext("2d");
      if (!context) return;
      const width = host.clientWidth;
      const height = host.clientHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (labels.width !== Math.round(width * dpr)) labels.width = Math.round(width * dpr);
      if (labels.height !== Math.round(height * dpr)) labels.height = Math.round(height * dpr);
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      const positions = state.positions;
      if (positions.length < state.nodes.length * 3) return;
      // Names come in with their documents.
      context.globalAlpha = delays
        ? Math.min(1, Math.max(0, (performance.now() - appearedAt - 200) / 300))
        : 1;
      const paint = readPaint();
      const active = state.activeId ? state.index.get(state.activeId) : undefined;
      const wanted = new Set<number>();
      const add = (index: number | undefined) => {
        if (index !== undefined && index >= 0) wanted.add(index);
      };
      add(active);
      add(state.hover);
      if (active !== undefined) {
        for (let at = 0; at < linkEnds.length / 2; at += 1) {
          if (linkEnds[at * 2] === active) add(linkEnds[at * 2 + 1]);
          if (linkEnds[at * 2 + 1] === active) add(linkEnds[at * 2]);
        }
      }
      for (const id of state.path ?? []) add(state.index.get(id));
      // The first marked documents (the strongest bridges come first); more would overlap in depth.
      for (const id of (state.marked ?? []).slice(0, 20)) add(state.index.get(id));
      // Small graphs label everything; larger ones the most important documents.
      if (state.nodes.length <= 150) state.nodes.forEach((_, index) => add(index));
      else {
        if (topRankedOf !== state.analysis) {
          topRankedOf = state.analysis;
          topRanked = [...state.analysis.entries()]
            .sort((a, b) => b[1].rank - a[1].rank)
            .slice(0, 25)
            .map(([id]) => id);
        }
        for (const id of topRanked) add(state.index.get(id));
      }
      context.font = "12px Outfit, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "top";
      let drawn = 0;
      /** Where names were written: the next ones keep clear of them. */
      const taken: [number, number, number][] = [];
      for (const index of wanted) {
        if (drawn >= MAX_LABELS) break;
        const node = state.nodes[index];
        if (!node) continue;
        position.set(positions[index * 3]!, positions[index * 3 + 1]!, positions[index * 3 + 2]!);
        position.project(camera);
        if (position.z > 1 || position.z < -1) continue;
        const x = ((position.x + 1) / 2) * width;
        const y = ((1 - position.y) / 2) * height;
        if (x < -80 || y < -40 || x > width + 80 || y > height + 40) continue;
        const label =
          node.title.length > 28 ? t("{0}…", { 0: node.title.slice(0, 26) }) : node.title;
        const top = y + 10;
        const half = context.measureText(label).width / 2 + 4;
        // The document chosen or pointed at always shows its name.
        if (
          index !== active &&
          index !== state.hover &&
          taken.some(
            ([left, right, at]) => x + half > left && x - half < right && Math.abs(at - top) < 15,
          )
        )
          continue;
        taken.push([x - half, x + half, top]);
        if (index === active) {
          const boxWidth = context.measureText(label).width + 12;
          context.fillStyle = paint.accentText;
          context.beginPath();
          context.roundRect(x - boxWidth / 2, top - 2, boxWidth, 18, 6);
          context.fill();
          context.fillStyle = paint.ink;
        } else {
          context.fillStyle = paint.muted;
        }
        context.fillText(label, x, top);
        drawn += 1;
      }
    };

    let topRanked: string[] = [];
    let topRankedOf: Map<string, NodeAnalysis> | null = null;
    /** Positions from the worker wait for the next frame: several can arrive within one. */
    let pending: Float32Array | null = null;
    let framed = false;
    let paintAsked = false;
    const askPaint = () => {
      paintAsked = true;
    };
    /** Shaders compiled: until then nothing draws, so the first frame does not stall. */
    let ready = false;
    let drawnAt = performance.now();
    const loop = () => {
      raf = requestAnimationFrame(loop);
      // Colour changes asked for during the last frame are applied once here: data, selection,
      // communities and a path often all change in the same moment.
      if (paintAsked) {
        paintAsked = false;
        paintColors();
      }
      const now = performance.now();
      if (pending) {
        goal = pending;
        pending = null;
        gliding = true;
        // How often the layout answers sets how fast to follow it.
        if (tickAt > 0) pace = pace * 0.7 + followPace(now - tickAt) * 0.3;
        tickAt = now;
        // Documents with no earlier place start where the layout first puts them.
        if (state.positions.length !== goal.length) state.positions = goal.slice();
        else if (!framed)
          for (let at = 0; at < goal.length; at += 1)
            if (!Number.isFinite(state.positions[at]!)) state.positions[at] = goal[at]!;
        // The first positions of a layout are framed at once, without a camera move.
        if (!framed) {
          framed = true;
          appearedAt = now;
          if (!state.steered) frameDefault(0);
        }
      }
      // Nothing moves until it can be seen.
      if (ready) animate(now);
      else {
        frameAt = now;
        appearedAt = now;
      }
      if (fly) {
        const progress = Math.min(1, (now - fly.start) / fly.duration);
        // Starts and stops gently: a camera that leaves at full speed looks like a jump.
        const ease = progress * progress * progress * (progress * (progress * 6 - 15) + 10);
        camera.position.lerpVectors(fly.from, fly.to, ease);
        controls.target.lerpVectors(fly.target0, fly.target1, ease);
        if (progress >= 1) fly = null;
        dirty = true;
      }
      const alive = lively() && inSight && state.front && ready && state.positions.length > 0;
      // It waits for the camera to be free, and stops at the first touch.
      controls.autoRotate = alive && !fly && !gliding && now - touchedAt > IDLE;
      const moved = controls.update(Math.min(0.1, (now - drawnAt) / 1000));
      drawnAt = now;
      if (alive)
        ambience.tick(
          now,
          camera,
          controls.target,
          referenceDistance,
          host.clientHeight,
          renderer.getPixelRatio(),
          state.positions,
          shownSizes,
        );
      if (ready && (moved || dirty || alive)) {
        renderer.render(scene, camera);
        // Names only move with the camera or their documents.
        if (moved || dirty) {
          drawLabels();
          publishZoom();
        }
        dirty = false;
      }
    };
    raf = requestAnimationFrame(loop);
    const touched = () => {
      touchedAt = performance.now();
    };
    for (const kind of TOUCHES) host.addEventListener(kind, touched, { passive: true });
    controls.addEventListener("start", () => {
      state.steered = true;
      fly = null;
    });

    worker.onmessage = (event: MessageEvent<LayoutOut>) => {
      const message = event.data;
      if (message.type === "tick") pending = message.positions;
      // One gentle framing once it settles, unless the person moved the camera meanwhile.
      else {
        remember();
        if (!state.steered) frameDefault(reduced ? 0 : 900);
      }
    };

    /** The active node and its neighbours, or the whole graph without one. */
    const frameDefault = (duration: number) => {
      // What is highlighted stays framed while the layout moves under it.
      const chosen = state.path && state.path.length > 1 ? state.path : state.marked;
      if (chosen?.length) return frame(chosen, duration);
      const active = state.activeId;
      if (!active) return frame(null, duration);
      const around = new Set([active]);
      for (const edge of state.edges) {
        if (edge.from === active) around.add(edge.to);
        if (edge.to === active) around.add(edge.from);
      }
      frame(around.size > 1 ? [...around] : null, duration);
    };

    const communitiesArray = () =>
      Int32Array.from(state.nodes, (node) => {
        const community = state.analysis.get(node.id)?.community;
        return community !== undefined && community >= 0 ? community : -1;
      });

    /** New nodes or links: rebuild the meshes, keep known positions, restart the layout. */
    const memory = new Map<string, [number, number, number]>();
    const remember = () => {
      const p = goal;
      // A small view (Entorno, a short path) has its own layout; keeping it would misplace those
      // documents when the whole graph comes back.
      if (state.index.size < memory.size * 0.5) return;
      state.index.forEach((index, id) => {
        if (p.length >= (index + 1) * 3)
          memory.set(id, [p[index * 3]!, p[index * 3 + 1]!, p[index * 3 + 2]!]);
      });
    };
    const load = () => {
      remember();
      const previous = memory;
      const before = { index: state.index, sizes: shownSizes, tints: shownTints };
      const drawn = state.positions;
      state.index = new Map(state.nodes.map((node, index) => [node.id, index]));
      for (const { mesh } of meshes) {
        scene.remove(mesh);
        mesh.dispose();
      }
      const groups = KINDS.map((kind) =>
        state.nodes.flatMap((node, index) => (node.kind === kind ? [index] : [])),
      );
      meshes = groups.flatMap((list, kind) => {
        if (list.length === 0) return [];
        const mesh = new THREE.InstancedMesh(geometries[KINDS[kind]!], material, list.length);
        mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        // Always drawn: culling would need its bounds on every frame.
        mesh.frustumCulled = false;
        mesh.setColorAt(0, new THREE.Color(1, 1, 1));
        // Nothing shows before its first size.
        mesh.instanceMatrix.array.fill(0);
        scene.add(mesh);
        return [{ mesh, nodes: list }];
      });
      slots = new Array(state.nodes.length);
      meshes.forEach((entry, meshIndex) =>
        entry.nodes.forEach((node, instance) => {
          slots[node] = { mesh: meshIndex, instance };
        }),
      );
      const pairs: number[] = [];
      for (const edge of state.edges) {
        const a = state.index.get(edge.from);
        const b = state.index.get(edge.to);
        if (a !== undefined && b !== undefined) pairs.push(a, b);
      }
      linkEnds = Int32Array.from(pairs);
      const seed = new Float32Array(state.nodes.length * 3).fill(Number.NaN);
      state.nodes.forEach((node, index) => {
        const known = previous.get(node.id);
        if (known) seed.set(known, index * 3);
      });
      const unknown = state.nodes.filter((node) => !previous.has(node.id)).length;
      const fresh = unknown > state.nodes.length * 0.3;
      if (!fresh) placeNearNeighbours(seed, linkEnds, 3, 12);
      // Documents already here go on from where they are drawn; the rest appear, the most
      // important first in a new graph and at once when a few join it.
      shownSizes = new Float32Array(state.nodes.length);
      shownTints = new Float32Array(0);
      shownLinkTints = new Float32Array(0);
      tints = new Float32Array(state.nodes.length * 3);
      state.positions = fresh ? new Float32Array(0) : seed.slice();
      if (!fresh) {
        paintColors();
        state.nodes.forEach((node, index) => {
          const old = before.index.get(node.id);
          if (old === undefined || before.sizes.length <= old) return;
          shownSizes[index] = before.sizes[old]!;
          if (before.tints.length >= (old + 1) * 3)
            shownTints.set(before.tints.subarray(old * 3, old * 3 + 3), index * 3);
          if (drawn.length >= (old + 1) * 3)
            state.positions.set(drawn.subarray(old * 3, old * 3 + 3), index * 3);
        });
      }
      delays =
        fresh && !reduced
          ? appearDelays(state.nodes.map((node) => (state.analysis.get(node.id)?.rank ?? 0) / 1000))
          : null;
      goal = new Float32Array(0);
      tickAt = 0;
      pending = null;
      framed = false;
      state.steered = false;
      const start: LayoutIn = {
        type: "start",
        count: state.nodes.length,
        links: linkEnds,
        communities: communitiesArray(),
        positions: seed,
        alpha: fresh ? 1 : 0.2,
      };
      worker.postMessage(start);
      // Compile the shaders in the background (parallel compilation where the browser has it)
      // before the first frame draws: compiling on that frame froze the page for a moment.
      ready = false;
      void renderer
        .compileAsync(scene, camera)
        .catch(() => undefined)
        .finally(() => {
          ready = true;
          dirty = true;
        });
      askPaint();
    };

    // Picking: a click without dragging lands on the instance under the pointer.
    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const pick = (event: PointerEvent | MouseEvent): number => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set(
        ((event.clientX - rect.left) / rect.width) * 2 - 1,
        -((event.clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(pointer, camera);
      for (const { mesh } of meshes) if (!mesh.boundingSphere) mesh.computeBoundingSphere();
      const hits = raycaster.intersectObjects(
        meshes.map((entry) => entry.mesh),
        false,
      );
      const hit = hits[0];
      if (!hit || hit.instanceId === undefined) return -1;
      const entry = meshes.find((item) => item.mesh === hit.object);
      return entry?.nodes[hit.instanceId] ?? -1;
    };
    let down: { x: number; y: number } | null = null;
    let hoverQueued = false;
    const onDown = (event: PointerEvent) => {
      down = { x: event.clientX, y: event.clientY };
    };
    const onUp = (event: PointerEvent) => {
      const start = down;
      down = null;
      if (!start || event.button !== 0) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 5) return;
      const index = pick(event);
      const node = state.nodes[index];
      if (!node) return;
      if (event.shiftKey) {
        state.onPathTo(node.id);
        return;
      }
      const intent = graphClickIntent(state.lastClick, node.id, Date.now(), false);
      if (intent === "open") {
        state.lastClick = null;
        state.onOpen(node.id);
      } else if (intent === "inspect") {
        state.lastClick = { id: node.id, at: Date.now() };
        state.onInspect(node.id);
      }
    };
    const onMove = (event: PointerEvent) => {
      if (down || hoverQueued) return;
      hoverQueued = true;
      requestAnimationFrame(() => {
        hoverQueued = false;
        const index = pick(event);
        if (index === state.hover) return;
        state.hover = index;
        growing = true;
        renderer.domElement.style.cursor = index >= 0 ? "pointer" : "";
        drawLabels();
      });
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);
    renderer.domElement.addEventListener("pointermove", onMove);

    // A theme change recolours the scene.
    const themes = new MutationObserver(() => askPaint());
    themes.observe(document.documentElement, { attributes: true });

    state.load = load;
    state.paint = askPaint;
    state.frame = frame;
    state.clusters = (communities) =>
      worker.postMessage({ type: "communities", communities } satisfies LayoutIn);
    state.camera = {
      zoom: (factor) => {
        state.steered = true;
        const offset = camera.position.clone().sub(controls.target).divideScalar(factor);
        const to = controls.target.clone().add(offset);
        if (reduced) {
          camera.position.copy(to);
          dirty = true;
          return;
        }
        fly = {
          from: camera.position.clone(),
          to,
          target0: controls.target.clone(),
          target1: controls.target.clone(),
          start: performance.now(),
          duration: 260,
        };
      },
      pan: (dx, dy) => {
        state.steered = true;
        const distance = camera.position.distanceTo(controls.target);
        const step = distance / Math.max(1, host.clientHeight);
        const right = new THREE.Vector3()
          .setFromMatrixColumn(camera.matrix, 0)
          .multiplyScalar(-dx * step);
        const up = new THREE.Vector3()
          .setFromMatrixColumn(camera.matrix, 1)
          .multiplyScalar(dy * step);
        camera.position.add(right).add(up);
        controls.target.add(right).add(up);
        dirty = true;
      },
    };
    load();

    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      themes.disconnect();
      sight.disconnect();
      worker.postMessage({ type: "stop" } satisfies LayoutIn);
      worker.terminate();
      for (const kind of TOUCHES) host.removeEventListener(kind, touched);
      ambience.dispose();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      renderer.domElement.removeEventListener("pointermove", onMove);
      controls.dispose();
      for (const { mesh } of meshes) mesh.dispose();
      Object.values(geometries).forEach((geometry) => geometry.dispose());
      material.dispose();
      lineGeometry.dispose();
      lineMaterial.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      state.load = () => undefined;
      state.paint = () => undefined;
    };
  }

  // New nodes or links, or Reacomodar.
  useEffect(() => {
    state.load();
    // state.load reads the current nodes and edges; signature says when they changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  // Selection, or the effects turned on or off: recolour and frame the new neighbourhood.
  useEffect(() => {
    state.paint();
    // state.paint reads the live values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, effects]);

  // Communities arrived or were turned on or off: recolour and regroup.
  useEffect(() => {
    state.paint();
    state.clusters(
      Int32Array.from(state.nodes, (node) => {
        const community = analysis.get(node.id)?.community;
        return community !== undefined && community >= 0 ? community : -1;
      }),
    );
    // state reads the live values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis]);

  // A path or marked documents: highlight and frame them.
  const pathKey = path?.join(",") ?? "";
  const markedKey = marked?.join(",") ?? "";
  useEffect(() => {
    state.paint();
    const ids = path && path.length > 1 ? path : marked && marked.length > 0 ? marked : null;
    if (ids) {
      state.steered = false;
      state.frame(ids, 600);
    }
    // state reads the live values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathKey, markedKey]);

  apiRef.current = {
    zoom: (factor) => state.camera.zoom(factor),
    fit: () => {
      state.steered = true;
      state.frame(null, 500);
    },
    focus: () => {
      state.steered = true;
      const around = new Set(state.activeId ? [state.activeId] : []);
      for (const edge of state.edges) {
        if (edge.from === state.activeId) around.add(edge.to);
        if (edge.to === state.activeId) around.add(edge.from);
      }
      state.frame(around.size > 1 ? [...around] : null, 500);
    },
    reveal: () => {
      const around = new Set(state.activeId ? [state.activeId] : []);
      for (const edge of state.edges) {
        if (edge.from === state.activeId) around.add(edge.to);
        if (edge.to === state.activeId) around.add(edge.from);
      }
      if (around.size > 1) state.frame([...around], 500);
    },
    pan: (dx, dy) => state.camera.pan(dx, dy),
  };

  return (
    <div className="relative h-full w-full">
      <div
        ref={hostRef}
        aria-label={t("Grafo de documentos en 3D")}
        className="absolute inset-0 cursor-grab touch-none"
      />
      <canvas ref={labelsRef} className="pointer-events-none absolute inset-0 h-full w-full" />
      {failed ? (
        <p className="absolute inset-0 grid place-items-center p-6 text-center text-sm text-muted">
          {t("No se pudo cargar la vista 3D. Recarga la página.")}
        </p>
      ) : null}
    </div>
  );
}
