// What garmin's replies look like, written down from real ones: only the fields the sync reads, every one of them optional,
// because garmin leaves out what the watch didn't measure. The sync reads garmin through these types, so a field looked for in
// the wrong place doesn't compile. (vo2max's date sits inside `generic`; the sync looked one level up, found nothing, and
// "nothing" is also what a day without a run looks like, so every reading was dropped in silence.)
// A field garmin has and this file doesn't is one we chose not to keep: docs/health.md lists them, and why.
type Goal = { value?: number; goal?: number };
type Judged = { value?: number; qualifierKey?: string };

export type DailySummaries = { data?: {
  calendarDate?: string; includesWellnessData?: boolean;
  movement?: { steps?: Goal & { distanceInMeters?: number }; floorsAscended?: Goal };
  calories?: { burnedTotal?: number; burnedActive?: number };
  heartRate?: { restingValue?: number; minValue?: number; maxValue?: number };
  intensityMinutes?: { moderate?: number; vigorous?: number; goal?: number };
  stress?: { avgLevel?: number; maxLevel?: number; qualifier?: string; restDurationInMillis?: number; lowStressDurationInMillis?: number;
    mediumStressDurationInMillis?: number; highStressDurationInMillis?: number };
  bodyBattery?: { minValue?: number; maxValue?: number; chargedValue?: number; drainedValue?: number; endOfDayDynamicFeedbackEvent?: { feedbackLongType?: string } };
  respiration?: { avgValue?: number; minValue?: number; maxValue?: number };
}[] };
export type Sleeps = {
  calendarDate?: string; sleepTimeSeconds?: number; deepSleepSeconds?: number; lightSleepSeconds?: number; remSleepSeconds?: number; awakeSleepSeconds?: number;
  napTimeSeconds?: number; avgHeartRate?: number; avgSleepStress?: number; sleepStartTimestampLocal?: number; sleepEndTimestampLocal?: number;
  sleepScores?: { overall?: Judged; remPercentage?: Judged; deepPercentage?: Judged; restlessness?: Judged };
  sleepNeed?: { actual?: number; feedback?: string }; nextSleepNeed?: { actual?: number };
  sleepScoreFeedback?: string; sleepScoreInsight?: string; sleepScorePersonalizedInsight?: string;
}[];
export type HrvDays = { hrvSummaries?: { calendarDate?: string; lastNightAvg?: number; weeklyAvg?: number; status?: string; feedbackPhrase?: string;
  baseline?: { balancedLow?: number; balancedUpper?: number } }[] };
export type MaxMet = { generic?: { calendarDate?: string; vo2MaxPreciseValue?: number; vo2MaxValue?: number } | null }[];
export type FitnessAge = { fitnessAge?: number };
export type Weights = { dailyWeightSummaries?: { summaryDate?: string;
  latestWeight?: { samplePk?: number; date?: number; timestampGMT?: number; weight?: number; bodyFat?: number | null } }[] };
export type DaySummary = { sedentarySeconds?: number; activeSeconds?: number; highlyActiveSeconds?: number; bodyBatteryAtWakeTime?: number; bodyBatteryDuringSleep?: number };
export type DayHeartRate = { startTimestampGMT?: string; heartRateValues?: (number | null)[][] | null };
export type DayHrv = { hrvReadings?: { hrvValue?: number; readingTimeLocal?: string }[] };
export type BodyBattery = { date?: string; startTimestampGMT?: string; bodyBatteryValuesArray?: (number | null)[][];
  bodyBatteryActivityEvent?: { eventType?: string; eventStartTimeGmt?: string; durationInMilliseconds?: number; bodyBatteryImpact?: number }[] }[];
export type Activity = {
  activityId?: number; activityName?: string; startTimeLocal?: string; startTimeGMT?: string; activityType?: { typeKey?: string };
  distance?: number; duration?: number; movingDuration?: number; elevationGain?: number; averageHR?: number; maxHR?: number; calories?: number;
  activityTrainingLoad?: number; aerobicTrainingEffect?: number; anaerobicTrainingEffect?: number; trainingEffectLabel?: string; aerobicTrainingEffectMessage?: string;
  moderateIntensityMinutes?: number; vigorousIntensityMinutes?: number; differenceBodyBattery?: number; avgPower?: number; averageRunningCadenceInStepsPerMinute?: number;
  fastestSplit_1000?: number; fastestSplit_5000?: number; fastestSplit_10000?: number;
  hrTimeInZone_1?: number; hrTimeInZone_2?: number; hrTimeInZone_3?: number; hrTimeInZone_4?: number; hrTimeInZone_5?: number;
};
export type ActivityDetail = { summaryDTO?: { directWorkoutRpe?: number; directWorkoutFeel?: number; beginPotentialStamina?: number; endPotentialStamina?: number; recoveryHeartRate?: number } };
