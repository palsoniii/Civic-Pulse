import { useDemo } from '@/hooks/useDemo';

export function DemoBanner() {
  const demo = useDemo();
  if (!demo) return null;
  return (
    <p role="status" className="bg-amber-100 px-4 py-2 text-center text-sm text-amber-900">
      This is a demo. Everyone shares these accounts and sees what you enter, so use no real data. Everything is reset
      every night at {demo.resetAt}.
    </p>
  );
}
