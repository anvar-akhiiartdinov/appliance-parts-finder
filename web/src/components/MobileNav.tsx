import type { Brand, DiagramSummary, Model } from '../types';

interface Selection {
  brandKey: string | null;
  modelKey: string | null;
  diagramId: string | null;
}

interface Props {
  brands: Brand[];
  selection: Selection;
  onSelectBrand: (brandKey: string) => void;
  onSelectModel: (model: Model) => void;
  onSelectDiagram: (diagram: DiagramSummary) => void;
  onBack: () => void;
}

/**
 * Phone navigation: one full-screen list per level, with a back button.
 *
 * The desktop BrandModelNav renders all three levels at once as an indented
 * expand/collapse tree, which on a phone leaves almost no width for the labels
 * and puts every row below a comfortable tap target. This renders instead of
 * that component (never alongside it), so the tree stays untouched for desktop
 * and 88 models aren't rendered twice.
 *
 * There is no nav-stack state: the level is derived from the same `Selection`
 * App already keeps, so the two can never disagree about where the user is.
 */
export function MobileNav({
  brands,
  selection,
  onSelectBrand,
  onSelectModel,
  onSelectDiagram,
  onBack,
}: Props) {
  const brand = brands.find((b) => b.key === selection.brandKey) ?? null;
  const model = brand?.models.find((m) => m.key === selection.modelKey) ?? null;

  return (
    <div className="mobile-nav">
      <div className="mobile-nav-header">
        {brand && (
          <button className="mobile-nav-back" onClick={onBack} aria-label="Back">
            ‹
          </button>
        )}
        <span className="mobile-nav-title">
          {model ? model.model_number : (brand?.label ?? 'Brands')}
        </span>
      </div>

      <ul className="mobile-nav-list">
        {!brand &&
          brands.map((b) => (
            <li key={b.key}>
              <Row
                label={b.label}
                meta={`${b.models.length}`}
                onSelect={() => onSelectBrand(b.key)}
              />
            </li>
          ))}

        {brand &&
          !model &&
          brand.models.map((m) => (
            <li key={m.key}>
              <Row
                label={m.model_number}
                meta={`${m.diagrams.length}`}
                onSelect={() => onSelectModel(m)}
              />
            </li>
          ))}

        {model &&
          model.diagrams.map((d) => (
            <li key={d.diagram_id}>
              <Row
                label={d.page_name}
                sublabel={d.diagram_id}
                active={d.diagram_id === selection.diagramId}
                onSelect={() => onSelectDiagram(d)}
              />
            </li>
          ))}

        {model && model.diagrams.length === 0 && (
          <li className="mobile-nav-empty">No diagrams for this model.</li>
        )}
      </ul>
    </div>
  );
}

function Row({
  label,
  sublabel,
  meta,
  active,
  onSelect,
}: {
  label: string;
  sublabel?: string;
  meta?: string;
  active?: boolean;
  onSelect: () => void;
}) {
  return (
    <button className={`mobile-nav-row${active ? ' mobile-nav-row-active' : ''}`} onClick={onSelect}>
      <span className="mobile-nav-row-text">
        <span className="mobile-nav-row-label">{label}</span>
        {sublabel && <span className="mobile-nav-row-sublabel">{sublabel}</span>}
      </span>
      {meta && <span className="mobile-nav-row-meta">{meta}</span>}
      <span className="mobile-nav-chevron" aria-hidden="true">
        ›
      </span>
    </button>
  );
}
