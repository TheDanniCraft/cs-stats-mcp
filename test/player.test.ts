import { test } from "node:test";
import assert from "node:assert/strict";
import { parsePlayer } from "../src/leetify.js";

test("player inputs", () => {
  const id = "76561190000000001";
  assert.deepEqual(parsePlayer(id), { steam64: id });
  assert.deepEqual(parsePlayer(`https://steamcommunity.com/profiles/${id}/`), { steam64: id });
  assert.deepEqual(parsePlayer(`https://leetify.com/app/profile/${id}`), { steam64: id });
  assert.deepEqual(parsePlayer("https://steamcommunity.com/id/some_name/"), { vanity: "some_name" });
  assert.deepEqual(parsePlayer("some_name"), { vanity: "some_name" });
  assert.ok("leetifyId" in parsePlayer("00000000-0000-4000-8000-000000000001"));
});
