import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  DOCK_MAX_SCALE,
  DOCK_RADIUS_TILES,
  dockFalloff,
  dockGrowth,
  dockLayer,
  dockScale,
  dockScales,
  magnifiesPointer,
} from "./dock-magnify-rules";

const ROOT = path.join(__dirname, "..");
const read = (file: string) => readFileSync(path.join(ROOT, file), "utf8");

/**
 * A Layout tile at 1280 × 800: a quarter of the 366 px card content less the gaps (about 87 px),
 * a 32 px picture row, a two-line 26 px name, 4 px gap, 4 px padding and a 1 px border each side.
 */
const TILE = { width: 87, height: 72 };
const GAP = 6;
const RADIUS = TILE.width * DOCK_RADIUS_TILES;
const center = (column: number, row: number) => ({
  x: TILE.width / 2 + column * (TILE.width + GAP),
  y: TILE.height / 2 + row * (TILE.height + GAP),
});

test("the tile under the pointer is the largest, and the scale falls smoothly to 1", () => {
  assert.equal(dockScale(0, RADIUS), DOCK_MAX_SCALE);
  assert.ok(DOCK_MAX_SCALE > 1.05 && DOCK_MAX_SCALE <= 1.12, "grows slightly (subtle in a grid)");
  assert.equal(dockScale(RADIUS, RADIUS), 1);
  assert.equal(dockScale(RADIUS * 3, RADIUS), 1);
  assert.ok(Math.abs(dockScale(RADIUS / 2, RADIUS) - (1 + DOCK_MAX_SCALE) / 2) < 1e-9, "halfway at half the radius");
  let last = Infinity;
  for (let d = 0; d <= RADIUS + 20; d += 4) {
    const scale = dockScale(d, RADIUS);
    assert.equal(scale, dockScale(-d, RADIUS), "the same on both sides");
    assert.ok(scale <= last + 1e-12, `never grows with distance (${d})`);
    assert.ok(scale >= 1 && scale <= DOCK_MAX_SCALE);
    last = scale;
  }
  // No corner at the pointer or where it reaches 1: the slope is ~0 at both ends.
  assert.ok(DOCK_MAX_SCALE - dockScale(1, RADIUS) < 1e-4);
  assert.ok(dockScale(RADIUS - 1, RADIUS) - 1 < 1e-4);
});

test("bad input never magnifies", () => {
  assert.equal(dockFalloff(10, 0), 0);
  assert.equal(dockFalloff(10, -5), 0);
  assert.equal(dockFalloff(Number.NaN, RADIUS), 0);
  assert.equal(dockFalloff(Number.POSITIVE_INFINITY, RADIUS), 0);
  assert.deepEqual(dockScales([center(0, 0), center(1, 0), center(2, 0)], null, RADIUS), [1, 1, 1], "no target: every tile at 1");
});

test("in the grid the falloff is measured across rows too: neighbours grow a little, far tiles not at all", () => {
  const centers = [0, 1, 2, 3].flatMap((column) => [center(column, 0), center(column, 1)]);
  const target = center(1, 0);
  const scales = dockScales(centers, target, RADIUS);
  const at = (column: number, row: number) => scales[column * 2 + row]!;
  assert.equal(at(1, 0), DOCK_MAX_SCALE, "the tile under the pointer");
  assert.ok(at(0, 0) > 1 && at(0, 0) < DOCK_MAX_SCALE, "the one beside it");
  assert.ok(at(1, 1) > 1 && at(1, 1) < DOCK_MAX_SCALE, "the one below it");
  assert.ok(at(0, 1) < at(0, 0), "a diagonal neighbour grows less than a side neighbour");
  assert.equal(at(3, 1), 1, "two tiles away and a row down: untouched");
});

test("the nearest tile wins the stacking order, so it is drawn over the neighbours it overlaps", () => {
  const centers = [0, 1, 2, 3].map((column) => center(column, 0));
  const scales = dockScales(centers, { x: centers[1]!.x + 6, y: centers[1]!.y }, RADIUS);
  assert.equal(scales.indexOf(Math.max(...scales)), 1);
  const layers = scales.map(dockLayer);
  assert.ok(layers[1]! > layers[0]! && layers[1]! > layers[2]!);
  assert.equal(dockLayer(1), 0);
  assert.ok(Number.isInteger(dockLayer(1.037)));
});

test("only a mouse or a pen magnifies; touch taps as before", () => {
  assert.equal(magnifiesPointer("mouse"), true);
  assert.equal(magnifiesPointer("pen"), true);
  assert.equal(magnifiesPointer("touch"), false);
  assert.equal(magnifiesPointer(""), false);
});

test("a grown tile stays inside the card's padding and barely reaches its neighbour (no layout shift)", () => {
  const grown = dockGrowth(TILE);
  assert.ok(Math.abs(grown.inline - (TILE.width * 0.1) / 2 - 2 * 1.1) < 1e-9);
  // The choices card has 1rem (16 px) of padding around the grid, and the body scrolls (clips) at it.
  assert.ok(grown.inline <= 16 && grown.block <= 16, `grows ${grown.inline} × ${grown.block} px`);
  // Even at full size a tile overlaps the gap by only a few pixels.
  assert.ok(grown.inline - GAP < 2, "overlap into the neighbour stays under 2 px");
  const css = read("app/globals.css");
  assert.match(css, /\.brand-layout-grid \{[^}]*grid-template-columns: repeat\(auto-fill, minmax\(5\.25rem, 1fr\)\);/, "wraps instead of scrolling sideways");
  assert.match(css, /\.brand-layout-tile \{[^}]*transform-origin: 50% 50%;[^}]*transform: scale\(var\(--dock-scale, 1\)\);/, "transform only, from the centre");
  assert.doesNotMatch(css, /\.brand-layout-tile \{[^}]*(?:margin|width|height|padding):/, "the magnification never changes the tile's box");
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.brand-layout-tile \{\s*transform: none;/);
  assert.match(css, /\.brand-studio \{[^}]*grid-template-columns: minmax\(0, 1fr\);/, "a phone stays one screen wide");
  assert.doesNotMatch(css, /brand-studio-layouts/, "the sideways row and its arrows are gone");
});

test("the studio wires the grid in and keeps the layout address update on replaceState(null)", () => {
  const studio = read("app/components/CoreBrandStudio.tsx");
  assert.match(studio, /<LayoutDockGrid labelledBy="brand-layout-label"/);
  assert.match(studio, /data-dock-tile/);
  assert.match(studio, /className=\{`brand-layout-tile /);
  assert.match(studio, /window\.history\.replaceState\(null, "", /);
  assert.doesNotMatch(studio, /replaceState\(window\.history\.state/);
  const grid = read("app/components/LayoutDockGrid.tsx");
  assert.match(grid, /new ResizeObserver\(measure\)/);
  assert.match(grid, /requestAnimationFrame\(paint\)/);
  assert.match(grid, /role="radiogroup"/);
  assert.match(grid, /onKeyDown=\{onRadioGroupKeyDown\}/);
  assert.match(grid, /matches\(":focus-visible"\)/, "keyboard focus magnifies like the pointer; a click's focus does not");
  assert.match(grid, /const target = motion\.matches \? null/, "reduced motion: nothing grows");
});
