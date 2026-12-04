export type PublishFailureLogger = (meta: { event: string }, error: unknown) => void;

/**
 * Wraps a best-effort event publisher so a Redis failure is logged instead of
 * thrown. These events are published after the DB transaction has committed;
 * letting the error bubble would return 500 for a write that succeeded, and the
 * client's retry would then create a duplicate task/comment/message.
 *
 * Do NOT use this for events that are the whole point of the request (password
 * reset and invite emails) - those must still fail loudly.
 */
export function createSafePublisher<T extends object>(publisher: T, onFailed: PublishFailureLogger): T {
  const safe: Record<string, unknown> = {};
  for (const [name, method] of Object.entries(publisher)) {
    if (typeof method !== "function") {
      safe[name] = method;
      continue;
    }
    safe[name] = async (...args: unknown[]) => {
      try {
        return await (method as (...inner: unknown[]) => Promise<unknown>).apply(publisher, args);
      } catch (error) {
        onFailed({ event: name }, error);
        return undefined;
      }
    };
  }
  return safe as T;
}
