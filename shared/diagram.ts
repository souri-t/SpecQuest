import type { DiagramLanguage } from './contracts.js';

export const diagramSourceLimit = 6000;
export const diagramDescriptionLimit = 200;

export function diagramSourceError(language: DiagramLanguage, source: string) {
  if (!source.trim() || source.length > diagramSourceLimit || source.split('\n').length > 150) {
    return '図の記述は6,000文字・150行以内で入力してください。';
  }
  if (/(?:https?|file|data|javascript):\/\/|\b(?:data|javascript|file):\s*\S|<\s*(?:img|image|svg|iframe|script|object|embed|link|style)\b/i.test(source)) {
    return '図の記述から画像や外部リソースを参照できません。';
  }
  if (language === 'mermaid') {
    if (/%%\s*\{|^\s*(?:click|links?)\s|\b(?:img|icon)\s*:/im.test(source)) {
      return 'Mermaidの設定ディレクティブ、リンク、画像やアイコンの読み込みは使用できません。';
    }
    if (!/^(?:flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(?:-v2)?|erDiagram)\b/i.test(source.trimStart())) {
      return 'Mermaidの記述はフローチャート、シーケンス図、クラス図、状態遷移図、ER図に対応しています。';
    }
  } else {
    const trimmed = source.trim();
    if (!/^@startuml[\t ]*\n/i.test(trimmed) || !/\n@enduml$/i.test(trimmed)
      || [...trimmed.matchAll(/^\s*@(?:start|end)\w+/gim)].length !== 2) {
      return 'PlantUMLは @startuml と @enduml で囲んだ図を1つ入力してください。';
    }
    if (/^\s*!|\[\[/m.test(source)) return 'PlantUMLのプリプロセッサ命令やリンクは使用できません。';
  }
  return null;
}
