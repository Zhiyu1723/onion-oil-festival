import assert from "node:assert/strict";
import test from "node:test";
import {
  buildOwnerList,
  type OwnerListEntry
} from "../miniprogram/utils/owner-list.js";

const rows = [
  { id: "open-1", status: "open" },
  { id: "closed-1", status: "closed" },
  { id: "contacted-1", status: "contacted" },
  { id: "closed-2", status: "closed" }
];

function kinds<T>(entries: OwnerListEntry<T>[]): string[] {
  return entries.map((entry) => entry.kind);
}

function itemIds<T extends { id: string }>(
  entries: OwnerListEntry<T>[]
): string[] {
  return entries.flatMap((entry) =>
    entry.kind === "item" ? [entry.item.id] : []
  );
}

test("已关闭记录默认折叠：只显示进行中条目和一条折叠栏", () => {
  const entries = buildOwnerList(rows, false);

  assert.deepEqual(kinds(entries), ["item", "item", "closedToggle"]);
  assert.deepEqual(itemIds(entries), ["open-1", "contacted-1"]);
  const toggle = entries.find((entry) => entry.kind === "closedToggle");
  assert.ok(toggle && toggle.kind === "closedToggle");
  assert.equal(toggle.count, 2);
});

test("手动展开后，已关闭记录排在折叠栏后面", () => {
  const entries = buildOwnerList(rows, true);

  assert.deepEqual(kinds(entries), [
    "item",
    "item",
    "closedToggle",
    "item",
    "item"
  ]);
  assert.deepEqual(itemIds(entries), [
    "open-1",
    "contacted-1",
    "closed-1",
    "closed-2"
  ]);
});

test("没有已关闭记录时不显示折叠栏", () => {
  const entries = buildOwnerList([{ id: "open-1", status: "open" }], true);
  assert.deepEqual(kinds(entries), ["item"]);
});

test("全部记录都已关闭时，折叠栏仍然可展开", () => {
  const items = [
    { id: "closed-1", status: "closed" },
    { id: "closed-2", status: "closed" }
  ];

  assert.deepEqual(kinds(buildOwnerList(items, false)), ["closedToggle"]);
  assert.deepEqual(kinds(buildOwnerList(items, true)), [
    "closedToggle",
    "item",
    "item"
  ]);
});
