# Brand

The name is **Faden**, German for "thread". The logo is the lowercase
wordmark **fdn**; its accessible label is "Faden". The name and logo are not
covered by the code's license: see [TRADEMARK.md](../TRADEMARK.md).

| File                                 | Use                                                 |
| ------------------------------------ | --------------------------------------------------- |
| `logo/fdn-wordmark.svg`              | The logo, in ink, on a transparent background       |
| `logo/fdn-wordmark-inverse.svg`      | The same for dark backgrounds                       |
| `logo/fdn-wordmark.png`              | The logo rendered 1200 px wide                      |
| `icon/app-icon.svg`, `-1024.png`, `-512.png` | The app icon; `assets/icon.svg` is a copy   |
| `icon/favicon.svg`, `-32.png`, `-16.png`     | The favicon; `public/favicon.svg` is a copy |
| `react/FdnWordmark.tsx`              | The logo as a React component, in `currentColor`    |
| `brand.css`                          | The colours, for reference                          |
| `preview/brand-board.png`            | Everything on one page                              |
| `source/build.mjs`                   | The script that draws all of the above              |

The colours are the app's own theme: ink `#292c28` on paper `#fcfbf8`, and
the icon tile `#f1f0eb`.

The letters are outlines drawn from the Space Mono typeface (SIL Open Font
License 1.1), spaced by eye. Nothing needs the font installed or loaded; don't
add a font dependency for the logo.

## Changing the logo or icons

Change the spacing or icon values in `CUTS` and `ICON` at the top of
`source/build.mjs`, never in the SVGs directly. The script needs its fonts
next to it, so run it in a scratch folder, not in the app:

```sh
cp <repository>/brand/source/build.mjs .
npm i opentype.js@1.3.4 @fontsource/space-mono@5.3.0 @resvg/resvg-js@2.6.2
node build.mjs <repository>/brand
```

Then copy the new icon to `assets/icon.svg` and run `npm run icon`, which
redraws the desktop and web app icons.
