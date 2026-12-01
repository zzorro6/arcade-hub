import type * as THREE from 'three';
import type { Terrain } from '../../sim/body.ts';
import { COAST_HIGHWAY, CRESCENT_LOOP, DISTRICT_LOOP, DOCKSIDE_LOOP, DUSK_CIRCUIT, HARBOR_RING, RIDGELINE_LOOP, SWITCHBACK_LOOP, TERMINAL_LOOP, type Track, type TrackLayout } from '../../sim/track.ts';
import type { Sky } from '../render/sky.ts';
import type { RoadSurface } from './road-material.ts';

export type VenueId = 'coast' | 'city' | 'beaver' | 'harbor' | 'switchback' | 'district' | 'terminal' | 'ridgeline' | 'dockside' | 'crescent';

export type TrafficMode = 'none' | 'kicks' | 'ram';

export interface VenueInfo {
  readonly id: VenueId;
  readonly name: string;
  readonly tagline: string;
  readonly layout: TrackLayout;
  readonly traffic: TrafficMode;
}

export const VENUES: readonly VenueInfo[] = [
  { id: 'coast', name: 'Coast Highway', tagline: 'Coast highway · rain, tunnel and bridge', layout: COAST_HIGHWAY, traffic: 'ram' },
  { id: 'city', name: 'Night Circuit', tagline: 'Night circuit · drift for points', layout: DUSK_CIRCUIT, traffic: 'none' },
  { id: 'beaver', name: 'Beaver Run', tagline: 'Shiba on a bike · Z kicks left, C kicks right', layout: COAST_HIGHWAY, traffic: 'kicks' },
  { id: 'harbor', name: 'Harbor Ring', tagline: 'Wide sweepers · clean drift lines', layout: HARBOR_RING, traffic: 'none' },
  { id: 'switchback', name: 'Switchback', tagline: 'Linked curves · hold the slide', layout: SWITCHBACK_LOOP, traffic: 'none' },
  { id: 'district', name: 'District Loop', tagline: 'Mixed corners · technical scoring', layout: DISTRICT_LOOP, traffic: 'none' },
  { id: 'terminal', name: 'Terminal Loop', tagline: 'Fast entries · long transitions', layout: TERMINAL_LOOP, traffic: 'none' },
  { id: 'ridgeline', name: 'Ridgeline', tagline: 'Flowing bends · big combos', layout: RIDGELINE_LOOP, traffic: 'none' },
  { id: 'dockside', name: 'Dockside', tagline: 'Tight rhythm · precise control', layout: DOCKSIDE_LOOP, traffic: 'none' },
  { id: 'crescent', name: 'Crescent', tagline: 'Offset sweepers · varied lines', layout: CRESCENT_LOOP, traffic: 'none' },
];

export const DRIFT_VENUES: readonly VenueInfo[] = VENUES.filter((venue) => venue.traffic === 'none');

export const DEFAULT_VENUE: VenueId = 'coast';
export const VENUE_STORAGE_KEY = 'rainline.track';
export const VENUE_QUERY = 'track';

export interface VenueView {
  readonly x: number;
  readonly z: number;
  readonly yaw: number;
  readonly trackIndex: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

export interface Venue {
  readonly info: VenueInfo;
  readonly track: Track;
  readonly sky: Sky;
  readonly road: RoadSurface;
  readonly group: THREE.Group;
  readonly overlays: THREE.Object3D[];
  readonly rainColour: readonly [number, number, number];
  readonly terrain: Terrain;
  update(view: VenueView): number;
}

const isVenueId = (value: string | null): value is VenueId => VENUES.some((venue) => venue.id === value);

export function chooseVenue(search: string, stored: string | null): VenueId {
  const asked = new URLSearchParams(search).get(VENUE_QUERY);
  if (isVenueId(asked)) return asked;
  return isVenueId(stored) ? stored : DEFAULT_VENUE;
}

export const venueAddress = (path: string, id: string, remembered: boolean): string => (remembered ? path : `${path}?${VENUE_QUERY}=${encodeURIComponent(id)}`);

export function venueInfo(id: VenueId): VenueInfo {
  const found = VENUES.find((venue) => venue.id === id) ?? VENUES[0];
  if (!found) throw new Error('no venues are defined');
  return found;
}

export interface ArcadeConfig {
  readonly embedded: boolean;
  readonly seed: string;
  readonly track: string | null;
}

export function arcadeConfig(search: string): ArcadeConfig {
  const params = new URLSearchParams(search);
  return {
    embedded: params.get('arcade') === '1',
    seed: params.get('seed') ?? '',
    track: params.get(VENUE_QUERY),
  };
}

function seedHash(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export function chooseDriftVenue(config: ArcadeConfig, stored: string | null): VenueInfo {
  if (isVenueId(config.track)) {
    const picked = DRIFT_VENUES.find((venue) => venue.id === config.track);
    if (picked) return picked;
  }
  if (config.seed) return DRIFT_VENUES[seedHash(config.seed) % DRIFT_VENUES.length] ?? venueInfo('city');
  if (isVenueId(stored)) {
    const remembered = DRIFT_VENUES.find((venue) => venue.id === stored);
    if (remembered) return remembered;
  }
  return DRIFT_VENUES[0] ?? venueInfo('city');
}
