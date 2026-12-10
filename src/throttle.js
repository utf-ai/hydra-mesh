// How fast a phone may send. Tuned with tools/compare.mjs (10 people tapping as fast as they
// can, casual players, the missile) so the board stays readable: busy, never full in seconds.
//
// Send:  a tap sends tapSize requests. You have tapTokens taps in a row; one comes back
//        every tapRefillMs.
// Burst: one wave of burstSize requests, then burstCooldownMs before the next. The first burst
//        unlocks firstBurstAfterMs after Start, plus up to firstBurstSpreadMs more per phone,
//        so the room fills gradually and the waves roll in one by one.
//
// Measured 10 Dec 2026 (3 seeds each): 10 people all-out never pass 75% and refuse nothing;
// 5 all-out and 5 casual refuse 1% with the missile; only 10 all-out plus the missile hit the
// mesh's limits (9% refused).

export const PLAY = {
  tapShare: 0.04, // a tap sends 4% of your capacity: Amsterdam 16, Middelburg 2
  tapTokens: 5,
  tapRefillMs: 260, // about four taps a second get through, so mashing mostly works
  burstShare: 0.5, // a burst sends half your capacity at once
  burstCooldownMs: 20_000,
  firstBurstAfterMs: 5_000,
  firstBurstSpreadMs: 5_000,
};

// Sizes follow the town: a bigger organisation has more AI work. Spamming fills your own GPUs
// and sends about as much again to the network, never more.
export const tapSize = (slots, play = PLAY) => play.tapSize ?? Math.max(2, Math.round(slots * play.tapShare));
export const burstSize = (slots, play = PLAY) => play.burstSize ?? Math.max(10, Math.round(slots * play.burstShare));

export class Throttle {
  constructor(play = PLAY, random = Math.random) {
    this.play = play;
    this.random = random;
    this.state = new Map(); // orgId -> { tokens, refillAt, burstAt }
    this.startedAt = null;
  }

  // The game starts: full taps for everyone, bursts locked for a moment.
  begin(now) {
    this.state.clear();
    this.startedAt = now;
  }

  #get(orgId, now) {
    const { tapTokens, tapRefillMs } = this.play;
    let s = this.state.get(orgId);
    if (!s) {
      const lock = this.play.firstBurstAfterMs + Math.round(this.random() * (this.play.firstBurstSpreadMs ?? 0));
      const unlock = this.startedAt === null ? 0 : this.startedAt + lock;
      s = { tokens: tapTokens, refillAt: now, burstAt: unlock, lockMs: lock };
      this.state.set(orgId, s);
    }
    if (s.tokens < tapTokens) {
      const gained = Math.floor((now - s.refillAt) / tapRefillMs);
      if (gained > 0) {
        s.tokens = Math.min(tapTokens, s.tokens + gained);
        s.refillAt += gained * tapRefillMs;
      }
    }
    if (s.tokens >= tapTokens) s.refillAt = now;
    return s;
  }

  // Spend one tap. False when none is left.
  tap(orgId, now) {
    const s = this.#get(orgId, now);
    if (s.tokens <= 0) return false;
    s.tokens -= 1;
    return true;
  }

  // Use the burst. False while it is locked or cooling down.
  burst(orgId, now) {
    const s = this.#get(orgId, now);
    if (now < s.burstAt) return false;
    s.burstAt = now + this.play.burstCooldownMs;
    s.lockMs = this.play.burstCooldownMs;
    return true;
  }

  status(orgId, now) {
    const s = this.#get(orgId, now);
    const { tapTokens, tapRefillMs } = this.play;
    return {
      tokens: s.tokens,
      maxTokens: tapTokens,
      nextTokenAt: s.tokens < tapTokens ? s.refillAt + tapRefillMs : null,
      burstReadyAt: s.burstAt > now ? s.burstAt : null,
      burstLockMs: s.lockMs, // how long the current wait lasts in all, to draw its progress
      tapRefillMs,
    };
  }

  reset() {
    this.state.clear();
    this.startedAt = null;
  }
}
