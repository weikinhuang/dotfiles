/**
 * Mutable per-process rolling context-window state for the `roleplay`
 * extension, grouped into one object so lifecycle resets are a single,
 * unit-testable call instead of a dozen scattered closure assignments.
 *
 * No pi imports.
 */

import { DEFAULT_CHARS_PER_TOKEN, planRecap } from './context-window.ts';

export interface WindowState {
  /** Cumulative scene memory injected as a prefix (mirrors the `summary/auto` record). */
  recapText: string;
  /** Cumulative append-log of dated story beats injected as a prefix (mirrors the `timeline/auto` record). */
  timelineText: string;
  /** FROZEN condense boundary; messages[0..committedCutoff) are the aged prefix. Advances only on a roll. */
  committedCutoff: number;
  /** How much of the aged prefix the recap covers; messages[0..recapCutoff) are DROPPED in recap mode. */
  recapCutoff: number;
  /** Stable first-uncovered message, including coverage forced before keepTurns ages anything. */
  recapAnchor: string | undefined;
  /**
   * FROZEN hard-safety floor drop boundary. Advances only on a real overflow,
   * never per-turn, so the drop / recap-injection anchor stays byte-stable
   * between rolls and the prompt-prefix cache survives.
   */
  frozenFloorCutoff: number;
  /** One-shot hydrate of `recapText` from the durable record per (re)load. */
  recapHydrated: boolean;
  /** Generation counter; invalidates an in-flight async recap after a reset / branch change. */
  recapGen: number;
  recapInFlight: boolean;
  recapAbort: AbortController | null;
  /** The complete background chain; a safety-critical request waits for it. */
  recapPromise: Promise<void> | null;
  /** Calibrated chars-per-token (blended toward the last turn's reported usage). Survives resets. */
  charsPerToken: number;
  /** Estimated chars of the prompt we sent last turn, for usage calibration next turn. */
  lastSentEstChars: number;
  /** Safety-floor anchor carried between final-projection limiter passes. */
  projectedFloorAnchor: string | undefined;
  /**
   * One-shot `/roleplay recap force`: the next context pass rolls the recap
   * regardless of the stride gate. Cleared once a recap actually starts, when
   * there is nothing uncovered to summarize, and on every full reset.
   */
  forceRecap: boolean;
  /**
   * Set by {@link resetWindowCoverage} (pi compaction). The first context pass
   * afterwards anchors `committedCutoff` at `natural` WITHOUT rolling, so the
   * compaction summary + already-recapped kept messages are not re-summarized
   * immediately (compaction already bounded the size). Cleared by that pass.
   */
  postCompaction: boolean;
  /**
   * Timeline text seeded from the per-cast carry-over (`timeline/auto.md`) on
   * a fresh tree whose branch carries no timeline base yet. The next v2
   * `roleplay-timeline` entry stamps it as `base` (v2 entries otherwise hold
   * only deltas de-duped against this seed, so a resume would lose it), then
   * it is cleared. `null` when there is nothing pending.
   */
  timelineSeedBase: string | null;
  /**
   * Condense-boundary anchor restored from the window checkpoint; applied once
   * after recap hydration so a reload rebuilds the live condensed prefix
   * instead of re-admitting it and rolling again at once.
   */
  checkpointCommittedAnchor: string | undefined;
  /**
   * Condense hold for an in-flight async roll: the condense boundary and the
   * recap coverage from just before the roll advanced `committedCutoff`. While
   * the recap is in flight and coverage has not moved, the newly committed
   * span stays verbatim (see {@link condenseCutoffFor}), so a roll mutates the
   * prompt front once (when the recap lands) instead of twice.
   */
  condenseHold: { committedCutoff: number; recapCutoff: number } | null;
  /**
   * Timeline text frozen for injection, keyed by the recap it was paired with.
   * See {@link injectedTimelineText}.
   */
  injectedTimeline: { text: string; recapText: string; recapCutoff: number } | null;
}

export function createWindowState(): WindowState {
  return {
    recapText: '',
    timelineText: '',
    committedCutoff: 0,
    recapCutoff: 0,
    recapAnchor: undefined,
    frozenFloorCutoff: 0,
    recapHydrated: false,
    recapGen: 0,
    recapInFlight: false,
    recapAbort: null,
    recapPromise: null,
    charsPerToken: DEFAULT_CHARS_PER_TOKEN,
    lastSentEstChars: 0,
    projectedFloorAnchor: undefined,
    forceRecap: false,
    postCompaction: false,
    timelineSeedBase: null,
    checkpointCommittedAnchor: undefined,
    condenseHold: null,
    injectedTimeline: null,
  };
}

/**
 * Invalidate any in-flight async recap: bump the generation (so a late
 * result is discarded as stale), clear the in-flight flag, and abort its
 * controller (best-effort, never throws).
 */
export function invalidateRecap(win: WindowState): void {
  win.recapGen += 1;
  win.recapInFlight = false;
  win.recapPromise = null;
  win.condenseHold = null;
  if (win.recapAbort) {
    try {
      win.recapAbort.abort();
    } catch {
      /* ignore */
    }
    win.recapAbort = null;
  }
}

/**
 * Full lifecycle reset (session start / tree change / shorter conversation):
 * drop recap + timeline text, all coverage, the hydrate guard, and the usage
 * calibration sample; invalidate any in-flight recap. `charsPerToken` is a
 * measurement, not session state, so it survives.
 */
export function resetWindowState(win: WindowState): void {
  win.recapText = '';
  win.timelineText = '';
  win.committedCutoff = 0;
  win.recapCutoff = 0;
  win.recapAnchor = undefined;
  win.frozenFloorCutoff = 0;
  win.recapHydrated = false;
  win.lastSentEstChars = 0;
  win.projectedFloorAnchor = undefined;
  win.forceRecap = false;
  win.postCompaction = false;
  win.timelineSeedBase = null;
  win.checkpointCommittedAnchor = undefined;
  win.injectedTimeline = null;
  invalidateRecap(win);
}

/**
 * Post-compaction reset: the message array is new and shorter, so every
 * index-valued cutoff is stale. Keep the recap / timeline TEXT (still the
 * scene memory) and the floor anchor, but zero coverage and invalidate any
 * in-flight recap (its `spanTo` indexes the old array). Arms
 * `postCompaction` so the next pass re-anchors the condense boundary at
 * `natural` instead of rolling (see {@link anchorAfterCompaction}).
 */
export function resetWindowCoverage(win: WindowState): void {
  invalidateRecap(win);
  win.recapCutoff = 0;
  win.recapAnchor = undefined;
  win.committedCutoff = 0;
  win.frozenFloorCutoff = 0;
  win.lastSentEstChars = 0;
  win.checkpointCommittedAnchor = undefined;
  win.injectedTimeline = null;
  win.postCompaction = true;
}

/**
 * First pass after a compaction: anchor `committedCutoff` at `natural` so the
 * stride gate does not fire on the whole post-compaction array, keep
 * `recapCutoff` at 0 (nothing in the new array is recap-covered), and clear
 * the flag. A later stride roll then summarizes only genuinely new aged
 * messages (the caller strips pi's compaction-summary message from the span).
 * Returns whether it anchored. No-op when not armed.
 */
export function anchorAfterCompaction(win: WindowState, natural: number): boolean {
  if (!win.postCompaction) return false;
  win.postCompaction = false;
  win.committedCutoff = Math.max(win.committedCutoff, natural);
  win.recapCutoff = 0;
  win.recapAnchor = undefined;
  return true;
}

/** Arm the one-shot forced roll (`/roleplay recap force`). */
export function armForcedRecap(win: WindowState): void {
  win.forceRecap = true;
}

export interface RollDecision {
  /** Roll this pass (stride gate OR an armed force with uncovered aged messages). */
  roll: boolean;
  /** The roll is due only because of the armed force. */
  forced: boolean;
}

/**
 * Decide whether this context pass rolls. The stride gate is
 * {@link planRecap}; an armed force additionally rolls when there are aged
 * messages the recap does not cover yet (`natural > recapCutoff`). A force
 * with nothing to cover is dropped (cleared) so it cannot linger.
 *
 * Not pure: that clear mutates `win.forceRecap` in place.
 */
export function planRoll(win: WindowState, natural: number, stride: number): RollDecision {
  const strideRoll = planRecap(natural, win.committedCutoff, stride);
  if (!win.forceRecap) return { roll: strideRoll, forced: false };
  if (natural <= win.recapCutoff) {
    win.forceRecap = false;
    return { roll: strideRoll, forced: false };
  }
  return { roll: true, forced: !strideRoll };
}

/**
 * Settle the force after a roll: clear it once a recap actually started.
 * When an in-flight async recap blocked this roll, the force stays armed so
 * the next pass retries.
 */
export function settleForcedRecap(win: WindowState, recapStarted: boolean): void {
  if (recapStarted) win.forceRecap = false;
}

/**
 * Condense boundary for this pass. Normally `committedCutoff`; while an async
 * roll's recap is in flight and recap coverage has not advanced yet, the
 * pre-roll boundary from {@link WindowState.condenseHold}. Condensing the new
 * span at commit and then dropping it when the recap lands would rewrite the
 * prompt front twice per roll, and llama.cpp (sliding-window attention) can
 * only reuse a checkpoint before the first changed token. Once coverage moves,
 * the drop and the condense of any remainder land in the same request.
 */
export function condenseCutoffFor(win: WindowState): number {
  const hold = win.condenseHold;
  if (hold && win.recapInFlight && win.recapCutoff === hold.recapCutoff) {
    return Math.min(hold.committedCutoff, win.committedCutoff);
  }
  return win.committedCutoff;
}

/**
 * Timeline text to inject this pass. The timeline shares the front user
 * message with the recap, and its extractor lands after the recap (same
 * background chain), so injecting `timelineText` live would rewrite the
 * prompt front again on the turns after each recap swap. Freeze it instead and
 * refresh only when the recap itself changes (text or coverage), which already
 * rewrites the front: new beats ride along with the next swap. Not pure: it
 * updates the frozen copy in place.
 */
export function injectedTimelineText(win: WindowState): string {
  const frozen = win.injectedTimeline;
  if (frozen && frozen.recapText === win.recapText && frozen.recapCutoff === win.recapCutoff) return frozen.text;
  win.injectedTimeline = { text: win.timelineText, recapText: win.recapText, recapCutoff: win.recapCutoff };
  return win.timelineText;
}
