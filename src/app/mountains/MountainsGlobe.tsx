'use client';

import Image from 'next/image';
import type { Globe } from 'cobe';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, X } from 'lucide-react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { triggerHaptic } from '@/lib/haptics';

export type MountainEntry = {
  id: string;
  name: string;
  countryCode: string;
  location: [latitude: number, longitude: number];
  type:
    | 'mountain'
    | 'range'
    | 'ridge'
    | 'park'
    | 'trail'
    | 'pass'
    | 'landform'
    | 'attraction';
  status: 'visited' | 'dream';
  rating?: number;
  ratingNote?: string;
  markerStyle: 'mountain' | 'snow' | 'fuji' | 'volcano';
  region: string;
  gatewayAirport: {
    name: string;
    code: string;
    note?: string;
  };
  park?: string;
  mapUrl: string;
  description?: string;
  image?: string;
  imageAlt?: string;
  imageWidth?: number;
  imageHeight?: number;
  imagePosition?: string;
};

type ProjectedEntry = {
  entry: MountainEntry;
  x: number;
  y: number;
  visible: boolean;
  distanceFromCenter: number;
};

type EntryCluster = { id: string; entries: ProjectedEntry[] };
type AnchorStyle = React.CSSProperties & {
  '--mountain-anchor': string;
  '--mountain-left': string;
  '--mountain-top': string;
  '--mountain-visible': string | number;
};
type SelectionState =
  | { kind: 'idle' }
  | { kind: 'single'; entryId: string }
  | { kind: 'cluster'; cluster: EntryCluster }
  | { kind: 'leaderboard'; expanded: boolean }
  | { kind: 'details'; entry: MountainEntry };

type ReturnSelection = Extract<
  SelectionState,
  { kind: 'cluster' | 'leaderboard' }
>;

type RankedEntry = {
  entry: MountainEntry;
  rank: number;
};

const INITIAL_PHI = 0.25;
const INITIAL_THETA = 0.16;
const AUTO_ROTATE_SPEED = 0.00135;
const BASE_GLOBE_SCALE = 0.98;
// COBE's land mask is a 256x128 texture sampled without filtering, so
// coastlines turn visibly blocky beyond about 2x.
const MAX_GLOBE_ZOOM = 2;
const EARTH_RADIUS_KM = 6371;
const GLOBAL_CLUSTER_RADIUS_KM = 400;
const MODAL_CLOSE_DURATION = 150;

function mapSamplesForZoom(isMobile: boolean, zoom: number) {
  const baseSamples = isMobile ? 8000 : 20000;
  const maximumSamples = isMobile ? 20000 : 60000;
  return Math.round(
    Math.min(maximumSamples, baseSamples * Math.pow(zoom, 0.75)),
  );
}

const COUNTRY_NAMES: Record<string, string> = {
  AR: 'Argentina',
  CA: 'Canada',
  CH: 'Switzerland',
  CL: 'Chile',
  CN: 'China',
  ID: 'Indonesia',
  IS: 'Iceland',
  IT: 'Italy',
  JP: 'Japan',
  NP: 'Nepal',
  NO: 'Norway',
  NZ: 'New Zealand',
  PE: 'Peru',
  PK: 'Pakistan',
  RU: 'Russia',
  ES: 'Spain',
  TZ: 'Tanzania',
  US: 'United States',
};

function countryFlag(countryCode: string) {
  return countryCode
    .toUpperCase()
    .split('')
    .map((character) => String.fromCodePoint(127397 + character.charCodeAt(0)))
    .join('');
}

const MARKER_EMOJI: Record<MountainEntry['markerStyle'], string> = {
  mountain: '⛰️',
  snow: '🏔️',
  fuji: '🗻',
  volcano: '🌋',
};

function markerStyleForCluster(cluster: EntryCluster) {
  const counts = { volcano: 0, snow: 0, mountain: 0 };
  for (const { entry } of cluster.entries) {
    if (entry.markerStyle !== 'fuji') counts[entry.markerStyle] += 1;
  }
  return (['volcano', 'snow', 'mountain'] as const).reduce((winner, style) =>
    counts[style] > counts[winner] ? style : winner,
  );
}

function toSphere([latitude, longitude]: MountainEntry['location']) {
  const lat = (latitude * Math.PI) / 180;
  const lon = (longitude * Math.PI) / 180 - Math.PI;
  const cosLat = Math.cos(lat);
  return [
    -cosLat * Math.cos(lon),
    Math.sin(lat),
    cosLat * Math.sin(lon),
  ] as const;
}

function projectEntry(
  entry: MountainEntry,
  phi: number,
  theta: number,
  width: number,
  height: number,
  zoom: number,
): ProjectedEntry {
  const [sphereX, sphereY, sphereZ] = toSphere(entry.location);
  const cosTheta = Math.cos(theta);
  const cosPhi = Math.cos(phi);
  const sinTheta = Math.sin(theta);
  const sinPhi = Math.sin(phi);
  const projectedX = cosPhi * sphereX + sinPhi * sphereZ;
  const projectedY =
    sinPhi * sinTheta * sphereX +
    cosTheta * sphereY -
    cosPhi * sinTheta * sphereZ;
  const depth =
    -sinPhi * cosTheta * sphereX +
    sinTheta * sphereY +
    cosPhi * cosTheta * sphereZ;
  const scale = BASE_GLOBE_SCALE * zoom;
  const x = ((projectedX / (width / height)) * scale + 1) / 2;
  const y = (-projectedY * scale + 1) / 2;

  const distanceFromCenter = Math.hypot(x - 0.5, y - 0.5);

  return {
    entry,
    x,
    y,
    visible: depth > 0 && distanceFromCenter <= 0.49,
    distanceFromCenter,
  };
}

function groupNearbyEntries(
  points: ProjectedEntry[],
  zoom: number,
): EntryCluster[] {
  const visible = [...points.filter((point) => point.visible)].sort((a, b) =>
    a.entry.id.localeCompare(b.entry.id),
  );
  // Grouping stays on at maximum zoom: mountains still close enough to overlap
  // there share one marker whose list lets you pick each peak.
  const thresholdKm = GLOBAL_CLUSTER_RADIUS_KM / Math.max(1, zoom);
  const spherePoints = new Map(
    visible.map((point) => [point.entry.id, toSphere(point.entry.location)]),
  );
  const geographicDistance = (a: ProjectedEntry, b: ProjectedEntry) => {
    const [ax, ay, az] = spherePoints.get(a.entry.id)!;
    const [bx, by, bz] = spherePoints.get(b.entry.id)!;
    const chord = Math.min(2, Math.hypot(ax - bx, ay - by, az - bz));
    return 2 * Math.asin(chord / 2) * EARTH_RADIUS_KM;
  };
  const visited = new Set<string>();
  const clusters: EntryCluster[] = [];

  for (const seed of visible) {
    if (visited.has(seed.entry.id)) continue;
    visited.add(seed.entry.id);
    // Leader clustering still prevents chaining across a continent, while
    // geographic distance keeps membership stable as the globe rotates.
    const members = [seed];
    for (const candidate of visible) {
      if (visited.has(candidate.entry.id)) continue;
      const distance = geographicDistance(seed, candidate);
      if (distance <= thresholdKm) {
        visited.add(candidate.entry.id);
        members.push(candidate);
      }
    }

    // Use a geographic medoid for the badge anchor. Unlike a projected visual
    // centre, this representative cannot flip merely because the globe turns.
    const [medoid] = [...members].sort(
      (a, b) =>
        members.reduce(
          (sum, member) => sum + geographicDistance(a, member),
          0,
        ) -
          members.reduce(
            (sum, member) => sum + geographicDistance(b, member),
            0,
          ) || a.entry.id.localeCompare(b.entry.id),
    );
    const rest = members
      .filter((member) => member.entry.id !== medoid.entry.id)
      .sort((a, b) => a.entry.id.localeCompare(b.entry.id));

    clusters.push({
      id: members
        .map(({ entry }) => entry.id)
        .sort()
        .join('--'),
      entries: [medoid, ...rest],
    });
  }
  return clusters;
}

function formatCoordinates(
  [latitude, longitude]: MountainEntry['location'],
  digits: number,
) {
  const latitudeLabel = `${Math.abs(latitude).toFixed(digits)}° ${latitude >= 0 ? 'N' : 'S'}`;
  const longitudeLabel = `${Math.abs(longitude).toFixed(digits)}° ${longitude >= 0 ? 'E' : 'W'}`;
  return `${latitudeLabel}, ${longitudeLabel}`;
}

function EntryHeroPhoto({ entry }: { entry: MountainEntry }) {
  // Real proportions, capped so a portrait photo never pushes the placard
  // off screen; anything taller is cropped around imagePosition.
  return (
    <div
      className="relative max-h-[min(55dvh,30rem)] w-full bg-gray-100"
      style={{
        aspectRatio: `${entry.imageWidth ?? 3} / ${entry.imageHeight ?? 2}`,
      }}
    >
      <Image
        src={entry.image as string}
        alt={entry.imageAlt || ''}
        fill
        priority
        sizes="(max-width: 767px) 90vw, 416px"
        className="object-cover"
        style={{ objectPosition: entry.imagePosition ?? '50% 50%' }}
      />
    </div>
  );
}

function EntryCoordinatePlate({ entry }: { entry: MountainEntry }) {
  // Stands in for a missing photograph: the coordinates, set large and pale.
  return (
    <div className="flex aspect-[5/2] w-full flex-col items-center justify-center gap-1 bg-[#f7f7f5] px-6">
      <p className="whitespace-nowrap text-[1.3rem] font-light tabular-nums tracking-[0.03em] text-[#8a8a84] sm:text-[1.5rem]">
        {formatCoordinates(entry.location, 2).replace(',', '')}
      </p>
      <p className="text-[0.8rem] font-light italic text-gray-500">
        {entry.status === 'visited'
          ? 'Not yet photographed'
          : 'Not yet visited'}
      </p>
    </div>
  );
}

function FallbackDestinationButton({
  entry,
  onOpen,
}: {
  entry: MountainEntry;
  onOpen: (entry: MountainEntry, trigger: HTMLButtonElement) => void;
}) {
  return (
    <button
      type="button"
      data-mountain-control
      onClick={(event) => onOpen(entry, event.currentTarget)}
      className="inline-flex min-h-11 items-center gap-2 rounded-sm text-left text-sm text-gray-900 underline decoration-gray-300 decoration-1 underline-offset-4 transition-colors hover:decoration-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 focus-visible:ring-offset-2"
    >
      <span aria-hidden="true" className="text-lg leading-none">
        {MARKER_EMOJI[entry.markerStyle]}
      </span>
      <span>
        {entry.name} {countryFlag(entry.countryCode)}
      </span>
    </button>
  );
}

export default function MountainsGlobe({
  entries,
}: {
  entries: MountainEntry[];
}) {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const modalContentRef = useRef<HTMLDivElement | null>(null);
  const globeRef = useRef<Globe | null>(null);
  const animationRef = useRef<number | null>(null);
  const projectionTimerRef = useRef(0);
  const lastFrameTimeRef = useRef<number | null>(null);
  const phiRef = useRef(INITIAL_PHI);
  const thetaRef = useRef(INITIAL_THETA);
  const zoomRef = useRef(1);
  const pauseRef = useRef(false);
  const resumeAtRef = useRef(0);
  const sizeRef = useRef({ width: 800, height: 800 });
  const pointerRef = useRef<{
    id: number;
    x: number;
    y: number;
    phi: number;
    theta: number;
  } | null>(null);
  const activePointersRef = useRef(new Map<number, { x: number; y: number }>());
  const pinchRef = useRef<{ distance: number; zoom: number } | null>(null);
  const markerRefs = useRef(new Map<string, HTMLButtonElement>());
  const selectionOriginIdRef = useRef<string | null>(null);
  const detailsReturnSelectionRef = useRef<ReturnSelection | null>(null);
  const modalFallbackTriggerRef = useRef<HTMLButtonElement | null>(null);
  const leaderboardTriggerRef = useRef<HTMLButtonElement | null>(null);
  const leaderboardScrollTopRef = useRef(0);
  const modalCloseTimerRef = useRef<number | null>(null);
  const mapSamplesTimerRef = useRef<number | null>(null);
  const prefersReducedMotion = useReducedMotion();

  const [stageSize, setStageSize] = useState({ width: 800, height: 800 });
  const [projectedEntries, setProjectedEntries] = useState<ProjectedEntry[]>(
    [],
  );
  const [selection, setSelection] = useState<SelectionState>({ kind: 'idle' });
  const [isModalClosing, setIsModalClosing] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isFocusWithin, setIsFocusWithin] = useState(false);
  const [isInViewport, setIsInViewport] = useState(true);
  const [webglAvailable, setWebglAvailable] = useState(true);
  const [zoomLevel, setZoomLevel] = useState(1);
  const visitedCount = useMemo(
    () => entries.filter((entry) => entry.status === 'visited').length,
    [entries],
  );
  const visitedPercentage = entries.length
    ? (visitedCount / entries.length) * 100
    : 0;
  const rankedEntries = useMemo<RankedEntry[]>(() => {
    const ratedEntries = entries
      .filter(
        (entry): entry is MountainEntry & { rating: number } =>
          entry.status === 'visited' && typeof entry.rating === 'number',
      )
      .sort((a, b) => b.rating - a.rating || a.name.localeCompare(b.name));

    return ratedEntries.map((entry, index) => ({
      entry,
      rank:
        index > 0 && entry.rating === ratedEntries[index - 1].rating
          ? ratedEntries.findIndex(
              (candidate) => candidate.rating === entry.rating,
            ) + 1
          : index + 1,
    }));
  }, [entries]);
  const leaderboardEntries =
    selection.kind === 'leaderboard' && selection.expanded
      ? rankedEntries
      : rankedEntries.slice(0, 10);
  const clusters = useMemo(
    () => groupNearbyEntries(projectedEntries, zoomLevel),
    [projectedEntries, zoomLevel],
  );
  const selectedEntry = selection.kind === 'details' ? selection.entry : null;
  const shouldPause =
    Boolean(prefersReducedMotion) ||
    isDragging ||
    isFocusWithin ||
    zoomLevel > 1.05 ||
    selection.kind !== 'idle' ||
    !isInViewport;

  useEffect(() => {
    pauseRef.current = shouldPause;
  }, [shouldPause]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const updateSize = () => {
      const rect = stage.getBoundingClientRect();
      const size = Math.max(1, Math.floor(Math.min(rect.width, rect.height)));
      const nextSize = { width: size, height: size };
      sizeRef.current = nextSize;
      setStageSize(nextSize);
      globeRef.current?.update(nextSize);
    };
    const resizeObserver = new ResizeObserver(updateSize);
    resizeObserver.observe(stage);
    updateSize();

    const intersectionObserver = new IntersectionObserver(
      ([entry]) => setIsInViewport(entry.isIntersecting),
      { threshold: 0.05 },
    );
    intersectionObserver.observe(stage);
    return () => {
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
    };
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let cancelled = false;
    const handleContextLost = (event: Event) => {
      event.preventDefault();
      setWebglAvailable(false);
    };
    canvas.addEventListener('webglcontextlost', handleContextLost);

    const start = async () => {
      try {
        const supportsWebgl = Boolean(
          canvas.getContext('webgl2') || canvas.getContext('webgl'),
        );
        if (!supportsWebgl) {
          setWebglAvailable(false);
          return;
        }
        const { default: createGlobe } = await import('cobe');
        if (cancelled) return;
        const isMobile = window.matchMedia('(max-width: 639px)').matches;
        const size = sizeRef.current;
        const globe = createGlobe(canvas, {
          devicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
          width: size.width,
          height: size.height,
          phi: phiRef.current,
          theta: thetaRef.current,
          dark: 0,
          diffuse: 1.5,
          mapSamples: mapSamplesForZoom(isMobile, zoomRef.current),
          mapBrightness: 4.8,
          mapBaseBrightness: 0,
          baseColor: [0.97, 0.97, 0.97],
          markerColor: [0.08, 0.08, 0.08],
          glowColor: [1, 1, 1],
          markerElevation: 0.02,
          scale: BASE_GLOBE_SCALE * zoomRef.current,
          markers: entries.map((entry) => ({
            id: entry.id,
            location: entry.location,
            // This exposes COBE's native CSS anchor without drawing a dot.
            size: 0,
          })),
        });
        globeRef.current = globe;
        globe.update({ phi: phiRef.current, theta: thetaRef.current });
        setProjectedEntries(
          entries.map((entry) =>
            projectEntry(
              entry,
              phiRef.current,
              thetaRef.current,
              size.width,
              size.height,
              zoomRef.current,
            ),
          ),
        );
        lastFrameTimeRef.current = null;

        const animate = (time: number) => {
          const elapsedFrames = lastFrameTimeRef.current
            ? Math.min((time - lastFrameTimeRef.current) / (1000 / 60), 2)
            : 1;
          lastFrameTimeRef.current = time;
          const isPointerInteracting = activePointersRef.current.size > 0;

          if (!pauseRef.current || isPointerInteracting) {
            if (!pauseRef.current && time >= resumeAtRef.current) {
              phiRef.current =
                (phiRef.current + AUTO_ROTATE_SPEED * elapsedFrames) %
                (Math.PI * 2);
            }
            globe.update({
              phi: phiRef.current,
              theta: thetaRef.current,
              scale: BASE_GLOBE_SCALE * zoomRef.current,
            });
            if (time - projectionTimerRef.current > 90) {
              projectionTimerRef.current = time;
              const currentSize = sizeRef.current;
              setProjectedEntries(
                entries.map((entry) =>
                  projectEntry(
                    entry,
                    phiRef.current,
                    thetaRef.current,
                    currentSize.width,
                    currentSize.height,
                    zoomRef.current,
                  ),
                ),
              );
            }
          }
          animationRef.current = window.requestAnimationFrame(animate);
        };
        animationRef.current = window.requestAnimationFrame(animate);
      } catch {
        if (!cancelled) setWebglAvailable(false);
      }
    };

    void start();
    return () => {
      cancelled = true;
      if (animationRef.current)
        window.cancelAnimationFrame(animationRef.current);
      canvas.removeEventListener('webglcontextlost', handleContextLost);
      globeRef.current?.destroy();
      globeRef.current = null;
    };
  }, [entries]);

  const registerMarker = useCallback(
    (id: string, node: HTMLButtonElement | null) => {
      if (node) markerRefs.current.set(id, node);
      else markerRefs.current.delete(id);
    },
    [],
  );

  const focusSelectionOrigin = useCallback(() => {
    const originId = selectionOriginIdRef.current;
    window.requestAnimationFrame(() => {
      if (originId) {
        markerRefs.current.get(originId)?.focus({ preventScroll: true });
      } else {
        modalFallbackTriggerRef.current?.focus({ preventScroll: true });
      }
    });
  }, []);

  const dismissTransientSelection = useCallback(
    (restoreFocus = false) => {
      setSelection((current) =>
        current.kind === 'single' ||
        current.kind === 'cluster' ||
        current.kind === 'leaderboard'
          ? { kind: 'idle' }
          : current,
      );
      resumeAtRef.current = performance.now() + 1200;
      if (restoreFocus) {
        if (selection.kind === 'leaderboard') {
          window.requestAnimationFrame(() => {
            leaderboardTriggerRef.current?.focus({ preventScroll: true });
          });
        } else {
          focusSelectionOrigin();
        }
      }
    },
    [focusSelectionOrigin, selection.kind],
  );

  useEffect(
    () => () => {
      if (modalCloseTimerRef.current) {
        window.clearTimeout(modalCloseTimerRef.current);
      }
      if (mapSamplesTimerRef.current) {
        window.clearTimeout(mapSamplesTimerRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.key === 'Escape' &&
        (selection.kind === 'single' ||
          selection.kind === 'cluster' ||
          selection.kind === 'leaderboard')
      ) {
        dismissTransientSelection(true);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      if (
        (selection.kind === 'single' ||
          selection.kind === 'cluster' ||
          selection.kind === 'leaderboard') &&
        event.target instanceof Element &&
        !event.target.closest('[data-mountain-selection]')
      ) {
        dismissTransientSelection(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown);
    };
  }, [dismissTransientSelection, selection.kind]);

  const openEntry = (
    entry: MountainEntry,
    trigger: HTMLButtonElement,
    originId?: string,
  ) => {
    detailsReturnSelectionRef.current =
      selection.kind === 'cluster' || selection.kind === 'leaderboard'
        ? selection
        : null;
    if (modalCloseTimerRef.current) {
      window.clearTimeout(modalCloseTimerRef.current);
      modalCloseTimerRef.current = null;
    }
    triggerHaptic();
    pauseRef.current = true;
    selectionOriginIdRef.current = originId ?? null;
    modalFallbackTriggerRef.current = originId ? null : trigger;
    setIsModalClosing(false);
    setSelection({ kind: 'details', entry });
  };
  const closeEntry = () => {
    if (isModalClosing) return;
    triggerHaptic();
    setIsModalClosing(true);
    modalCloseTimerRef.current = window.setTimeout(() => {
      const returnSelection = detailsReturnSelectionRef.current;
      detailsReturnSelectionRef.current = null;
      setIsModalClosing(false);
      setSelection(returnSelection ?? { kind: 'idle' });
      modalCloseTimerRef.current = null;
      focusSelectionOrigin();
    }, MODAL_CLOSE_DURATION);
  };
  const anchorStyle = (entry: ProjectedEntry): AnchorStyle => ({
    '--mountain-anchor': `--cobe-${entry.entry.id}`,
    '--mountain-left': `${entry.x * 100}%`,
    '--mountain-top': `${entry.y * 100}%`,
    '--mountain-visible': `var(--cobe-visible-${entry.entry.id}, ${entry.visible ? 1 : 0})`,
  });
  const updateZoom = (nextZoom: number) => {
    zoomRef.current = nextZoom;
    setZoomLevel(nextZoom);
    // Scale applies every call so dragging/pinching feels immediate. Dot
    // density (mapSamples) is expensive to regenerate, so it's debounced to
    // settle ~120ms after the gesture stops moving instead of every frame.
    globeRef.current?.update({ scale: BASE_GLOBE_SCALE * nextZoom });
    if (mapSamplesTimerRef.current) {
      window.clearTimeout(mapSamplesTimerRef.current);
    }
    mapSamplesTimerRef.current = window.setTimeout(() => {
      mapSamplesTimerRef.current = null;
      const isMobile = window.matchMedia('(max-width: 639px)').matches;
      globeRef.current?.update({
        mapSamples: mapSamplesForZoom(isMobile, zoomRef.current),
      });
    }, 120);
    // While a pointer gesture is active, the rAF loop is already
    // re-projecting on its own ~90ms throttle (see `animate` above), so
    // re-projecting here too would just duplicate that work every move event.
    if (activePointersRef.current.size > 0) return;
    const currentSize = sizeRef.current;
    setProjectedEntries(
      entries.map((entry) =>
        projectEntry(
          entry,
          phiRef.current,
          thetaRef.current,
          currentSize.width,
          currentSize.height,
          nextZoom,
        ),
      ),
    );
  };
  const handleWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const normalizedDelta =
      event.deltaMode === 1
        ? event.deltaY * 16
        : event.deltaMode === 2
          ? event.deltaY * stageSize.height
          : event.deltaY;
    const nextZoom = Math.max(
      1,
      Math.min(
        MAX_GLOBE_ZOOM,
        zoomRef.current * Math.exp(-normalizedDelta * 0.0015),
      ),
    );
    if (Math.abs(nextZoom - zoomRef.current) < 0.001) return;
    dismissTransientSelection(false);
    updateZoom(nextZoom);
    resumeAtRef.current = performance.now() + 900;
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('[data-mountain-control]'))
      return;
    dismissTransientSelection(false);
    activePointersRef.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    if (activePointersRef.current.size === 1) {
      pointerRef.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        phi: phiRef.current,
        theta: thetaRef.current,
      };
    } else if (activePointersRef.current.size === 2) {
      const [first, second] = Array.from(activePointersRef.current.values());
      pinchRef.current = {
        distance: Math.hypot(second.x - first.x, second.y - first.y),
        zoom: zoomRef.current,
      };
      pointerRef.current = null;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    setIsDragging(true);
  };
  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(event.pointerId)) return;
    activePointersRef.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });
    if (activePointersRef.current.size >= 2) {
      const [first, second] = Array.from(activePointersRef.current.values());
      const gesture = pinchRef.current;
      if (!gesture) return;
      const distance = Math.hypot(second.x - first.x, second.y - first.y);
      const nextZoom = Math.max(
        1,
        Math.min(MAX_GLOBE_ZOOM, gesture.zoom * (distance / gesture.distance)),
      );
      updateZoom(nextZoom);
      return;
    }
    const pointer = pointerRef.current;
    if (!pointer || pointer.id !== event.pointerId) return;
    phiRef.current = pointer.phi + (event.clientX - pointer.x) * 0.006;
    thetaRef.current = Math.max(
      -0.75,
      Math.min(0.75, pointer.theta + (event.clientY - pointer.y) * 0.006),
    );
  };
  const handlePointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!activePointersRef.current.has(event.pointerId)) return;
    activePointersRef.current.delete(event.pointerId);
    pinchRef.current = null;
    if (activePointersRef.current.size === 1) {
      const [id, position] = Array.from(activePointersRef.current.entries())[0];
      pointerRef.current = {
        id,
        x: position.x,
        y: position.y,
        phi: phiRef.current,
        theta: thetaRef.current,
      };
    } else {
      pointerRef.current = null;
      setIsDragging(false);
      resumeAtRef.current = performance.now() + 1200;
    }
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const markerTransition = prefersReducedMotion
    ? { duration: 0 }
    : { duration: 0.16, ease: 'easeOut' as const };
  const clusterEntriesForList = (cluster: EntryCluster) =>
    [...cluster.entries].sort((a, b) =>
      a.entry.name.localeCompare(b.entry.name),
    );
  const toggleCluster = (cluster: EntryCluster) => {
    triggerHaptic();
    pauseRef.current = true;
    selectionOriginIdRef.current = cluster.id;
    setSelection((current) =>
      current.kind === 'cluster' && current.cluster.id === cluster.id
        ? { kind: 'idle' }
        : { kind: 'cluster', cluster },
    );
  };
  const toggleLeaderboard = () => {
    triggerHaptic();
    pauseRef.current = true;
    leaderboardScrollTopRef.current = 0;
    setSelection((current) =>
      current.kind === 'leaderboard'
        ? { kind: 'idle' }
        : { kind: 'leaderboard', expanded: false },
    );
  };
  const activateSingleEntry = (
    entry: MountainEntry,
    trigger: HTMLButtonElement,
  ) => {
    if (selection.kind === 'single' && selection.entryId === entry.id) {
      openEntry(entry, trigger, entry.id);
      return;
    }
    triggerHaptic();
    pauseRef.current = true;
    selectionOriginIdRef.current = entry.id;
    setSelection({ kind: 'single', entryId: entry.id });
  };

  return (
    <section className="mountains-page relative -mx-4 -my-8 h-[calc(100dvh-var(--site-header-height))] overflow-hidden md:-mx-8">
      <h1 className="sr-only">Mountains</h1>
      <p className="sr-only">
        Born in Yunnan, one of the most mountainous regions in the world, I have
        always found a deep sense of serenity and belonging in the mountains.
        This is a map of the peaks I have visited and my dream of exploring
        every beautiful mountain I can reach.
      </p>

      <div className="mountain-story-column pointer-events-none absolute left-4 right-4 top-4 z-30 md:bottom-8 md:left-8 md:right-auto md:top-8 md:flex md:w-[clamp(11.5rem,22vw,320px)] md:flex-col md:justify-between">
        <div className="w-full max-w-60 md:max-w-none">
          <div className="flex items-baseline justify-between gap-3 text-[0.9rem] text-gray-600">
            <span className="whitespace-nowrap">Mountains visited</span>
            <span className="shrink-0 tabular-nums text-gray-900">
              {visitedCount} / {entries.length}
            </span>
          </div>
          <div
            role="progressbar"
            aria-label={`${visitedCount} of ${entries.length} mountains visited`}
            aria-valuemin={0}
            aria-valuemax={entries.length}
            aria-valuenow={visitedCount}
            className="mt-2 h-px overflow-hidden bg-black/[0.12]"
          >
            <div
              className="h-full bg-gray-900 transition-[width] duration-500 ease-out motion-reduce:transition-none"
              style={{ width: `${visitedPercentage}%` }}
            />
          </div>
        </div>
        <div data-mountain-selection>
          <p className="mountain-story-copy mt-5 max-w-[34rem] text-[0.95rem] leading-6 text-gray-600 md:mt-0 md:text-base md:leading-7">
            Born in Yunnan, one of the most mountainous regions in the world, I
            have always found a deep sense of serenity and belonging in the
            mountains. This is a map of the peaks I have visited and my dream of
            exploring every beautiful mountain I can reach.{' '}
            <button
              ref={leaderboardTriggerRef}
              type="button"
              data-mountain-control
              onClick={toggleLeaderboard}
              className="group/ratings pointer-events-auto -my-3 rounded-sm py-3 text-left text-gray-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 focus-visible:ring-offset-2"
              aria-label={
                selection.kind === 'leaderboard'
                  ? 'Close personal mountain ratings'
                  : undefined
              }
              aria-expanded={selection.kind === 'leaderboard'}
            >
              <span className="underline decoration-gray-900 decoration-1 underline-offset-[5px] transition-colors duration-200 group-hover/ratings:decoration-gray-500">
                See how I ranked each one
              </span>
              <ArrowUpRight
                aria-hidden="true"
                strokeWidth={1.5}
                className={`ml-0.5 inline-block h-4 w-4 align-[-0.15em] transition-transform duration-200 motion-reduce:transition-none ${
                  selection.kind === 'leaderboard'
                    ? 'translate-x-0.5 -translate-y-0.5'
                    : 'group-hover/ratings:translate-x-0.5 group-hover/ratings:-translate-y-0.5'
                }`}
              />
            </button>
          </p>
          <AnimatePresence>
            {selection.kind === 'leaderboard' && (
              <motion.div
                role="dialog"
                aria-label={
                  selection.expanded
                    ? 'All personal mountain ratings'
                    : 'Personal top 10 mountains'
                }
                initial={{ opacity: 0, scale: 0.97 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={
                  prefersReducedMotion
                    ? { opacity: 0, scale: 1, transition: { duration: 0 } }
                    : {
                        opacity: 0,
                        scale: 0.99,
                        transition: {
                          duration: 0.15,
                          ease: [0.22, 1, 0.36, 1],
                        },
                      }
                }
                transition={
                  prefersReducedMotion
                    ? { duration: 0 }
                    : {
                        duration: 0.25,
                        ease: [0.22, 1, 0.36, 1],
                        opacity: { duration: 0.25 },
                      }
                }
                className="mountain-leaderboard-popover pointer-events-auto absolute left-0 top-[calc(100%+0.5rem)] flex max-h-[calc(100dvh-var(--site-header-height)-18rem)] w-[min(23rem,calc(100vw-2rem))] md:top-[3.25rem] md:max-h-[calc(100dvh-var(--site-header-height)-9rem)] flex-col overflow-hidden rounded-[2px] bg-white shadow-paper"
              >
                <div className="flex items-start justify-between gap-4 px-6 pb-3 pt-5">
                  <div>
                    <h2 className="text-2xl font-normal leading-tight text-gray-950">
                      Ratings
                    </h2>
                    <p className="mt-1 font-light italic text-gray-600">
                      {selection.expanded
                        ? `${rankedEntries.length} mountains, ranked`
                        : 'My top ten'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => dismissTransientSelection(true)}
                    className="-mr-3 -mt-1 grid h-11 w-11 place-items-center rounded-sm text-gray-500 transition-colors hover:text-gray-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 [&>svg]:h-4 [&>svg]:w-4"
                    aria-label="Close mountain ratings"
                  >
                    <X className="h-5 w-5" />
                  </button>
                </div>

                <div
                  ref={(node) => {
                    if (node) node.scrollTop = leaderboardScrollTopRef.current;
                  }}
                  onScroll={(event) => {
                    leaderboardScrollTopRef.current =
                      event.currentTarget.scrollTop;
                  }}
                  className="min-h-0 overflow-y-auto overscroll-contain"
                >
                  <ol className="px-6">
                    {leaderboardEntries.map(({ entry, rank }, index) => {
                      // The first three places are set slightly larger; a darker
                      // rule closes the group. No color or medals.
                      const isPodium = index < 3;
                      return (
                        <li key={entry.id}>
                          <button
                            type="button"
                            ref={(node) =>
                              registerMarker(`leaderboard-${entry.id}`, node)
                            }
                            onClick={(event) => {
                              event.stopPropagation();
                              openEntry(
                                entry,
                                event.currentTarget,
                                `leaderboard-${entry.id}`,
                              );
                            }}
                            className={`group flex min-h-11 w-full items-baseline gap-3.5 border-t text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-400 ${
                              isPodium ? 'py-3.5' : 'py-2.5'
                            } ${
                              index === 0
                                ? 'border-black/[0.14]'
                                : index === 3
                                  ? 'border-black/[0.22]'
                                  : 'border-black/[0.08]'
                            }`}
                            aria-label={`Open ${entry.name}, ranked number ${rank} with a rating of ${entry.rating?.toFixed(1)} out of 10`}
                          >
                            <span
                              className={`w-5 shrink-0 text-[0.85rem] tabular-nums ${
                                isPodium ? 'text-gray-950' : 'text-gray-500'
                              }`}
                            >
                              {rank}
                            </span>
                            <span
                              className={`min-w-0 flex-1 truncate underline decoration-transparent decoration-1 underline-offset-4 transition-colors group-hover:decoration-black/30 ${
                                isPodium
                                  ? 'text-[1.15rem] text-gray-950'
                                  : 'text-gray-900'
                              }`}
                            >
                              {entry.name}
                            </span>
                            <span
                              className={`shrink-0 tabular-nums ${
                                isPodium
                                  ? 'text-[1.05rem] text-gray-950'
                                  : 'text-gray-600'
                              }`}
                            >
                              {entry.rating?.toFixed(1)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ol>

                  {!selection.expanded && rankedEntries.length > 10 && (
                    <div className="px-6">
                      <button
                        type="button"
                        onClick={() => {
                          triggerHaptic();
                          setSelection({ kind: 'leaderboard', expanded: true });
                        }}
                        className="flex min-h-11 w-full items-center border-t border-black/[0.08] text-left text-[0.9rem] text-gray-600 underline decoration-transparent decoration-1 underline-offset-4 transition-colors hover:text-gray-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-400"
                        aria-label={`See all ${rankedEntries.length} rated mountains`}
                      >
                        <span className="underline decoration-gray-300 underline-offset-4">
                          See all {rankedEntries.length}
                        </span>
                      </button>
                    </div>
                  )}

                  <p className="mt-2 border-t border-black/[0.08] px-6 pb-5 pt-4 text-[0.8rem] font-light italic leading-relaxed text-gray-500">
                    Ranked for raw beauty and jaw-dropping impact—especially
                    jagged granite, sharp peaks, and high contrast. Personal
                    opinion only; accessibility and hiking infrastructure are
                    not considered.
                  </p>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </div>

      <div className="absolute inset-x-0 bottom-0 top-[14.5rem] grid place-items-center px-2 pb-2 sm:top-[11rem] sm:px-6 sm:pb-4 md:inset-y-0 md:left-[min(24vw,352px)] md:top-0 md:pt-0">
        <div
          ref={stageRef}
          className={`mountain-stage relative aspect-square h-[min(94vw,calc(100dvh-var(--site-header-height)-15rem))] max-h-full w-[min(94vw,calc(100dvh-var(--site-header-height)-15rem))] max-w-full touch-none select-none sm:h-[min(86vw,calc(100dvh-var(--site-header-height)-11.5rem))] sm:w-[min(86vw,calc(100dvh-var(--site-header-height)-11.5rem))] md:h-[min(72vw,calc(100dvh-5rem))] md:w-[min(72vw,calc(100dvh-5rem))] ${
            isDragging ? 'cursor-grabbing' : 'cursor-grab'
          }`}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerEnd}
          onPointerCancel={handlePointerEnd}
          onWheel={handleWheel}
          onFocusCapture={() => setIsFocusWithin(true)}
          onBlurCapture={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              resumeAtRef.current = performance.now() + 1200;
              setIsFocusWithin(false);
            }
          }}
        >
          <canvas
            ref={canvasRef}
            aria-hidden="true"
            className="h-full w-full opacity-0 [animation:mountain-canvas-in_500ms_ease-out_100ms_forwards]"
          />

          {webglAvailable &&
            clusters.map((cluster) => {
              const anchor = cluster.entries[0];
              if (cluster.entries.length > 1) {
                const isOpen =
                  selection.kind === 'cluster' &&
                  selection.cluster.id === cluster.id;
                const isVisited = cluster.entries.some(
                  ({ entry }) => entry.status === 'visited',
                );
                const clusterMarker =
                  MARKER_EMOJI[markerStyleForCluster(cluster)];
                const horizontalPlacement =
                  anchor.x < 0.3
                    ? '-left-5'
                    : anchor.x > 0.7
                      ? '-right-5'
                      : 'left-1/2 -translate-x-1/2';
                const verticalPlacement =
                  anchor.y < 0.45 ? 'top-8' : 'bottom-8';
                const isCompactStage = stageSize.width < 640;
                const compactPickerWidth = Math.min(
                  256,
                  Math.max(1, stageSize.width - 16),
                );
                const compactPickerLeft =
                  Math.min(
                    stageSize.width - compactPickerWidth - 8,
                    Math.max(
                      8,
                      anchor.x * stageSize.width - compactPickerWidth / 2,
                    ),
                  ) -
                  anchor.x * stageSize.width;
                return (
                  <div
                    key={cluster.id}
                    className={`mountain-anchor pointer-events-none absolute ${isOpen ? 'z-30' : 'z-20'}`}
                    style={anchorStyle(anchor)}
                  >
                    <div className="-translate-x-1/2 -translate-y-1/2">
                      <motion.button
                        type="button"
                        data-mountain-control
                        data-mountain-selection
                        ref={(node) => registerMarker(cluster.id, node)}
                        onPointerDown={() => {
                          pauseRef.current = true;
                        }}
                        onClick={() => {
                          toggleCluster(cluster);
                        }}
                        whileHover={
                          prefersReducedMotion ? undefined : { scale: 1.06 }
                        }
                        whileTap={
                          prefersReducedMotion ? undefined : { scale: 0.94 }
                        }
                        transition={markerTransition}
                        className="group pointer-events-auto relative grid h-11 w-11 place-items-center rounded-full text-[28px] leading-none transition-colors hover:bg-white/55 focus-visible:bg-white/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white/80 md:text-[34px]"
                        aria-expanded={isOpen}
                        aria-label={`Show ${cluster.entries.length} destinations in this area`}
                      >
                        <span
                          aria-hidden="true"
                          className={`drop-shadow-[0_2px_3px_rgba(15,23,42,0.2)] transition-[opacity,filter] ${
                            isVisited
                              ? ''
                              : 'opacity-60 grayscale-[0.85] group-hover:opacity-100 group-hover:grayscale-0 group-focus-visible:opacity-100 group-focus-visible:grayscale-0'
                          }`}
                        >
                          {clusterMarker}
                        </span>
                        <span
                          aria-hidden="true"
                          className="absolute right-0 top-0 grid h-5 min-w-5 place-items-center rounded-full border-2 border-white bg-gray-950 px-1 text-[10px] font-medium leading-none text-white"
                        >
                          {cluster.entries.length}
                        </span>
                      </motion.button>
                    </div>
                    <AnimatePresence>
                      {isOpen && (
                        <motion.div
                          data-mountain-control
                          data-mountain-selection
                          role="dialog"
                          aria-label={`${cluster.entries.length} destinations in this area`}
                          initial={{ opacity: 0, scale: 0.96, y: 4 }}
                          animate={{ opacity: 1, scale: 1, y: 0 }}
                          exit={{ opacity: 0, scale: 0.97, y: 2 }}
                          transition={markerTransition}
                          style={
                            isCompactStage
                              ? { left: compactPickerLeft }
                              : undefined
                          }
                          className={`pointer-events-auto absolute ${isCompactStage ? '' : horizontalPlacement} ${verticalPlacement} w-64 max-w-[calc(100vw-1rem)] overflow-hidden rounded-[2px] bg-white shadow-paper`}
                        >
                          <div className="flex items-center justify-between pl-4 pr-2">
                            <p className="text-lg font-normal text-gray-950">
                              Mountains nearby
                            </p>
                            <button
                              type="button"
                              onClick={() => dismissTransientSelection(true)}
                              className="-mr-2 grid h-11 w-11 place-items-center rounded-full text-gray-500 transition hover:bg-gray-100 hover:text-gray-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400"
                              aria-label="Close destination list"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          </div>
                          <ul className="max-h-[min(20rem,48vh)] overflow-y-auto px-4 pb-1">
                            {clusterEntriesForList(cluster).map(({ entry }) => (
                              <li key={entry.id}>
                                <button
                                  type="button"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    openEntry(
                                      entry,
                                      event.currentTarget,
                                      cluster.id,
                                    );
                                  }}
                                  className="group flex min-h-11 w-full items-baseline justify-between gap-3 border-t border-black/[0.08] py-2.5 text-left text-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-gray-400"
                                  aria-label={`Open ${entry.name}, ${COUNTRY_NAMES[entry.countryCode]}, ${entry.status === 'visited' ? 'visited' : 'to do'}`}
                                >
                                  <span className="min-w-0 truncate underline decoration-transparent decoration-1 underline-offset-4 transition-colors group-hover:decoration-black/30">
                                    {entry.name}
                                  </span>
                                  <span
                                    aria-hidden="true"
                                    className="flex shrink-0 items-center gap-2"
                                  >
                                    {entry.status === 'visited' && (
                                      <span className="text-[0.8rem] font-light italic text-gray-500">
                                        Visited
                                      </span>
                                    )}
                                    {countryFlag(entry.countryCode)}
                                  </span>
                                </button>
                              </li>
                            ))}
                          </ul>
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                );
              }

              const { entry } = anchor;
              const isRevealed =
                selection.kind === 'single' && selection.entryId === entry.id;
              const horizontalLabelPlacement =
                anchor.x < 0.25
                  ? '-translate-x-[15%]'
                  : anchor.x > 0.75
                    ? '-translate-x-[85%]'
                    : '-translate-x-1/2';
              return (
                <div
                  key={entry.id}
                  className={`mountain-anchor pointer-events-none absolute ${isRevealed ? 'z-30' : 'z-10'}`}
                  style={anchorStyle(anchor)}
                >
                  <div
                    className={`${isRevealed ? horizontalLabelPlacement : '-translate-x-1/2'} -translate-y-1/2`}
                  >
                    <AnimatePresence initial={false} mode="wait">
                      {isRevealed ? (
                        <motion.button
                          key="name"
                          type="button"
                          data-mountain-control
                          data-mountain-selection
                          ref={(node) => registerMarker(entry.id, node)}
                          onPointerDown={() => {
                            pauseRef.current = true;
                          }}
                          onClick={(event) =>
                            activateSingleEntry(entry, event.currentTarget)
                          }
                          initial={{
                            opacity: 0,
                            scale: 0.94,
                            filter: 'blur(2px)',
                          }}
                          animate={{
                            opacity: 1,
                            scale: 1,
                            filter: 'blur(0px)',
                          }}
                          exit={{ opacity: 0, scale: 0.96 }}
                          transition={markerTransition}
                          className="mountain-detail-link pointer-events-auto flex h-11 max-w-[min(15rem,80vw)] items-center gap-1.5 rounded-[2px] bg-white px-3 text-sm text-gray-950 shadow-paper focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500 focus-visible:ring-offset-2"
                          aria-label={`Open ${entry.name} details`}
                        >
                          <span className="truncate">{entry.name}</span>
                          <span aria-hidden="true" className="shrink-0">
                            {countryFlag(entry.countryCode)}
                          </span>
                          <span
                            aria-hidden="true"
                            className="mountain-detail-chevron ml-0.5 inline-flex shrink-0"
                          >
                            <svg
                              viewBox="0 0 16 16"
                              className="h-3.5 w-3.5"
                              fill="none"
                            >
                              <path
                                className="mountain-detail-chevron-arm mountain-detail-chevron-arm-top"
                                d="M6 3.5L10.5 8"
                                stroke="currentColor"
                                strokeWidth="1.5"
                                strokeLinecap="round"
                              />
                              <path
                                className="mountain-detail-chevron-arm mountain-detail-chevron-arm-bottom"
                                d="M10.5 8L6 12.5"
                                stroke="currentColor"
                                strokeWidth="1.5"
                                strokeLinecap="round"
                              />
                            </svg>
                          </span>
                        </motion.button>
                      ) : (
                        <motion.button
                          key="emoji"
                          type="button"
                          data-mountain-control
                          data-mountain-selection
                          ref={(node) => registerMarker(entry.id, node)}
                          onPointerDown={() => {
                            pauseRef.current = true;
                          }}
                          onClick={(event) =>
                            activateSingleEntry(entry, event.currentTarget)
                          }
                          initial={{
                            opacity: 0,
                            scale: 0.9,
                            filter: 'blur(2px)',
                          }}
                          animate={{
                            opacity: 1,
                            scale: 1,
                            filter: 'blur(0px)',
                          }}
                          exit={{
                            opacity: 0,
                            scale: 0.86,
                            filter: 'blur(2px)',
                          }}
                          whileHover={
                            prefersReducedMotion ? undefined : { scale: 1.06 }
                          }
                          whileTap={
                            prefersReducedMotion ? undefined : { scale: 0.94 }
                          }
                          transition={markerTransition}
                          className="group pointer-events-auto grid h-11 w-11 place-items-center rounded-full text-[28px] leading-none transition-colors hover:bg-white/55 focus-visible:bg-white/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-500 focus-visible:ring-offset-2 focus-visible:ring-offset-white/80 md:text-[34px]"
                          aria-label={`Show ${entry.name}, ${COUNTRY_NAMES[entry.countryCode]}`}
                        >
                          <span
                            aria-hidden="true"
                            className={`drop-shadow-[0_2px_3px_rgba(15,23,42,0.2)] transition-[opacity,filter] ${
                              entry.status === 'visited'
                                ? ''
                                : 'opacity-60 grayscale-[0.85] group-hover:opacity-100 group-hover:grayscale-0 group-focus-visible:opacity-100 group-focus-visible:grayscale-0'
                            }`}
                          >
                            {MARKER_EMOJI[entry.markerStyle]}
                          </span>
                        </motion.button>
                      )}
                    </AnimatePresence>
                  </div>
                </div>
              );
            })}

          {!webglAvailable && (
            <div className="absolute inset-0 grid place-items-center bg-white/90 p-8">
              <div className="max-h-[80%] w-full max-w-lg overflow-y-auto text-center">
                <p className="text-sm text-gray-600">
                  The interactive globe is unavailable here. Explore the
                  destinations below instead.
                </p>
                <div className="mt-6 flex flex-wrap justify-center gap-4">
                  {entries.map((entry) => (
                    <FallbackDestinationButton
                      key={entry.id}
                      entry={entry}
                      onOpen={openEntry}
                    />
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      <Dialog
        open={selection.kind === 'details'}
        onOpenChange={(open) => {
          if (!open) {
            closeEntry();
          }
        }}
      >
        {selectedEntry && (
          <DialogContent
            ref={modalContentRef}
            forceMount
            onClose={closeEntry}
            overlayClassName={`mountain-modal-overlay !z-[70] bg-white/75 ${
              isModalClosing ? 'is-closing' : ''
            }`}
            closeButtonClassName={
              selectedEntry.image
                ? '!right-2 !top-2 !h-11 !w-11 rounded-sm text-white opacity-90 drop-shadow-[0_1px_3px_rgba(0,0,0,0.55)] hover:opacity-100 [&>svg]:h-4 [&>svg]:w-4'
                : '!right-2 !top-2 !h-11 !w-11 rounded-sm text-gray-500 opacity-100 hover:text-gray-950 [&>svg]:h-4 [&>svg]:w-4'
            }
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              closeEntry();
            }}
            onPointerDownOutside={(event) => {
              event.preventDefault();
              closeEntry();
            }}
            className={`mountain-modal !z-[80] flex max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-[26rem] flex-col overflow-hidden rounded-[2px] border-0 bg-white p-0 shadow-paper focus:outline-none sm:rounded-[2px] ${
              isModalClosing ? 'is-closing' : ''
            }`}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
            }}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              window.requestAnimationFrame(() => {
                modalContentRef.current?.focus({ preventScroll: true });
              });
            }}
          >
            <div className="min-h-0 overflow-y-auto overscroll-contain">
              {selectedEntry.image ? (
                <EntryHeroPhoto entry={selectedEntry} />
              ) : (
                <EntryCoordinatePlate entry={selectedEntry} />
              )}
              <div className="px-6 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-6 sm:px-7 sm:pb-6">
                <DialogHeader className="min-w-0 space-y-0 text-left">
                  <DialogTitle className="break-words text-[1.75rem] font-normal leading-[1.15] tracking-normal text-gray-950">
                    {selectedEntry.name}
                  </DialogTitle>
                  <p className="break-words pt-1.5 font-light italic text-gray-600">
                    {selectedEntry.region},{' '}
                    {COUNTRY_NAMES[selectedEntry.countryCode]}
                  </p>
                  {selectedEntry.description ? (
                    <DialogDescription className="whitespace-pre-line pt-4 text-base leading-7 text-gray-700">
                      {selectedEntry.description}
                    </DialogDescription>
                  ) : (
                    <DialogDescription className="sr-only">
                      {`${selectedEntry.name}, ${selectedEntry.status === 'visited' ? 'visited' : 'to do'}.`}
                    </DialogDescription>
                  )}
                </DialogHeader>
                <dl className="mt-6 grid grid-cols-[6.5rem_minmax(0,1fr)] gap-y-2 text-[0.9rem] leading-6">
                  <dt className="text-gray-500">Status</dt>
                  <dd className="text-gray-900">
                    {selectedEntry.status === 'visited' ? 'Visited' : 'To do'}
                  </dd>
                  {selectedEntry.status === 'visited' &&
                    (typeof selectedEntry.rating === 'number' ||
                      selectedEntry.ratingNote) && (
                      <>
                        <dt className="text-gray-500">My rating</dt>
                        <dd className="break-words tabular-nums text-gray-900">
                          {typeof selectedEntry.rating === 'number'
                            ? `${selectedEntry.rating.toFixed(1)} of 10`
                            : selectedEntry.ratingNote}
                        </dd>
                      </>
                    )}
                  <dt className="text-gray-500">Fly into</dt>
                  <dd className="break-words text-gray-900">
                    {selectedEntry.gatewayAirport.name} (
                    {selectedEntry.gatewayAirport.code})
                    {selectedEntry.gatewayAirport.note && (
                      <span className="text-gray-500">
                        , {selectedEntry.gatewayAirport.note}
                      </span>
                    )}
                  </dd>
                  {selectedEntry.park && (
                    <>
                      <dt className="text-gray-500">Park</dt>
                      <dd className="break-words text-gray-900">
                        {selectedEntry.park}
                      </dd>
                    </>
                  )}
                </dl>
                <div
                  className={`mt-6 flex items-center gap-4 border-t border-black/[0.08] pt-2 text-[0.9rem] ${
                    selectedEntry.image ? 'justify-between' : 'justify-end'
                  }`}
                >
                  {selectedEntry.image && (
                    <span className="min-w-0 truncate tabular-nums text-gray-500">
                      {formatCoordinates(selectedEntry.location, 4)}
                    </span>
                  )}
                  <a
                    href={selectedEntry.mapUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={triggerHaptic}
                    className="inline-flex min-h-11 shrink-0 items-center rounded-sm text-gray-900 underline decoration-gray-300 decoration-1 underline-offset-[5px] transition-colors duration-200 hover:decoration-gray-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gray-400 focus-visible:ring-offset-2"
                    aria-label={`Open ${selectedEntry.name} in Google Maps`}
                  >
                    Open in Maps
                  </a>
                </div>
              </div>
            </div>
          </DialogContent>
        )}
      </Dialog>
    </section>
  );
}
