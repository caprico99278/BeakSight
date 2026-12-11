// ZIP の中央ディレクトリを読む、テストの補助（依存を足さない）。Q10: 項目ごとの圧縮方式（0 は stored、8 は deflate）と、DOS の時刻・日付を確かめるために使う。
// 決定論の ZIP（`src/core/deterministic-zip.ts`）が作る形（ZIP のコメントなし、ZIP64 なし）だけを読む。

/** 中央ディレクトリの 1 項目（ZIP の中のパス、圧縮方式、DOS の時刻と日付）。 */
export interface ZipCentralDirectoryEntry {
  readonly path: string;
  readonly compressionMethod: number;
  readonly dosTime: number;
  readonly dosDate: number;
}

/** 圧縮方式の値（ZIP の仕様 APPNOTE 4.4.5）。 */
export const ZIP_COMPRESSION_METHODS = Object.freeze({ stored: 0, deflated: 8 });

const END_OF_CENTRAL_DIRECTORY_SIGNATURE = 0x06054b50;
const END_OF_CENTRAL_DIRECTORY_LENGTH = 22;
const CENTRAL_DIRECTORY_ENTRY_SIGNATURE = 0x02014b50;
const CENTRAL_DIRECTORY_ENTRY_LENGTH = 46;

/** 中央ディレクトリの項目（中央ディレクトリの順）。形が想定と違えば `Error`。 */
export function zipCentralDirectoryEntriesOf(zip: Uint8Array): readonly ZipCentralDirectoryEntry[] {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const end = zip.byteLength - END_OF_CENTRAL_DIRECTORY_LENGTH;
  if (end < 0 || view.getUint32(end, true) !== END_OF_CENTRAL_DIRECTORY_SIGNATURE) {
    throw new Error('the ZIP does not end with an end of central directory record without a comment');
  }
  const entryCount = view.getUint16(end + 10, true);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const entries: ZipCentralDirectoryEntry[] = [];
  let offset = view.getUint32(end + 16, true);
  for (let index = 0; index < entryCount; index += 1) {
    if (view.getUint32(offset, true) !== CENTRAL_DIRECTORY_ENTRY_SIGNATURE) {
      throw new Error(`no central directory entry at ${offset}`);
    }
    const nameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const commentLength = view.getUint16(offset + 32, true);
    const nameStart = offset + CENTRAL_DIRECTORY_ENTRY_LENGTH;
    entries.push({
      path: decoder.decode(zip.subarray(nameStart, nameStart + nameLength)),
      compressionMethod: view.getUint16(offset + 10, true),
      dosTime: view.getUint16(offset + 12, true),
      dosDate: view.getUint16(offset + 14, true),
    });
    offset = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
}
