/**
 * Server Function の呼び出しの結果の読み方（DEF-146。FM-3 の表示の設定の `outcomeOf` と、ジョブの画面の止める要求・「ログインを終えた」を 1 つにまとめた。
 * D-03 で、画面の操作の呼び出しを全部ここに移した）。
 * - 結果は、受け付けた（`ok: true`）・拒まれた（`ok: false` で、呼び出し側の拒否の判定に通る）・要求が届かなかった、の 3 つに読む。
 * - 拒まれた結果は、拒否の値全体（理由のほか、欄・誤りのコード・止めた理由など）を持つ。拒否の判定は呼び出し側が渡す（閉じた一覧の `reason` の判定は
 *   `closedListRejection`）。
 * - Server Function の呼び出しは、通信の誤りと入力の検証の誤り（400）と CSRF の誤り（403）で例外を投げる。入力の検証の誤りのとき、例外を投げずに
 *   結果の形でない値で終わることもある（FM-3 の教訓）。どちらも「要求が届かなかった」（`REQUEST_FAILED`）にし、何も出さずに消さない。
 * - 読み方は例外を投げない（`settleServerFunction` は失敗しない Promise を返す）。
 */

/** 結果の読み方（受け付けた・拒まれた・要求が届かなかった）。 */
export type ServerFunctionOutcome<Accepted, Rejected> =
  | { readonly kind: 'ACCEPTED'; readonly result: Accepted }
  | { readonly kind: 'REJECTED'; readonly rejection: Rejected }
  | { readonly kind: 'REQUEST_FAILED' };

/** 結果の値（`ok` を持つ object）。 */
type ResultRecord = Readonly<Record<string, unknown>>;

/** 拒否の判定（`ok: false` の値全体を受ける）。 */
type RejectionJudgement<Rejected> = (value: ResultRecord) => value is ResultRecord & Rejected;

/** 要求が届かなかった（例外、結果の形でない値）。 */
const REQUEST_FAILED = Object.freeze({ kind: 'REQUEST_FAILED' } as const);

/** 閉じた一覧（理由ごとの説明のカタログ。鍵が一覧）の理由かの判定を作る。 */
export const closedListReason = <Reason extends string>(catalog: Readonly<Record<Reason, unknown>>) =>
  (value: unknown): value is Reason => typeof value === 'string' && Object.hasOwn(catalog, value);

/**
 * 拒否の値の `reason` が閉じた一覧（カタログの鍵）の理由かの判定を作る。拒否の値のほかの項目（欄・誤りのコードなど）を使う呼び出し側は、Server Function
 * の拒否の型を `Rejected` に渡す（確かめるのは `reason` だけ。ほかの項目の形は Server Function の型による）。
 */
export const closedListRejection = <Reason extends string, Rejected extends { readonly reason: Reason } = { readonly reason: Reason }>(
  catalog: Readonly<Record<Reason, unknown>>,
): RejectionJudgement<Rejected> => {
  const isReason = closedListReason(catalog);
  return (value): value is ResultRecord & Rejected => isReason(value['reason']);
};

/** 受け付けた結果に、呼び出し側が要る項目があるか（既定は、`ok: true` だけで受け付ける）。 */
const ANY_ACCEPTED = (): boolean => true;

/**
 * 結果の値を読む。`ok: true` で、呼び出し側の確かめ（`isAccepted`）に通れば受け付けた。`ok: false` で、呼び出し側の拒否の判定に通れば拒まれた
 * （拒否の値全体を持つ）。ほかは要求が届かなかった。
 */
export const serverFunctionOutcomeOf = <Accepted, Rejected>(
  result: unknown,
  isRejection: RejectionJudgement<Rejected>,
  isAccepted: (value: ResultRecord) => boolean = ANY_ACCEPTED,
): ServerFunctionOutcome<Accepted, Rejected> => {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    return REQUEST_FAILED;
  }
  const value = result as ResultRecord;
  if (value['ok'] === true && isAccepted(value)) {
    return { kind: 'ACCEPTED', result: result as Accepted };
  }
  if (value['ok'] === false && isRejection(value)) {
    return { kind: 'REJECTED', rejection: value };
  }
  return REQUEST_FAILED;
};

/** Server Function の呼び出しを待って、結果を読む（呼び出しが例外で終わったら、要求が届かなかった。失敗しない Promise）。 */
export const settleServerFunction = <Accepted, Rejected>(
  call: Promise<unknown>,
  isRejection: RejectionJudgement<Rejected>,
  isAccepted?: (value: ResultRecord) => boolean,
): Promise<ServerFunctionOutcome<Accepted, Rejected>> =>
  call.then(
    (result) => serverFunctionOutcomeOf<Accepted, Rejected>(result, isRejection, isAccepted),
    () => REQUEST_FAILED,
  );
