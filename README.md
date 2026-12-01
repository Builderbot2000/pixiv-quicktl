# Pixiv → Google Translate

A Chrome extension that translates Pixiv illustrations and manga with one right-click.

Right-click an image on pixiv.net and choose **Translate image with Google Translate**. A new tab opens on Google Translate's image translator with the image already loaded, so the translation starts without any more clicks.

No account, API key or setup needed. The extension just moves the image from Pixiv into Google Translate for you, the same as dragging it in yourself.

## Install

The extension isn't on the Chrome Web Store yet, so you install it manually:

1. Download `pixiv-translate-1.0.0.zip` from the [latest release](https://github.com/Builderbot2000/pixiv-quicktl/releases/latest).
2. Unzip it. You'll get a folder containing `manifest.json`.
3. In Chrome, go to `chrome://extensions`.
4. Turn on **Developer mode** (top-right corner).
5. Click **Load unpacked** and select the unzipped folder.

Keep the folder where it is: Chrome loads the extension from it each time it starts.

## How to use

1. Open any artwork, manga, search result or ranking page on [pixiv.net](https://www.pixiv.net/).
2. Right-click the image you want translated.
3. Choose **Translate image with Google Translate**.

A Google Translate tab opens next to the Pixiv tab and translates the image.

- **Manga:** right-click the page you want. Page 3 gets you page 3.
- **Thumbnails:** right-clicking a small thumbnail still sends the full-size image, so the text is readable.

## Settings

Click the puzzle-piece **Extensions** icon in Chrome's toolbar, then the ⋮ next to **Pixiv → Google Translate**, and choose **Options**. (Or go to `chrome://extensions` → **Details** → **Extension options**.)

| Setting | Default | What it does |
|---|---|---|
| From | Japanese | Language of the image. Choose **Detect language** if it varies. |
| To | English | Language to translate into. Choose **Other…** to type any language code Google Translate supports (e.g. `eo` for Esperanto). |
| Try the full-size original | On | Sends the full-resolution image, which can help with small text. Turn off to always send the 1200px version, which is faster. |
| Open in the background | Off | Opens the Translate tab without switching to it. |

Changes save automatically.

## Troubleshooting

**The menu item doesn't appear.** It only shows up when you right-click an image on pixiv.net, not on other sites. If you just installed the extension, reload the Pixiv tab.

**"Image fetch failed".** Pixiv didn't send the image. Check that the artwork opens normally in Pixiv, then try again.

**"Could not insert image into Google Translate".** Google Translate's page may have changed, or it didn't finish loading. Try again. If it keeps happening, please [open an issue](https://github.com/Builderbot2000/pixiv-quicktl/issues).

**Very large images.** Images over 7 MB are sent as the 1200px version instead.

## Privacy

The extension has no server and collects nothing. It downloads the image you choose from Pixiv and hands it to Google Translate in your browser. What Google does with uploaded images is covered by Google's own privacy policy.

It asks for these permissions:
- **pixiv.net / i.pximg.net:** to download the image you right-clicked.
- **translate.google.com:** to put the image into the translator.
- **Context menus, storage, notifications:** for the right-click item, your settings and error messages.

## Limitations

- One image at a time. Translating a whole manga in one go isn't supported yet.
- Animated works (ugoira) aren't supported.
- Chrome only (also works in other Chromium browsers such as Edge and Brave via their extensions pages).

## For developers

See [DEVELOPMENT.md](DEVELOPMENT.md) for building and testing, and [SPEC.md](SPEC.md) for the design.
