/**
 * 「我的发布」列表的分组与折叠规则。
 *
 * 已关闭的记录不能直接删掉（用户还要能查看/编辑/删除它们），也不该和
 * 进行中的记录混在一起把列表撑长。所以它们统一排到一个「已关闭 N 条」
 * 的折叠栏后面：默认收起，展开状态由页面传入。
 *
 * 抽成纯函数是为了让「先进行中、再折叠栏、最后已关闭」这个顺序能被
 * 测试直接钉住，而不用启动页面。
 */
export type OwnerListEntry<T> =
  | { kind: "item"; key: string; item: T }
  | { kind: "closedToggle"; key: string; count: number };

export function buildOwnerList<T extends { id: string; status: string }>(
  items: T[],
  showClosed: boolean
): OwnerListEntry<T>[] {
  const entries: OwnerListEntry<T>[] = [];
  const closed: T[] = [];

  for (const item of items) {
    if (item.status === "closed") {
      closed.push(item);
    } else {
      entries.push({ kind: "item", key: item.id, item });
    }
  }

  if (closed.length === 0) {
    return entries;
  }

  entries.push({
    kind: "closedToggle",
    key: "closed-toggle",
    count: closed.length
  });

  if (showClosed) {
    for (const item of closed) {
      entries.push({ kind: "item", key: item.id, item });
    }
  }

  return entries;
}
