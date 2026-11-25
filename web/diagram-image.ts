import type { Diagram } from '../shared/contracts';
import { diagramSourceError } from '../shared/diagram';

let mermaidLibrary: Promise<typeof import('mermaid')['default']> | undefined;
let mermaidSequence = 0;

function loadMermaid() {
  return mermaidLibrary ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({
      startOnLoad: false, securityLevel: 'strict', htmlLabels: false, suppressErrorRendering: true,
      maxTextSize: 6000, maxEdges: 100, theme: 'neutral',
      fontFamily: 'system-ui, "Hiragino Sans", "Noto Sans JP", Meiryo, sans-serif',
    });
    return mermaid;
  }).catch((error) => {
    mermaidLibrary = undefined;
    throw error;
  });
}

function imageFromSvg(svg: string) {
  const element = new DOMParser().parseFromString(svg, 'image/svg+xml').documentElement;
  if (element.localName !== 'svg') throw new Error('図のSVGを読み込めませんでした。');
  const [, , width, height] = (element.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (width > 0 && height > 0) {
    element.setAttribute('width', String(Math.ceil(width)));
    element.setAttribute('height', String(Math.ceil(height)));
  }
  return new Blob([new XMLSerializer().serializeToString(element)], { type: 'image/svg+xml' });
}

export async function renderDiagramImage(diagram: Diagram, signal?: AbortSignal): Promise<Blob> {
  const error = diagramSourceError(diagram.language, diagram.source);
  if (error) throw new Error(error);
  if (diagram.language === 'mermaid') {
    try {
      const mermaid = await loadMermaid();
      signal?.throwIfAborted();
      const { svg } = await mermaid.render('specquest-mermaid-' + ++mermaidSequence, diagram.source);
      return imageFromSvg(svg);
    } catch {
      throw new Error('Mermaidの図を生成できませんでした。記述を確認してください。');
    }
  }

  const response = await fetch('/api/diagrams/plantuml', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(diagram),
    signal,
  });
  if (!response.ok) {
    const result: { error?: string } = await response.json();
    throw new Error(result.error ?? 'PlantUMLの図を生成できませんでした。');
  }
  return response.blob();
}
