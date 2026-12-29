export function isCancellation(error: unknown): boolean {
  return (
    error === "cancelled" ||
    (error instanceof Error && error.name === "AbortError")
  );
}
