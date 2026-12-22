export const BYTES_PER_MB = 1024 * 1024

// What one run may save. The worker checks this before it sends any file.
export const OUTPUT_LIMITS = {
  maxFiles: 50,
  maxFileBytes: 50 * BYTES_PER_MB,
  maxTotalBytes: 100 * BYTES_PER_MB,
}
