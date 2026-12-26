// Reads a table with columns a database may not have yet (a new column reaches
// each firm's database with its own release). The columns are asked for once;
// where the database says one is missing, the read is made again without them,
// and later reads of that table leave them out. A report never fails over them.
interface ReadError { code?: string | null; message?: string | null }

const missing = new Set<string>();

export const isMissingColumnError = (e: unknown): boolean => {
  const x = e as ReadError | null;
  return !!x && (x.code === '42703' || x.code === 'PGRST204' || /column .* does not exist|could not find the .* column/i.test(x.message ?? ''));
};

const joined = (base: string, optional: readonly string[]) => [base, ...optional].join(', ');

/** `run` answers a Supabase { data, error }. */
export async function selectOptional<R extends { error: unknown }>(
  key: string, base: string, optional: readonly string[], run: (cols: string) => PromiseLike<R>,
): Promise<R> {
  if (missing.has(key)) return run(base);
  const res = await run(joined(base, optional));
  if (!isMissingColumnError(res.error)) return res;
  missing.add(key);
  return run(base);
}

/** The same for a reader that throws (fetchAllRows). */
export async function readOptional<T>(
  key: string, base: string, optional: readonly string[], run: (cols: string) => Promise<T>,
): Promise<T> {
  if (!missing.has(key)) {
    try {
      return await run(joined(base, optional));
    } catch (e) {
      if (!isMissingColumnError(e)) throw e;
      missing.add(key);
    }
  }
  return run(base);
}
