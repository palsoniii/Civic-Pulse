/** The part of a Prisma client that the shared event code needs. Every service has its own generated client. */
export interface RawQueries {
  $executeRawUnsafe(query: string, ...values: unknown[]): PromiseLike<number>;
  $queryRawUnsafe<T>(query: string, ...values: unknown[]): PromiseLike<T>;
}

export interface Database<Tx extends RawQueries> extends RawQueries {
  $transaction<R>(run: (tx: Tx) => Promise<R>): Promise<R>;
}

export const HOUR_MS = 60 * 60 * 1000;
