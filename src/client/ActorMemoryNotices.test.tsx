import assert from "node:assert/strict";
import test from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ActorRoom } from "../domainActors";
import { ActorMemoryNotices, dismissMemoryNoticesInSequence, memoryNoticeKey, visibleMemoryNotices } from "./ActorMemoryNotices";

type MemoryError = ActorRoom["memoryErrors"][number];

function memoryError(actorId: string, eventId: string, dismissedAt?: string): MemoryError {
  return { actorId, eventId, error: "Your workspace is out of credits.", created: "2026-12-11T15:00:00Z", ...(dismissedAt ? { dismissedAt } : {}) };
}

function roomWith(memoryErrors: MemoryError[]): ActorRoom {
  return { workspaceId: "ws", revision: 1, actors: [], rounds: [], workItems: [], events: [], memoryErrors };
}

/** Mirrors the server: dismissal stamps every entry with the key and returns the whole room. */
function dismissInRoom(room: ActorRoom, entry: MemoryError): ActorRoom {
  const next = structuredClone(room);
  for (const candidate of next.memoryErrors) if (memoryNoticeKey(candidate) === memoryNoticeKey(entry)) candidate.dismissedAt ??= "2026-12-11T15:05:00Z";
  next.revision++;
  return next;
}

function renderNotices(room: ActorRoom, actorId?: string) {
  return renderToStaticMarkup(React.createElement(ActorMemoryNotices,
    { workspaceId: "ws", room, actorId, actorName: (id: string) => `Actor ${id}`, onRoom: () => {} }));
}

test("visible notices skip dismissed entries, collapse duplicate keys and honour the actor filter", () => {
  const room = roomWith([memoryError("a", "e1"), memoryError("a", "e1"), memoryError("b", "e2"), memoryError("a", "e3", "2026-12-11T14:00:00Z")]);
  assert.deepEqual(visibleMemoryNotices(room).map(memoryNoticeKey), ["a:e1", "b:e2"]);
  assert.deepEqual(visibleMemoryNotices(room, "b").map(memoryNoticeKey), ["b:e2"]);
});

test("clear all dismisses every notice in order and hands each returned room on", async () => {
  let room = roomWith([memoryError("a", "e1"), memoryError("b", "e2"), memoryError("a", "e3")]);
  const order: string[] = [];
  let inFlight = 0;
  const failures = await dismissMemoryNoticesInSequence(visibleMemoryNotices(room), async entry => {
    inFlight++;
    assert.equal(inFlight, 1, "requests never overlap, so the room document is not written concurrently");
    order.push(memoryNoticeKey(entry));
    await Promise.resolve();
    inFlight--;
    return dismissInRoom(room, entry);
  }, next => { room = next; });
  assert.deepEqual(failures, []);
  assert.deepEqual(order, ["a:e1", "b:e2", "a:e3"]);
  assert.deepEqual(visibleMemoryNotices(room), [], "the persisted dismissals keep the cleared notices hidden after a reload");
  room.memoryErrors.push(memoryError("c", "e4"));
  assert.deepEqual(visibleMemoryNotices(room).map(memoryNoticeKey), ["c:e4"], "a later failure still shows");
});

test("clear all continues past a failed dismissal and leaves that notice visible", async () => {
  let room = roomWith([memoryError("a", "e1"), memoryError("b", "e2"), memoryError("a", "e3")]);
  const failures = await dismissMemoryNoticesInSequence(visibleMemoryNotices(room), async entry => {
    if (entry.eventId === "e2") throw new Error("Memory notice not found.");
    return dismissInRoom(room, entry);
  }, next => { room = next; });
  assert.deepEqual(failures.map(failure => [memoryNoticeKey(failure.entry), failure.message]), [["b:e2", "Memory notice not found."]]);
  assert.deepEqual(visibleMemoryNotices(room).map(memoryNoticeKey), ["b:e2"]);
});

test("the clear all button appears only when more than one notice is visible", () => {
  const many = renderNotices(roomWith([memoryError("a", "e1"), memoryError("b", "e2"), memoryError("a", "e3")]));
  assert.match(many, /3 memory notices/);
  assert.match(many, /aria-label="Clear all 3 memory notices"/);
  assert.equal(many.match(/aria-label="Dismiss memory notice for /g)?.length, 3, "each notice keeps its own dismiss button");

  const single = renderNotices(roomWith([memoryError("a", "e1"), memoryError("b", "e2", "2026-12-11T14:00:00Z")]));
  assert.doesNotMatch(single, /Clear all/);
  assert.match(single, /Dismiss memory notice for Actor a/);

  assert.equal(renderNotices(roomWith([memoryError("a", "e1", "2026-12-11T14:00:00Z")])), "");
  assert.doesNotMatch(renderNotices(roomWith([memoryError("a", "e1"), memoryError("b", "e2")]), "a"), /Clear all/, "the actor filter counts only that actor's notices");
});
