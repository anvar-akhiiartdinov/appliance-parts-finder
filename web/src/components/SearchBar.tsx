import { useMemo, useState } from 'react';
import type { ModelIndexEntry } from '../types';
import { rankModels } from '../lib/modelMatch';

interface Props {
  modelIndex: ModelIndexEntry[];
  onSelect: (entry: ModelIndexEntry) => void;
}

export function SearchBar({ modelIndex, onSelect }: Props) {
  const [query, setQuery] = useState('');

  // Fuzzy rather than substring, so a mistyped or misremembered character
  // still finds the model. Same matcher the plate scanner uses; see
  // lib/modelMatch.ts.
  const matches = useMemo(
    () => rankModels(query, modelIndex, { limit: 10 }),
    [query, modelIndex],
  );

  return (
    <div className="search">
      <input
        type="text"
        placeholder="Search by model number…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        className="search-input"
      />
      {matches.length > 0 && (
        <ul className="search-results">
          {matches.map(({ entry }) => (
            <li key={entry.modelKey}>
              <button
                onClick={() => {
                  onSelect(entry);
                  setQuery('');
                }}
              >
                <span className="search-result-model">{entry.model_number}</span>
                <span className="search-result-meta">{entry.brandLabel}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
