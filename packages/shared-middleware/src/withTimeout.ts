const CHECK_TIMEOUT_MS = 2000;

export function withTimeout(check: () => PromiseLike<unknown>): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no answer in ${CHECK_TIMEOUT_MS} ms`)), CHECK_TIMEOUT_MS);
    Promise.resolve(check()).then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
