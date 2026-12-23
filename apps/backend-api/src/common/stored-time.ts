/**
 * A moment to compare with a stored timestamp. Those have no time zone: they
 * are the wall clock of the server that wrote them. The database driver sends a
 * Date in that same clock. A UTC string would be compared as it is written, so
 * a server set to Philippine time would miss the last eight hours of a day.
 */
export function storedTime(moment: string): Date {
  return new Date(moment);
}
