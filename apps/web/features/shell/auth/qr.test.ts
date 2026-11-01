import { describe, expect, it } from "vitest";
import { QR_MAX_VERSION, encodeQr, qrPath } from "./qr";

/** Version 1-M, mask 0, "hello": reference matrix checked with an independent decoder (OpenCV) when it was produced. */
const HELLO = [
  "#######..##...#######",
  "#.....#.##....#.....#",
  "#.###.#..#.##.#.###.#",
  "#.###.#...##..#.###.#",
  "#.###.#.##..#.#.###.#",
  "#.....#.....#.#.....#",
  "#######.#.#.#.#######",
  "..........###........",
  "#.#.#.#..#.#....#..#.",
  "..#.##....#...#....##",
  ".#.#..#.###.#...#####",
  "##..#.........#....#.",
  ".##.#.##..#.#.#.#....",
  "........####.#.#..###",
  "#######...##.###..###",
  "#.....#...####.##....",
  "#.###.#.#.##.###...##",
  "#.###.#..#....##..##.",
  "#.###.#.###.#...#.#.#",
  "#.....#..#....#.#..#.",
  "#######.###.#.##...##",
];

const render = (modules: boolean[][]) => modules.map((row) => row.map((v) => (v ? "#" : ".")).join(""));

describe("QR encoder", () => {
  it("reproduces the reference matrix of a short text", () => {
    const qr = encodeQr("hello");
    expect(qr.version).toBe(1);
    expect(qr.size).toBe(21);
    expect(render(qr.modules)).toEqual(HELLO);
  });

  it("is deterministic and picks the smallest version that fits", () => {
    const url = "otpauth://totp/MDP:ana@example.org?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=MDP&algorithm=SHA1&digits=6&period=30";
    const a = encodeQr(url);
    const b = encodeQr(url);
    expect(render(a.modules)).toEqual(render(b.modules));
    expect(a.version).toBe(7);
    expect(a.size).toBe(7 * 4 + 17);
    expect(encodeQr("x".repeat(14)).version).toBe(1);
    expect(encodeQr("x".repeat(15)).version).toBe(2);
    expect(encodeQr("x".repeat(412)).version).toBe(QR_MAX_VERSION);
    expect(() => encodeQr("x".repeat(413))).toThrow();
  });

  it("draws the three finder patterns and the timing lines whatever the version", () => {
    for (const text of ["a", "x".repeat(100), "x".repeat(300)]) {
      const qr = encodeQr(text);
      const n = qr.size;
      const at = (x: number, y: number) => (qr.modules[y] as boolean[])[x];
      for (const [cx, cy] of [
        [3, 3],
        [n - 4, 3],
        [3, n - 4],
      ] as const) {
        expect(at(cx, cy)).toBe(true);
        expect(at(cx - 2, cy - 2)).toBe(false);
        expect(at(cx - 3, cy - 3)).toBe(true);
      }
      for (let i = 8; i < n - 8; i++) {
        expect(at(i, 6)).toBe(i % 2 === 0);
        expect(at(6, i)).toBe(i % 2 === 0);
      }
      // The dark module next to the bottom-left finder.
      expect(at(8, n - 8)).toBe(true);
    }
  });

  it("builds an SVG path with a quiet zone", () => {
    const { path, viewBox } = qrPath(encodeQr("hello"), 4);
    expect(viewBox).toBe("0 0 29 29");
    expect(path.startsWith("M4 4h1v1h-1z")).toBe(true);
    expect(path.split("M").length - 1).toBe(HELLO.join("").split("#").length - 1);
  });
});
