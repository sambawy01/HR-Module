/** Objective (KPI) progress, appraisal scores and survey results. Pure. */

export interface ObjectiveLike { baseline: number; target: number; current: number; direction: "higher" | "lower"; weight: number }

/** Progress from baseline to target, 0–100 (capped at 120 for over-achievement). */
export function objectiveProgress(o: ObjectiveLike): number {
  const span = o.target - o.baseline;
  if (span === 0) return 0;
  const raw = ((o.current - o.baseline) / span) * 100;
  return Math.max(0, Math.min(120, Math.round(raw * 10) / 10));
}

/** Weighted average progress of a set of objectives, 0–100. */
export function objectivesScore(list: readonly ObjectiveLike[]): number | null {
  const w = list.reduce((s, o) => s + o.weight, 0);
  if (!w) return null;
  return Math.round((list.reduce((s, o) => s + Math.min(100, objectiveProgress(o)) * o.weight, 0) / w) * 100) / 100;
}

export interface Competency { code: string; name: string; name_ar?: string; weight: number }

/** Ratings 1–5 → 0–100 by weight. */
export function competencyScore(comps: readonly Competency[], ratings: Record<string, number>): number | null {
  const rated = comps.filter((c) => Number.isFinite(ratings[c.code]));
  const w = rated.reduce((s, c) => s + c.weight, 0);
  if (!w || rated.length !== comps.length) return null;
  return Math.round((rated.reduce((s, c) => s + ((ratings[c.code] - 1) / 4) * 100 * c.weight, 0) / w) * 100) / 100;
}

export type Rating = "outstanding" | "exceeds" | "meets" | "below" | "unsatisfactory";
export function overall(objScore: number | null, compScore: number | null, objectivesWeight: number): { score: number; rating: Rating } | null {
  let score: number;
  if (objScore === null && compScore === null) return null;
  if (objScore === null) score = compScore!;
  else if (compScore === null) score = objScore;
  else score = (objScore * objectivesWeight + compScore * (100 - objectivesWeight)) / 100;
  score = Math.round(score * 100) / 100;
  const rating: Rating = score >= 90 ? "outstanding" : score >= 75 ? "exceeds" : score >= 60 ? "meets" : score >= 40 ? "below" : "unsatisfactory";
  return { score, rating };
}

export type QuestionType = "scale" | "enps" | "choice" | "text";
export interface Question { id: string; type: QuestionType; text: string; text_ar?: string; options?: string[] }

export function validAnswers(questions: readonly Question[], answers: Record<string, unknown>): boolean {
  for (const q of questions) {
    const a = answers[q.id];
    if (a === undefined || a === null || a === "") continue; // every question is optional
    if (q.type === "scale" && !(Number.isInteger(a) && (a as number) >= 1 && (a as number) <= 5)) return false;
    if (q.type === "enps" && !(Number.isInteger(a) && (a as number) >= 0 && (a as number) <= 10)) return false;
    if (q.type === "choice" && !(typeof a === "string" && (q.options ?? []).includes(a))) return false;
    if (q.type === "text" && !(typeof a === "string" && a.length <= 2000)) return false;
  }
  return Object.keys(answers).every((k) => questions.some((q) => q.id === k));
}

export interface QuestionResult { id: string; type: QuestionType; responses: number; average?: number; enps?: number; counts?: Record<string, number>; texts?: string[] }

/** Results are withheld below a minimum group size so nobody can be singled out. */
export function surveyResults(questions: readonly Question[], all: readonly Record<string, unknown>[], minGroup = 3): QuestionResult[] | null {
  if (all.length < minGroup) return null;
  return questions.map((q) => {
    const vals = all.map((a) => a[q.id]).filter((v) => v !== undefined && v !== null && v !== "");
    const r: QuestionResult = { id: q.id, type: q.type, responses: vals.length };
    if (q.type === "scale" && vals.length) r.average = Math.round((vals.reduce((s: number, v) => s + (v as number), 0) / vals.length) * 100) / 100;
    if (q.type === "enps" && vals.length) {
      const pro = vals.filter((v) => (v as number) >= 9).length, det = vals.filter((v) => (v as number) <= 6).length;
      r.enps = Math.round(((pro - det) / vals.length) * 100);
    }
    if (q.type === "choice") { r.counts = {}; for (const v of vals) r.counts[v as string] = (r.counts[v as string] ?? 0) + 1; }
    if (q.type === "text") r.texts = vals as string[];
    return r;
  });
}
