import { mkdir, readFile, rm, writeFile } from "node:fs/promises";

const RIVIA_ID = 1698333588;
const LIMIT = 200;
const START = "<!-- APPS:START -->";
const END = "<!-- APPS:END -->";

async function lookup(query) {
  const url = `https://itunes.apple.com/lookup?country=us&limit=${LIMIT}&${query}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) {
    throw new Error(
      `App Store lookup failed for ${query}: HTTP ${response.status}`,
    );
  }

  // Apple serves JSON as text/javascript, so validate the payload itself.
  const { resultCount, results } = await response.json();
  if (
    !Array.isArray(results) ||
    resultCount !== results.length ||
    resultCount >= LIMIT
  ) {
    throw new Error(
      `Invalid or potentially truncated App Store response for ${query}`,
    );
  }
  return results;
}

function escapeMarkup(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

// GitHub strips custom layout CSS from READMEs. A self-contained image keeps
// the rounded icon and its label together when the links wrap on narrow screens.
async function appTile(icon, name) {
  const response = await fetch(icon, {
    redirect: "error",
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`Artwork for ${name} returned HTTP ${response.status}`);
  }
  const type = response.headers.get("content-type");
  const data = Buffer.from(await response.arrayBuffer());
  if (
    !(type === "image/jpeg" && data.toString("hex", 0, 3) === "ffd8ff") &&
    !(type === "image/png" && data.toString("hex", 0, 8) === "89504e470d0a1a0a")
  ) {
    throw new Error(`Invalid App Store artwork for ${name} (${type})`);
  }

  // Balance longer names over two lines. Split only between whole characters
  // when a long word leaves no room for a break at a space.
  const characters = Array.from(
    new Intl.Segmenter("en").segment(name),
    (s) => s.segment,
  );
  const maxLine = 17;
  let lines = [name];
  if (characters.length > maxLine) {
    const middle = Math.floor(characters.length / 2);
    const spaces = characters
      .map((char, i) => (char === " " ? i : -1))
      .filter(
        (i) => i > 0 && i <= maxLine && characters.length - i - 1 <= maxLine,
      );
    const split = spaces.length
      ? spaces.sort((a, b) => Math.abs(a - middle) - Math.abs(b - middle))[0]
      : middle;
    lines = [
      characters.slice(0, split).join(""),
      characters.slice(split).join("").trimStart(),
    ];
  }
  const labels = lines.map(
    (line, i) =>
      `  <text x="64" y="${79 + 16 * i}">${escapeMarkup(line)}</text>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="100" viewBox="0 0 128 100">
  <title>${escapeMarkup(name)}</title>
  <style>
    text { text-anchor: middle; font: 500 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; fill: #1f2328 }
    @media (prefers-color-scheme: dark) { text { fill: #e6edf3 } }
  </style>
  <clipPath id="icon"><rect x="36" y="2" width="56" height="56" rx="13"/></clipPath>
  <image x="36" y="2" width="56" height="56" clip-path="url(#icon)" href="data:${type};base64,${data.toString("base64")}"/>
${labels.join("\n")}
</svg>
`;
}

export async function syncApps(readme) {
  const start = readme.indexOf(START);
  const end = readme.indexOf(END);
  if (
    start < 0 ||
    end <= start ||
    start !== readme.lastIndexOf(START) ||
    end !== readme.lastIndexOf(END)
  ) {
    throw new Error(
      "README.md requires exactly one ordered pair of APPS markers",
    );
  }
  const previous = readme.slice(start + START.length, end);
  if (previous.includes("<!--")) {
    throw new Error("Another README section is inside the APPS markers");
  }

  const [developer, ...listings] = await lookup(
    `id=${RIVIA_ID}&entity=software,iPadSoftware,macSoftware`,
  );
  if (
    developer?.wrapperType !== "artist" ||
    developer.artistId !== RIVIA_ID ||
    !listings.length
  ) {
    throw new Error(
      "Expected Rivia Corp and its apps in the US App Store response",
    );
  }

  const apps = new Map();
  for (const app of listings) {
    const { trackId, trackName, artworkUrl512 } = app;
    if (
      app.wrapperType !== "software" ||
      app.artistId !== RIVIA_ID ||
      !Number.isSafeInteger(trackId) ||
      trackId <= 0 ||
      typeof trackName !== "string" ||
      !trackName.trim() ||
      /[\x00-\x1f]/.test(trackName)
    ) {
      throw new Error(`Invalid Rivia app listing for ID ${trackId}`);
    }
    const icon = new URL(artworkUrl512);
    if (
      icon.protocol !== "https:" ||
      !icon.hostname.endsWith(".mzstatic.com")
    ) {
      throw new Error(`Unexpected App Store artwork URL for ID ${trackId}`);
    }
    // Universal apps appear once per platform. Use the first listing for each store ID.
    if (!apps.has(trackId)) {
      // Some store titles end with a dangling separator or a separate trademark sign.
      const name = trackName.trim().replace(/\s+[-®]$/u, "");
      apps.set(trackId, { trackId, name, artworkUrl512 });
    }
  }

  // Confirm removals by ID so an incomplete developer listing cannot hide a live app.
  const missing = new Set();
  for (const [, id] of previous.matchAll(
    /href="https:\/\/apps\.apple\.com\/us\/app\/id(\d+)"/g,
  )) {
    if (!apps.has(Number(id))) missing.add(Number(id));
  }
  if (missing.size) {
    const remaining = await lookup(`id=${[...missing].join(",")}`);
    for (const app of remaining) {
      if (
        app.wrapperType !== "software" ||
        !missing.has(app.trackId) ||
        !Number.isSafeInteger(app.artistId)
      ) {
        throw new Error(
          `Unexpected removal lookup result for ID ${app.trackId}`,
        );
      }
      if (app.artistId === RIVIA_ID) {
        throw new Error(`Rivia's listing omitted live app ${app.trackId}`);
      }
    }
  }

  const alphabet = new Intl.Collator("en-US", { sensitivity: "base" });
  const sorted = [...apps.values()].sort(
    (a, b) => alphabet.compare(a.name, b.name) || a.trackId - b.trackId,
  );
  const tiles = new Map();
  const links = [];
  for (const { trackId, name, artworkUrl512 } of sorted) {
    tiles.set(trackId, await appTile(artworkUrl512, name));
    links.push(
      `  <a href="https://apps.apple.com/us/app/id${trackId}"><img src="profile/apps/${trackId}.svg" alt="${escapeMarkup(name)}"></a>`,
    );
  }
  const updated = [
    readme.slice(0, start + START.length),
    '<p align="center">',
    ...links,
    "</p>",
    readme.slice(end),
  ].join("\n");
  return { readme: updated, tiles, missing };
}

if (import.meta.main) {
  const readme = await readFile("README.md", "utf8");
  const updated = await syncApps(readme);
  await mkdir("profile/apps", { recursive: true });
  for (const [id, svg] of updated.tiles) {
    await writeFile(`profile/apps/${id}.svg`, svg);
  }
  for (const id of updated.missing) {
    await rm(`profile/apps/${id}.svg`, { force: true });
  }
  if (updated.readme !== readme) await writeFile("README.md", updated.readme);
}
