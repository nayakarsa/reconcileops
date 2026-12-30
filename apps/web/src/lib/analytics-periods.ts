export interface AnalyticsPeriodOption {
  value: string;
  label: string;
}

const MONTH_SHORT = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

function toWibYmd(date: Date): { year: number; month: number; day: number } {
  const shifted = new Date(date.getTime() + WIB_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  };
}

function formatIso(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addDaysUtc(
  ymd: { year: number; month: number; day: number },
  deltaDays: number
): { year: number; month: number; day: number } {
  const dt = new Date(Date.UTC(ymd.year, ymd.month - 1, ymd.day + deltaDays));
  return {
    year: dt.getUTCFullYear(),
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
  };
}

function formatShortDate(ymd: { year: number; month: number; day: number }): string {
  return `${ymd.day} ${MONTH_SHORT[ymd.month - 1]}`;
}

/**
 * Builds dynamic Analytics period options anchored to current date in WIB (Asia/Jakarta, UTC+7).
 * Default period is always 1st of the current month through today (WIB).
 */
export function buildWibAnalyticsPeriods(now: Date = new Date()): {
  defaultPeriod: string;
  defaultLabel: string;
  options: AnalyticsPeriodOption[];
} {
  const today = toWibYmd(now);
  const monthStart = { year: today.year, month: today.month, day: 1 };
  const todayIso = formatIso(today.year, today.month, today.day);
  const monthStartIso = formatIso(monthStart.year, monthStart.month, monthStart.day);

  const monthLabel =
    today.day === 1
      ? `1 ${MONTH_SHORT[today.month - 1]} ${today.year}`
      : `1 – ${today.day} ${MONTH_SHORT[today.month - 1]} ${today.year}`;

  const last7Start = addDaysUtc(today, -6);
  const last30Start = addDaysUtc(today, -29);

  // Previous full calendar month
  const prevMonthDate = new Date(Date.UTC(today.year, today.month - 2, 1));
  const prevYear = prevMonthDate.getUTCFullYear();
  const prevMonth = prevMonthDate.getUTCMonth() + 1;
  const prevMonthLastDay = new Date(Date.UTC(prevYear, prevMonth, 0)).getUTCDate();
  const prevMonthStartIso = formatIso(prevYear, prevMonth, 1);
  const prevMonthEndIso = formatIso(prevYear, prevMonth, prevMonthLastDay);

  const rawOptions: AnalyticsPeriodOption[] = [
    {
      value: `${monthStartIso}..${todayIso}`,
      label: `${monthLabel} (MTD)`,
    },
    {
      value: `${formatIso(last7Start.year, last7Start.month, last7Start.day)}..${todayIso}`,
      label: `Last 7 days (${formatShortDate(last7Start)} – ${formatShortDate(today)})`,
    },
    {
      value: `${formatIso(last30Start.year, last30Start.month, last30Start.day)}..${todayIso}`,
      label: `Last 30 days (${formatShortDate(last30Start)} – ${formatShortDate(today)})`,
    },
    {
      value: `${prevMonthStartIso}..${prevMonthEndIso}`,
      label: `Previous month (${MONTH_SHORT[prevMonth - 1]} ${prevYear})`,
    },
  ];

  // Deduplicate by value (e.g. on the 7th or 30th of a month, MTD matches Last 7/30 days)
  const seen = new Set<string>();
  const options = rawOptions.filter((opt) => {
    if (seen.has(opt.value)) return false;
    seen.add(opt.value);
    return true;
  });

  return {
    defaultPeriod: options[0].value,
    defaultLabel: monthLabel,
    options,
  };
}
