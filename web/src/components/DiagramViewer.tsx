import { useMemo } from 'react';
import type { Callout, Diagram } from '../types';
import { useIsMobile } from '../lib/useMediaQuery';
import { usePanZoom } from '../lib/usePanZoom';

const RADIUS = 1.6;

/**
 * Largest transparent tap target laid over a visible dot, in viewBox units.
 *
 * RADIUS alone is about 6px on a 390px-wide phone — far below a fingertip.
 * This is divided by the zoom factor so the target stays roughly constant in
 * *screen* pixels rather than growing without bound as the user zooms in.
 */
const HIT_RADIUS = 4;

/**
 * Per-callout tap radius, capped at half the distance to the nearest other
 * callout so no two targets ever overlap.
 *
 * A flat radius does not work: callout spacing on a real diagram ranges from
 * ~2 to ~17 viewBox units, and a flat 4 leaves 77% of them overlapping a
 * neighbour at fit — where the topmost circle silently swallows taps meant for
 * the one beneath it. Isolated callouts still get the full target; crowded
 * ones shrink to fit the space they actually have, and zooming in reopens
 * them because the gaps grow on screen while the radius stays put.
 */
function hitRadii(callouts: Callout[]): number[] {
  return callouts.map((c, i) => {
    let nearest = Infinity;
    for (let j = 0; j < callouts.length; j++) {
      if (j === i) continue;
      const dx = c.x_pct! - callouts[j].x_pct!;
      const dy = c.y_pct! - callouts[j].y_pct!;
      const distance = Math.hypot(dx, dy);
      if (distance < nearest) nearest = distance;
    }
    return nearest / 2;
  });
}

interface Props {
  diagram: Diagram;
  selectedNumber: string | null;
  onSelectCallout: (callout: Callout) => void;
}

export function DiagramViewer({ diagram, selectedNumber, onSelectCallout }: Props) {
  const isMobile = useIsMobile();
  const pan = usePanZoom(isMobile, diagram.diagram_id);
  // Depends only on the diagram, not on the live zoom factor, so the O(n^2)
  // pass runs once per diagram rather than on every pinch frame.
  const spacing = useMemo(
    () => hitRadii(diagram.callouts.filter((c) => c.x_pct != null && c.y_pct != null)),
    [diagram.callouts],
  );

  if (!diagram.image) {
    return (
      <div className="diagram-viewer">
        <div className="diagram-no-image">
          No diagram image available — see the parts list below.
        </div>
      </div>
    );
  }

  const positioned = diagram.callouts.filter((c) => c.x_pct != null && c.y_pct != null);

  function handleSelect(callout: Callout) {
    // Reject the click that ends a pan — the finger merely happened to lift
    // over a hotspot.
    if (isMobile && !pan.wasTap()) return;
    onSelectCallout(callout);
  }

  const overlay = (
    <svg className="diagram-overlay" viewBox="0 0 100 100" preserveAspectRatio="none">
      {positioned.map((c, i) => {
        const hasPart = Boolean(c.part_number);
        const active = c.number === selectedNumber;
        return (
          <g key={`${c.number}-${i}`} onClick={() => handleSelect(c)}>
            <circle
              cx={c.x_pct!}
              cy={c.y_pct!}
              r={RADIUS}
              className={`hotspot${hasPart ? '' : ' hotspot-unmatched'}${active ? ' hotspot-active' : ''}`}
            >
              <title>
                #{c.number}
                {c.title ? ` — ${c.title}` : ''}
              </title>
            </circle>
            {isMobile && (
              <circle
                cx={c.x_pct!}
                cy={c.y_pct!}
                // Never smaller than the dot it covers: where callouts are so
                // tight that even the visible dots overlap, the crowding is in
                // the source data and zooming is the only remedy.
                r={Math.max(RADIUS, Math.min(HIT_RADIUS / pan.transform.k, spacing[i]))}
                className="hotspot-hit"
              />
            )}
          </g>
        );
      })}
    </svg>
  );

  const image = (
    <div className="diagram-image-wrap">
      <img src={diagram.image} alt={diagram.page_name} draggable={false} />
      {overlay}
    </div>
  );

  if (!isMobile) {
    return <div className="diagram-viewer">{image}</div>;
  }

  return (
    <div className="diagram-viewer">
      <div className="diagram-stage" ref={pan.stageRef} {...pan.handlers}>
        {/* Transformed together with the SVG overlay inside it, so the hotspot
            percentages stay registered to the image with no coordinate math. */}
        <div
          className="diagram-pan"
          style={{
            transform: `translate(${pan.transform.x}px, ${pan.transform.y}px) scale(${pan.transform.k})`,
          }}
        >
          {image}
        </div>
      </div>
      <p className="diagram-hint">Pinch to zoom · double-tap to fit · tap a dot for the part</p>
    </div>
  );
}
