/* global __ENV, __ITER, __VU -- k6 sets them */
// Steady traffic as real visitors make it, through the public address. Run by test-releases.mjs with k6.
// Every request that gets another answer than it should is printed and counted.
import http from "k6/http";
import { check, sleep } from "k6";

const WEB = __ENV.WEB;
const HOST = { Host: "civicpulse.localhost" };
const USERS = 12;
const json = { ...HOST, "content-type": "application/json" };

export const options = {
  scenarios: { visitors: { executor: "constant-arrival-rate", rate: 10, duration: __ENV.DURATION, preAllocatedVUs: 10, maxVUs: 60, gracefulStop: "20s" } },
  setupTimeout: "120s",
};

export function setup() {
  return Array.from({ length: USERS }, (_, i) => {
    const user = { email: `visitor-${__ENV.RUN}-${i}@example.com`, password: "made-up-password" };
    const answer = http.post(`${WEB}/api/v1/users/register`, JSON.stringify(user), { headers: json });
    if (answer.status !== 201) throw new Error(`cannot register: ${answer.status} ${answer.body}`);
    sleep(0.2);
    return user;
  });
}

const sessions = {};
function token(user) {
  const known = sessions[user.email];
  if (known && known.until > Date.now()) return known.token;
  const answer = http.post(`${WEB}/api/v1/users/login`, JSON.stringify(user), { headers: json, tags: { name: "login" } });
  if (!check(answer, { login: (r) => r.status === 200 })) { console.error(`${new Date().toISOString()} login: ${answer.status} ${answer.error}`); return null; }
  sessions[user.email] = { token: answer.json("accessToken"), until: Date.now() + 12 * 60_000 };
  return sessions[user.email].token;
}

let last = null;
export default function (users) {
  // Each virtual visitor keeps one account, so nobody signs in more often than a person would
  const headers = { ...json };
  const step = __ITER % 6;
  const get = (path) => http.get(WEB + path, { headers, timeout: "15s", tags: { name: path.replace(/[0-9a-f-]{36}/, ":id") } });
  if (step === 0) return expect(get("/"), "page", 200);
  const session = token(users[__VU % USERS]);
  if (!session) return;
  headers.authorization = `Bearer ${session}`;
  if (step === 1) {
    const complaint = { category: "POTHOLE", description: "Made up, for a release test", lat: 1, lng: 1 };
    const answer = http.post(`${WEB}/api/v1/complaints`, JSON.stringify(complaint), { headers, timeout: "15s", tags: { name: "file a complaint" } });
    if (expect(answer, "file a complaint", 201)) last = answer.json("id");
  } else if (step === 2 && last) expect(get(`/api/v1/complaints/${last}`), "one complaint", 200);
  else if (step === 3) expect(get("/api/v1/complaints/my"), "my complaints", 200);
  else if (step === 4) expect(get("/api/v1/notifications/me"), "notifications", 200);
  else expect(get("/api/v1/complaints"), "all complaints", 200);
}

function expect(answer, what, status) {
  const ok = check(answer, { [what]: (r) => r.status === status });
  if (!ok) console.error(`${new Date().toISOString()} ${what}: ${answer.status} ${answer.error}`);
  return ok;
}
