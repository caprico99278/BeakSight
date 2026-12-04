// ST-1: Claude Code の書く前のフック（`.claude/hooks/block-secret-terms.mjs`）の、一覧がないときと、読めたが使えない一覧のとき。
// - 一覧がない（作業用の写し・clone した直後）ときは止めずに、Claude Code の共通の欄 `systemMessage` で注意を出す。
// - 読めたが使えない一覧（UTF-16 など）のときは、Git に載る path への書き込みを止める。
// どちらも、語や一覧の中身を出さない。ファイルは書かない（フックは判定だけをする）。
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  containsFakeTerm,
  createWorkDirectory,
  FAKE_ASCII_TERM,
  FAKE_JAPANESE_TERM,
  HOOK_PROBE_TRACKED_PATH,
  isolatedEnvironment,
  REPOSITORY_ROOT,
  removeWorkDirectory,
  runClaudeHook,
  utf16leWithBom,
  writeListBytes,
} from '../helpers/secret-terms-scan.js';

let workDirectory = '';
let emptyConfig = '';

beforeAll(async () => {
  workDirectory = await createWorkDirectory('hook-list');
  emptyConfig = join(workDirectory, 'empty-gitconfig');
  await writeFile(emptyConfig, '', 'utf8');
});

afterAll(async () => {
  await removeWorkDirectory(workDirectory);
});

describe('block-secret-terms フック（一覧がないとき）', () => {
  it('Git に載る path への書き込みは止めずに、一覧がないことを注意として出す', () => {
    const env = isolatedEnvironment(join(workDirectory, 'no-such-list.txt'), emptyConfig);
    const result = runClaudeHook(env, 'Write', { file_path: HOOK_PROBE_TRACKED_PATH, content: `${FAKE_ASCII_TERM}\n` });
    expect(result.denied).toBe(false);
    expect(result.systemMessage).toContain('一覧');
    expect(containsFakeTerm(result.raw)).toBe(false);
  });

  it('無視される path（local/ の下）への書き込みでは、注意も出さずに通す', () => {
    const env = isolatedEnvironment(join(workDirectory, 'no-such-list.txt'), emptyConfig);
    const result = runClaudeHook(env, 'Write', { file_path: join(REPOSITORY_ROOT, 'local', 'zz-probe.txt'), content: 'ふつうの文\n' });
    expect(result.denied).toBe(false);
    expect(result.raw).toBe('');
  });
});

describe('block-secret-terms フック（読めたが使えない一覧）', () => {
  it('BOM つき UTF-16LE の一覧のときは、Git に載る path への書き込みを止め、一覧の中身を出さない', async () => {
    const list = await writeListBytes(
      workDirectory,
      'utf16-list.txt',
      utf16leWithBom(`${FAKE_ASCII_TERM.toLowerCase()}\r\n${FAKE_JAPANESE_TERM}\r\n`),
    );
    const env = isolatedEnvironment(list, emptyConfig);
    const result = runClaudeHook(env, 'Write', { file_path: HOOK_PROBE_TRACKED_PATH, content: 'ふつうの文\n' });
    expect(result.denied).toBe(true);
    expect(result.reason).toContain('一覧');
    expect(containsFakeTerm(result.raw)).toBe(false);
  });
});
