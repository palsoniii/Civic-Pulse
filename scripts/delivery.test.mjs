// node --test scripts/delivery.test.mjs
// Runs scripts/delivery.mjs in a throwaway repository, with a fake cosign that has "signed" whatever is in signed.txt.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { after, test } from "node:test";

const source = new URL("..", import.meta.url).pathname;
const root = mkdtempSync(`${tmpdir()}/delivery-`);
after(() => rmSync(root, { recursive: true }));
const main = `${root}/main`;
const deploy = `${root}/deploy`;
const env = { ...process.env, PATH: `${root}/bin:${process.env.PATH}`, GITHUB_REPOSITORY: "Someone/App", PUBLISH: "true",
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@localhost", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@localhost" };
const run = (cmd, ...args) => execFileSync(cmd, args, { cwd: main, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const git = (dir, ...args) => run("git", "-C", dir, ...args);

mkdirSync(`${root}/bin`);
writeFileSync(`${root}/bin/cosign`, `#!/bin/sh
for ref; do :; done
grep -qx "$ref" ${root}/signed.txt || exit 1
printf '[{"critical":{"image":{"docker-manifest-digest":"sha256:%s"}}}]' "$(printf %s "$ref" | git hash-object --stdin)"
`);
chmodSync(`${root}/bin/cosign`, 0o755);
writeFileSync(`${root}/signed.txt`, "");

mkdirSync(main);
for (const path of ["scripts/delivery.mjs", "infra", "package.json", "package-lock.json", "tsconfig.json", "turbo.json", ".dockerignore"]) {
  cpSync(source + path, `${main}/${path}`, { recursive: true, verbatimSymlinks: true });
}
const SERVICES = ["user-service", "notification-service", "media-service", "complaint-service", "admin-service", "gateway", "web"];
for (const dir of [...SERVICES.map((s) => `apps/${s}`), "packages/shared"]) {
  mkdirSync(`${main}/${dir}`, { recursive: true });
  writeFileSync(`${main}/${dir}/code.ts`, dir);
}
run("git", "init", "-q", "-b", "main");
git(main, "add", "-A"); git(main, "commit", "-qm", "start");

const plan = () => JSON.parse(run("node", "scripts/delivery.mjs", "plan"));
const names = () => plan().map((p) => p.service);
const sign = (list) => { for (const { service, version } of list) appendFileSync(`${root}/signed.txt`, `ghcr.io/someone/app/${service}:${version}\n`); };
const write = () => run("node", "scripts/delivery.mjs", "write", deploy);
const publish = () => { git(deploy, "push", "-q", main, "HEAD:refs/heads/deploy"); git(main, "update-ref", "refs/remotes/origin/deploy", "refs/heads/deploy"); };
const running = (service) => new RegExp(`${service}:(\\w+)@`).exec(readFileSync(`${deploy}/infra/kubernetes/chart/images.yaml`, "utf8"))[1];
const log = () => git(deploy, "log", "--format=%s").split("\n");
const change = (path, text) => { writeFileSync(`${main}/${path}`, text); git(main, "add", "-A"); git(main, "commit", "-qm", `change ${path}`); };
const deliver = () => { sign(plan()); write(); publish(); };

test("the first release has every service in one commit, and the files of the chart", () => {
  mkdirSync(deploy); git(deploy, "init", "-q", "-b", "deploy");
  assert.deepEqual(names(), SERVICES);
  assert.throws(write, /not signed/);
  deliver();
  assert.deepEqual(log(), ["First release"]);
  assert.ok(lstatSync(`${deploy}/infra/kubernetes/chart/files/alerts.yml`).isSymbolicLink());
  assert.ok(existsSync(`${deploy}/infra/kubernetes/chart/files/alerts.yml`));
});

test("nothing changed: no build and no commit, so the pipeline cannot start itself again", () => {
  assert.deepEqual(names(), []);
  write();
  assert.equal(log().length, 1);
});

test("a change that is in no image releases nothing", () => {
  change("README.md", "hello");
  assert.deepEqual(names(), []);
  write();
  assert.equal(log().length, 1);
});

test("one service changed: only that one. A shared package: every service that has it, each in its own commit", () => {
  change("apps/gateway/code.ts", "new");
  assert.deepEqual(names(), ["gateway"]);
  deliver();
  assert.equal(log().length, 2);
  change("packages/shared/code.ts", "new");
  assert.deepEqual(names(), SERVICES.filter((s) => s !== "web"));
  deliver();
  assert.equal(log().length, 8);
});

test("a build that failed is done by the next run", () => {
  change("apps/web/code.ts", "new");
  change("README.md", "hello again"); // no run for the commit before
  assert.deepEqual(names(), ["web"]);
  sign(plan());
  assert.deepEqual(names(), []); // published, but not released yet
  write(); publish();
  assert.match(log()[0], /^Release web/);
});

test("settings change without a new version", () => {
  const before = running("web");
  change("infra/kubernetes/chart/values-local.yaml", "webUrl: http://other\n");
  assert.deepEqual(names(), []);
  write(); publish();
  assert.equal(log()[0], "Settings from main");
  assert.equal(running("web"), before);
});

test("a release that was reverted stays away until the code changes, and other services go on", () => {
  const good = running("complaint-service");
  change("apps/complaint-service/code.ts", "bad");
  deliver();
  const bad = running("complaint-service");
  git(deploy, "revert", "--no-edit", "HEAD"); publish();
  assert.equal(running("complaint-service"), good);
  change("apps/user-service/code.ts", "fine");
  assert.deepEqual(names(), ["user-service"]);
  deliver();
  assert.equal(running("complaint-service"), good);
  // The same version again, when somebody decides that it was good after all
  git(deploy, "revert", "--no-edit", git(deploy, "log", "-1", "--format=%H", "--grep=^Revert")); publish();
  assert.equal(running("complaint-service"), bad);
  assert.deepEqual(names(), []);
});

test("reverting the code goes back to the old image, without building it again", () => {
  const bad = running("complaint-service");
  change("apps/complaint-service/code.ts", "apps/complaint-service"); // as at the start
  assert.deepEqual(names(), []);
  write(); publish();
  assert.notEqual(running("complaint-service"), bad);
  assert.match(log()[0], /^Release complaint-service/);
});

test("an old run that is started again changes nothing", () => {
  const before = log().length;
  const newest = git(main, "rev-parse", "HEAD");
  git(main, "checkout", "-q", "HEAD~3");
  assert.match(write(), /released already/);
  assert.equal(log().length, before);
  git(main, "checkout", "-q", newest);
});
