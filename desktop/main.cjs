/* The desktop window: Electron around the station. `npm start` in this folder.
   The window is only a browser pointed at the station's own page; everything the app does lives in station.mjs,
   so the same thing runs headless with `node station.mjs`. Closing the window leaves the station in the tray,
   because a paired phone may still be playing through it. */
const {app, BrowserWindow, Tray, Menu, shell, nativeImage} = require("electron");
const path = require("node:path");

let station = null, win = null, tray = null, quitting = false;
if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => { if (win){ win.show(); win.focus(); } else if (station) open(); });

function open(){
  win = new BrowserWindow({width: 1320, height: 900, minWidth: 380, minHeight: 600, backgroundColor: "#15161a", title: "Cartridge Zone", autoHideMenuBar: true,
    webPreferences: {contextIsolation: true, nodeIntegration: false, sandbox: true}});
  win.loadURL(station.url + "/#portal");
  // Links that leave the app (a model's page, a GitHub issue) open in the real browser, never inside this window.
  const outside = url => !url.startsWith(station.url);
  win.webContents.setWindowOpenHandler(({url}) => { if (outside(url)) shell.openExternal(url); return {action: "deny"}; });
  win.webContents.on("will-navigate", (e, url) => { if (outside(url)){ e.preventDefault(); shell.openExternal(url); } });
  win.on("close", e => { if (!quitting && tray){ e.preventDefault(); win.hide(); } });
  win.on("closed", () => { win = null; });
}

app.whenReady().then(async () => {
  const {createStation} = await import("./station.mjs");
  try { station = await createStation({mock: process.argv.includes("--mock"), root: app.isPackaged ? path.join(process.resourcesPath, "site") : undefined}); }
  catch (e) {
    // The usual cause: another copy, or `node station.mjs`, already holds the port. Use that one rather than fail.
    if (e.code !== "EADDRINUSE") throw e;
    station = {url: "http://127.0.0.1:7717", close: async () => {}, status: () => ({})};
  }
  open();
  try {
    tray = new Tray(nativeImage.createEmpty()); tray.setToolTip("Cartridge Zone");
    const menu = () => Menu.buildFromTemplate([
      {label: "Open Cartridge Zone", click: () => { if (win) win.show(); else open(); }},
      {label: station.status().running ? `Running: ${station.status().running.name}` : "No model running", enabled: false},
      {type: "separator"},
      {label: "Quit", click: () => { quitting = true; app.quit(); }}]);
    tray.setContextMenu(menu()); tray.on("click", () => { tray.setContextMenu(menu()); if (win) win.show(); else open(); });
  } catch { tray = null; }   // no tray on this desktop: closing the window quits
});
app.on("window-all-closed", () => { if (!tray || quitting) app.quit(); });
app.on("activate", () => { if (!win && station) open(); else if (win) win.show(); });
app.on("before-quit", e => {
  if (!station || station.closing) return;
  e.preventDefault(); quitting = true; station.closing = true;
  station.close().catch(() => {}).finally(() => app.quit());   // stop llama-server before leaving
});
