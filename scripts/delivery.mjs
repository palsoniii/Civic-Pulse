// Decides which services a commit on main releases, and writes them to the branch "deploy", which Argo CD follows.
//   node scripts/delivery.mjs plan          prints the services that need a new image, as JSON
//   node scripts/delivery.mjs write <dir>   commits the release to <dir>, a checkout of the branch deploy
//   node scripts/delivery.mjs version <service>
// A version is the hash of everything that goes into the image. So a service is released when its own code changed, also
// if the run before failed, and the same code is never built twice.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";

const SERVICES = ["user-service", "notification-service", "media-service", "complaint-service", "admin-service", "gateway", "web"];
const REPOSITORY = process.env.GITHUB_REPOSITORY ?? "palsoniii/Civic-Pulse";
const IMAGES = "infra/kubernetes/chart/images.yaml";
const HEADER = readFileSync(IMAGES, "utf8").split("\n").filter((line) => line.startsWith("#")).join("\n");
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1e8 }).trim();
const name = (service) => `ghcr.io/${REPOSITORY.toLowerCase()}/${service}`;

function version(service) {
  const inputs = [".dockerignore", "package.json", "package-lock.json", `apps/${service}`,
    ...(service === "web" ? ["infra/docker/web.Dockerfile", "infra/docker/nginx"] : ["infra/docker/service.Dockerfile", "tsconfig.json", "turbo.json", "packages"])];
  return createHash("sha256").update(git("ls-tree", "-r", "HEAD", "--", ...inputs)).digest("hex").slice(0, 12);
}

/** The digest of an image that this workflow signed on main, or undefined. Everything else counts as not there. */
function signed(service, tag) {
  try {
    const out = execFileSync("cosign", ["verify", "--output", "json",
      "--certificate-oidc-issuer", "https://token.actions.githubusercontent.com",
      "--certificate-identity", `https://github.com/${REPOSITORY}/.github/workflows/ci.yml@refs/heads/main`, `${name(service)}:${tag}`],
    { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    return JSON.parse(out)[0].critical.image["docker-manifest-digest"];
  } catch (error) {
    if (error.code === "ENOENT") throw error; // no cosign: that is no answer
    console.error(`${service}:${tag} has no valid signature`);
  }
}

const deployed = (text, service) => new RegExp(`^  ${service}: (.*)$`, "m").exec(text)?.[1];

/** Services whose code is not the one that runs. Without those that somebody rolled back: they wait for new code. */
function changed(text, deployGit) {
  return SERVICES.map((service) => ({ service, version: version(service) })).filter(({ service, version: v }) => {
    if (deployed(text, service)?.startsWith(`${name(service)}:${v}@`)) return false;
    const last = deployGit("log", "-1", "--format=%s", `-S${name(service)}:${v}@`, "--", IMAGES);
    if (!last.startsWith("Revert ")) return true;
    console.error(`${service}: ${v} was rolled back, and is not released again before its code changes`);
    return false;
  });
}

function plan() {
  let text = "";
  try { text = git("show", `origin/deploy:${IMAGES}`); } catch { /* the first release */ }
  const history = (...args) => (text ? git(args[0], "origin/deploy", ...args.slice(1)) : "");
  const build = changed(text, history).filter(({ service, version: v }) => process.env.PUBLISH !== "true" || !signed(service, v));
  console.log(JSON.stringify(build));
}

function write(dir) {
  const inDir = (...args) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
  const source = git("rev-parse", "HEAD");
  const commit = (message) => {
    inDir("add", "-A");
    if (inDir("status", "--porcelain")) inDir("commit", "-q", "-m", message, "-m", `Source: ${source}`);
  };
  const file = `${dir}/${IMAGES}`;
  const first = !existsSync(file);
  let text = first ? `${HEADER}\nimages:\n` : readFileSync(file, "utf8");
  if (!first) {
    const before = /^Source: (\w+)$/m.exec(inDir("log", "-1", "--format=%B", "--grep=^Source: "))[1];
    try { git("merge-base", "--is-ancestor", before, source); } catch {
      console.log(`Nothing to do: the newer commit ${before} is released already`); // an old run, started again
      return;
    }
  }
  const releases = changed(text, (...args) => (first ? "" : inDir(...args))).map((r) => ({ ...r, digest: signed(r.service, r.version) }));
  for (const { service, version: v, digest } of releases) {
    if (!digest) throw new Error(`${service}:${v} is not signed by this pipeline, so nothing is released`);
  }

  // The chart as it is on main, with the versions that run now
  for (const path of ["infra/kubernetes/chart", "infra/observability"]) {
    rmSync(`${dir}/${path}`, { recursive: true, force: true });
    cpSync(path, `${dir}/${path}`, { recursive: true, verbatimSymlinks: true });
  }
  writeFileSync(file, text);
  if (!first) commit("Settings from main");
  // One commit for each service, so that one can be reverted without the others
  for (const { service, version: v, digest } of releases) {
    const line = `  ${service}: ${name(service)}:${v}@${digest}`;
    text = deployed(text, service) ? text.replace(new RegExp(`^  ${service}: .*$`, "m"), line) : `${text}${line}\n`;
    writeFileSync(file, text);
    if (!first) commit(`Release ${service} ${v}`);
    console.log(`${service} ${v}`);
  }
  if (first) commit("First release");
}

const [command, argument] = process.argv.slice(2);
if (command === "plan") plan();
else if (command === "write" && argument) write(argument);
else if (command === "version" && SERVICES.includes(argument)) console.log(version(argument));
else { console.error("plan | write <dir> | version <service>"); process.exit(1); }
