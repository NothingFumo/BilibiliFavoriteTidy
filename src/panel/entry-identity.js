// 条目身份：同一轮整理内条目的稳定 key。
// 有 bvid 时以 bvid 区分条目；无 bvid 时以「标题 + UP」兜底。
// 会话内首次签发的 key 不因后续 bvid 出现而翻转；同名不同 BV 不折叠。
// 同身份的多个无 bvid 失效条目视为可互换，调用方按匹配数量减少一次确认移动。

export function createEntryIdentity() {
  const keyByIdentity = new Map();
  const keyByBvid = new Map();
  const bvidByKey = new Map();

  function identityOf(item) {
    return `${item?.title ?? ''}\u0000${item?.up ?? ''}`;
  }

  function validBvid(item) {
    return typeof item?.bvid === 'string' && item.bvid.startsWith('BV') ? item.bvid : '';
  }

  function keyOf(item) {
    const identity = identityOf(item);
    const bvid = validBvid(item);

    if (bvid && keyByBvid.has(bvid)) return keyByBvid.get(bvid);

    const existing = keyByIdentity.get(identity);
    if (existing) {
      if (!bvid) return existing;

      if (existing.startsWith('BV')) {
        keyByBvid.set(bvid, bvid);
        return bvid;
      }

      const bound = bvidByKey.get(existing);
      if (!bound) {
        bvidByKey.set(existing, bvid);
        keyByBvid.set(bvid, existing);
        return existing;
      }
      if (bound === bvid) return existing;

      keyByBvid.set(bvid, bvid);
      return bvid;
    }

    const key = bvid || `t:${identity}`;
    keyByIdentity.set(identity, key);
    if (bvid) keyByBvid.set(bvid, key);
    return key;
  }

  function reset() {
    keyByIdentity.clear();
    keyByBvid.clear();
    bvidByKey.clear();
  }

  return { keyOf, reset };
}
