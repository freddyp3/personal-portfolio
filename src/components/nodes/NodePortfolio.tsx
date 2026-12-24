"use client";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useSearchParams } from "next/navigation";
import {
  GRAPH,
  LAYOUT,
  LAYOUT_NUDGE,
  visibleTree,
  type VisibleLink,
} from "./data";
import MediaShowcase from "./MediaShowcase";
import { preloadCardImages } from "./mediaImage";
import styles from "./nodes.module.css";
import Panel from "./Panel";
import SiteNav from "../SiteNav";
import { NodeShape } from "./shapes";
import { Simulation, type SimNode } from "./simulation";

const NODE_SIZE = 36;

// opening/closing a node: every node is on a light spring to its new place.
// SPEED: higher = quicker. DAMPING: 1 = no give at all, lower = bouncier.
// TRAIL: how much a node is dragged along by its parent's movement.
const SPRING_SPEED = 8;
const SPRING_DAMPING = 0.71;
const SPRING_TRAIL = 0.32;
// the pull builds up over this long, so nodes set off gently
const SPRING_START_MS = 200;
const LEAVE_MS = 260;

type Point = { x: number; y: number };

// a fixed pace per node (0.86–1.14), so they don't all move in lockstep
function pace(id: string) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) % 997;
  return 0.86 + (h / 996) * 0.28;
}

// a node or link that has left the view: a copy of its element, kept on the
// map only while it fades out
interface Leaving {
  el: HTMLElement | SVGPathElement;
  pos?: Point; // nodes only
}

const reducedMotion = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

interface DragState {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  moved: boolean;
  offsetX: number;
  offsetY: number;
}

export default function NodePortfolio() {
  const graph = GRAPH;
  const searchParams = useSearchParams();
  // a deep link (?node=…) opens on its card from the very first render;
  // starting on the index and switching afterwards makes the panel jump
  const [currentId, setCurrentId] = useState<string | null>(() => {
    const p = searchParams.get("node");
    return p && graph.nodes[p] && p !== graph.rootId ? p : null;
  });
  const [visited, setVisited] = useState<Set<string>>(
    () => new Set(currentId && currentId !== "about" ? [currentId] : []),
  );
  // initialized false so SSR and the first client render agree (hydration);
  // corrected in useLayoutEffect before paint, while nodes are still hidden
  const [isMobile, setIsMobile] = useState(false);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [mapSize, setMapSize] = useState({ w: 0, h: 0 });
  const [fontsReady, setFontsReady] = useState(false);

  const mapRef = useRef<HTMLDivElement>(null);
  const simRef = useRef<Simulation | null>(null);
  const positionsRef = useRef<Map<string, SimNode>>(new Map());
  const nodeEls = useRef<Map<string, HTMLElement>>(new Map());
  const linkEls = useRef<Map<string, SVGPathElement>>(new Map());
  const curveDirs = useRef<Map<string, number>>(new Map());
  const prevNodes = useRef<Set<string>>(new Set());
  const prevLinks = useRef<Set<string>>(new Set());
  const dragRef = useRef<DragState | null>(null);
  // where a node was last clicked: a node resting under the cursor afterwards
  // doesn't count as hovered (it would dim the map) until the mouse moves
  const clickedAtRef = useRef<Point | null>(null);
  // center offset of the settled full graph vs the raw map-area center,
  // reused so the collapsed view shares the same center
  const centerOffsetRef = useRef({ x: 0, y: 0 });
  // distinguishes the first sim run (static, pre-settled) from opening or
  // closing a node, where everything glides from the old layout to the new
  const simRunRef = useRef<{ id: string | null; count: number }>({
    id: null,
    count: 0,
  });
  const svgRef = useRef<SVGSVGElement>(null);
  const glideRef = useRef<number | null>(null);
  // px/s of each node mid-glide, so a click halfway carries the motion on
  const glideSpeedRef = useRef<Map<string, Point>>(new Map());
  const speedBeforeRef = useRef<Map<string, Point>>(new Map());
  // what the map showed before the current view, to fade out what's gone
  const shownRef = useRef<{
    nodes: Map<string, HTMLElement>;
    links: { link: VisibleLink; el: SVGPathElement }[];
  }>({ nodes: new Map(), links: [] });
  const leavingRef = useRef<Map<string, Leaving>>(new Map());
  const currentIdRef = useRef(currentId);
  currentIdRef.current = currentId;

  const stopGlide = () => {
    if (glideRef.current !== null) cancelAnimationFrame(glideRef.current);
    glideRef.current = null;
    glideSpeedRef.current = new Map();
  };

  // --- helpers -----------------------------------------------------------

  const pushUrl = useCallback((id: string | null) => {
    const params = new URLSearchParams(window.location.search);
    if (id) params.set("node", id);
    else params.delete("node");
    params.delete("hint"); // the "click me" hint is only for the first view
    const qs = params.toString();
    window.history.pushState(
      { node: id },
      "",
      qs ? `?${qs}` : window.location.pathname,
    );
  }, []);

  const openNode = useCallback(
    (id: string, push = true) => {
      if (!graph.nodes[id] || id === graph.rootId) return;
      setCurrentId(id);
      if (id !== "about") setVisited((v) => new Set(v).add(id));
      if (push) pushUrl(id);
    },
    [pushUrl, graph],
  );

  const closeAll = useCallback(
    (push = true) => {
      setCurrentId(null);
      if (push) pushUrl(null);
    },
    [pushUrl],
  );

  const handleActivate = useCallback(
    (id: string) => {
      setHintDismissed(true);
      if (id === graph.rootId || id === currentIdRef.current) {
        closeAll();
      } else {
        openNode(id);
      }
    },
    [openNode, closeAll, graph.rootId],
  );

  // --- environment ---------------------------------------------------------

  useLayoutEffect(() => {
    const mq = window.matchMedia("(max-width: 1200px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // URL is the source of truth for the open node: deep links, back/forward
  // and the SiteNav "Node view" link all flow through here. Clicks inside the
  // component already set currentId, so this only fires for external nav.
  // "click me" arrow on the orange root node, shown when arriving through the
  // site nav's About link from another page; gone after the first node click
  const [hintDismissed, setHintDismissed] = useState(false);
  const showHint = searchParams.get("hint") === "1" && !hintDismissed;
  useEffect(() => {
    const p = searchParams.get("node");
    const id = p && graph.nodes[p] && p !== graph.rootId ? p : null;
    if (id !== currentIdRef.current) {
      if (id) {
        setCurrentId(id);
        // About me is never struck through as visited
        if (id !== "about") setVisited((v) => new Set(v).add(id));
      } else {
        setCurrentId(null);
      }
    }
  }, [searchParams, graph]);

  // hovering or focusing a node (on the map or in the panel lists) is a
  // strong hint it's about to be opened: fetch its card images ahead of time
  useEffect(() => {
    if (hoveredId && !isMobile)
      preloadCardImages(graph.nodes[hoveredId]?.media?.slice(0, 6));
  }, [hoveredId, isMobile, graph]);

  // escape closes the open page
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || !currentIdRef.current) return;
      if (document.querySelector(`.${styles.gallery}`)) return; // lightbox open
      closeAll();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [closeAll]);

  // --- map sizing ----------------------------------------------------------

  useEffect(() => {
    const measure = () => {
      const el = mapRef.current;
      if (!el) return;
      setMapSize({ w: el.clientWidth, h: el.clientHeight });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [isMobile]);

  // gate the first layout pass on fonts so label widths (and therefore the
  // bbox fit) are final when computed — capped so a stuck font can't block
  useEffect(() => {
    let cancelled = false;
    const done = () => {
      if (!cancelled) setFontsReady(true);
    };
    if (document.fonts.status === "loaded") done();
    else {
      document.fonts.ready.then(done);
      const t = setTimeout(done, 1500);
      return () => {
        cancelled = true;
        clearTimeout(t);
      };
    }
    return () => {
      cancelled = true;
    };
  }, []);

  // --- simulation ----------------------------------------------------------

  const { nodes: visNodes, links: visLinks } = useMemo(
    () => visibleTree(graph, currentId),
    [graph, currentId],
  );

  // ids of the hovered node + its ancestor chain, and the tree links between
  // them; null when the hovered node isn't on the map (e.g. collapsed view)
  const hoverPath = useMemo(() => {
    if (!hoveredId || !visNodes.some((n) => n.id === hoveredId)) return null;
    const ids = new Set<string>();
    let cur: string | null = hoveredId;
    while (cur) {
      ids.add(cur);
      cur = graph.nodes[cur]?.parentId ?? null;
    }
    const keys = new Set(
      visLinks
        .filter((l) => ids.has(l.sourceId) && ids.has(l.targetId))
        .map((l) => l.key),
    );
    return { ids, keys };
  }, [hoveredId, visNodes, visLinks, graph]);

  // a panel row unmounts when its click swaps the panel content, so its
  // mouseleave never fires — drop the stale hover whenever the view changes
  useEffect(() => setHoveredId(null), [currentId]);

  // hover classes are applied imperatively — the stagger effect also manages
  // classes via classList, and React className writes would clobber them
  useEffect(() => {
    mapRef.current?.classList.toggle(styles.hasHover, !!hoverPath);
    nodeEls.current.forEach((el, id) => {
      el.classList.toggle(styles.inHoverPath, !!hoverPath?.ids.has(id));
      el.classList.toggle(styles.hoverNode, !!hoverPath && id === hoveredId);
    });
    linkEls.current.forEach((el, key) => {
      el.classList.toggle(styles.inHoverPath, !!hoverPath?.keys.has(key));
    });
  }, [hoverPath, hoveredId]);

  // a layout effect, so the first painted frame of a new view already has
  // every node where it was in the old one
  useLayoutEffect(() => {
    if (!mapSize.w || !mapSize.h || !fontsReady) return;
    const positions = positionsRef.current;
    const anchored = !currentId;
    // currentId actually changed (open/close/switch, back/forward) → glide;
    // re-runs for the same view (resize, isMobile, fonts) just snap
    const run = simRunRef.current;
    const isNav = run.count > 0 && run.id !== currentId;
    simRunRef.current = { id: currentId, count: run.count + 1 };
    const before = new Map<string, Point>();
    positions.forEach((p, id) => before.set(id, { x: p.x, y: p.y }));
    const speedBefore = speedBeforeRef.current;
    speedBeforeRef.current = new Map();
    if (isNav) positions.clear();

    // map area: desktop reserves the right side for the panel card and the
    // bottom for the site nav; on mobile the whole map box is used.
    let ax0: number, ax1: number, ay0: number, ay1: number;
    if (isMobile) {
      ax0 = 0;
      ax1 = mapSize.w;
      ay0 = 0;
      ay1 = mapSize.h;
    } else {
      const m = 0.06 * window.innerWidth;
      ax0 = m;
      ax1 = window.innerWidth - m - 420 - 0.04 * window.innerWidth;
      ay0 = 56;
      ay1 = mapSize.h - 140;
    }
    const areaW = ax1 - ax0;
    const areaH = ay1 - ay0;
    // separate x/y scales: fill the area vertically too; x needs room for
    // the widest single-line label (~200px) at the outermost nodes.
    const sx = Math.min(
      areaW / (840 + 200),
      // on stacked screens scale the LAYOUT extents (x range 965, y range
      // 670) into the map box so anchors don't land outside the bounds
      isMobile
        ? Math.min((mapSize.w - 68) / 965, Number.POSITIVE_INFINITY)
        : 1.25,
    );
    const sy = Math.min(
      areaH / (600 + 120),
      sx * 1.3,
      isMobile ? (mapSize.h - 68) / 670 : Number.POSITIVE_INFINITY,
    );

    // same map-area center and bounds in both full and collapsed states;
    // on desktop the settled full graph is fitted into [ax0, ax1 - 40] (the
    // correction is measured after settling, below) and the collapsed view
    // reuses that center via centerOffsetRef
    let cx = (ax0 + ax1) / 2;
    let cy = (ay0 + ay1) / 2;
    if (!isMobile && !anchored) {
      cx += centerOffsetRef.current.x;
      cy += centerOffsetRef.current.y;
    }

    const anchorTarget = (id: string): [number, number] | undefined => {
      const o = LAYOUT[id];
      if (!o) return undefined;
      return [cx + o[0] * sx - NODE_SIZE / 2, cy + o[1] * sy - NODE_SIZE / 2];
    };

    // deterministic seeding: root at center; root children on a ring; a
    // path's children fanned on an arc pointing away from the root; anything
    // else spawns near its parent. In the full map every node is anchored to
    // its LAYOUT offset and seeds exactly there. Only seeds nodes with no
    // stored position.
    const r1 = isMobile ? 70 : 140;
    const r2 = isMobile ? 45 : 90;
    const rootKids = graph.nodes[graph.rootId].childIds;
    const simNodes: SimNode[] = visNodes.map((vn) => {
      let sn = positions.get(vn.id);
      const anchor = anchored ? anchorTarget(vn.id) : undefined;
      if (!sn) {
        let x: number;
        let y: number;
        // an open node starts from the full map's arrangement too, so it
        // settles on the same side of its parent as on the map
        const seed = anchor ?? anchorTarget(vn.id);
        if (seed) {
          x = seed[0];
          y = seed[1];
        } else if (vn.id === graph.rootId) {
          x = cx - NODE_SIZE / 2;
          y = cy - NODE_SIZE / 2;
        } else if (vn.data.parentId === graph.rootId) {
          const i = Math.max(0, rootKids.indexOf(vn.id));
          const a = -Math.PI / 2 + (i * 2 * Math.PI) / rootKids.length;
          x = cx - NODE_SIZE / 2 + r1 * Math.cos(a);
          y = cy - NODE_SIZE / 2 + r1 * Math.sin(a);
        } else {
          const parent = vn.data.parentId
            ? positions.get(vn.data.parentId)
            : undefined;
          const parentData = vn.data.parentId
            ? graph.nodes[vn.data.parentId]
            : undefined;
          if (parent && parentData?.type === "path") {
            const sibs = parentData.childIds;
            const i = Math.max(0, sibs.indexOf(vn.id));
            const d = Math.atan2(
              parent.y + NODE_SIZE / 2 - cy,
              parent.x + NODE_SIZE / 2 - cx,
            );
            const a = d + (i - (sibs.length - 1) / 2) * 0.55;
            x = parent.x + r2 * Math.cos(a);
            y = parent.y + r2 * Math.sin(a);
          } else {
            const jx = (Math.random() - 0.5) * 60;
            const jy = (Math.random() - 0.5) * 60;
            x = parent ? parent.x + jx : cx - NODE_SIZE / 2 + jx;
            y = parent ? parent.y + jy : cy - NODE_SIZE / 2 + jy;
          }
        }
        sn = { id: vn.id, x, y, vx: 0, vy: 0 };
        positions.set(vn.id, sn);
      }
      sn.tx = anchor?.[0];
      sn.ty = anchor?.[1];
      return sn;
    });

    const byId = new Map(simNodes.map((n) => [n.id, n]));
    const simLinks = visLinks
      .map((l) => ({
        source: byId.get(l.sourceId)!,
        target: byId.get(l.targetId)!,
      }))
      .filter((l) => l.source && l.target);

    const drawLink = (
      path: SVGPathElement,
      l: VisibleLink,
      s: Point,
      t: Point,
    ) => {
      if (!curveDirs.current.has(l.key)) {
        curveDirs.current.set(l.key, s.y > t.y ? -30 : 30);
      }
      const h = NODE_SIZE / 2;
      let d: string;
      if (l.targetType === "path" && !l.isConnected) {
        // the bend flattens out while the two ends are (nearly) on top of
        // each other, i.e. as a node leaves or folds back into its parent
        const near = Math.min(1, Math.hypot(t.x - s.x, t.y - s.y) / 50);
        const c = curveDirs.current.get(l.key)! * near;
        const x1 = s.x + (t.x - s.x) / 3;
        const y1 = s.y + (t.y - s.y) / 3 + c;
        const x2 = s.x + (2 * (t.x - s.x)) / 3;
        const y2 = s.y + (t.y - s.y) / 3 + c;
        d = `M${s.x + h},${s.y + h} L${x1 + h},${y1 + h} L${x2 + h},${y2 + h} L${t.x + h},${t.y + h}`;
      } else {
        d = `M${s.x + h},${s.y + h} L${t.x + h},${t.y + h}`;
      }
      path.setAttribute("d", d);
    };

    const paint = () => {
      for (const l of visLinks) {
        const path = linkEls.current.get(l.key);
        const s = byId.get(l.sourceId);
        const t = byId.get(l.targetId);
        if (path && s && t) drawLink(path, l, s, t);
      }
      for (const n of simNodes) {
        const el = nodeEls.current.get(n.id);
        if (el) {
          el.style.left = `${n.x}px`;
          el.style.top = `${n.y}px`;
        }
      }
    };

    // simNodes hold the final layout: put every node back where it was and
    // move it there. Nodes new to the view start at their closest ancestor
    // that was already on the map; nodes that left fold into the closest one
    // that stays, fading out.
    const glide = () => {
      const leaving = leavingRef.current;
      const closest = (id: string, has: (id: string) => boolean) => {
        let cur = graph.nodes[id]?.parentId ?? null;
        while (cur && !has(cur)) cur = graph.nodes[cur]?.parentId ?? null;
        return cur;
      };

      const moves = simNodes.map((sn) => {
        const to = { x: sn.x, y: sn.y };
        const back = leaving.get(sn.id); // reopened while still fading out
        back?.el.remove();
        leaving.delete(sn.id);
        const shown = shownRef.current.nodes.has(sn.id);
        const origin = shown
          ? sn.id
          : closest(sn.id, (id) => shownRef.current.nodes.has(id));
        const from =
          back?.pos ?? (origin ? before.get(origin) : undefined) ?? to;
        return { id: sn.id, at: sn as Point, from: { ...from }, to };
      });

      const leave = (key: string, item: Leaving) => {
        leaving.get(key)?.el.remove();
        leaving.set(key, item);
        const opacity = getComputedStyle(item.el).opacity;
        const fade = item.el.animate([{ opacity }, { opacity: 0 }], {
          duration: LEAVE_MS,
          easing: "ease-out",
          fill: "forwards",
        });
        fade.onfinish = () => {
          item.el.remove();
          if (leaving.get(key) === item) leaving.delete(key);
        };
      };

      shownRef.current.nodes.forEach((old, id) => {
        const from = before.get(id);
        if (byId.has(id) || !from || !mapRef.current) return;
        const el = old.cloneNode(true) as HTMLElement;
        el.classList.remove(styles.labelLate);
        el.removeAttribute("tabindex");
        el.removeAttribute("role");
        el.setAttribute("aria-hidden", "true");
        el.style.pointerEvents = "none";
        mapRef.current.appendChild(el);
        const pos = { ...from };
        leave(id, { el, pos });
        const into = closest(id, (a) => byId.has(a));
        const target = into ? byId.get(into) : undefined;
        moves.push({
          id,
          at: pos,
          from,
          to: target ? { x: target.x, y: target.y } : from,
        });
      });
      const oldLinks = shownRef.current.links.flatMap(({ link, el: old }) => {
        if (linkEls.current.has(link.key) || !svgRef.current) return [];
        const el = old.cloneNode(true) as SVGPathElement;
        svgRef.current.appendChild(el);
        leave(link.key, { el });
        return [{ link, el }];
      });

      const draw = () => {
        paint();
        leaving.forEach(({ el, pos }) => {
          if (!pos) return;
          el.style.left = `${pos.x}px`;
          el.style.top = `${pos.y}px`;
        });
        for (const { link, el } of oldLinks) {
          const s = byId.get(link.sourceId) ?? leaving.get(link.sourceId)?.pos;
          const t = byId.get(link.targetId) ?? leaving.get(link.targetId)?.pos;
          if (s && t) drawLink(el, link, s, t);
        }
      };

      const speeds = new Map<string, Point>();
      const springs = moves.map((m) => {
        m.at.x = m.from.x;
        m.at.y = m.from.y;
        const v = { ...(speedBefore.get(m.id) ?? { x: 0, y: 0 }) };
        speeds.set(m.id, v);
        return { ...m, v, w: SPRING_SPEED * pace(m.id) };
      });
      const springOf = new Map(springs.map((m) => [m.id, m]));
      const step = (dt: number, strength: number) => {
        for (const m of springs) {
          const parentId = graph.nodes[m.id]?.parentId;
          const parent = parentId ? springOf.get(parentId) : undefined;
          for (const c of ["x", "y"] as const) {
            const drag = parent
              ? (parent.at[c] - parent.to[c]) * SPRING_TRAIL
              : 0;
            const pull = (m.to[c] + drag - m.at[c]) * m.w * m.w * strength;
            m.v[c] += (pull - 2 * SPRING_DAMPING * m.w * m.v[c]) * dt;
          }
        }
        for (const m of springs) {
          m.at.x += m.v.x * dt;
          m.at.y += m.v.y * dt;
        }
      };

      draw();
      glideSpeedRef.current = speeds;
      let elapsed = 0;
      let done = 0;
      let last: number | null = null;
      const frame = (now: number) => {
        // a slow frame (images decoding, say) delays the glide a little
        // instead of making the nodes jump ahead
        elapsed += Math.min(34, now - (last ?? now));
        last = now;
        // small fixed steps: the motion is the same at 60 and 120 Hz
        for (; done + 4 <= elapsed; done += 4)
          step(0.004, Math.min(1, (done + 20) / SPRING_START_MS));
        const resting = springs.every(
          (m) =>
            Math.hypot(m.at.x - m.to.x, m.at.y - m.to.y) < 0.2 &&
            Math.hypot(m.v.x, m.v.y) < 4,
        );
        if (resting) {
          for (const m of springs) {
            m.at.x = m.to.x;
            m.at.y = m.to.y;
          }
          glideRef.current = null;
          glideSpeedRef.current = new Map();
        } else {
          glideRef.current = requestAnimationFrame(frame);
        }
        draw();
      };
      glideRef.current = requestAnimationFrame(frame);
    };

    simRef.current?.stop();
    const sim = new Simulation(simNodes, simLinks, {
      cx,
      cy,
      linkDistance: anchored ? sx * 200 : isMobile ? 30 : 70,
      linkStrength: 0.1,
      charge: anchored ? -60 : -400,
      distanceMin: 10,
      distanceMax: 300,
      collideRadius: isMobile ? 22 : 44,
      // reopened full maps skip collide: several LAYOUT targets sit closer than
      // 2*collideRadius, so collide would hold nodes off their anchors
      collideStrength: anchored && isNav ? 0 : 0.7,
      alphaMin: 0.001,
      anchorStrength: anchored ? 0.45 : 0,
      centerStrength: anchored ? 0 : 1,
      bounds: isMobile
        ? {
            minX: 16,
            maxX: mapSize.w - 16 - NODE_SIZE,
            minY: 16,
            maxY: mapSize.h - 16 - NODE_SIZE,
          }
        : {
            minX: ax0,
            maxX: ax1 - NODE_SIZE,
            minY: ay0,
            maxY: ay1 - NODE_SIZE,
          },
      onTick: paint,
    });
    simRef.current = sim;
    if (anchored) {
      // pre-settle synchronously so the first painted frame is already at
      // equilibrium — no visible glide on load; the sim then idles until a
      // drag restarts it
      sim.alpha = 0.6;
      sim.settle(400);
      paint();
      // fit the real bbox of nodes+labels into the target box:
      // desktop [ax0, ax1 - 40] x [ay0, ay1]; stacked = map box inset.
      // On stacked labels are display:none, so zero-size rects are skipped.
      // scale down uniformly if needed (never up), then translate so the
      // bbox is centered in the target box. Settling re-drifts positions a
      // few px, so iterate the measure->correct->settle pass until the bbox
      // sits inside — all synchronous, before first paint
      const mapBox = mapRef.current?.getBoundingClientRect();
      const tx0 = isMobile ? (mapBox?.left ?? 0) + 16 : ax0;
      const tx1 = isMobile ? (mapBox?.right ?? mapSize.w) - 16 : ax1 - 40;
      const ty0 = isMobile ? (mapBox?.top ?? 0) + 16 : ay0;
      const ty1 = isMobile ? (mapBox?.bottom ?? mapSize.h) - 16 : ay1;
      const measure = () => {
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        nodeEls.current.forEach((el) => {
          const r = el.getBoundingClientRect();
          const lab = el
            .querySelector(`.${styles.nodeLabel}`)
            ?.getBoundingClientRect();
          const labValid = lab && lab.width > 0 && lab.height > 0;
          minX = Math.min(minX, r.left, labValid ? lab.left : r.left);
          maxX = Math.max(maxX, r.right, labValid ? lab.right : r.right);
          minY = Math.min(minY, r.top, labValid ? lab.top : r.top);
          maxY = Math.max(maxY, r.bottom, labValid ? lab.bottom : r.bottom);
        });
        return { minX, minY, maxX, maxY };
      };
      for (let iter = 0; iter < 4; iter++) {
        const b = measure();
        const insideX = b.minX >= tx0 - 0.5 && b.maxX <= tx1 + 0.5;
        const insideY = b.minY >= ty0 - 0.5 && b.maxY <= ty1 + 0.5;
        if (insideX && insideY) break;
        // 6px buffer so post-correction settle drift can't re-breach
        const s = Math.min(
          1,
          (tx1 - tx0 - 6) / Math.max(1, b.maxX - b.minX),
          (ty1 - ty0 - 6) / Math.max(1, b.maxY - b.minY),
        );
        const bx = (b.minX + b.maxX) / 2;
        const by = (b.minY + b.maxY) / 2;
        const tcx = (tx0 + tx1) / 2;
        const tcy = (ty0 + ty1) / 2;
        for (const sn of simNodes) {
          sn.x = tcx + (sn.x - bx) * s;
          sn.y = tcy + (sn.y - by) * s;
          if (sn.tx != null) sn.tx = tcx + (sn.tx - bx) * s;
          if (sn.ty != null) sn.ty = tcy + (sn.ty - by) * s;
        }
        sim.settle(80);
        paint();
        centerOffsetRef.current = { x: tcx - cx, y: tcy - cy };
      }
      // final exact translate for any residual settle-drift breach
      const b = measure();
      let ddx = 0;
      let ddy = 0;
      if (b.minX < tx0) ddx = tx0 - b.minX;
      else if (b.maxX > tx1) ddx = tx1 - b.maxX;
      if (b.minY < ty0) ddy = ty0 - b.minY;
      else if (b.maxY > ty1) ddy = ty1 - b.maxY;
      if (ddx || ddy) {
        for (const sn of simNodes) {
          sn.x += ddx;
          sn.y += ddy;
          if (sn.tx != null) sn.tx += ddx;
          if (sn.ty != null) sn.ty += ddy;
        }
        centerOffsetRef.current.x += ddx;
        centerOffsetRef.current.y += ddy;
        paint();
      }
      // keeps the anchor pull alive after a drag, so nodes return exactly
      sim.anchorFloor = 0.15;
      // land exactly on the fitted anchors — settle drift leaves residuals
      // that would otherwise differ between visits.
      // Anchors that fall outside the sim bounds (stacked layout, where the
      // fit can break early without transforming them) are clamped first so
      // snapped positions and glide targets stay inside the map
      const bx0 = isMobile ? 16 : ax0;
      const bx1 = isMobile ? mapSize.w - 16 - NODE_SIZE : ax1 - NODE_SIZE;
      const by0 = isMobile ? 16 : ay0;
      const by1 = isMobile ? mapSize.h - 16 - NODE_SIZE : ay1 - NODE_SIZE;
      for (const sn of simNodes) {
        if (sn.tx != null) {
          sn.tx = Math.min(bx1, Math.max(bx0, sn.tx));
          sn.ty = Math.min(by1, Math.max(by0, sn.ty!));
          sn.x = sn.tx;
          sn.y = sn.ty!;
        }
        sn.vx = 0;
        sn.vy = 0;
      }
      // post-snap correction: snapped positions sit on the raw anchors,
      // which are offset from the settled positions the fit measured —
      // re-measure and translate/scale positions+anchors together until
      // the real (post-snap) bbox sits inside the target box
      for (let iter = 0; iter < 6; iter++) {
        const b = measure();
        if (
          b.minX >= tx0 - 0.5 &&
          b.maxX <= tx1 + 0.5 &&
          b.minY >= ty0 - 0.5 &&
          b.maxY <= ty1 + 0.5
        )
          break;
        const s = Math.min(
          1,
          (tx1 - tx0 - 6) / Math.max(1, b.maxX - b.minX),
          (ty1 - ty0 - 6) / Math.max(1, b.maxY - b.minY),
        );
        const bx = (b.minX + b.maxX) / 2;
        const by = (b.minY + b.maxY) / 2;
        const tcx = (tx0 + tx1) / 2;
        const tcy = (ty0 + ty1) / 2;
        for (const sn of simNodes) {
          sn.x = tcx + (sn.x - bx) * s;
          sn.y = tcy + (sn.y - by) * s;
          if (sn.tx != null) sn.tx = tcx + (sn.tx - bx) * s;
          if (sn.ty != null) sn.ty = tcy + (sn.ty - by) * s;
        }
        // measure() reads DOM rects — repaint before the next iteration
        paint();
      }
      // hand nudges go on after the fit so they move only their own node —
      // putting them in LAYOUT would re-center the whole graph
      for (const sn of simNodes) {
        const n = LAYOUT_NUDGE[sn.id];
        if (!n || sn.tx == null || sn.ty == null) continue;
        sn.tx += n[0] * sx;
        sn.ty += n[1] * sy;
        sn.x = sn.tx;
        sn.y = sn.ty;
      }
      paint();
    } else {
      // settle synchronously: this is where the nodes end up
      sim.alpha = 1;
      sim.settle(400);
      paint();
    }

    if (isNav && !reducedMotion()) glide();
    shownRef.current = {
      nodes: new Map(nodeEls.current),
      links: visLinks.flatMap((link) => {
        const el = linkEls.current.get(link.key);
        return el ? [{ link, el }] : [];
      }),
    };

    return () => {
      sim.stop();
      speedBeforeRef.current = glideSpeedRef.current;
      stopGlide();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, mapSize.w, mapSize.h, isMobile, fontsReady]);

  // --- stagger classes -----------------------------------------------------

  useEffect(() => {
    // the first load builds the map up node by node; after that new nodes
    // fade in right away, while they glide out from their parent
    const first = prevNodes.current.size === 0;
    const step = first ? 40 : 8;
    let delay = first ? 150 : 40;
    const timers: ReturnType<typeof setTimeout>[] = [];
    for (const vn of visNodes) {
      const el = nodeEls.current.get(vn.id);
      if (!el) continue;
      if (prevNodes.current.has(vn.id)) {
        el.classList.add(styles.previouslyVisible);
      } else {
        if (!first) el.classList.add(styles.labelLate);
        const t = setTimeout(() => {
          el.classList.add(styles.newlyVisible);
        }, delay);
        timers.push(t);
        delay += step;
      }
    }
    delay = first ? 400 : 80;
    for (const l of visLinks) {
      const el = linkEls.current.get(l.key);
      if (!el) continue;
      if (prevLinks.current.has(l.key)) {
        el.classList.add(styles.previouslyVisible);
      } else {
        const t = setTimeout(() => {
          el.classList.add(styles.newlyVisible);
        }, delay);
        timers.push(t);
        delay += step;
      }
    }
    prevNodes.current = new Set(visNodes.map((n) => n.id));
    prevLinks.current = new Set(visLinks.map((l) => l.key));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentId, isMobile]);

  // --- drag ------------------------------------------------------------------

  const onPointerDown = (e: React.PointerEvent, id: string) => {
    const sn = positionsRef.current.get(id);
    if (!sn) return;
    dragRef.current = {
      id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
      offsetX: e.clientX - sn.x,
      offsetY: e.clientY - sn.y,
    };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const hover = (e: React.PointerEvent, id: string) => {
    if (dragRef.current) return;
    const c = clickedAtRef.current;
    if (c && Math.hypot(e.clientX - c.x, e.clientY - c.y) < 4) return;
    clickedAtRef.current = null;
    setHoveredId(id);
  };

  const onPointerMove = (e: React.PointerEvent, id: string) => {
    hover(e, id);
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    if (
      !d.moved &&
      Math.hypot(e.clientX - d.startX, e.clientY - d.startY) >= 4
    ) {
      d.moved = true;
      stopGlide();
      simRef.current?.setAlphaTarget(0.3);
      simRef.current?.restart(0.3);
    }
    if (d.moved) {
      const sn = positionsRef.current.get(d.id);
      if (sn) {
        sn.fx = e.clientX - d.offsetX;
        sn.fy = e.clientY - d.offsetY;
      }
    }
  };

  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || d.pointerId !== e.pointerId) return;
    dragRef.current = null;
    const sn = positionsRef.current.get(d.id);
    if (sn) {
      sn.fx = null;
      sn.fy = null;
    }
    simRef.current?.setAlphaTarget(0);
    if (!d.moved) {
      clickedAtRef.current = { x: e.clientX, y: e.clientY };
      handleActivate(d.id);
    }
  };

  // --- render ----------------------------------------------------------------

  const currentNode = currentId ? graph.nodes[currentId] : null;

  return (
    <div className={styles.root}>
      <div ref={mapRef} className={styles.mapContainer}>
        <svg
          ref={svgRef}
          className={styles.mapLines}
          width={mapSize.w}
          height={mapSize.h}
          aria-hidden
        >
          {visLinks.map((l) => {
            const cls = [
              styles.link,
              l.isConnected ? styles.connectedLink : "",
              l.targetType === "experience" ? styles.secondaryLink : "",
            ]
              .filter(Boolean)
              .join(" ");
            return (
              <path
                key={l.key}
                className={cls}
                ref={(el) => {
                  if (el) linkEls.current.set(l.key, el);
                  else linkEls.current.delete(l.key);
                }}
              />
            );
          })}
        </svg>

        {visNodes.map((vn) => {
          const isCurrent = vn.id === currentId;
          const isRoot = vn.id === graph.rootId;
          const cls = [
            styles.node,
            isRoot ? styles.rootNode : "",
            vn.data.type === "info" ? styles.informationNode : "",
            vn.data.type === "home" ? styles.homeNode : "",
            styles[`nodeType_${vn.data.type}`] ?? "",
            isCurrent ? styles.currentNode : "",
            vn.isConnected ? styles.connectedNode : "",
            visited.has(vn.id) ? styles.visited : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <div
              key={vn.id}
              role="button"
              tabIndex={0}
              aria-label={vn.data.title}
              className={cls}
              ref={(el) => {
                if (el) nodeEls.current.set(vn.id, el);
                else nodeEls.current.delete(vn.id);
              }}
              onPointerDown={(e) => onPointerDown(e, vn.id)}
              onPointerMove={(e) => onPointerMove(e, vn.id)}
              onPointerUp={onPointerUp}
              onPointerEnter={(e) => hover(e, vn.id)}
              onPointerLeave={() => setHoveredId(null)}
              onFocus={() => setHoveredId(vn.id)}
              onBlur={() => setHoveredId(null)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  handleActivate(vn.id);
                }
              }}
            >
              <div className={styles.nodeInner}>
                <NodeShape
                  type={vn.data.type}
                  state={
                    isCurrent
                      ? "current"
                      : vn.isConnected
                        ? "connected"
                        : "normal"
                  }
                />
              </div>
              {isRoot && showHint ? (
                <span className={styles.clickHint} aria-hidden>
                  <span className={styles.clickHintArrow}>←</span> click me
                </span>
              ) : null}
              <span className={styles.nodeLabel}>
                <span>
                  <h2>{vn.data.title}</h2>
                  {vn.data.subtitle ? (
                    <>
                      <br />
                      <h3>{vn.data.subtitle}</h3>
                    </>
                  ) : null}
                </span>
              </span>
            </div>
          );
        })}
      </div>

      <div className={styles.page}>
        {!isMobile && (
          <MediaShowcase
            media={currentNode?.media ?? []}
            nodeId={currentNode?.id ?? null}
          />
        )}
        <Panel
          node={currentNode}
          graph={graph}
          visited={visited}
          isMobile={isMobile}
          onOpen={(id) => openNode(id)}
          onClose={closeAll}
          hoveredId={hoveredId}
          onHover={setHoveredId}
        />
      </div>

      <SiteNav active="nodes" variant="nodes" />
    </div>
  );
}
