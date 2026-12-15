import { useEffect, useState, type CSSProperties, type PointerEvent } from 'react';
import type { QuestionSourceRegion } from '../src/lib/api';
import './QuestionSourcePreview.css';

type Props = {
  /** Object URL for a bounded PNG rendered from the retained source PDF. */
  url: string;
  page: number;
  region: QuestionSourceRegion | null;
  diagramRegions: QuestionSourceRegion[];
  onRegionChange: (region: QuestionSourceRegion) => void;
  onDiagramRegionsChange: (regions: QuestionSourceRegion[]) => void;
  editable?: boolean;
};

export default function QuestionSourcePreview({ url, page, region, diagramRegions, onRegionChange, onDiagramRegionsChange, editable = true }: Props) {
  const [pageSize, setPageSize] = useState<{ width: number; height: number } | null>(null);
  const [fullPage, setFullPage] = useState(!region);
  const [selectionMode, setSelectionMode] = useState<'question' | 'diagram' | null>(null);
  const [dragBox, setDragBox] = useState<QuestionSourceRegion | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    setError('');
    setPageSize(null);
    setDragBox(null);
    setSelectionMode(null);
  }, [url, page]);

  function point(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      y: Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    };
  }

  function startSelection(event: PointerEvent<HTMLDivElement>) {
    if (!editable || !selectionMode || !fullPage) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const start = point(event);
    setDragBox({ x: start.x, y: start.y, width: 0, height: 0, coordinateSpace: 'normalized_page', confidence: null, origin: 'administrator' });
  }

  function moveSelection(event: PointerEvent<HTMLDivElement>) {
    if (!editable || !dragBox || !selectionMode || !fullPage) return;
    const end = point(event);
    setDragBox((current) => current ? {
      ...current,
      x: Math.min(current.x, end.x),
      y: Math.min(current.y, end.y),
      width: Math.abs(end.x - current.x),
      height: Math.abs(end.y - current.y),
    } : null);
  }

  function finishSelection(event: PointerEvent<HTMLDivElement>) {
    if (!editable || !dragBox || !selectionMode) return;
    const end = point(event);
    const selected: QuestionSourceRegion = {
      ...dragBox,
      x: Math.min(dragBox.x, end.x),
      y: Math.min(dragBox.y, end.y),
      width: Math.abs(end.x - dragBox.x),
      height: Math.abs(end.y - dragBox.y),
    };
    if (selected.width > 0.008 && selected.height > 0.008) {
      if (selectionMode === 'question') onRegionChange(selected);
      else onDiagramRegionsChange([...diagramRegions, selected].slice(-8));
    }
    setDragBox(null);
    setSelectionMode(null);
  }

  const cropDisplay = !fullPage && region;
  const imageStyle: CSSProperties | undefined = cropDisplay && region ? {
    position: 'absolute',
    maxWidth: 'none',
    width: `${100 / region.width}%`,
    left: `${(-region.x / region.width) * 100}%`,
    top: `${(-region.y / region.height) * 100}%`,
  } : undefined;
  const wrapperStyle: CSSProperties | undefined = pageSize ? {
    aspectRatio: cropDisplay && region
      ? String((pageSize.width / pageSize.height) * (region.width / region.height))
      : `${pageSize.width} / ${pageSize.height}`,
  } : undefined;

  const regionStyle = (value: QuestionSourceRegion, type: 'question' | 'diagram'): CSSProperties => {
    if (!cropDisplay || !region) {
      return { left: `${value.x * 100}%`, top: `${value.y * 100}%`, width: `${value.width * 100}%`, height: `${value.height * 100}%` };
    }
    if (type === 'question') return { left: '0%', top: '0%', width: '100%', height: '100%' };
    const left = (value.x - region.x) / region.width;
    const top = (value.y - region.y) / region.height;
    const right = (value.x + value.width - region.x) / region.width;
    const bottom = (value.y + value.height - region.y) / region.height;
    return {
      left: `${Math.max(0, left) * 100}%`,
      top: `${Math.max(0, top) * 100}%`,
      width: `${Math.max(0, Math.min(1, right) - Math.max(0, left)) * 100}%`,
      height: `${Math.max(0, Math.min(1, bottom) - Math.max(0, top)) * 100}%`,
    };
  };

  if (error) return <div className="question-source-error" role="alert">Preview unavailable: {error} <p>The original PDF remains available from “Open original PDF”.</p></div>;

  return (
    <section className="question-source-preview" aria-label={`Original page ${page} review`}>
      <div className="question-source-toolbar">
        <strong>Original page {page}</strong>
        {region && <span>{region.origin === 'ocr' ? `OCR region${region.confidence === null ? '' : ` · ${Math.round(region.confidence)}% marker confidence`}` : 'Administrator-selected region'}</span>}
        {region && <button type="button" onClick={() => { setFullPage((value) => !value); setSelectionMode(null); }}>
          {fullPage ? 'Show question crop' : 'Expand to full page'}
        </button>}
      </div>
      {fullPage && editable && (
        <div className="question-source-tools">
          <button type="button" aria-pressed={selectionMode === 'question'} onClick={() => setSelectionMode(selectionMode === 'question' ? null : 'question')}>Select question region</button>
          <button type="button" aria-pressed={selectionMode === 'diagram'} onClick={() => setSelectionMode(selectionMode === 'diagram' ? null : 'diagram')}>Attach diagram region</button>
          {!region && <span>No OCR question box was available; select one from the full page.</span>}
          {selectionMode && <span>Drag a rectangle on the page to mark the {selectionMode}.</span>}
        </div>
      )}
      {loading && <div className="question-source-loading" role="status">Rendering original page…</div>}
      <div
        className={`question-source-canvas ${fullPage ? 'is-full-page' : 'is-crop'} ${selectionMode ? 'is-selecting' : ''}`}
        style={wrapperStyle}
        onPointerDown={startSelection}
        onPointerMove={moveSelection}
        onPointerUp={finishSelection}
      >
        <img
          src={url}
          alt={`Rendered original PDF page ${page}`}
          loading="lazy"
          decoding="async"
          style={imageStyle}
          onLoad={(event) => { setPageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }); setLoading(false); setError(''); }}
          onError={() => { setLoading(false); setError('The source PDF page preview could not be displayed.'); }}
        />
        {pageSize && (
          <div className="question-source-overlays" aria-hidden="true">
            {region && <span className="question-source-region" style={regionStyle(region, 'question')} />}
            {diagramRegions.map((item, index) => <span className="question-source-diagram-region" key={index} style={regionStyle(item, 'diagram')} />)}
            {dragBox && <span className="question-source-selection" style={regionStyle(dragBox, selectionMode || 'question')} />}
          </div>
        )}
      </div>
      {!!diagramRegions.length && (
        <div className="question-source-diagram-list">
          {diagramRegions.map((item, index) => <span key={index}>Diagram region {index + 1} {item.origin === 'administrator' ? '(manual)' : '(OCR)'} <button type="button" onClick={() => onDiagramRegionsChange(diagramRegions.filter((_, candidate) => candidate !== index))}>Remove</button></span>)}
        </div>
      )}
    </section>
  );
}
