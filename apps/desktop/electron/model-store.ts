const REFRESH_MS = 30 * 60_000;

/**
 * Model list of an agent CLI, asked again when old. A failed query (empty)
 * keeps the previous list and is retried on the next call.
 */
export function createModelStore<T>(query: () => Promise<T[]>) {
  let models: T[] = [];
  let at = 0;
  let inflight: Promise<T[]> | null = null;
  return {
    get(): Promise<T[]> {
      if (models.length && Date.now() - at < REFRESH_MS) return Promise.resolve(models);
      inflight ??= query()
        .then((next) => {
          if (next.length) {
            models = next;
            at = Date.now();
          }
          return models;
        })
        .finally(() => {
          inflight = null;
        });
      return inflight;
    },
  };
}
