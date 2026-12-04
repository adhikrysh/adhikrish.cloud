// Garmin → the health tab, on an hourly cron trigger. Garmin's official Personal API: the key (a worker secret, made in garmin
// connect web, valid up to a year) buys a 24-hour bearer token, which reads the day endpoints.
//   every 3rd hour   recent days: the last few days' numbers (5 range calls), and today's and yesterday's detail.
//                    the watch only uploads when the phone syncs, so checking more often fetches the same data again.
//   every hour,      history, until it is all in: one 30-day chunk further back (until three empty months in a row), then
//   while owed       each day's own detail, newest first: heart rate every 2 min, overnight hrv, body battery (for days
//                    garmin still has them, about 4 months) and the day summary (sedentary time, body battery at wake).
//   every hour,      activities, until they are all in: a page of them, newest first, each new one with its detail (src/activities.ts).
//   while owed       the newest activities are checked with the recent days.
//   3 times an hour, the newest run without a track gets it from the watch's file (src/track.ts), on a cron of its own.
//   while owed
// Each day is one health row (merged by date) plus its series row; activities go to training, weigh-ins to body. Writes merge, so a field fetched once is never wiped by a
// later call that doesn't carry it. Free plan: at most 50 outside requests a run; a run stops spending at 48.
import * as activities from "./activities.ts";
import * as db from "./db.ts";
import { addDays, DAY, Garmin, type GarminEnv, iso, localMinute, mins, num, round, wall, words } from "./garmin-client.ts";
import type * as Replies from "./garmin-replies.ts";
import { checkRow, type Data, type Tab } from "./schema.ts";
import { readTrack } from "./track.ts";

const TAB = "health";
const BY = "garmin";
const CHUNK = 30; // days per range call: sleep summaries refuse more than 30
const INTRADAY_DAYS = 120; // garmin keeps 2-minute heart rate for about 4 months; older days come back empty
const BUDGET = 48; // outside requests per run; the free plan allows 50
const RECENT_EVERY = 3; // hours between checks of the recent days

/** Every daily number garmin has for each day in [start, end], keyed by date, and the weigh-ins (for the body tab): five range calls. */
async function daily(g: Garmin, start: string, end: string): Promise<{ days: Map<string, Data>; weights: Data[] }> {
  const [summaries, sleeps, hrv, vo2, weight] = await Promise.all([
    g.get<Replies.DailySummaries>(`/usersummary-service/v2/dailysummaries?startDate=${start}&endDate=${end}`),
    g.get<Replies.Sleeps>(`/sleep-service/sleep/dailySleepSummariesByDate?startDate=${start}&endDate=${end}`),
    g.get<Replies.HrvDays>(`/hrv-service/hrv/daily/${start}/${end}`),
    g.get<Replies.MaxMet>(`/metrics-service/metrics/maxmet/daily/${start}/${end}`),
    g.get<Replies.Weights>(`/weight-service/weight/range/${start}/${end}?includeAll=true`),
  ]);
  const days = new Map<string, Data>();
  const day = (date: unknown) => {
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    if (!days.has(date)) days.set(date, { date });
    return days.get(date)!;
  };
  const put = (row: Data | null, values: Record<string, unknown>) => {
    if (row) for (const [k, v] of Object.entries(values)) if (v !== undefined && v !== null) row[k] = v as number | string;
  };
  const level = (v: unknown) => (num(v) !== undefined && (v as number) >= 0 ? (v as number) : undefined); // garmin writes -1 for "not measured"
  for (const s of summaries?.data ?? []) {
    if (s.includesWellnessData === false) continue;
    const mod = num(s.intensityMinutes?.moderate), vig = num(s.intensityMinutes?.vigorous);
    put(day(s.calendarDate), {
      steps: num(s.movement?.steps?.value), step_goal: num(s.movement?.steps?.goal), intensity_goal: num(s.intensityMinutes?.goal), distance_km: round((s.movement?.steps?.distanceInMeters ?? NaN) / 1000),
      floors: round(s.movement?.floorsAscended?.value, 0),
      calories_total: round(s.calories?.burnedTotal, 0), calories_active: round(s.calories?.burnedActive, 0),
      resting_hr: num(s.heartRate?.restingValue), min_hr: num(s.heartRate?.minValue), max_hr: num(s.heartRate?.maxValue),
      intensity_moderate: mod, intensity_vigorous: vig,
      // garmin's own count: a vigorous minute is worth two
      intensity_min: mod === undefined && vig === undefined ? undefined : (mod ?? 0) + 2 * (vig ?? 0),
      stress_qualifier: words(s.stress?.qualifier), body_battery_feedback: words(s.bodyBattery?.endOfDayDynamicFeedbackEvent?.feedbackLongType),
      stress_avg: level(s.stress?.avgLevel), stress_max: level(s.stress?.maxLevel),
      stress_rest_min: mins(s.stress?.restDurationInMillis, 60_000), stress_low_min: mins(s.stress?.lowStressDurationInMillis, 60_000),
      stress_medium_min: mins(s.stress?.mediumStressDurationInMillis, 60_000), stress_high_min: mins(s.stress?.highStressDurationInMillis, 60_000),
      body_battery_high: num(s.bodyBattery?.maxValue), body_battery_low: num(s.bodyBattery?.minValue),
      body_battery_charged: num(s.bodyBattery?.chargedValue), body_battery_drained: num(s.bodyBattery?.drainedValue),
      respiration_avg: round(s.respiration?.avgValue), respiration_low: round(s.respiration?.minValue), respiration_high: round(s.respiration?.maxValue),
    });
  }
  for (const s of Array.isArray(sleeps) ? sleeps : []) {
    if (!num(s.sleepTimeSeconds)) continue;
    put(day(s.calendarDate), {
      sleep_min: mins(s.sleepTimeSeconds), sleep_deep_min: mins(s.deepSleepSeconds), sleep_light_min: mins(s.lightSleepSeconds),
      sleep_rem_min: mins(s.remSleepSeconds), sleep_awake_min: mins(s.awakeSleepSeconds),
      sleep_score: num(s.sleepScores?.overall?.value), sleep_score_label: words(s.sleepScores?.overall?.qualifierKey), sleep_need_min: num(s.sleepNeed?.actual), nap_min: mins(s.napTimeSeconds) || undefined,
      sleep_hr: round(s.avgHeartRate, 0), sleep_stress: round(s.avgSleepStress, 0),
      bedtime: wall(s.sleepStartTimestampLocal), wake_time: wall(s.sleepEndTimestampLocal),
      sleep_feedback: words(s.sleepScoreFeedback), sleep_insight: words(s.sleepScorePersonalizedInsight) ?? words(s.sleepScoreInsight),
      sleep_need_feedback: words(s.sleepNeed?.feedback), sleep_need_tonight_min: num(s.nextSleepNeed?.actual), // the night after this one
      // what garmin made of the night's parts, so a poor score says why
      sleep_rem_quality: words(s.sleepScores?.remPercentage?.qualifierKey), sleep_deep_quality: words(s.sleepScores?.deepPercentage?.qualifierKey),
      sleep_stillness: words(s.sleepScores?.restlessness?.qualifierKey),
    });
  }
  for (const h of hrv?.hrvSummaries ?? []) {
    put(day(h.calendarDate), {
      hrv_ms: num(h.lastNightAvg), hrv_weekly_ms: num(h.weeklyAvg), hrv_status: typeof h.status === "string" ? h.status.toLowerCase() : undefined,
      hrv_baseline_low: num(h.baseline?.balancedLow), hrv_baseline_high: num(h.baseline?.balancedUpper), hrv_feedback: words(h.feedbackPhrase),
    });
  }
  for (const v of Array.isArray(vo2) ? vo2 : []) put(day(v.generic?.calendarDate), { vo2max: round(v.generic?.vo2MaxPreciseValue ?? v.generic?.vo2MaxValue) });
  // a day with only its date is a day the watch wasn't worn
  for (const [date, row] of days) if (Object.keys(row).length === 1) days.delete(date);
  return { days, weights: activities.weighIns(weight) };
}

/** The day summary's numbers that no range call carries: time sitting and active, body battery at wake and during sleep. */
async function summary(g: Garmin, date: string): Promise<Data> {
  const u = await g.get<Replies.DaySummary>(`/usersummary-service/usersummary/daily?calendarDate=${date}`);
  const out: Data = {};
  const set = (k: string, v: number | undefined) => { if (v !== undefined) out[k] = v; };
  set("sedentary_min", mins(u?.sedentarySeconds));
  set("active_min", num(u?.activeSeconds) === undefined && num(u?.highlyActiveSeconds) === undefined ? undefined : mins((u?.activeSeconds ?? 0) + (u?.highlyActiveSeconds ?? 0)));
  set("body_battery_at_wake", num(u?.bodyBatteryAtWakeTime));
  set("body_battery_during_sleep", num(u?.bodyBatteryDuringSleep));
  return out;
}

/** A day's intraday detail: heart rate every 2 minutes, overnight hrv every 5, body battery's turning points. */
async function intraday(g: Garmin, date: string): Promise<db.Series> {
  const [hr, hrv, bb] = await Promise.all([
    g.get<Replies.DayHeartRate>(`/wellness-service/wellness/dailyHeartRate?date=${date}`),
    g.get<Replies.DayHrv>(`/hrv-service/hrv/${date}`),
    g.get<Replies.BodyBattery>(`/wellness-service/wellness/bodyBattery/reports/daily?startDate=${date}&endDate=${date}`),
  ]);
  const series: db.Series = {};
  const fromGmt = (start: unknown) => (typeof start === "string" ? Date.parse(`${start.slice(0, 19)}Z`) : NaN);
  const hrStart = fromGmt(hr?.startTimestampGMT);
  const hrPoints = (hr?.heartRateValues ?? []).filter((p) => num(p?.[0]) !== undefined && num(p?.[1]) !== undefined)
    .map((p) => [Math.round((p[0]! - hrStart) / 60_000), p[1]!] as [number, number]);
  if (hrPoints.length && Number.isFinite(hrStart)) series["heart rate"] = { unit: "bpm", points: hrPoints };
  const hrvPoints = (hrv?.hrvReadings ?? []).flatMap((r): [number, number][] =>
    r.hrvValue !== undefined && num(r.hrvValue) !== undefined && r.readingTimeLocal ? [[localMinute(date, r.readingTimeLocal), r.hrvValue]] : []);
  if (hrvPoints.length) series["overnight hrv"] = { unit: "ms", points: hrvPoints };
  const report = Array.isArray(bb) ? bb.find((x) => x?.date === date) : null;
  const bbStart = fromGmt(report?.startTimestampGMT);
  const bbPoints = (report?.bodyBatteryValuesArray ?? []).filter((p) => num(p?.[0]) !== undefined && num(p?.[1]) !== undefined)
    .map((p) => [Math.round((p[0]! - bbStart) / 60_000), p[1]!] as [number, number]);
  const events = (report?.bodyBatteryActivityEvent ?? []).flatMap((e): [number, number, number, string][] => {
    const at = Math.round((fromGmt(e.eventStartTimeGmt) - bbStart) / 60_000), long = mins(e.durationInMilliseconds, 60_000), what = words(e.eventType);
    return Number.isFinite(at) && long !== undefined && e.bodyBatteryImpact && what ? [[at, long, e.bodyBatteryImpact, what]] : []; // one that changed nothing explains nothing
  });
  if (bbPoints.length && Number.isFinite(bbStart)) series["body battery"] = { points: bbPoints, ...(events.length ? { events } : {}) };
  return series;
}

/** Writes days into the health tab: each checked against the tab's fields first, so the cron obeys the same schema as the api. */
async function store(database: D1Database, tab: Tab, days: Map<string, Data>): Promise<Map<string, number>> {
  const rows: Data[] = [];
  for (const data of days.values()) {
    const known = Object.fromEntries(Object.entries(data).filter(([k]) => tab.fields.some((f) => f.name === k)));
    const checked = checkRow(tab, known, { partial: false });
    if (typeof checked === "string") { console.log(`garmin ${data.date}: ${checked}`); continue; }
    rows.push(checked.set);
  }
  return rows.length ? db.mergeBy(database, TAB, "date", rows, BY) : new Map();
}

export type SyncReport = { calls: number; recent: number; backfilled: number; backfill: string; detailed: number; activities: number; activityBackfill: string; weighIns: number };

export async function sync(env: GarminEnv, now = Date.now()): Promise<SyncReport | null> {
  const tab = await db.tab(env.DB, TAB);
  if (!tab || !env.GARMIN_API_KEY) return null; // nothing to write into, or no key: the cron is a no-op
  const today = iso(now + DAY); // garmin's days are local; tomorrow in utc covers every timezone, and a future day is just empty
  const recentStart = addDays(today, -3);
  const window = iso(now - INTRADAY_DAYS * DAY);
  const checkRecent = Math.floor(now / 3_600_000) % RECENT_EVERY === 0;
  let state = (await db.getMeta(env.DB, "garmin_backfill")) ?? `before ${recentStart} empty 0`;
  const owed = await db.missingSeries(env.DB, TAB, "date", "0000-00-00", 40);
  let actState = (await db.tab(env.DB, activities.TRAINING)) ? (await db.getMeta(env.DB, "garmin_activities")) ?? "offset 0" : "done";
  if (!checkRecent && state.startsWith("before done") && !owed.length && actState === "done") return null; // nothing owed this hour: no calls at all
  // the training and body rows, read once: every activity and weigh-in this run is matched against them
  const [training, body] = await Promise.all([activities.Book.load(env.DB, activities.TRAINING), activities.Book.load(env.DB, activities.BODY)]);

  const g = await Garmin.connect(env);
  const report: SyncReport = { calls: 0, recent: 0, backfilled: 0, backfill: "", detailed: 0, activities: 0, activityBackfill: "", weighIns: 0 };
  const writes: D1PreparedStatement[] = [];
  const detail = async (id: number, date: string) => { // 4 calls inside garmin's intraday window, 1 outside it
    const [extra, series] = await Promise.all([summary(g, date), date >= window ? intraday(g, date) : Promise.resolve({})]);
    if (Object.keys(extra).length) writes.push(db.mergeInto(env.DB, id, extra, BY));
    writes.push(db.putSeries(env.DB, id, series));
  };
  const cost = (date: string) => (date >= window ? 4 : 1);
  const done = new Set<string>();
  const weigh = (weights: Data[]) => { if (body) report.weighIns += body.add(weights); };

  // 1. the recent days: numbers for the last few, detail for the two newest; then the newest activities (new ones get their detail)
  if (checkRecent) {
    const { days: recent, weights } = await daily(g, recentStart, today);
    weigh(weights);
    const latest = [...recent.keys()].sort().at(-1);
    if (latest) { // fitness age moves slowly and has no range call: read it for the newest day only
      const age = round((await g.get<Replies.FitnessAge>(`/fitnessage-service/fitnessage/v2/${latest}`))?.fitnessAge);
      if (age !== undefined) recent.get(latest)!.fitness_age = age;
    }
    const ids = await store(env.DB, tab, recent);
    report.recent = ids.size;
    for (const date of [...ids.keys()].sort().slice(-2)) { await detail(ids.get(date)!, date); done.add(date); }
    if (training) {
      const listed = await activities.fetchActivities(g, training, 0, Math.min(activities.RECENT, BUDGET - g.calls - 1));
      if (listed) { report.activities += training.add(listed); training.prune(listed); }
    }
  }

  // 2. one month of history, walking back from the oldest day stored
  const [, before, , emptyRuns] = state.split(" ");
  if (before !== "done" && g.calls + 5 <= BUDGET) {
    const end = addDays(before, -1), start = addDays(end, -(CHUNK - 1));
    const { days, weights } = await daily(g, start, end);
    weigh(weights);
    report.backfilled = (await store(env.DB, tab, days)).size;
    const empty = days.size ? 0 : Number(emptyRuns) + 1;
    state = empty >= 3 ? "before done empty 3" : `before ${start} empty ${empty}`; // three empty months in a row: the watch's history is in
    writes.push(db.setMeta(env.DB, "garmin_backfill", state));
  }
  report.backfill = state;

  // 3. every activity ever, a page at a time, oldest pages last: one listing call plus each new activity's detail
  if (training && actState !== "done" && BUDGET - g.calls >= 6) {
    const offset = Number(actState.split(" ")[1]), limit = Math.min(activities.PAGE, BUDGET - g.calls - 1);
    const page = await activities.fetchActivities(g, training, offset, limit);
    if (page) {
      report.activities += training.add(page);
      actState = page.length < limit ? "done" : `offset ${offset + page.length}`; // a short page is the first activity ever
      writes.push(db.setMeta(env.DB, "garmin_activities", actState));
    }
  }
  report.activityBackfill = actState;

  // 4. each owed day's own detail, newest first, while the budget lasts
  for (const { id, date } of owed) {
    if (done.has(date)) continue;
    if (g.calls + cost(date) > BUDGET) break;
    await detail(id, date);
    report.detailed++;
  }
  writes.push(...(training?.writes ?? []), ...(body?.writes ?? []));
  if (writes.length) await env.DB.batch(writes);
  report.calls = g.calls;
  console.log(`garmin sync ${JSON.stringify(report)}`);
  return report;
}

/** The newest run that has no track yet, read from its file (src/track.ts): one at a time, on a cron of its own, because unpacking a file
 * is heavy next to the 10 ms of cpu a run gets, and a file too big for it then fails alone, never the sync. */
export async function syncTrack(env: GarminEnv): Promise<void> {
  if (!env.GARMIN_API_KEY) return;
  const run = await db.missingTrack(env.DB, activities.TRAINING);
  if (!run) return;
  const file = await (await Garmin.connect(env)).file(`/download-service/files/activity/${run.garmin_id}`);
  if (!file) return; // asked again next time
  await db.putSeries(env.DB, run.id, {}).run(); // settled before it's read, so one that can't be isn't tried forever
  const track = file === "none" ? [] : await readTrack(file).catch((e) => { console.log(`garmin run ${run.garmin_id}: ${e}`); return []; });
  if (track.length > 1) await db.putSeries(env.DB, run.id, { track }).run();
  console.log(`garmin run ${run.garmin_id}: ${track.length} points`);
}
