/**
 * Utilities for converting calendar dates (YYYY-MM-DD) into Mews Connector API UTC time-unit
 * boundaries aligned strictly to midnight in the Enterprise's IANA timezone (DST-safe).
 */

function parseDateParts(isoDate: string): { year: number; month: number; day: number } {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!match) {
    throw new Error(`Invalid ISO calendar date: "${isoDate}"`);
  }
  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
  };
}

function getTimezoneOffsetMs(utcEpochMs: number, timeZone: string): number {
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });

  const parts = formatter.formatToParts(new Date(utcEpochMs));
  const lookup = (type: string): number =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');

  const localAsUtc = Date.UTC(
    lookup('year'),
    lookup('month') - 1,
    lookup('day'),
    lookup('hour') === 24 ? 0 : lookup('hour'),
    lookup('minute'),
    lookup('second'),
  );

  return localAsUtc - utcEpochMs;
}

/**
 * Converts a local property calendar date + local clock time (e.g. "2026-12-15" at 15:00)
 * in `timeZone` into its exact UTC ISO-8601 timestamp (DST-safe).
 */
export function localDateWithTimeToUtcIso(
  isoDate: string,
  timeZone: string,
  hour = 0,
  minute = 0,
): string {
  const { year, month, day } = parseDateParts(isoDate);
  const guessUtc = Date.UTC(year, month - 1, day, hour, minute, 0);
  const offset1 = getTimezoneOffsetMs(guessUtc, timeZone);
  const candidateUtc = guessUtc - offset1;
  // Re-evaluate offset at candidateUtc to handle DST transition nights accurately
  const offset2 = getTimezoneOffsetMs(candidateUtc, timeZone);
  const exactUtc = guessUtc - offset2;
  return new Date(exactUtc).toISOString().replace(/\.000Z$/, 'Z');
}

/**
 * Converts a local property calendar date (e.g. "2026-12-15") at 00:00:00 in `timeZone`
 * (e.g. "Europe/Budapest") into its exact UTC ISO-8601 timestamp ("2026-12-14T23:00:00Z").
 */
export function localDateToUtcMidnightIso(isoDate: string, timeZone: string): string {
  return localDateWithTimeToUtcIso(isoDate, timeZone, 0, 0);
}

/**
 * Converts a UTC ISO-8601 timestamp into the enterprise's local calendar date (YYYY-MM-DD).
 */
export function utcIsoToLocalDate(utcIso: string, timeZone: string): string {
  const date = new Date(utcIso);
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

export function addDaysToIsoDate(isoDate: string, deltaDays: number): string {
  const { year, month, day } = parseDateParts(isoDate);
  const utc = Date.UTC(year, month - 1, day + deltaDays, 0, 0, 0);
  return new Date(utc).toISOString().slice(0, 10);
}

export function computeNights(checkInDate: string, checkOutDate: string): number {
  const start = Date.parse(`${checkInDate}T00:00:00Z`);
  const end = Date.parse(`${checkOutDate}T00:00:00Z`);
  return Math.max(1, Math.round((end - start) / 86_400_000));
}
