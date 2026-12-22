import type { Callout } from '../types';
import { availabilityLabel } from '../lib/availability';
import { useIsMobile } from '../lib/useMediaQuery';

interface Props {
  /** Already deduped and filtered by the caller. */
  parts: Callout[];
  /** Callout numbers that have a hotspot, so the rest can be flagged. */
  positioned: Set<string>;
  /** Only used to word the empty state. */
  query: string;
  selectedNumber: string | null;
  onSelect: (callout: Callout) => void;
}

function formatPrice(price: number | null): string {
  return price != null ? `$${price.toFixed(2)}` : '—';
}

const NO_HOTSPOT_TITLE = 'The OCR pass did not find this callout on the image.';

export function PartList({ parts, positioned, query, selectedNumber, onSelect }: Props) {
  const isMobile = useIsMobile();
  // Most diagrams were never run through the OCR pipeline at all, and marking
  // every single row there says nothing. The hint is only meaningful when
  // some callouts *did* get placed and this one is the gap.
  const flagGaps = positioned.size > 0;

  if (parts.length === 0) {
    return (
      <p className="part-list-empty">
        {query.trim() ? `No parts match “${query.trim()}”.` : 'No part data for this diagram.'}
      </p>
    );
  }

  // Cards rather than a 6-column table: the card leads with the part name and
  // drops the number below it, which reordering a <td> sequence in CSS alone
  // cannot do cleanly.
  if (isMobile) {
    return (
      <ul className="part-cards">
        {parts.map((c) => {
          const availability = availabilityLabel(c.availability_status);
          return (
            <li
              key={`${c.number}-${c.part_number}`}
              className={`part-card${c.number === selectedNumber ? ' part-card-active' : ''}`}
              onClick={() => onSelect(c)}
            >
              <div className="part-card-title">{c.title}</div>
              <div className="part-card-meta">
                <span className="part-card-number">#{c.number}</span>
                {flagGaps && !positioned.has(c.number) && (
                  <span className="part-no-hotspot" title={NO_HOTSPOT_TITLE}>
                    not marked on diagram
                  </span>
                )}
                <span>{c.part_number}</span>
              </div>
              <div className="part-card-row">
                <span className="part-card-price">{formatPrice(c.price)}</span>
                {availability && (
                  <span className={`badge badge-${c.availability_status}`}>{availability}</span>
                )}
              </div>
              {c.part_url && (
                <a
                  className="buy-link"
                  href={c.part_url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                >
                  Buy →
                </a>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <table className="part-list">
      <thead>
        <tr>
          <th>#</th>
          <th>Part</th>
          <th>Part #</th>
          <th>Price</th>
          <th>Status</th>
          <th></th>
        </tr>
      </thead>
      <tbody>
        {parts.map((c) => (
          <tr
            key={`${c.number}-${c.part_number}`}
            className={c.number === selectedNumber ? 'part-list-row-active' : ''}
            onClick={() => onSelect(c)}
          >
            <td>
              {c.number}
              {flagGaps && !positioned.has(c.number) && (
                <span className="part-no-hotspot" title={NO_HOTSPOT_TITLE}>
                  not on diagram
                </span>
              )}
            </td>
            <td>{c.title}</td>
            <td>{c.part_number}</td>
            <td>{formatPrice(c.price)}</td>
            <td>{c.availability_status ?? '—'}</td>
            <td>
              {c.part_url && (
                <a
                  className="buy-link-inline"
                  href={c.part_url}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                >
                  Buy →
                </a>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
