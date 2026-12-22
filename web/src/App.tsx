import { useEffect, useMemo, useState } from 'react';
import { useDashboardData, useDiagram } from './data';
import type { Callout, Model, ModelIndexEntry } from './types';
import { BrandModelNav } from './components/BrandModelNav';
import { MobileNav } from './components/MobileNav';
import { SearchBar } from './components/SearchBar';
import { PlateScanner } from './components/PlateScanner';
import { DiagramViewer } from './components/DiagramViewer';
import { PartPanel } from './components/PartPanel';
import { PartList } from './components/PartList';
import { PartSearch } from './components/PartSearch';
import { ChatWidget } from './components/ChatWidget';
import { distinctParts, filterParts, positionedNumbers } from './lib/parts';
import { useIsMobile } from './lib/useMediaQuery';
import './styles.css';

interface Selection {
  brandKey: string | null;
  modelKey: string | null;
  diagramId: string | null;
}

const EMPTY_SELECTION: Selection = { brandKey: null, modelKey: null, diagramId: null };

function App() {
  const state = useDashboardData();
  const [selection, setSelection] = useState<Selection>(EMPTY_SELECTION);
  const [selectedCallout, setSelectedCallout] = useState<Callout | null>(null);
  const isMobile = useIsMobile();
  // Distinct from `selectedCallout` on purpose. Dismissing the bottom sheet
  // must not deselect the part: the hotspot stays highlighted and, more
  // importantly, the chat keeps the part in its context. Collapsing the two
  // meant closing the sheet silently wiped what the user was asking about.
  const [sheetOpen, setSheetOpen] = useState(false);
  // Lifted so the sheet can open the chat directly — the chat button is
  // covered while the sheet is up.
  const [chatOpen, setChatOpen] = useState(false);
  // On a phone the nav and the diagram are alternating full-screen views
  // rather than columns, so navigation is where the user starts. Desktop CSS
  // ignores this entirely and always shows the sidebar.
  const [navOpen, setNavOpen] = useState(true);
  // The OCR pass misses some callouts, so a part can be listed with no dot to
  // click. Filtering the table by name or part number is the way to reach it.
  const [partQuery, setPartQuery] = useState('');

  const activeModel = useMemo<Model | null>(() => {
    if (state.status !== 'ready') return null;
    const brand = state.data.brands.find((b) => b.key === selection.brandKey);
    return brand?.models.find((m) => m.key === selection.modelKey) ?? null;
  }, [state, selection.brandKey, selection.modelKey]);

  // Callouts are fetched per diagram rather than shipped in the index, which
  // keeps ~10,600 callouts out of the initial payload.
  const diagramState = useDiagram(selection.diagramId);
  const activeDiagram = diagramState?.status === 'ready' ? diagramState.data : null;

  useEffect(() => {
    setSelectedCallout(null);
    setSheetOpen(false);
    setPartQuery('');
  }, [selection.diagramId]);

  const parts = useMemo(
    () => (activeDiagram ? distinctParts(activeDiagram.callouts) : []),
    [activeDiagram],
  );
  const positioned = useMemo(
    () => positionedNumbers(activeDiagram?.callouts ?? []),
    [activeDiagram],
  );
  const visibleParts = useMemo(() => filterParts(parts, partQuery), [parts, partQuery]);

  // Narrowing the filter to a single part highlights it — on the row and on
  // its hotspots — but deliberately does not `selectCallout`: opening the
  // bottom sheet mid-keystroke would cover the list and fight the keyboard.
  const soleMatch = partQuery.trim() && visibleParts.length === 1 ? visibleParts[0] : null;
  const highlightedNumber = selectedCallout?.number ?? soleMatch?.number ?? null;

  function selectCallout(callout: Callout) {
    setSelectedCallout(callout);
    setSheetOpen(true);
  }

  function selectModelEntry(entry: ModelIndexEntry) {
    setSelection({ brandKey: entry.brandKey, modelKey: entry.modelKey, diagramId: null });
  }

  function selectDiagram(diagramId: string) {
    setSelection((s) => ({ ...s, diagramId }));
    // Hand the screen over to the diagram; the header toggle brings nav back.
    setNavOpen(false);
  }

  /** Pops one drill-down level by clearing the deepest field of the selection. */
  function navBack() {
    setSelection((s) => {
      if (s.modelKey) return { ...s, modelKey: null, diagramId: null };
      if (s.brandKey) return EMPTY_SELECTION;
      return s;
    });
  }

  if (state.status === 'loading') {
    return <div className="status-message">Loading dashboard data…</div>;
  }

  if (state.status === 'error') {
    return (
      <div className="status-message status-error">
        Failed to load data: {state.error}. Is the API running?
      </div>
    );
  }

  const { brands, modelIndex } = state.data;

  return (
    <div className={`app${isMobile && sheetOpen ? ' app-sheet-open' : ''}`}>
      <header className="header">
        {isMobile && (
          <button
            className="nav-toggle"
            onClick={() => setNavOpen((o) => !o)}
            aria-label={navOpen ? 'Show diagram' : 'Show navigation'}
          >
            {navOpen ? '✕' : '☰'}
          </button>
        )}
        <h1>Appliance Parts Dashboard</h1>
      </header>

      <div className="layout">
        <aside className={`sidebar${navOpen ? ' sidebar-open' : ''}`}>
          <div className="sidebar-search">
            <SearchBar modelIndex={modelIndex} onSelect={selectModelEntry} />
            <PlateScanner modelIndex={modelIndex} onSelect={selectModelEntry} />
          </div>
          {isMobile ? (
            <MobileNav
              brands={brands}
              selection={selection}
              onSelectBrand={(brandKey) =>
                setSelection({ brandKey, modelKey: null, diagramId: null })
              }
              onSelectModel={(model) =>
                setSelection((s) => ({ ...s, modelKey: model.key, diagramId: null }))
              }
              onSelectDiagram={(diagram) => selectDiagram(diagram.diagram_id)}
              onBack={navBack}
            />
          ) : (
            <BrandModelNav
              brands={brands}
              selection={selection}
              onSelectBrand={(brandKey) =>
                setSelection({ brandKey, modelKey: null, diagramId: null })
              }
              onSelectModel={(model) =>
                setSelection((s) => ({ ...s, modelKey: model.key, diagramId: null }))
              }
              onSelectDiagram={(diagram) => selectDiagram(diagram.diagram_id)}
            />
          )}
        </aside>

        <main className="main">
          {!activeModel && <div className="status-message">Choose a brand and model to begin.</div>}

          {activeModel && !selection.diagramId && (
            <div className="status-message">
              Select a diagram category for {activeModel.model_number} from the left.
            </div>
          )}

          {diagramState?.status === 'loading' && (
            <div className="status-message">Loading diagram…</div>
          )}

          {diagramState?.status === 'error' && (
            <div className="status-message status-error">
              Failed to load diagram: {diagramState.error}
            </div>
          )}

          {activeDiagram && (
            <div className="diagram-section">
              <h2 className="diagram-heading">
                {activeDiagram.model_number} — {activeDiagram.page_name}
              </h2>
              <div className="diagram-content">
                <DiagramViewer
                  diagram={activeDiagram}
                  selectedNumber={highlightedNumber}
                  onSelectCallout={selectCallout}
                />
                {/* On mobile the panel is a bottom sheet, so it is mounted only
                    while it is open rather than sitting empty. */}
                {(!isMobile || sheetOpen) && (
                  <PartPanel
                    callout={selectedCallout}
                    onClose={isMobile ? () => setSheetOpen(false) : undefined}
                    onAsk={
                      isMobile
                        ? () => {
                            setSheetOpen(false);
                            setChatOpen(true);
                          }
                        : undefined
                    }
                  />
                )}
              </div>
              <div className="part-list-header">
                <h3 className="part-list-heading">All parts on this diagram</h3>
                {parts.length > 0 && <PartSearch value={partQuery} onChange={setPartQuery} />}
              </div>
              <PartList
                parts={visibleParts}
                positioned={positioned}
                query={partQuery}
                selectedNumber={highlightedNumber}
                onSelect={selectCallout}
              />
            </div>
          )}
        </main>
      </div>

      <ChatWidget
        activeModel={activeModel}
        activeDiagram={activeDiagram}
        selectedCallout={selectedCallout}
        open={chatOpen}
        onOpenChange={setChatOpen}
      />
    </div>
  );
}

export default App;
