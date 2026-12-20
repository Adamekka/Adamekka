import assert from "node:assert/strict";
import test from "node:test";

import { syncApps } from "./sync-apps.mjs";

const developer = { wrapperType: "artist", artistId: 1698333588 };
const app = {
  wrapperType: "software",
  artistId: developer.artistId,
  trackId: 11,
  trackName: "Example",
  artworkUrl512: "https://is1-ssl.mzstatic.com/image/example.jpg",
};
const prefix = "Portfolio\n<!-- APPS:START -->\n";
const suffix =
  "\n<!-- APPS:END -->\n<!-- CONTACTS:START -->\nContacts\n<!-- CONTACTS:END -->";
const readme = prefix + "Old icons" + suffix;

function listing(...results) {
  return Response.json({ resultCount: results.length, results });
}

function artwork() {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=",
    "base64",
  );
  return new Response(png, { headers: { "content-type": "image/png" } });
}

test("sorts US apps alphabetically by display name, once per ID, with stable ties", async (t) => {
  const first = { ...app, trackId: 22, trackName: "alarm" };
  const other = { ...app, trackId: 33, trackName: "EXAMPLE ®" };
  let releases = [other, app, first, app];
  t.mock.method(globalThis, "fetch", (url) => {
    if (url === app.artworkUrl512) return artwork();
    const lookup = new URL(url);
    assert.equal(lookup.origin, "https://itunes.apple.com");
    assert.equal(lookup.searchParams.get("country"), "us");
    assert.equal(lookup.searchParams.get("id"), String(developer.artistId));
    assert.equal(
      lookup.searchParams.get("entity"),
      "software,iPadSoftware,macSoftware",
    );
    return listing(developer, ...releases);
  });
  const updated = await syncApps(readme);
  assert.ok(updated.readme.startsWith(prefix));
  assert.ok(updated.readme.endsWith(suffix));
  assert.deepEqual(
    [...updated.readme.matchAll(/app\/id(\d+)/g)].map((m) => m[1]),
    ["22", "11", "33"],
  );
  assert.deepEqual([...updated.tiles.keys()], [22, 11, 33]);
  releases = [first, app, other];
  assert.deepEqual(await syncApps(updated.readme), updated);
});

test("keeps rounded artwork and escaped names together in each link", async (t) => {
  let title = "Example -";
  t.mock.method(globalThis, "fetch", (url) => {
    if (url === app.artworkUrl512) return artwork();
    return listing(developer, { ...app, trackName: title });
  });
  const before = await syncApps(readme);
  assert.ok(before.readme.includes('src="profile/apps/11.svg" alt="Example"'));
  title = 'A & "B" <C> $&';
  const after = await syncApps(before.readme);
  const label = "A &amp; &quot;B&quot; &lt;C&gt; $&amp;";
  assert.ok(after.readme.includes(`alt="${label}"`));
  const tile = after.tiles.get(11);
  assert.ok(tile.includes(`>${label}</text>`));
  assert.match(tile, /<rect [^>]+rx="\d+"/);
  assert.ok(
    tile.includes('clip-path="url(#icon)" href="data:image/png;base64,'),
  );
  title = "Example Recorder for iPad ®";
  const wrapped = await syncApps(after.readme);
  assert.deepEqual(
    [...wrapped.tiles.get(11).matchAll(/<text [^>]*>([^<]+)<\/text>/g)].map(
      (m) => m[1],
    ),
    ["Example Recorder", "for iPad"],
  );
});

test("confirms delistings and rejects a partial developer response", async (t) => {
  const missing = { ...app, trackId: 44 };
  let releases = [app, missing];
  let live = true;
  t.mock.method(globalThis, "fetch", (url) => {
    if (url === app.artworkUrl512) return artwork();
    const id = new URL(url).searchParams.get("id");
    if (id === String(developer.artistId))
      return listing(developer, ...releases);
    assert.equal(id, "44");
    return live ? listing(missing) : listing();
  });
  const before = await syncApps(readme);
  releases = [app];
  await assert.rejects(syncApps(before.readme), /omitted live app 44/);
  live = false;
  const after = await syncApps(before.readme);
  assert.ok(!after.readme.includes("/id44"));
  assert.ok(after.readme.includes("/id11"));
  assert.deepEqual([...after.missing], [44]);
});

test("does not produce a partial update if artwork fails", async (t) => {
  let icon = new Response("Not found", { status: 404 });
  t.mock.method(globalThis, "fetch", (url) =>
    url === app.artworkUrl512 ? icon : listing(developer, app),
  );
  await assert.rejects(syncApps(readme), /HTTP 404/);
  icon = new Response("bad bytes", {
    headers: { "content-type": "image/jpeg" },
  });
  await assert.rejects(syncApps(readme), /Invalid App Store artwork/);
});

test("refuses failed, empty, incomplete or untrusted listings", async (t) => {
  const request = t.mock.method(globalThis, "fetch");
  for (const response of [
    new Response("Unavailable", { status: 503 }),
    new Response("not JSON"),
    listing(developer),
    listing({ ...developer, artistId: 1 }, app),
    Response.json({ resultCount: 3, results: [developer, app] }),
    listing(developer, ...Array(199).fill(app)),
    listing(developer, { ...app, artistId: 1 }),
    listing(developer, { ...app, trackId: -1 }),
    listing(developer, { ...app, trackName: " " }),
    listing(developer, {
      ...app,
      artworkUrl512: "https://mzstatic.com.example.org/icon",
    }),
  ]) {
    request.mock.mockImplementation(() => response);
    await assert.rejects(syncApps(readme));
  }
});

test("requires one separate, ordered app block before fetching", async (t) => {
  const request = t.mock.method(globalThis, "fetch", () =>
    assert.fail("unexpected fetch"),
  );
  for (const input of [
    "",
    prefix,
    suffix,
    suffix + prefix,
    prefix + readme,
    readme + suffix,
    prefix + "<!-- CONTACTS:START -->" + suffix,
  ]) {
    await assert.rejects(syncApps(input), /APPS markers/);
  }
  assert.equal(request.mock.callCount(), 0);
});
