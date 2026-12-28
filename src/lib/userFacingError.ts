const fullStorage = /\b(?:database or disk is full|disk is full|no space left on device|SQLITE_FULL|ENOSPC|QuotaExceededError)\b/i;
const waterWrites = new Set(["log_water", "log_water_ml", "log_whole_bottle", "log_bottle_share"]);

/** Translate known storage failures without obscuring validation or changing
 * the shape of other command errors used by recovery and unlock flows. */
export function storageMessage(error: unknown, command?: string): string | null {
  const detail = error instanceof Error ? error.name + " " + error.message : String(error);
  if (!fullStorage.test(detail)) return null;
  const outcome = command && waterWrites.has(command)
    ? "Water wasn’t saved."
    : "There isn’t enough storage to finish this.";
  return outcome + " Free up space on your device and try again.";
}

export function userFacingError(error: unknown): string {
  return storageMessage(error) ?? (error instanceof Error ? error.message : String(error));
}
