/**
 * Independent cooldowns for the two build actions. A single timestamp is
 * shared by mouse-down, drag continuation and keyboard shortcuts so one
 * physical click can never fan out into several edits.
 */
export class ActionCooldown {
  private until: Record<string, number> = Object.create(null);

  constructor(private durationMs = 140) {}

  get duration(): number {
    return this.durationMs;
  }

  setDuration(ms: number): void {
    this.durationMs = Math.max(0, Math.min(1000, Number.isFinite(ms) ? ms : 0));
  }

  ready(action: string, now = performance.now()): boolean {
    return now >= (this.until[action] ?? 0);
  }

  tryConsume(action: string, now = performance.now()): boolean {
    if (!this.ready(action, now)) return false;
    this.until[action] = now + this.durationMs;
    return true;
  }

  reset(): void {
    this.until = Object.create(null);
  }
}
