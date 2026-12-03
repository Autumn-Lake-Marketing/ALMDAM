/**
 * Estimate upload time based on total bytes.
 * Returns a plain English description.
 */
export function estimateUploadTime(totalBytes: number): string {
  // Conservative estimates: ~10 MB/s for large files, slower for small
  const MB = 1024 * 1024;
  const GB = 1024 * MB;

  if (totalBytes < 50 * MB) {
    return "This may take about 30 seconds";
  }
  if (totalBytes < 200 * MB) {
    return "This may take about a minute";
  }
  if (totalBytes < 500 * MB) {
    return "This may take a few minutes";
  }
  if (totalBytes < 2 * GB) {
    return "This may take several minutes";
  }
  return "This may take several minutes — big videos take longer";
}

/**
 * Format remaining time from milliseconds.
 */
export function formatRemainingTime(ms: number): string {
  if (ms < 0) return "finishing up";

  const seconds = Math.ceil(ms / 1000);
  if (seconds < 60) {
    return `${seconds}s left`;
  }

  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = seconds % 60;

  if (minutes < 60) {
    return remainingSeconds > 0 ? `${minutes}m ${remainingSeconds}s left` : `${minutes}m left`;
  }

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return `${hours}h ${remainingMinutes}m left`;
}

/**
 * Calculate estimated time remaining based on progress.
 */
export function calculateTimeRemaining(
  totalBytes: number,
  uploadedBytes: number,
  elapsedMs: number,
): number {
  if (uploadedBytes === 0 || elapsedMs === 0) {
    // Fallback to simple estimate
    return (totalBytes / (10 * 1024 * 1024)) * 1000;
  }

  const bytesPerMs = uploadedBytes / elapsedMs;
  const remainingBytes = totalBytes - uploadedBytes;
  return remainingBytes / bytesPerMs;
}
