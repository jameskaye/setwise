// Athletic performance metrics for the soccer block.
//
// A metric attempt is one measured performance (a jump height, a sprint
// time, a body-weight reading). Attempts are stored individually; the
// summaries below derive session bests, lifetime PRs, baselines and trends
// from them. Baselines are NEVER fabricated: a metric has no baseline until
// a formal test attempt exists for it.

export type MetricDirection = 'higher' | 'lower' | 'monitor';
export type TimingMethod = 'hand' | 'electronic';

export interface MetricDefinition {
  id: string;
  name: string;
  unit: 'in' | 's' | 'lb';
  direction: MetricDirection;
  /** How to display the value (inches as ft'in, seconds with 2 decimals). */
  format: (value: number) => string;
  goal?: number;
  goalLabel?: string;
}

export const METRICS: MetricDefinition[] = [
  {id: 'vertical-jump', name: 'Standing vertical jump', unit: 'in', direction: 'higher', format: v => `${v} in`},
  {id: 'broad-jump', name: 'Standing broad jump', unit: 'in', direction: 'higher', format: v => `${Math.floor(v / 12)} ft ${Math.round(v % 12)} in`, goal: 108, goalLabel: 'Goal: 9 ft'},
  {id: 'sprint-10m', name: '10 m acceleration sprint', unit: 's', direction: 'lower', format: v => `${v.toFixed(2)} s`},
  {id: 'shuttle-5-10-5', name: '5-10-5 agility shuttle', unit: 's', direction: 'lower', format: v => `${v.toFixed(2)} s`},
  {id: 'lateral-bound-left', name: 'Left lateral bound', unit: 'in', direction: 'higher', format: v => `${v} in`},
  {id: 'lateral-bound-right', name: 'Right lateral bound', unit: 'in', direction: 'higher', format: v => `${v} in`},
  {id: 'front-squat-e1rm', name: 'Front squat estimated 1RM', unit: 'lb', direction: 'higher', format: v => `${Math.round(v)} lb`},
  {id: 'body-weight', name: 'Body weight', unit: 'lb', direction: 'monitor', format: v => `${v} lb`},
];

export const metricById = (id: string) => METRICS.find(m => m.id === id);

export interface MetricAttempt {
  id: string;
  sessionId: string | null;
  setId: string | null;
  metricId: string;
  createdAt: number;
  value: number;
  unit: string;
  timingMethod: TimingMethod | null;
  formal: boolean;
  side: 'left' | 'right' | 'both';
  note: string;
}

export interface MetricSummary {
  metricId: string;
  attempts: number;
  /** Best value ever (direction-aware: max for higher, min for lower). */
  lifetimeBest: number | null;
  lifetimeBestAt: number | null;
  /** Best value in the most recent session that has attempts. */
  sessionBest: number | null;
  sessionBestAt: number | null;
  /** First FORMAL test attempt — the baseline. Null until a formal test exists. */
  baseline: number | null;
  baselineAt: number | null;
  /** Most recent formal test attempt (may differ from baseline). */
  latestFormal: number | null;
  latestFormalAt: number | null;
  /** Absolute and percentage change of the latest formal test vs baseline. */
  improvement: number | null;
  improvementPct: number | null;
  /** Most recent attempt regardless of formal flag. */
  latest: number | null;
  latestAt: number | null;
}

const better = (direction: MetricDirection, a: number, b: number) =>
  direction === 'lower' ? a < b : a > b;

export function summarizeMetric(metricId: string, attempts: MetricAttempt[]): MetricSummary {
  const def = metricById(metricId);
  const direction = def?.direction ?? 'higher';
  const mine = attempts.filter(a => a.metricId === metricId).sort((a, b) => a.createdAt - b.createdAt);
  const bestOf = (list: MetricAttempt[]) =>
    list.reduce<number | null>((best, a) => (best === null || better(direction, a.value, best) ? a.value : best), null);
  const formal = mine.filter(a => a.formal);
  const baseline = formal[0] ?? null;
  const latestFormal = formal.at(-1) ?? null;
  const latest = mine.at(-1) ?? null;
  // Session best: best attempt among the most recent session with attempts.
  const lastSessionId = latest?.sessionId ?? null;
  const sessionAttempts = lastSessionId !== null ? mine.filter(a => a.sessionId === lastSessionId) : [];
  const improvement =
    baseline && latestFormal && latestFormal !== baseline
      ? latestFormal.value - baseline.value
      : null;
  const improvementPct =
    improvement !== null && baseline && baseline.value !== 0
      ? (improvement / baseline.value) * 100
      : null;
  return {
    metricId,
    attempts: mine.length,
    lifetimeBest: bestOf(mine),
    lifetimeBestAt: mine.find(a => bestOf(mine) === a.value)?.createdAt ?? null,
    sessionBest: bestOf(sessionAttempts),
    sessionBestAt: sessionAttempts.find(a => bestOf(sessionAttempts) === a.value)?.createdAt ?? null,
    baseline: baseline?.value ?? null,
    baselineAt: baseline?.createdAt ?? null,
    latestFormal: latestFormal?.value ?? null,
    latestFormalAt: latestFormal?.createdAt ?? null,
    improvement,
    improvementPct,
    latest: latest?.value ?? null,
    latestAt: latest?.createdAt ?? null,
  };
}

export function summarizeAllMetrics(attempts: MetricAttempt[]): MetricSummary[] {
  return METRICS.map(m => summarizeMetric(m.id, attempts));
}

/** Lateral-bound asymmetry: (stronger - weaker) / stronger, as a percentage. */
export function lateralAsymmetry(attempts: MetricAttempt[]): {left: number | null; right: number | null; asymmetryPct: number | null} {
  const left = summarizeMetric('lateral-bound-left', attempts).lifetimeBest;
  const right = summarizeMetric('lateral-bound-right', attempts).lifetimeBest;
  if (left === null || right === null || Math.max(left, right) === 0)
    return {left, right, asymmetryPct: null};
  return {left, right, asymmetryPct: (Math.abs(left - right) / Math.max(left, right)) * 100};
}

/**
 * Which metric (if any) a variant's logged performance feeds.
 * Plyometric and sprint variants record their best measure per set; the
 * measure is stored as a metric attempt linked to that set.
 */
export const VARIANT_METRICS: Record<string, {metricId: string; unit: 'in' | 's'; label: string; formal?: boolean}> = {
  'program-vertical-jump': {metricId: 'vertical-jump', unit: 'in', label: 'Best jump height (in)'},
  'program-broad-jump': {metricId: 'broad-jump', unit: 'in', label: 'Best jump distance (in)'},
  'program-accel-sprint': {metricId: 'sprint-10m', unit: 's', label: 'Sprint time (s)'},
  'program-cod-drill': {metricId: 'shuttle-5-10-5', unit: 's', label: 'Drill time (s)'},
  'program-skater-bound': {metricId: 'lateral-bound-left', unit: 'in', label: 'Best bound distance (in)'},
};

export const metricForVariant = (variantId: string) => VARIANT_METRICS[variantId];

/**
 * Metrics derived from ordinary strength sets rather than entered directly.
 * A front squat set's Epley estimated 1RM is recorded as a front-squat-e1rm
 * attempt, so the metric tracks the training max the same way the other
 * metrics track measured performance.
 */
export const DERIVED_METRICS: Record<string, {metricId: string; unit: 'lb'; compute: (weight: number, reps: number) => number}> = {
  'program-front-squat': {metricId: 'front-squat-e1rm', unit: 'lb', compute: (weight, reps) => epley1RM(weight, reps)},
};

export const derivedMetricForVariant = (variantId: string) => DERIVED_METRICS[variantId];

/** Epley estimated 1RM from a set's weight and reps. */
export const epley1RM = (weight: number, reps: number) => weight * (1 + reps / 30);
