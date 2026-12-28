import type { ReactNode } from 'react';
import { CODE } from './Console';

const services = ['Users', 'Complaints', 'Admin', 'Notifications', 'Photos'];

/** The first diagram of the README, in short */
function Architecture() {
  const box = 'fill-white stroke-gray-400';
  return (
    <svg viewBox="0 0 860 310" role="img" aria-labelledby="architecture" className="w-full rounded-xl border border-gray-200 bg-gray-50 p-2 text-[13px]">
      <title id="architecture">
        A browser talks to the gateway. The gateway talks to five services: users, complaints, admin, notifications and photos.
        Each has its own database and its own worker. The workers pass events on through Redis Streams. Photos are kept in a separate storage.
      </title>
      <defs>
        <marker id="tip" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
          <path d="M0 0L8 4L0 8z" className="fill-gray-500" />
        </marker>
      </defs>
      <g textAnchor="middle" className="fill-gray-900">
        <rect x="340" y="8" width="180" height="32" rx="8" className={box} />
        <text x="430" y="29">Browser, through nginx</text>
        <path d="M430 40v22" className="stroke-gray-500" markerEnd="url(#tip)" />
        <rect x="280" y="64" width="300" height="36" rx="8" className="fill-primary-50 stroke-primary-700" />
        <text x="430" y="87" className="font-semibold">API gateway: who are you, may you?</text>
        {services.map((name, i) => {
          const x = 90 + i * 170;
          return (
            <g key={name}>
              <path d={`M430 100L${x} 132`} className="stroke-gray-500" markerEnd="url(#tip)" />
              <rect x={x - 72} y="134" width="144" height="34" rx="8" className={box} />
              <text x={x} y="156" className="font-semibold">{name}</text>
              <path d={`M${x} 168v14`} className="stroke-gray-500" />
              <rect x={x - 72} y="182" width="68" height="40" rx="8" className={box} />
              <text x={x - 38} y="206" className="text-[12px]">{name === 'Photos' ? 'DB + S3' : 'Postgres'}</text>
              <rect x={x + 4} y="182" width="68" height="40" rx="8" className={box} />
              <text x={x + 38} y="206" className="text-[12px]">Worker</text>
              <path d={`M${x + 38} 222v38`} className="stroke-gray-500" markerStart="url(#tip)" markerEnd="url(#tip)" />
            </g>
          );
        })}
        <rect x="18" y="264" width="824" height="38" rx="8" className="fill-amber-50 stroke-amber-600" />
        <text x="430" y="288"><tspan className="font-semibold">Redis Streams:</tspan> filed, assigned, status changed, photo ready</text>
      </g>
    </svg>
  );
}

const facts: [string, ReactNode][] = [
  ['Services', 'A gateway and five Node.js services, each with its own Postgres database and its own worker.'],
  ['Event queue', 'A change and its event are saved together, then go through Redis Streams. Events are retried, and take effect once.'],
  ['Pipeline', 'GitHub Actions tests, scans, builds and signs the images. Argo CD reads from Git what should run.'],
  ['Monitoring', 'Prometheus, Grafana and Jaeger. A release that goes wrong is taken back by the same measurements.'],
];

export function System() {
  return (
    <div className="border-t border-gray-200 bg-white text-gray-900">
      <div id="system" className="mx-auto max-w-6xl space-y-10 px-6 py-10">
        <section aria-labelledby="real">
          <h2 id="real" className="text-xl font-bold">The real system</h2>
          <p className="mt-1 max-w-3xl text-sm text-gray-600">
            It is in the code, and every change is tested in CI on a throwaway Kubernetes cluster. It is not running on this site.
          </p>
          <div className="mt-4 grid items-start gap-6 lg:grid-cols-5">
            <div className="lg:col-span-3"><Architecture /></div>
            <dl className="space-y-3 text-sm lg:col-span-2">
              {facts.map(([name, text]) => (
                <div key={name}>
                  <dt className="font-semibold">{name}</dt>
                  <dd className="text-gray-700">{text}</dd>
                </div>
              ))}
            </dl>
          </div>
        </section>

        <section aria-labelledby="recordings">
          <h2 id="recordings" className="text-xl font-bold">Two real releases on Kubernetes, recorded</h2>
          <p className="mt-1 max-w-3xl text-sm text-gray-600">
            Measured on a local cluster on a laptop, with 10 requests a second from made-up visitors.
          </p>
          <div className="mt-4 grid gap-6 lg:grid-cols-2">
            <figure>
              <img src="/release-good.gif" width="860" height="300" loading="lazy" className="h-auto w-full rounded-lg border border-gray-200" alt="Recording: the new version starts, is tested, gets all users, and is watched" />
              <figcaption className="mt-2 text-sm"><strong>A good release: 0 of 4,296 requests failed.</strong> Three services, one with a database change. Shown five times as fast.</figcaption>
            </figure>
            <figure>
              <img src="/release-rollback.gif" width="860" height="300" loading="lazy" className="h-auto w-full rounded-lg border border-gray-200" alt="Recording: errors after the switch, the check fails, users go back to the old version" />
              <figcaption className="mt-2 text-sm"><strong>A bad release: rolled back after 20 seconds.</strong> The test before the switch did not open the broken page. 33 of 736 requests failed.</figcaption>
            </figure>
          </div>
        </section>

        <section aria-labelledby="differs">
          <h2 id="differs" className="text-xl font-bold">How this demo differs from the real system</h2>
          <ul className="mt-2 max-w-4xl list-disc space-y-1 pl-5 text-sm text-gray-700">
            <li>The web app is the real one, but a small program in your browser answers it, with the same rules. There is no database, and nobody else sees your changes.</li>
            <li>The router here is one function on Vercel that picks a version for every request and answers for it. It plays the part of Argo Rollouts and is not the project's API gateway, which is a separate service in the code.</li>
            <li>The real cluster switches everyone at once, after a test (blue-green). Canary is only shown here. The limit is the same: more than 2% errors and the release is taken back.</li>
          </ul>
        </section>

        <nav aria-label="Source" className="flex flex-wrap gap-x-6 gap-y-2 border-t border-gray-200 pt-6 text-sm font-medium text-primary-700">
          <a className="hover:underline" href={CODE}>Code on GitHub</a>
          <a className="hover:underline" href={`${CODE}/actions/workflows/ci.yml`}>CI runs</a>
          <a className="hover:underline" href={`${CODE}/tree/main/docs/adr`}>Decision records</a>
          <a className="hover:underline" href={`${CODE}#readme`}>README</a>
        </nav>
      </div>
    </div>
  );
}
