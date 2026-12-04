/**
 * Q21b: 注入する axe の本文は、直接の依存の `@axe-core/playwright` が読む axe-core から読む（axe-core が最上位に置かれず、
 * `@axe-core/playwright` の下に入れ子に置かれても読める）。
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { readAxeMinifiedSourceFrom } from '../../src/evidence/accessibility-collector.js';

let workDirectory: string | undefined;

afterEach(async () => {
  if (workDirectory !== undefined) await rm(workDirectory, { recursive: true, force: true });
  workDirectory = undefined;
});

/** `node_modules` の中に、package.json と本文のファイルを置く。 */
const writePackage = async (directory: string, manifest: object, files: Readonly<Record<string, string>>): Promise<void> => {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify(manifest));
  for (const [name, body] of Object.entries(files)) {
    await mkdir(join(directory, name, '..'), { recursive: true });
    await writeFile(join(directory, name), body);
  }
};

describe('readAxeMinifiedSourceFrom', () => {
  it('reads axe.min.js of the axe-core that @axe-core/playwright loads, even when it is nested under @axe-core/playwright', async () => {
    workDirectory = await mkdtemp(join(tmpdir(), 'beaksight-axe-source-'));
    const axeBuilderDirectory = join(workDirectory, 'node_modules', '@axe-core', 'playwright');
    await writePackage(axeBuilderDirectory, { name: '@axe-core/playwright', main: './dist/index.js' }, { 'dist/index.js': '' });
    await writePackage(join(axeBuilderDirectory, 'node_modules', 'axe-core'), { name: 'axe-core', main: 'axe.js' }, {
      'axe.js': 'axe.version="9.9.9-full"',
      'axe.min.js': 'axe.version="9.9.9-nested"',
    });
    const consumer = pathToFileURL(join(workDirectory, 'consumer.js'));

    expect(readAxeMinifiedSourceFrom(consumer)).toBe('axe.version="9.9.9-nested"');
  });
});
