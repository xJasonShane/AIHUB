import type { Route } from './router.js';

export interface UiState {
  route: Route;
  menuOpen: boolean;
  dark: boolean;
  vendorRegion: string;
  vendorOpenOnly: boolean;
  timelineVendor: string;
  timelineOrder: 'desc' | 'asc';
  leaderboardCategory: string;
  leaderboardQuery: string;
  workshopCategory: string;
}

export function createUiState(route: Route, dark: boolean): UiState {
  return {
    route,
    menuOpen: false,
    dark,
    vendorRegion: 'all',
    vendorOpenOnly: false,
    timelineVendor: 'all',
    timelineOrder: 'desc',
    leaderboardCategory: '',
    leaderboardQuery: '',
    workshopCategory: 'all',
  };
}
