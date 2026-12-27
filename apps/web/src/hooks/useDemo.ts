import { useQuery } from '@tanstack/react-query';

interface Demo {
  accounts: { name: string; email: string; password: string }[];
  resetAt: string;
}

/** What the server says about a public demo (infra/docker/nginx). Null everywhere else. */
export function useDemo(): Demo | null {
  const { data } = useQuery({
    queryKey: ['demo'],
    staleTime: Infinity,
    // The development server has no such file and answers with the page
    queryFn: async () => (await fetch('/demo.json')).json().catch(() => null) as Promise<Demo | null>,
  });
  return data ?? null;
}
