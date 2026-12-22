import { useEffect, useRef, useState } from 'react';
import type { ModelIndexEntry } from '../types';
import type { LoadState } from '../data';
import { rankModelCandidates, SCAN_CONFIDENT, type ModelMatch } from '../lib/modelMatch';
import { downscaleForScan, scanPlate, type PlateReading } from '../lib/scan';
import { searchWeb, type SearchResult } from '../lib/search';

interface Props {
  modelIndex: ModelIndexEntry[];
  onSelect: (entry: ModelIndexEntry) => void;
}

/**
 * Photograph an appliance's rating plate to find its model.
 *
 * Takes the same props as SearchBar and calls the same onSelect, because it is
 * the same job by a different route: produce a model number, hand it to the
 * app. The reading is always shown for confirmation and never auto-selected —
 * a wrong read should be visible as a wrong string, not as a mysterious jump to
 * the wrong appliance.
 */
type ScanState =
  | { status: 'idle' }
  // Split from 'reading' because decoding a 12MP photo takes a visible beat on
  // an older phone, and the user should know which half is slow.
  | { status: 'preparing' }
  | { status: 'reading' }
  | { status: 'error'; error: string }
  | { status: 'done'; reading: PlateReading; matches: ModelMatch[] };

export function PlateScanner({ modelIndex, onSelect }: Props) {
  const [state, setState] = useState<ScanState>({ status: 'idle' });
  const [web, setWeb] = useState<LoadState<SearchResult[]> | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  function reset() {
    abortRef.current?.abort();
    abortRef.current = null;
    setState({ status: 'idle' });
    setWeb(null);
  }

  async function run(file: File) {
    abortRef.current?.abort(); // a re-shoot supersedes the scan in flight
    const controller = new AbortController();
    abortRef.current = controller;
    setWeb(null);

    setState({ status: 'preparing' });
    try {
      const image = await downscaleForScan(file);
      if (controller.signal.aborted) return;

      setState({ status: 'reading' });
      const reading = await scanPlate(image, controller.signal);
      if (controller.signal.aborted) return;

      // minScore is left at the modelMatch default of 0.6, which its own docs
      // call the level to use for what you display. This list is what we
      // display; SCAN_CONFIDENT only labels a row below.
      const matches = rankModelCandidates(reading.candidates, modelIndex, { limit: 6 });
      setState({ status: 'done', reading, matches });
    } catch (err) {
      if (!controller.signal.aborted) {
        setState({ status: 'error', error: err instanceof Error ? err.message : 'Scan failed' });
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
    }
  }

  async function runWebSearch(query: string) {
    const controller = new AbortController();
    abortRef.current?.abort();
    abortRef.current = controller;

    setWeb({ status: 'loading' });
    try {
      const results = await searchWeb(`${query} appliance parts`, controller.signal);
      if (!controller.signal.aborted) setWeb({ status: 'ready', data: results });
    } catch (err) {
      if (!controller.signal.aborted) {
        setWeb({ status: 'error', error: err instanceof Error ? err.message : 'Search failed' });
      }
    }
  }

  const busy = state.status === 'preparing' || state.status === 'reading';

  return (
    <>
      <button
        type="button"
        className="scan-button"
        onClick={() => inputRef.current?.click()}
        disabled={busy}
        aria-label="Scan a model number from the appliance's rating plate"
      >
        {/* Inline SVG rather than a glyph: there is no icon dependency here, and
            no camera character renders the same on iOS and Android. */}
        <svg
          width="22"
          height="22"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <path d="M3 8.5A1.5 1.5 0 0 1 4.5 7h2.6l1.2-2h7.4l1.2 2h2.6A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
          <circle cx="12" cy="13" r="3.6" />
        </svg>
      </button>

      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="scan-file"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          // Cleared before dispatch. Re-shooting the same plate hands back a
          // file with the same name, and without this the input's value is
          // unchanged so no change event fires at all — the button just looks
          // broken on the second try.
          e.target.value = '';
          if (file) void run(file);
        }}
      />

      {state.status !== 'idle' && (
        <div className="scan-panel">
          {busy && (
            <p className="scan-status" role="status">
              {state.status === 'preparing' ? 'Preparing the photo…' : 'Reading the plate…'}
            </p>
          )}

          {state.status === 'error' && (
            <>
              <p className="scan-status scan-error">{state.error}</p>
              <div className="scan-foot">
                <button
                  type="button"
                  className="scan-web-button"
                  onClick={() => inputRef.current?.click()}
                >
                  Try again
                </button>
              </div>
            </>
          )}

          {state.status === 'done' && (
            <ScanResult
              reading={state.reading}
              matches={state.matches}
              web={web}
              onSelect={(entry) => {
                onSelect(entry);
                reset();
              }}
              onSearchWeb={runWebSearch}
              onClose={reset}
            />
          )}
        </div>
      )}
    </>
  );
}

function ScanResult({
  reading,
  matches,
  web,
  onSelect,
  onSearchWeb,
  onClose,
}: {
  reading: PlateReading;
  matches: ModelMatch[];
  web: LoadState<SearchResult[]> | null;
  onSelect: (entry: ModelIndexEntry) => void;
  onSearchWeb: (query: string) => void;
  onClose: () => void;
}) {
  const read = reading.candidates[0];

  if (!read) {
    return (
      <>
        <div className="scan-read">
          <div className="scan-read-text">
            <span className="search-result-model">No model number found</span>
          </div>
          <button type="button" className="scan-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>
        <p className="scan-hint">
          Fill the frame with the MODEL line, hold steady, and avoid flash glare on the plate.
        </p>
      </>
    );
  }

  // Offered whenever the catalogue has nothing exact — covers both the outright
  // miss and the "these are close but none is mine" case with one control.
  const showWebSearch = !matches[0]?.exact;

  return (
    <>
      <div className="scan-read">
        <div className="scan-read-text">
          <span className="search-result-model">{read}</span>
          <span className="search-result-meta">
            {reading.brand ? `Read from plate · ${reading.brand}` : 'Read from plate'}
          </span>
        </div>
        <button type="button" className="scan-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>

      {matches.length > 0 ? (
        <ul className="scan-list">
          {matches.map((match) => (
            <li key={match.entry.modelKey}>
              <button type="button" className="scan-row" onClick={() => onSelect(match.entry)}>
                <span className="search-result-model">{match.entry.model_number}</span>
                <span className="search-result-meta">
                  {match.entry.brandLabel}
                  {match.score >= SCAN_CONFIDENT && ' · Best match'}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="scan-empty">No model in the catalogue matches that reading.</p>
      )}

      {showWebSearch && (
        <div className="scan-foot">
          {web === null && (
            <button type="button" className="scan-web-button" onClick={() => onSearchWeb(read)}>
              Search the web for {read}
            </button>
          )}
          {web?.status === 'loading' && <p className="scan-status">Searching…</p>}
          {web?.status === 'error' && <p className="scan-status scan-error">{web.error}</p>}
          {web?.status === 'ready' &&
            (web.data.length > 0 ? (
              web.data.map((r) => (
                <a
                  key={r.url}
                  className="scan-web-result"
                  href={r.url}
                  target="_blank"
                  rel="noreferrer"
                >
                  {r.title}
                </a>
              ))
            ) : (
              <p className="scan-status">No web results.</p>
            ))}
        </div>
      )}
    </>
  );
}
