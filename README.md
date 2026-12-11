# SensNia Deployment Dashboard: Web Version

| Field | Detail |
| :--- | :--- |
| **Organisation** | Accubits Invent Pvt. Ltd. |
| **Document Code** | `AIL-SUP-GSP-WEB-001-D01` |
| **Version** | `v0_2A` |
| **Lead / Author** | Kezin B Wilson, Lead Product Development Engineer |
| **Status** | Draft `D01` |
| **Confidentiality** | **CONFIDENTIAL - INTERNAL R&D USE ONLY** |

A static web page (HTML, CSS, JavaScript; no build step) with the same dashboard as the desktop app: fleet summary, device list with ACTIVE / INACTIVE badges, 17 device cards, and one plot of S0 to S7 with temperature and humidity. It reads the Google Sheet through the same Apps Script web app, so it can be hosted anywhere that serves static files, such as GitHub Pages.

```mermaid
flowchart LR
    B["Browser<br/>index.html + js/app.js"] -->|"POST text/plain<br/>kind=read / list, read token"| WA["Apps Script web app"]
    WA -->|"rows, boots, device list (JSON)"| B
    WA --- SH["Google Sheet<br/>SNA-*_test, SNA-*_boots"]
    D["ESP32 boards"] -->|"rows every 60 s"| WA
```

## 1. Files

| File | Content |
| :--- | :--- |
| `index.html` | Page layout, startup card, settings and location dialogs |
| `css/style.css` | Dark and light themes, layout, spinner, print layout for the report |
| `js/app.js` | Fetching, cards, sidebar, plot (Plotly 2.35.2 from the CDN), recording, exports |
| `assets/logo.png` | Company logo |
| `.nojekyll` | Tells GitHub Pages to serve the files as they are |

## 2. No Secrets in the Code

| Item | Where it is kept |
| :--- | :--- |
| Web app URL | Typed into the settings dialog; kept in the browser (`localStorage`, or until the tab closes if "Remember" is off) |
| Token | Same. Use the **read-only token**, which can only read and list, never write rows |
| Locations, theme, last device | Browser `localStorage` |

The page code can be public; the data can only be read by someone with the URL and the token. "Forget" in the settings dialog removes both from the browser.

## 3. Getting the Read-Only Token

| # | Step |
| :---: | :--- |
| 1 | Web app `v0_2A` must be deployed (adds the read-only token) |
| 2 | On the lab PC run `python tools/get_read_token.py` from the project folder |
| 3 | The token is saved to `%USERPROFILE%\.gsp_read_token.txt` (never printed, never in the workspace) |
| 4 | Open the web dashboard, click the gear icon, paste the web app URL and this token, "Save and connect" |
| Quick start (own PC) | In the dialog, "Load from settings file" and pick `%USERPROFILE%\.gsp_viewer.json` (the desktop dashboard's settings): URL, token and locations are filled in, read in the browser only. That file holds the fleet token, so use this only on your own PC |

The fleet token from the desktop dashboard also works, but it can write rows too: do not use it on a shared or public computer.

## 4. Hosting on GitHub Pages

| # | Step |
| :---: | :--- |
| 1 | Create a repository on GitHub (private needs a paid plan for Pages; public is fine, the code holds no secrets) |
| 2 | Copy the contents of this `webapp` folder (not the folder itself) to the repository root and push them |
| 3 | Repository Settings, Pages: Source "Deploy from a branch", branch `main`, folder `/ (root)`, Save |
| 4 | After about a minute the page is at `https://<user>.github.io/<repository>/` |
| 5 | Open it, enter the URL and read token once per browser |

To try it on the PC first: `python -m http.server 8765` inside this folder, then open `http://127.0.0.1:8765/`.

## 5. What It Does

| Area | Behaviour |
| :--- | :--- |
| Startup card | Irregular three-arc spinner and a log of each fetch step over a blurred dashboard; closes when the first data is in; "Retry now" on errors |
| Sidebar | Logo, fleet summary, device list (rounded ACTIVE green / INACTIVE red badges: a row within 150 s); click to switch device |
| Cards | Device ID, firmware, location, deployed, status, last row, run time, upload delay, boots, last reset, Wi-Fi, rows received, rows lost, duplicates, dropped on device, time gaps, MAC |
| Plot | Raw R (kOhm) or dR/R0 (%); T and RH on one combined right axis with ticks lined up with the sensor grid; stage shading; unified hover readout |
| Zoom and pan | Plot tools at the top right (zoom, pan, zoom in and out, reset, save image); mouse wheel zooms; double-click resets; Auto Y fits the value axes to the data in view; a zoomed view at the newest data follows new rows |
| Recording | Channels ticked at start are locked; new rows are collected and saved as `GSP_<device>_<N>ch_<time>.csv` on Stop |
| Export | Device report (browser print: A4 landscape, 20 mm margins; choose "Save as PDF"), device log CSV, boot history CSV, fleet summary CSV |
| Polling | Every 15 s: new rows for the selected device, then the device list |

Version history: `VERSION_HISTORY.md` in the SensNia Sheet Push Test project (internal).

---

*CONFIDENTIAL - INTERNAL R&D USE ONLY*
