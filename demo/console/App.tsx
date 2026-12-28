import { useEffect, useState } from 'react';
import { CODE, Console } from './Console';
import { System } from './System';

const here = () => (window.location.hash === '#system' ? 'system' : 'demo');
const tabs = [
  { id: 'demo', href: '#', label: 'Demo' },
  { id: 'system', href: '#system', label: 'The real system' },
];

export function App() {
  const [tab, setTab] = useState(here);
  useEffect(() => {
    const change = () => {
      setTab(here());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', change);
    return () => window.removeEventListener('hashchange', change);
  }, []);

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <header className="border-b border-gray-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-8 px-6 text-sm">
          <span className="flex items-center gap-2 py-2.5 text-base font-bold">
            <span aria-hidden className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary-700 text-xs text-white">CP</span>
            CivicPulse
          </span>
          <nav aria-label="Main" className="flex flex-1 items-center gap-6 font-medium">
            {tabs.map(({ id, href, label }) => (
              <a
                key={id} href={href} aria-current={tab === id ? 'page' : undefined}
                className={`border-b-2 py-3 ${tab === id ? 'border-primary-700 text-primary-700' : 'border-transparent text-gray-600 hover:text-gray-900'}`}
              >
                {label}
              </a>
            ))}
            <a className="ml-auto py-3 text-gray-600 hover:text-gray-900" href={CODE}>Code on GitHub</a>
          </nav>
        </div>
      </header>
      {/* Hidden, not removed: a release goes on while someone reads the other tab */}
      <div hidden={tab !== 'demo'}><Console /></div>
      <div hidden={tab !== 'system'}><System /></div>
    </div>
  );
}
