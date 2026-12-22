import { useEffect, useState } from 'react';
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
}

export function BrandModelNav({
  brands,
  selection,
  onSelectBrand,
  onSelectModel,
  onSelectDiagram,
}: Props) {
  const [expandedBrands, setExpandedBrands] = useState<Set<string>>(new Set());
  const [expandedModels, setExpandedModels] = useState<Set<string>>(new Set());

  // Auto-expand the branch the current selection lives on — e.g. when search
  // jumps straight to a model without the user manually drilling in.
  useEffect(() => {
    if (selection.brandKey) {
      setExpandedBrands((prev) => addKey(prev, selection.brandKey!));
    }
    if (selection.brandKey && selection.modelKey) {
      setExpandedModels((prev) => addKey(prev, `${selection.brandKey}/${selection.modelKey}`));
    }
  }, [selection.brandKey, selection.modelKey]);

  return (
    <nav className="nav-tree">
      {brands.map((brand) => {
        const brandExpanded = expandedBrands.has(brand.key);
        const brandActive = brand.key === selection.brandKey;
        return (
          <div key={brand.key}>
            <TreeNode
              level={0}
              label={brand.label}
              expanded={brandExpanded}
              active={brandActive}
              onToggle={() => setExpandedBrands((prev) => toggleKey(prev, brand.key))}
              onSelect={() => onSelectBrand(brand.key)}
            />
            {brandExpanded &&
              brand.models.map((model) => {
                const modelId = `${brand.key}/${model.key}`;
                const modelExpanded = expandedModels.has(modelId);
                const modelActive = brandActive && model.key === selection.modelKey;
                return (
                  <div key={modelId}>
                    <TreeNode
                      level={1}
                      label={model.model_number}
                      expanded={modelExpanded}
                      active={modelActive}
                      onToggle={() => setExpandedModels((prev) => toggleKey(prev, modelId))}
                      onSelect={() => onSelectModel(model)}
                    />
                    {modelExpanded &&
                      model.diagrams.map((diagram) => (
                        <TreeNode
                          key={diagram.diagram_id}
                          level={2}
                          label={diagram.page_name}
                          sublabel={diagram.diagram_id}
                          isLeaf
                          active={modelActive && diagram.diagram_id === selection.diagramId}
                          onSelect={() => onSelectDiagram(diagram)}
                        />
                      ))}
                  </div>
                );
              })}
          </div>
        );
      })}
    </nav>
  );
}

function addKey(set: Set<string>, key: string): Set<string> {
  if (set.has(key)) return set;
  return new Set(set).add(key);
}

function toggleKey(set: Set<string>, key: string): Set<string> {
  const next = new Set(set);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

function TreeNode({
  level,
  label,
  sublabel,
  expanded,
  active,
  isLeaf,
  onToggle,
  onSelect,
}: {
  level: number;
  label: string;
  sublabel?: string;
  expanded?: boolean;
  active: boolean;
  isLeaf?: boolean;
  onToggle?: () => void;
  onSelect: () => void;
}) {
  return (
    <button
      className={`nav-node${active ? ' nav-node-active' : ''}`}
      style={{ paddingLeft: 12 + level * 16 }}
      onClick={onSelect}
    >
      {isLeaf ? (
        <span className="nav-caret-placeholder" />
      ) : (
        <span
          className={`nav-caret${expanded ? ' nav-caret-expanded' : ''}`}
          onClick={(e) => {
            e.stopPropagation();
            onToggle?.();
          }}
        >
          ▸
        </span>
      )}
      <span className="nav-node-text">
        <span className="nav-node-label">{label}</span>
        {sublabel && <span className="nav-node-sublabel">{sublabel}</span>}
      </span>
    </button>
  );
}
