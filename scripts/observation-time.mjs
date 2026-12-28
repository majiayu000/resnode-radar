// Require an unambiguous instant. Date.parse also accepts local dates and
// normalizes an impossible day (e.g. February 30) into the following month.
export function isObservationTime(value) {
  if (typeof value !== "string") return false;
  const date = /^(\d{4}-\d{2}-\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i.exec(value)?.[1];
  if (!date || !Number.isFinite(Date.parse(value))) return false;
  return new Date(date + "T00:00:00Z").toISOString().startsWith(date + "T");
}
