import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const user = { id: "u1", email: "a@b.co", role: "CITIZEN" as const };
let refreshes = 0;
let refreshStatus = 200;
let alreadyUsed = 0; // how many refreshes to refuse because another page load used the token first
let validToken = "new";
const server = http.createServer((req, res) => {
  const reply = (status: number, body: unknown) =>
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  if (req.url!.endsWith("/users/refresh")) {
    refreshes += 1;
    if (alreadyUsed-- > 0) { reply(401, { code: 'TOKEN_ROTATED' }); return; }
    setTimeout(() => reply(refreshStatus, refreshStatus === 200 ? { accessToken: "new", user } : { code: "X" }), 20);
    return;
  }
  reply(req.headers.authorization === `Bearer ${validToken}` ? 200 : 401, {});
});

const storage = new Map<string, string>();
const location = { href: "" };
let origin = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
  // The app calls its own origin, which only a browser knows
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  vi.stubGlobal("Request", class extends Request {
    constructor(url: string, init?: RequestInit) { super(new URL(url, origin), init); }
  });
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  });
  vi.stubGlobal("window", { location, localStorage });
});
afterAll(() => { server.close(); });
beforeEach(() => { vi.resetModules(); storage.clear(); location.href = ""; refreshes = 0; refreshStatus = 200; alreadyUsed = 0; validToken = "new"; });

const load = async () => {
  const client = await import("@/api/client");
  client.default.defaults.baseURL = origin + client.default.defaults.baseURL;
  return { store: (await import("@/stores/auth.store")).useAuthStore, client };
};

it("never writes the access token to browser storage (S-08)", async () => {
  const { store } = await load();
  store.getState().setAuth(user, "secret-token");
  expect([...storage.values()].join()).not.toContain("secret-token");
});

it("restores the session on load, once, however often it is asked", async () => {
  storage.set("civic-auth", '{"state":{"accessToken":"left by an older version"}}');
  const { store, client } = await load();
  await Promise.all([client.restoreSession(), client.restoreSession()]);
  expect(store.getState()).toMatchObject({ user, accessToken: "new", isAuthenticated: true, isRestoring: false });
  expect(refreshes).toBe(1);
  expect(storage.has("civic-auth")).toBe(false);
});

it("survives a page load that lost the race for the refresh token", async () => {
  alreadyUsed = 1;
  const { store, client } = await load();
  await client.restoreSession();
  expect(store.getState().isAuthenticated).toBe(true);
  expect(refreshes).toBe(2);
});

it("gives up after one retry", async () => {
  alreadyUsed = 9;
  const { store, client } = await load();
  await client.restoreSession();
  expect(store.getState().isAuthenticated).toBe(false);
  expect(refreshes).toBe(2);
});

it("ends up signed out when there is no session to restore", async () => {
  refreshStatus = 401;
  const { store, client } = await load();
  await client.restoreSession();
  expect(store.getState()).toMatchObject({ user: null, isAuthenticated: false, isRestoring: false });
});

it("refreshes once for several expired requests, then retries them", async () => {
  const { store, client } = await load();
  store.getState().setAuth(user, "old");
  const results = await Promise.all([1, 2, 3].map(() => client.default.get("/complaints")));
  expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
  expect(refreshes).toBe(1);
});

it.each([[401, false], [503, true]])("when refresh answers %i, stays signed in: %s", async (status, staysSignedIn) => {
  refreshStatus = status;
  const { store, client } = await load();
  store.getState().setAuth(user, "old");
  await expect(client.default.get("/complaints")).rejects.toThrow();
  expect(store.getState().isAuthenticated).toBe(staysSignedIn);
  expect(location.href).toBe(staysSignedIn ? "" : "/login");
});

it("clears cached data when the user signs out (S-12)", async () => {
  const { store } = await load();
  const { queryClient } = await import("@/queryClient");
  store.getState().setAuth(user, "new");
  queryClient.setQueryData(["complaints", "mine"], ["private"]);
  store.getState().clearAuth();
  expect(queryClient.getQueryData(["complaints", "mine"])).toBeUndefined();
});

it("signs out when another tab does", async () => {
  const { store } = await load();
  store.getState().setAuth(user, "token");
  const otherTab = new BroadcastChannel("civic-auth");
  otherTab.postMessage("signed-out");
  await expect.poll(() => store.getState().isAuthenticated).toBe(false);
  otherTab.close();
});

it("never shows or repeats anything of the previous user when the session is someone else's now", async () => {
  const { store, client } = await load();
  const { queryClient } = await import("@/queryClient");
  store.getState().setAuth({ ...user, id: "previous" }, "expired");
  queryClient.setQueryData(["complaints"], ["private"]);
  await expect(client.default.post("/complaints", {})).rejects.toBeDefined();
  expect(store.getState().user?.id).toBe("u1");
  expect(queryClient.getQueryData(["complaints"])).toBeUndefined();
});
