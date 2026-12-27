/* global __ENV, __ITER, __VU -- k6 sets them */
// The checks of a release, run by k6 inside the cluster (templates/release-check.yaml).
// MODE=preview: calls only the new version, a few times, and every answer must be right.
// MODE=live: steady traffic to the version that users have, for SECONDS.
// It calls each service the way its real callers do. It only reads, or sends what must be refused, so it leaves
// nothing behind in the databases.
import http from "k6/http";
import crypto from "k6/crypto";
import encoding from "k6/encoding";
import { check, sleep } from "k6";

const { MODE, SERVICE } = __ENV;
const live = MODE === "live";
const PORTS = {
  gateway: 3000, "user-service": 3001, "complaint-service": 3002, "admin-service": 3003,
  "notification-service": 3004, "media-service": 3005, web: 5173,
};
const BASE = `http://${SERVICE}${live ? "" : "-preview"}:${PORTS[SERVICE]}`;

function sign(claims, secret) {
  const now = Math.floor(Date.now() / 1000);
  const part = (value) => encoding.b64encode(JSON.stringify(value), "rawurl");
  const body = `${part({ alg: "HS256", typ: "JWT" })}.${part({ ...claims, iat: now, exp: now + 60 })}`;
  return `${body}.${crypto.hmac("sha256", secret, body, "base64rawurl")}`;
}

function uuid() {
  const hex = crypto.md5(crypto.randomBytes(16), "hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
}

const asUser = (role) => (user) => ({
  "x-internal-service": sign({ iss: "gateway", aud: "civicpulse-internal" }, __ENV.INTERNAL_AUTH_SECRET),
  "x-user-id": user, "x-user-role": role, "x-user-email": "release-check@civicpulse.local",
});
const signedIn = (role) => (user) => ({
  authorization: `Bearer ${sign({ sub: user, role, email: "release-check@civicpulse.local", jti: uuid() }, __ENV.JWT_SECRET)}`,
});
const nobody = () => ({});
const isList = (r) => Array.isArray(r.json()) || Array.isArray(r.json("data"));
const COMPLAINTS = "/api/v1/complaints";

// [what, headers, path, expected status, check of the answer, body to post]
const CHECKS = {
  "user-service": [
    ["unknown login", asUser("CITIZEN"), "/api/v1/users/login", 401, null, { email: "nobody@civicpulse.local", password: "not-the-password" }],
    ["unknown profile", asUser("ADMIN"), () => `/api/v1/users/${uuid()}/profile`, 404],
  ],
  "complaint-service": [
    ["list", asUser("CITIZEN"), COMPLAINTS, 200, isList],
    ["unknown complaint", asUser("CITIZEN"), () => `${COMPLAINTS}/${uuid()}`, 404],
    ["empty complaint", asUser("CITIZEN"), COMPLAINTS, 400, null, {}],
    ["no service token", nobody, COMPLAINTS, 403],
  ],
  "admin-service": [
    ["summary", asUser("ADMIN"), "/api/v1/admin/dashboard/summary", 200, (r) => typeof r.json() === "object"],
    ["departments", asUser("ADMIN"), "/api/v1/admin/departments", 200, isList],
    ["not for citizens", asUser("CITIZEN"), "/api/v1/admin/departments", 403],
  ],
  "notification-service": [
    ["mine", asUser("CITIZEN"), "/api/v1/notifications/me", 200, isList],
    ["no service token", nobody, "/api/v1/notifications/me", 403],
  ],
  "media-service": [
    ["empty upload", asUser("CITIZEN"), "/api/v1/media/uploads", 400, null, {}],
    ["unknown upload", asUser("CITIZEN"), () => `/api/v1/media/uploads/${uuid()}/confirm`, 404, null, {}],
  ],
  gateway: [
    ["complaints", signedIn("CITIZEN"), COMPLAINTS, 200, isList],
    ["notifications", signedIn("CITIZEN"), "/api/v1/notifications/me", 200, isList],
    ["summary", signedIn("ADMIN"), "/api/v1/admin/dashboard/summary", 200],
    ["not for citizens", signedIn("CITIZEN"), "/api/v1/admin/departments", 403],
    ["signed out", nobody, COMPLAINTS, 401],
  ],
  web: [
    ["page", nobody, "/", 200, (r) => r.body.includes('id="root"')],
    ["page of the app", nobody, "/complaints", 200, (r) => r.body.includes('id="root"')],
    ["gateway behind it", nobody, COMPLAINTS, 401],
  ],
}[SERVICE];

export const options = {
  scenarios: {
    release: live
      ? { executor: "constant-arrival-rate", rate: 10, duration: `${__ENV.SECONDS}s`, preAllocatedVUs: 5, maxVUs: 20 }
      : { executor: "per-vu-iterations", vus: 2, iterations: CHECKS.length * 5, maxDuration: "60s" },
  },
  thresholds: { checks: [live ? { threshold: `rate>=${1 - Number(__ENV.MAX_ERROR_RATE)}`, abortOnFail: true, delayAbortEval: "10s" } : "rate==1"] },
  discardResponseBodies: false,
};

// A new pod is let through the network rules about a second after it started. No answer after 30 s is a failure
export function setup() {
  for (let i = 0; i < 30; i += 1) {
    if (http.get(BASE, { timeout: "2s" }).status !== 0) return;
    sleep(1);
  }
  throw new Error(`cannot connect to ${BASE}`);
}

export default function () {
  const [what, headers, path, status, right, body] = CHECKS[(__ITER + __VU) % CHECKS.length];
  // A new user each time: the gateway allows 100 requests a minute for one
  const params = { headers: { ...headers(uuid()), "content-type": "application/json" }, timeout: "10s", tags: { name: what } };
  const url = BASE + (typeof path === "function" ? path() : path);
  const answer = body ? http.post(url, JSON.stringify(body), params) : http.get(url, params);
  const ok = check(answer, { [what]: (r) => r.status === status && (!right || right(r)) });
  if (!ok) console.error(`${what}: expected ${status}, got ${answer.status} ${answer.error}`);
}
