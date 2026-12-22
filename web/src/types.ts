export interface Callout {
  number: string;
  x_pct: number | null;
  y_pct: number | null;
  part_number: string | null;
  /** Set when part_number is a replacement: the superseded number it supersedes. */
  replaced_part_number: string | null;
  title: string | null;
  price: number | null;
  availability_status: string | null;
  part_url: string | null;
}

/** A diagram as it appears in the nav tree — no callouts until it is opened. */
export interface DiagramSummary {
  diagram_id: string;
  page_name: string;
}

/** A diagram once fetched from /api/diagrams/:id. */
export interface Diagram extends DiagramSummary {
  model_number: string;
  /**
   * URL of the diagram image, or null for the diagrams the OCR pipeline never
   * processed (they still list parts, they just have nothing to draw on).
   */
  image: string | null;
  has_image: boolean;
  callouts: Callout[];
}

export interface Model {
  key: string;
  model_number: string;
  /** Brand label, denormalized onto the model for the chat system prompt. */
  brand: string;
  diagrams: DiagramSummary[];
}

export interface Brand {
  key: string;
  label: string;
  models: Model[];
}

export interface ModelIndexEntry {
  model_number: string;
  brandKey: string;
  brandLabel: string;
  modelKey: string;
}

export interface DashboardIndex {
  generatedAt: string;
  brands: Brand[];
  modelIndex: ModelIndexEntry[];
}
