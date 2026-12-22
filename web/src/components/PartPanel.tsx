import type { Callout } from '../types';
import { availabilityLabel as toLabel } from '../lib/availability';

interface Props {
  callout: Callout | null;
  /**
   * Present only on mobile, where the panel is a bottom sheet over the diagram
   * and therefore needs dismissing. On desktop the panel is a permanent column
   * and this is undefined, so no chrome is rendered.
   */
  onClose?: () => void;
  /**
   * Also mobile only. The chat button is covered while the sheet is up, so the
   * sheet offers the route to it directly rather than making the user dismiss
   * the sheet first and hope the context survived.
   */
  onAsk?: () => void;
}

function SheetHead({ onClose }: { onClose?: () => void }) {
  if (!onClose) return null;
  return (
    <div className="panel-sheet-head">
      <span className="panel-handle" aria-hidden="true" />
      <button className="panel-close" onClick={onClose} aria-label="Close part details">
        ×
      </button>
    </div>
  );
}

export function PartPanel({ callout, onClose, onAsk }: Props) {
  if (!callout) {
    return (
      <aside className="panel">
        <p className="panel-empty">Click a numbered callout on the diagram to see the part.</p>
      </aside>
    );
  }

  if (!callout.part_number) {
    return (
      <aside className="panel">
        <SheetHead onClose={onClose} />
        <p className="panel-empty">
          Callout #{callout.number} was detected on the diagram but has no matching part data.
        </p>
      </aside>
    );
  }

  const availabilityLabel = toLabel(callout.availability_status);

  return (
    <aside className="panel">
      <SheetHead onClose={onClose} />
      <div className="panel-callout-number">#{callout.number}</div>
      <h2 className="panel-title">{callout.title}</h2>
      <div className="panel-row">
        <span className="panel-label">Part #</span>
        <span>{callout.part_number}</span>
      </div>
      {/* The scraper listed a different number for this callout and marked it
          replaced; the panel shows the replacement above, and the original here
          so a manual or an old parts list still matches up. */}
      {callout.replaced_part_number && (
        <div className="panel-row">
          <span className="panel-label">Replaces</span>
          <span className="panel-replaced">{callout.replaced_part_number}</span>
        </div>
      )}
      {callout.price != null && (
        <div className="panel-row">
          <span className="panel-label">Price</span>
          <span className="panel-price">${callout.price.toFixed(2)}</span>
        </div>
      )}
      {availabilityLabel && (
        <div className="panel-row">
          <span className="panel-label">Availability</span>
          <span className={`badge badge-${callout.availability_status}`}>{availabilityLabel}</span>
        </div>
      )}
      {callout.part_url && (
        <a className="buy-link" href={callout.part_url} target="_blank" rel="noreferrer">
          Buy this part →
        </a>
      )}
      {onAsk && (
        <button className="ask-link" onClick={onAsk}>
          Ask about this part
        </button>
      )}
    </aside>
  );
}
