export interface MediaSession {
  id: string;
  hasMedia: boolean;
  isPlaying: boolean;
  title?: string;
  artist?: string;
  album?: string;
  source?: string;           // e.g., "Spotify", "YouTube", "Instagram", "Chrome"
  platform?: string;         // "youtube" | "instagram" | "twitch" | "spotify" | "web" | "native"
  origin?: "gsmtc" | "extension";
  tabId?: number;
  pageUrl?: string;
  artKey?: string;           // Hash of the current album art; fetch via getAlbumArt
  isMuted?: boolean;
  liveEdge?: number;
  
  // Progress/position (in seconds)
  position?: number;
  duration?: number;

  // Controls availability
  canPlayPause: boolean;
  canGoNext: boolean;
  canGoPrev: boolean;
  canSeek?: boolean;
  canMute?: boolean;
  isLive?: boolean;
  lastUpdated?: number;
}

// Retain legacy MediaState alias for backward compatibility
export type MediaState = MediaSession;

export interface MultiSessionState {
  sessions: MediaSession[];
  activeSessionId?: string;
  selectedSessionId?: string;
}

export interface SessionPositionPayload {
  id: string;
  position?: number;
  duration?: number;
  isLive?: boolean;
  liveEdge?: number;
}

