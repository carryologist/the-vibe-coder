const PACIFIC_TIME_ZONE = "America/Los_Angeles";

const pacificClock = new Intl.DateTimeFormat("en-US", {
  timeZone: PACIFIC_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const pacificOffset = new Intl.DateTimeFormat("en-US", {
  timeZone: PACIFIC_TIME_ZONE,
  timeZoneName: "longOffset",
});

export const pacificScheduleDisplay: Intl.DateTimeFormatOptions = {
  timeZone: PACIFIC_TIME_ZONE,
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
};

export function pacificPickerValue(date: Date): string {
  const { year, month, day, hour, minute } = Object.fromEntries(
    pacificClock.formatToParts(date).map(({ type, value }) => [type, value]),
  );

  return `${year.padStart(4, "0")}-${month}-${day}T${hour}:${minute}`;
}

export function defaultPacificSchedule(now: Date): string {
  const today = pacificPickerValue(now).slice(0, 10);
  const tomorrow = new Date(`${today}T00:00:00Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return `${tomorrow.toISOString().slice(0, 10)}T09:00`;
}

export function pacificPublishAt(value: string): string | undefined {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return;

  const nominal = Date.parse(`${value}:00Z`);
  if (!Number.isFinite(nominal)) return;

  // Check both sides of a clock change. The earlier occurrence wins when a
  // time repeats in fall. A skipped time in spring has no matching instant.
  for (const day of [-1, 1]) {
    const sample = new Date(nominal + day * 86_400_000);
    const offset = pacificOffset.formatToParts(sample)
      .find(({ type }) => type === "timeZoneName")?.value.replace(/^GMT/, "");

    if (!offset) continue;

    const publishAt = `${value}:00${offset}`;
    const instant = new Date(publishAt);
    if (Number.isFinite(instant.getTime()) && pacificPickerValue(instant) === value) {
      return publishAt;
    }
  }
}
