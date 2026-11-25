import { diagramLanguages } from '../shared/contracts.js';
import type { Diagram } from '../shared/contracts.js';
import { diagramDescriptionLimit, diagramSourceError, diagramSourceLimit } from '../shared/diagram.js';
import { cleaned, fields, includes, Problem, requireThat, run } from './common.js';

export function readDiagram(input: unknown): Diagram | undefined {
  if (input === null || input === undefined) return undefined;
  const { language, description, source } = fields(input);
  requireThat(includes(diagramLanguages, language), '図の種類を選んでください。', 422);
  const label = cleaned(description, diagramDescriptionLimit);
  requireThat(label, '図の説明を入力してください。', 422);
  const code = cleaned(source, diagramSourceLimit).replace(/\r\n?/g, '\n');
  const error = diagramSourceError(language, code);
  if (error) throw new Problem(422, error);
  return { language, description: label, source: code };
}

export async function renderPlantUml(diagram: Diagram): Promise<Buffer> {
  const jar = process.env.SPECQUEST_PLANTUML_JAR ?? '/opt/plantuml/plantuml.jar';
  try {
    const output = await run('java', [
      '-Xmx128m', '-Djava.awt.headless=true', '-DPLANTUML_SECURITY_PROFILE=SANDBOX',
      '-jar', jar, '-pipe', '-tsvg', '-charset', 'UTF-8', '-failfast2', '-nometadata',
    ], {
      input: diagram.source + '\n',
      timeout: 12000,
      maxBytes: 1024 * 1024,
      env: { PATH: process.env.PATH, LANG: 'C.UTF-8', PLANTUML_LIMIT_SIZE: '3072' },
    });
    requireThat(/^(?:<\?xml[^>]*\?>\s*)?<svg\b/.test(output.toString('utf8', 0, 300).trimStart()),
      'PlantUMLの図を生成できませんでした。記述を確認してください。', 422);
    return output;
  } catch (error) {
    const { code, stderr, message } = fields(error);
    if (code === 'ENOENT' || (typeof stderr === 'string' && stderr.includes('Unable to access jarfile'))) {
      throw new Problem(503, 'PlantUMLを起動できません。DockerイメージまたはJavaとJARの設定を確認してください。');
    }
    if (message === 'timeout' || message === 'output limit') {
      throw new Problem(422, 'PlantUMLの図を生成できませんでした。図を小さくして再試行してください。');
    }
    throw new Problem(422, 'PlantUMLの図を生成できませんでした。記述を確認してください。');
  }
}
