export class MediaTimelineManager {
  private basePosition = 0;
  private syncTimestamp = performance.now();
  private isPlaying = false;
  private duration = 0;
  private isLive = false;
  private liveMaxPos = 0;

  private isSeeking = false;
  private seekPos: number | null = null;

  private currentSessionId: string | undefined = undefined;
  private currentTitle: string | undefined = undefined;

  private fills = new Set<HTMLElement>();
  private labels = new Set<HTMLElement>();
  private lastRenderedSec = -1;
  private animFrameId: number | null = null;

  public sync(
    sessionId: string | undefined,
    title: string | undefined,
    position: number,
    duration: number,
    isPlaying: boolean,
    isLive = false,
    liveEdge = 0
  ) {
    const isSessionChange = this.currentSessionId !== sessionId;
    const isTrackChange = !isSessionChange && this.currentTitle !== title;

    if (isSessionChange) {
      console.log(`[MEDIA TIMELINE] session-change: ${this.currentSessionId || "none"} -> ${sessionId || "none"}`);
      this.currentSessionId = sessionId;
      this.currentTitle = title;
      this.basePosition = position;
      this.syncTimestamp = performance.now();
      this.isPlaying = isPlaying;
      this.duration = duration;
      this.isLive = isLive;
      this.liveMaxPos = isLive ? Math.max(liveEdge, position) : 0;
      this.lastRenderedSec = -1;
      this.isSeeking = false;
      this.seekPos = null;

      this.updateFills();
      this.updateLabels(true);
    } else if (isTrackChange) {
      console.log(`[MEDIA TIMELINE] track-change: "${this.currentTitle || ""}" -> "${title || ""}"`);
      this.currentTitle = title;
      this.basePosition = position;
      this.syncTimestamp = performance.now();
      this.isPlaying = isPlaying;
      this.duration = duration;
      this.isLive = isLive;
      this.liveMaxPos = isLive ? Math.max(liveEdge, position) : 0;
      this.lastRenderedSec = -1;
      this.isSeeking = false;
      this.seekPos = null;

      this.updateFills();
      this.updateLabels(true);
    } else if (!this.isSeeking) {
      const wasPlaying = this.isPlaying;
      if (wasPlaying !== isPlaying) {
        console.log(isPlaying ? `[MEDIA TIMELINE] resume` : `[MEDIA TIMELINE] pause`);
      }
      if (Math.abs(this.basePosition - position) > 0.5 || wasPlaying !== isPlaying || this.isLive !== isLive) {
        console.log(`[MEDIA TIMELINE] sync position=${position} isPlaying=${isPlaying} isLive=${isLive}`);
      }

      this.basePosition = position;
      this.syncTimestamp = performance.now();
      this.isPlaying = isPlaying;
      this.duration = duration;
      this.isLive = isLive;
      if (isLive) {
        this.liveMaxPos = Math.max(this.liveMaxPos, position, liveEdge);
      } else {
        this.liveMaxPos = 0;
      }

      this.updateFills();
      this.updateLabels(true);
    }

    this.checkStateAndStartStopRAF();
  }

  public getCurrentSessionId(): string | undefined {
    return this.currentSessionId;
  }

  public setSeeking(isSeeking: boolean, seekPos: number | null) {
    if (isSeeking && !this.isSeeking) {
      console.log(`[MEDIA SEEK] start`);
    }
    this.isSeeking = isSeeking;
    this.seekPos = seekPos;

    // During seek, visually update elements immediately to match pointer location
    if (isSeeking && seekPos !== null) {
      this.updateFills();
      this.updateLabels(true);
    }

    this.checkStateAndStartStopRAF();
  }

  public commitSeek(position: number) {
    console.log(`[MEDIA SEEK] commit position=${position}`);
    this.basePosition = position;
    this.syncTimestamp = performance.now();
    this.isSeeking = false;
    this.seekPos = null;
    this.updateFills();
    this.updateLabels(true);
    this.checkStateAndStartStopRAF();
  }

  public registerFill(el: HTMLElement) {
    this.fills.add(el);
    this.updateFills();
    this.checkStateAndStartStopRAF();
  }

  public unregisterFill(el: HTMLElement) {
    this.fills.delete(el);
    this.checkStateAndStartStopRAF();
  }

  public registerLabel(el: HTMLElement) {
    this.labels.add(el);
    this.writeLabel(el, this.getCurrentPosition());
    this.checkStateAndStartStopRAF();
  }

  public unregisterLabel(el: HTMLElement) {
    this.labels.delete(el);
    this.checkStateAndStartStopRAF();
  }

  public refreshDom() {
    this.updateFills();
    this.updateLabels(true);
  }

  public getLiveMaxPosition(): number {
    return Math.max(this.liveMaxPos, this.getCurrentPosition());
  }

  public getCurrentPosition(): number {
    if (this.isSeeking && this.seekPos !== null) {
      return this.seekPos;
    }
    let current = this.basePosition;
    if (this.isPlaying) {
      const elapsed = (performance.now() - this.syncTimestamp) / 1000;
      if (this.duration > 0 && !this.isLive) {
        current = Math.min(this.duration, Math.max(0, this.basePosition + elapsed));
      } else if (this.isLive && this.basePosition > 0) {
        current = Math.max(0, this.basePosition + elapsed);
        this.liveMaxPos = Math.max(this.liveMaxPos, current);
      }
    }
    return current;
  }

  private checkStateAndStartStopRAF() {
    const hasConsumers = this.fills.size > 0 || this.labels.size > 0;
    const canAdvance = (this.duration > 0 && !this.isLive) || (this.isLive && this.basePosition > 0);
    const shouldRun = this.isPlaying && canAdvance && hasConsumers && !this.isSeeking;

    if (shouldRun && !this.animFrameId) {
      this.startRAF();
    } else if (!shouldRun && this.animFrameId) {
      this.stop();
    }
  }

  private startRAF() {
    console.log("[MEDIA TIMELINE] RAF started");
    const loop = () => {
      this.updateFills();
      this.updateLabels();
      this.animFrameId = requestAnimationFrame(loop);
    };
    this.animFrameId = requestAnimationFrame(loop);
  }

  public stop() {
    if (this.animFrameId) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
      console.log("[MEDIA TIMELINE] RAF stopped");
    }
    // Final static render to lock visual positions exactly on pause/stop values
    this.updateFills();
    this.updateLabels(true);
  }

  private formatTime(seconds?: number): string {
    if (seconds === undefined || isNaN(seconds) || seconds < 0) return "--:--";
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    if (hrs > 0) {
      return `${hrs}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
    }
    return `${mins}:${secs.toString().padStart(2, "0")}`;
  }

  private updateFills() {
    const pos = this.getCurrentPosition();
    let pct = 0;
    if (this.isLive) {
      pct = this.liveMaxPos > 0 ? Math.min(100, Math.max(0, (pos / this.liveMaxPos) * 100)) : 100;
    } else if (this.duration > 0) {
      pct = Math.min(100, Math.max(0, (pos / this.duration) * 100));
    }
    for (const fill of this.fills) {
      if (fill.isConnected) {
        fill.style.width = `${pct}%`;
      } else {
        this.fills.delete(fill);
      }
    }
  }

  private writeLabel(label: HTMLElement, pos: number) {
    if (label.isConnected) {
      label.textContent = this.formatTime(pos);
    } else {
      this.labels.delete(label);
    }
  }

  private updateLabels(force = false) {
    const pos = this.getCurrentPosition();
    const sec = Math.floor(pos);
    if (force || sec !== this.lastRenderedSec) {
      this.lastRenderedSec = sec;
      for (const label of this.labels) {
        this.writeLabel(label, pos);
      }
    }
  }
}

export const mediaTimeline = new MediaTimelineManager();
