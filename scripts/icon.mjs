// `npm run icon` draws assets/icon.png (1024 px, which macOS builds prefer)
// from assets/icon.svg, then the web app icons in public/icons from that PNG.
// The SVG is a copy of brand/icon/app-icon.svg, its lettering already outlines,
// so no font needs installing. `npm run icon -- --web-only` redraws just the
// web icons.
import { Resvg } from "@resvg/resvg-js";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const png = new URL("../assets/icon.png", import.meta.url);
if (!process.argv.includes("--web-only")) {
  const svg = await readFile(
    new URL("../assets/icon.svg", import.meta.url),
    "utf8",
  );
  await writeFile(
    png,
    new Resvg(svg, { fitTo: { mode: "width", value: 1024 } }).render().asPng(),
  );
}

// The icon's own background, so a padded icon reads as one square.
const paper = "#f1f0eb";
const source = `data:image/png;base64,${(await readFile(png)).toString("base64")}`;
// `scale` is how much of the square the drawn icon takes. Maskable icons keep
// their mark inside the middle 80% circle; Apple rounds full-bleed squares.
function draw(size, scale, background) {
  const inset = (512 * (1 - scale)) / 2;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 512 512">${
    background ? `<rect width="512" height="512" fill="${paper}"/>` : ""
  }<image x="${inset}" y="${inset}" width="${512 * scale}" height="${512 * scale}" xlink:href="${source}"/></svg>`;
  return new Resvg(svg, { fitTo: { mode: "width", value: size } })
    .render()
    .asPng();
}
const dir = new URL("../public/icons/", import.meta.url);
await mkdir(dir, { recursive: true });
const icons = [
  ["icon-192.png", 192, 1, false],
  ["icon-512.png", 512, 1, false],
  ["maskable-192.png", 192, 0.78, true],
  ["maskable-512.png", 512, 0.78, true],
  ["apple-touch-icon.png", 180, 0.9, true],
];
for (const [name, size, scale, background] of icons)
  await writeFile(new URL(name, dir), draw(size, scale, background));
