/**
 * お知らせの種類（左の帯の色と面の色。見出しがないときの種類の語は `LOCAL_UI_FRAME_TEXT.noticeKinds`）。部品は `components/Notice.tsx`。
 * Q26b: 表示の網羅の確かめ（`catalog-coverage.ts`）も使うので、部品から移した（Gate `directory-layers`）。
 */
export type NoticeKind = 'caution' | 'critical' | 'positive';
