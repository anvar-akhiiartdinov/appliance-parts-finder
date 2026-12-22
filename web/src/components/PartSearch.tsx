interface Props {
  value: string;
  onChange: (value: string) => void;
}

/**
 * Filter box for the parts table. `type="search"` for the browser's own clear
 * affordance rather than a hand-rolled button.
 */
export function PartSearch({ value, onChange }: Props) {
  return (
    <input
      type="search"
      className="part-search-input"
      placeholder="Filter parts…"
      aria-label="Filter parts on this diagram"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
