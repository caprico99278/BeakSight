/**
 * 鍵ごとに 1 回だけ流し、同じ promise を返す関数を作る（Q27・Q27b）。比べの相手の Run を場面の間で使い回すためのもの。
 * `beforeAll` で先に流さないので、`-t` で 1 つの場面だけを流しても、その場面が要る鍵だけをその場で流す。失敗した promise も覚える
 * （同じ鍵を流し直さない）。
 */
export function oncePerKey<K, V>(run: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const started = new Map<K, Promise<V>>();
  return (key) => {
    const known = started.get(key);
    if (known !== undefined) return known;
    const result = run(key);
    started.set(key, result);
    return result;
  };
}
