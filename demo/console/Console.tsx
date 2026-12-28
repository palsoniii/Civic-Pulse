import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  afterTest, can, giveUp, isBad, note, press, start, status, STEPS,
  type Mode, type Release, type Step, type Tally, type Version,
} from './release';
import { send, watch } from './traffic';

export const CODE = 'https://github.com/palsoniii/Civic-Pulse';
const KEY = 'civicpulse-console';

function restore(): Release {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Release | null;
    if (saved && STEPS[saved.mode] && saved.green !== 'broken') return saved;
  } catch {
    // Storage is blocked or damaged: this visit starts new
  }
  return start();
}

type Built = Record<Version, { label: string; commit: string } | 'loading' | 'missing'>;

export function Console() {
  const [release, setRelease] = useState(restore);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [built, setBuilt] = useState<Built>({ blue: 'loading', green: 'loading' });
  const running = useRef(false);
  const { mode, green, split, measured, log } = release;

  useEffect(() => {
    if (busy) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(release));
    } catch {
      // Then it lasts until the page is closed
    }
  }, [release, busy]);

  useEffect(() => {
    for (const version of ['blue', 'green'] as const) {
      fetch(`/${version}/version.json`)
        .then(async (response) => (response.ok ? await response.json() : 'missing'))
        .catch(() => 'missing')
        .then((found) => setBuilt((all) => ({ ...all, [version]: found })));
    }
  }, []);

  const measure = (tally: Tally) => setRelease((now) => ({ ...now, measured: tally }));

  /** One thing at a time. A press during another one does nothing */
  const run = async (task: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setProblem(undefined);
    try {
      await task();
    } catch {
      setProblem('The router did not answer. Wait a minute, then try again.');
      setRelease((now) => (now.green === 'broken' ? press('rollback', now) : now));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };

  const test = async (current: Release) => {
    // Straight to Green, before anyone else gets there
    const next = afterTest(current, await send(10, 100, () => undefined, '/dashboard'));
    setRelease(next);
    return next;
  };

  const onStep = (step: Step) => {
    if (!can(step, release)) return;
    if (step === 'test') void run(async () => void (await test(release)));
    else if (!running.current) {
      setProblem(undefined);
      setRelease(press(step, release));
    }
  };

  const sendVisitors = () =>
    run(async () => {
      const tally = await send(100, split, measure);
      const text = `100 visitors: Blue answered ${tally.blue}, Green ${tally.green}. ${tally.failed} failed`;
      setRelease((now) => note({ ...now, measured: tally }, text));
    });

  const releaseBroken = () =>
    run(async () => {
      let current: Release = { ...start(mode), log };
      if (mode === 'canary') current = press('10', current, true);
      else {
        current = press('release', current, true);
        setRelease(current);
        current = press('switch', await test(current), true);
      }
      setRelease(current);
      const { tally, seconds } = await watch(current, measure);
      setRelease(isBad(tally) ? giveUp(current, tally, seconds) : note(press('rollback', current), 'Too few errors to notice in 20 seconds'));
    });

  const now = status(release);
  const failing = green !== 'off' && !!now.bad;

  return (
    <main className="mx-auto max-w-6xl px-6 pb-6 pt-5">
      <h1 className="text-2xl font-bold sm:text-3xl">Report a problem in your city. See it get fixed.</h1>
      <p className="mt-1.5 max-w-4xl text-gray-600">
        CivicPulse is where citizens report potholes, leaks and broken lights, and the city assigns and fixes them. This is its real
        web app with sample data. The services and the Kubernetes cluster behind it do not run on this site.
      </p>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <VersionCard version="blue" built={built.blue} share={100 - split} title="The old version" preview={<Coordinates />}>
          To say where a problem is, you type its latitude and longitude.
        </VersionCard>
        <VersionCard version="green" built={built.green} share={split} bad={failing} title="The new version" preview={<Map />}>
          Search for an address or click on the map.
        </VersionCard>
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <section aria-labelledby="release" className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm lg:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 id="release" className="font-semibold">Release console</h2>
            <fieldset className="flex rounded-lg border border-gray-300 text-sm">
              <legend className="sr-only">How to release</legend>
              {(['blue-green', 'canary'] as Mode[]).map((name) => (
                <label key={name} className={`relative cursor-pointer px-3 py-1 first-of-type:rounded-l-lg last-of-type:rounded-r-lg focus-within:outline focus-within:outline-[3px] focus-within:outline-offset-2 focus-within:outline-primary-700 ${mode === name ? 'bg-gray-800 font-medium text-white' : 'text-gray-700 hover:bg-gray-100'}`}>
                  <input
                    type="radio" name="mode" className="sr-only" checked={mode === name}
                    onChange={() => !running.current && setRelease({ ...start(name), log })}
                  />
                  {name === 'canary' ? 'Canary' : 'Blue-green'}
                </label>
              ))}
            </fieldset>
          </div>

          <p role="status" className={`mt-3 flex min-h-[3.25rem] items-center rounded-lg px-3 py-1.5 text-sm ${now.bad ? 'bg-danger-50 text-danger-700' : 'bg-gray-100 text-gray-800'}`}>
            {now.text}
          </p>

          <Bar label="Planned split" id="planned" blue={100 - split} green={split} unit="%" />
          <Bar
            label="Where visitors really went" id="actual" blue={measured?.blue ?? 0} green={measured?.green ?? 0} unit=""
            note={measured ? `${measured.failed} failed` : 'No visitors sent yet'}
          />

          <div className="mt-4 flex flex-wrap items-center gap-2" role="group" aria-label="Release steps">
            {STEPS[mode].map(({ step, label }) => (
              <Press key={step} off={busy || !can(step, release)} onPress={() => onStep(step)} primary={step !== 'rollback'}>
                {label}
              </Press>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2" role="group" aria-label="Try it out">
            <Press off={busy} onPress={() => void sendVisitors()}>Send 100 visitors</Press>
            <Press off={busy} onPress={() => void releaseBroken()} danger>Release a broken version</Press>
          </div>
          {problem && <p role="alert" className="mt-2 text-sm text-danger-700">{problem}</p>}
        </section>

        {/* As high as its neighbour, never higher: a long list scrolls */}
        <section aria-labelledby="log" className="relative min-h-[14rem] rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="absolute inset-0 flex flex-col p-4">
            <div className="flex items-center justify-between">
              <h2 id="log" className="font-semibold">What happened</h2>
              <button
                type="button" className="text-sm text-primary-700 hover:underline"
                onClick={() => !running.current && (setProblem(undefined), setRelease(start(mode)))}
              >
                Start again
              </button>
            </div>
            {log.length === 0 && <p className="mt-2 text-sm text-gray-600">Every step you take is listed here.</p>}
            <ol role="log" aria-live="polite" tabIndex={0} aria-labelledby="log" className="mt-2 flex-1 space-y-2 overflow-y-auto text-sm">
              {log.map(({ at, text }, i) => (
                <li key={log.length - i} className="flex gap-3">
                  <time className="shrink-0 tabular-nums text-gray-500">{at}</time>
                  <span>{text}</span>
                </li>
              ))}
            </ol>
          </div>
        </section>
      </div>
    </main>
  );
}

const colours = {
  blue: { name: 'Blue', dot: 'bg-blue-700', edge: 'border-t-blue-700', button: 'bg-blue-700 hover:bg-blue-800' },
  green: { name: 'Green', dot: 'bg-green-700', edge: 'border-t-green-700', button: 'bg-green-700 hover:bg-green-800' },
};

function VersionCard({ version, built, share, bad, title, preview, children }: {
  version: Version; built: Built[Version]; share: number; bad?: boolean; title: string; preview: ReactNode; children: ReactNode;
}) {
  const { name, edge, button } = colours[version];
  const health = built === 'loading' ? 'Checking…' : built === 'missing' ? 'Not reachable' : bad ? 'Failing' : 'Healthy';
  return (
    <article aria-label={name} className={`flex gap-4 rounded-xl border border-t-4 border-gray-200 bg-white p-4 shadow-sm ${edge}`}>
      <div className="flex flex-1 flex-col">
        <div className="flex flex-wrap items-baseline gap-x-3">
          <h2 className="text-lg font-bold">{name}</h2>
          <span className={`text-sm font-medium ${health === 'Healthy' ? 'text-green-700' : health === 'Checking…' ? 'text-gray-500' : 'text-danger-700'}`}>
            <span aria-hidden>{health === 'Healthy' ? '✓ ' : health === 'Checking…' ? '' : '✕ '}</span>{health}
          </span>
        </div>
        <p className="mt-1 flex-1 text-sm text-gray-700"><strong className="font-semibold">{title}{typeof built === 'object' && `, ${built.label}`}.</strong> {children}</p>
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1">
          <a href={`/${version}/`} className={`inline-flex h-10 items-center rounded-lg px-5 text-sm font-semibold text-white ${button}`}>
            Open {name}
          </a>
          <span className="text-sm text-gray-600">Gets {share}% of visitors</span>
        </div>
      </div>
      <div aria-hidden className="hidden w-40 shrink-0 self-center lg:block">{preview}</div>
    </article>
  );
}

/** How Blue asks for a place */
function Coordinates() {
  return (
    <div className="space-y-2 rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs text-gray-600">
      {[['Latitude', '19.0544'], ['Longitude', '72.8293']].map(([name, value]) => (
        <div key={name}>
          {name}
          <div className="mt-0.5 rounded border border-gray-300 bg-white px-2 py-1 tabular-nums text-gray-900">{value}</div>
        </div>
      ))}
    </div>
  );
}

/** How Green asks for it. Drawn, not a real map */
function Map() {
  return (
    <svg viewBox="0 0 160 112" className="w-full rounded-lg border border-gray-200">
      <rect width="160" height="112" className="fill-green-50" />
      <path d="M0 0h38c10 30-14 60 4 112H0z" className="fill-blue-100" />
      <path d="M50 0c6 40-8 70 6 112M40 40l120-14M46 82l114-10M104 0l10 112" className="fill-none stroke-white" strokeWidth="7" />
      <path d="M109 60c-8-11-13-16-13-24a13 13 0 0 1 26 0c0 8-5 13-13 24z" className="fill-red-600" />
      <circle cx="109" cy="36" r="4.5" className="fill-white" />
    </svg>
  );
}

function Bar({ label, id, blue, green, unit, note }: { label: string; id: string; blue: number; green: number; unit: string; note?: string }) {
  const total = blue + green;
  return (
    <div className="mt-3">
      <div className="flex justify-between text-sm">
        <span className="text-gray-600">{label}</span>
        <span className="tabular-nums" data-testid={id}>
          {total > 0 && <>Blue {blue}{unit} · Green {green}{unit}{note && ' · '}</>}{note}
        </span>
      </div>
      <div aria-hidden className="mt-1 flex h-3.5 gap-0.5 overflow-hidden rounded bg-gray-200">
        {(['blue', 'green'] as const).map((version) => {
          const value = version === 'blue' ? blue : green;
          return value > 0 && (
            <div key={version} className={`transition-[width] duration-300 motion-reduce:transition-none ${colours[version].dot}`} style={{ width: `${(value / total) * 100}%` }} />
          );
        })}
      </div>
    </div>
  );
}

/** Stays focusable while it is off, so that people on a keyboard do not lose their place */
function Press({ off, onPress, primary, danger, children }: {
  off: boolean; onPress: () => void; primary?: boolean; danger?: boolean; children: ReactNode;
}) {
  const look = off ? 'cursor-not-allowed border-gray-200 bg-gray-100 text-gray-500'
    : primary ? 'border-gray-800 bg-gray-800 text-white hover:bg-gray-700'
    : danger ? 'border-danger-600 bg-white text-danger-700 hover:bg-danger-50'
    : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-100';
  return (
    <button type="button" aria-disabled={off} onClick={() => !off && onPress()} className={`h-9 rounded-lg border px-3 text-sm font-medium ${look}`}>
      {children}
    </button>
  );
}
