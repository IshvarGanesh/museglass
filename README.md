# MuseGlass

MuseGlass saves free-to-view MuseScore sheet music as PDF in Chrome and Brave. Download the score in your current tab or paste a list of score links and let the queue process them one at a time. SVG sheet pages stay vector, and PNG pages are embedded as images.

## Install

1. Download [`MuseGlass-v1.1.3.zip`](https://github.com/IshvarGanesh/museglass/releases/download/v1.1.3/MuseGlass-v1.1.3.zip) from GitHub and unzip it.
2. Open `chrome://extensions` in Chrome or `brave://extensions` in Brave.
3. Turn on **Developer mode**, click **Load unpacked**, and select the extracted folder containing `manifest.json`.
4. Pin MuseGlass from the Extensions menu to keep it in the toolbar.

Keep the extracted folder in place while the extension is installed. The popup displays the installed version. [Chrome’s guide to loading unpacked extensions](https://developer.chrome.com/docs/extensions/get-started/tutorial/hello-world#load-unpacked)

## Download a score

- Open a free-to-view MuseScore score and click **Download Current Score**.
- To download several scores, paste one MuseScore score URL per line into **Batch URLs** and click **Add to Queue**. MuseGlass selects each score tab while capturing and closes that tab afterward.
- Click **Stop** to cancel the active job and halt the remaining queue. PDFs go to your browser’s Downloads folder.

Use MuseGlass for scores you can freely view and have permission to save. Capture can fail if MuseScore blocks access or changes how the score viewer loads.

## Data and permissions

MuseGlass stores the queue locally in your browser and builds PDFs on your device. It uses MuseScore site access to read the score viewer and its sheet images. Tab access runs the queue, and the downloads permission saves the finished PDFs.

## Build from source

Use Node.js 22.12+ (22.x) or Node.js 24 LTS.

```sh
npm ci
npm run build
npx playwright install chromium
npm test
```

To use a local build, load `dist/` as an unpacked extension. The tests cover queue order, cancellation, slow-loading score pages, and PDF output in Chromium. Build output includes the third-party dependency notices.
