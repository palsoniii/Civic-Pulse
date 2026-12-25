import { Button } from './Button';

interface PagerProps {
  page: number;
  /** Rows on this page. A full page means there may be another one. */
  count: number;
  onChange: (page: number) => void;
}

const PAGE_SIZE = 20;

export function Pager({ page, count, onChange }: PagerProps) {
  if (page === 1 && count < PAGE_SIZE) return null;
  return (
    <div className="mt-6 flex items-center justify-end gap-3">
      <Button type="button" variant="outline" disabled={page === 1} onClick={() => onChange(page - 1)}>
        Previous
      </Button>
      <span className="text-sm text-gray-500">Page {page}</span>
      <Button type="button" variant="outline" disabled={count < PAGE_SIZE} onClick={() => onChange(page + 1)}>
        Next
      </Button>
    </div>
  );
}
