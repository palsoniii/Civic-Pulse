import { resetDemo } from './setup';

const { name, label, commit } = __VERSION__;
const colour = name === 'Blue' ? 'bg-blue-700' : 'bg-green-700';
const action = 'rounded underline underline-offset-2 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-white';

/** In place of apps/web/src/components/layout/DemoBanner.tsx */
export function DemoBanner() {
  return (
    <div role="region" aria-label="Demo" className="flex shrink-0 flex-wrap items-center justify-center gap-x-4 gap-y-1 bg-gray-800 px-4 py-1.5 text-xs text-gray-200">
      <span className={`rounded-full px-2 py-0.5 font-semibold text-white ${colour}`} title={`Built from commit ${commit}`}>
        {name} · {label}
      </span>
      <span>Demo with sample data. What you change stays in this browser.</span>
      <a href="/" className={action}>Start page</a>
      <a href="https://github.com/palsoniii/Civic-Pulse" target="_blank" rel="noreferrer" className={action}>Code</a>
      <button type="button" onClick={resetDemo} className={action}>Reset demo</button>
    </div>
  );
}
