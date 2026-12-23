/** How long the relay waits for a push, email, SMS or recall service to answer one request. */
export const REQUEST_TIMEOUT_MS = 10_000;

/** `work`'s result, or an error once `ms` have passed without one. The work itself isn't cancelled. */
export async function withDeadline<T>(work: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
