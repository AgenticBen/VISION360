// Lions Services is in Charlotte, so staff pages count days in Eastern time,
// not UTC. Without this, evening conversations (after 7 or 8 PM in Charlotte)
// land on the next day.
export const STAFF_TZ = "America/New_York";

const fmt = new Intl.DateTimeFormat("en-CA", { timeZone: STAFF_TZ, year: "numeric", month: "2-digit", day: "2-digit" });

// "YYYY-MM-DD" for the Charlotte calendar day of a moment (ISO string or Date).
export function localDay(t) {
  const d = t instanceof Date ? t : new Date(t);
  if (Number.isNaN(d.getTime())) return "";
  return fmt.format(d);
}

// The moment (ISO) a Charlotte calendar day starts; next=true gives the next day's start.
export function localDayStart(ymd, next = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ymd || "")) return null;
  const [y, m, d] = ymd.split("-").map(Number);
  const guess = Date.UTC(y, m - 1, d + (next ? 1 : 0), 12);
  // Offset of Charlotte from UTC at that date, in minutes (handles daylight saving).
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: STAFF_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(guess)).map((p) => [p.type, p.value]));
  const asLocal = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  const offset = asLocal - guess;
  return new Date(Date.UTC(y, m - 1, d + (next ? 1 : 0)) - offset).toISOString();
}

