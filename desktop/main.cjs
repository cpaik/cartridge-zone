/* The desktop app: an Electron window, a tray icon and an updater around the station.
   The window is a browser pointed at the station's own page; everything the app does lives in station.mjs, so the same
   thing runs headless with `node station.mjs`. Closing the window leaves the app in the tray, because a paired phone may
   still be playing through it. Started at login (--hidden) it opens no window at all. */
const {app, BrowserWindow, Tray, Menu, shell, nativeImage, dialog} = require("electron");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

const MAC = process.platform === "darwin", WIN = process.platform === "win32", LINUX = process.platform === "linux";
const mock = process.argv.includes("--mock"), fresh = process.argv.includes("--fresh");
const RELEASES = "https://github.com/cpaik/cartridge-zone/releases/latest";
let station = null, win = null, tray = null, quitting = false;

/* The window only ever shows this computer's own page, so the browser engine has nothing to fetch for itself:
   no component downloads, no background checks. The app's only outside traffic is what the station does (see station.mjs)
   and the update check below. */
app.commandLine.appendSwitch("disable-component-update");
app.commandLine.appendSwitch("disable-background-networking");
app.commandLine.appendSwitch("disable-features", "MediaRouter,OptimizationHints,Translate");

if (!app.requestSingleInstanceLock()) app.quit();
app.on("second-instance", () => show());

/* ---------- start at login ---------- */
const autostartFile = path.join(os.homedir(), ".config", "autostart", "igloo.desktop");
function autostart(){
  if (LINUX) return fs.existsSync(autostartFile);
  try { return app.getLoginItemSettings({args: ["--hidden"]}).openAtLogin; } catch { return false; }
}
function setAutostart(on){
  if (!app.isPackaged) return;   // from source this would register the bare Electron binary
  if (LINUX){
    if (!on) return fs.rmSync(autostartFile, {force: true});
    fs.mkdirSync(path.dirname(autostartFile), {recursive: true});
    fs.writeFileSync(autostartFile, `[Desktop Entry]\nType=Application\nName=Igloo\nExec="${process.env.APPIMAGE || process.execPath}" --hidden\nX-GNOME-Autostart-enabled=true\n`);
  } else app.setLoginItemSettings({openAtLogin: on, args: ["--hidden"]});
}
const startedHidden = () => process.argv.includes("--hidden") || (MAC && app.getLoginItemSettings().wasOpenedAtLogin);

/* ---------- updates ----------
   electron-updater reads the newest release on GitHub, checks the download against the hash published with it, and
   installs it when the app next quits (or at once, from the "Restart to update" button). */
const update = {state: "idle", version: "", percent: 0, note: "", checked: 0};
let updater = null;
function checkForUpdates(force){
  if (!updater || (!force && station?.cfg?.updates === false)) return;
  updater.checkForUpdates().catch(() => {});
}
function startUpdater(){
  if (!app.isPackaged || mock) return;
  try { updater = require("electron-updater").autoUpdater; } catch { return; }
  updater.autoDownload = true; updater.autoInstallOnAppQuit = true; updater.logger = null;
  updater.on("checking-for-update", () => { if (update.state !== "ready") update.state = "checking"; });
  updater.on("update-not-available", () => { update.state = "current"; update.checked = Date.now(); });
  updater.on("update-available", i => { update.state = "downloading"; update.version = i.version; update.percent = 0; });
  updater.on("download-progress", p => { update.percent = Math.round(p.percent || 0); });
  updater.on("update-downloaded", i => { update.state = "ready"; update.version = i.version; refreshTray(); });
  // Without a code-signing certificate macOS refuses to swap the app in place. Say so, and point at the download.
  updater.on("error", e => { update.state = update.version ? "manual" : "error"; update.note = String(e?.message || e).split("\n")[0].slice(0, 160); });
  checkForUpdates();
  setInterval(checkForUpdates, 6 * 3600000).unref();
}
async function installUpdate(){
  if (!updater || update.state !== "ready") return;
  quitting = true; station.closing = true;
  await station.close().catch(() => {});
  updater.quitAndInstall();
}
const bridge = {
  info: () => ({shell: true, packaged: app.isPackaged, platform: process.platform, appVersion: app.getVersion(), autostart: autostart(), canAutostart: app.isPackaged, update: {...update}, releases: RELEASES}),
  async set(p){
    if (typeof p.autostart === "boolean") setAutostart(p.autostart);
    if (p.check || p.updates === true) checkForUpdates(true);
    if (p.install) setTimeout(installUpdate, 150);   // let the page get its answer first
  }
};

/* ---------- window and tray ---------- */
function show(hash){
  if (!station) return;
  if (win){ if (hash) win.loadURL(station.url + "/" + hash); win.show(); win.focus(); return; }
  win = new BrowserWindow({width: 1360, height: 900, minWidth: 380, minHeight: 600, backgroundColor: "#0b0c10", show: false, title: "Igloo", autoHideMenuBar: true,
    icon: LINUX ? path.join(__dirname, "assets", "icon.png") : undefined,
    // The page draws its own title bar (the dark header), so the app reads as one surface instead of a web page in a frame.
    ...(MAC ? {titleBarStyle: "hiddenInset", trafficLightPosition: {x: 16, y: 19}} : WIN ? {titleBarStyle: "hidden", titleBarOverlay: {color: "#101218", symbolColor: "#9aa0b0", height: 54}} : {}),
    webPreferences: {contextIsolation: true, nodeIntegration: false, sandbox: true}});
  win.once("ready-to-show", () => win.show());
  win.loadURL(station.url + "/" + (hash || "#portal"));
  /* This window shows one thing: the station's page. Nothing else loads in it, and it opens no windows of its own.
     Links that leave the app (a model's page, a GitHub issue) go to the real browser, and only https ones: handing any
     other kind of address (file:, smb:, another program's own scheme) to the system could run something. */
  const home = new URL(station.url).origin;
  const inside = url => { try { return new URL(url).origin === home; } catch { return false; } };
  const openOutside = url => { try { if (new URL(url).protocol === "https:") shell.openExternal(url); } catch {} };
  win.webContents.setWindowOpenHandler(({url}) => { if (!inside(url)) openOutside(url); return {action: "deny"}; });
  win.webContents.on("will-navigate", (e, url) => { if (!inside(url)){ e.preventDefault(); openOutside(url); } });
  // A game's frame is built from text and stays what it was built as: it may never become some other page.
  win.webContents.on("will-frame-navigate", e => { if (!e.isMainFrame && !/^about:(srcdoc|blank)$/.test(e.url)) e.preventDefault(); });
  win.webContents.on("will-attach-webview", e => e.preventDefault());
  /* Permissions: the page copies text to the clipboard, and a game may go full screen or capture the pointer. Nothing in
     here gets the camera, the microphone, the location, notifications, or a USB, serial, HID or Bluetooth device. */
  const ses = win.webContents.session, PAGE_MAY = new Set(["clipboard-sanitized-write"]), ANY_MAY = new Set(["fullscreen", "pointerLock"]);
  const may = (permission, url, mainFrame) => ANY_MAY.has(permission) || (PAGE_MAY.has(permission) && mainFrame !== false && inside(url || ""));
  ses.setPermissionRequestHandler((wc, permission, cb, d) => cb(may(permission, d?.requestingUrl, d?.isMainFrame)));
  ses.setPermissionCheckHandler((wc, permission, origin, d) => may(permission, d?.requestingUrl || origin, d?.isMainFrame));
  ses.setDevicePermissionHandler(() => false);
  try { win.webContents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp"); } catch {}   // no peer connections straight out to the network
  win.on("close", e => { if (!quitting && tray){ e.preventDefault(); win.hide(); } });
  win.on("closed", () => { win = null; });
}
function refreshTray(){
  if (!tray) return;
  const s = station.status ? station.status() : {}, dl = Object.values(s.downloads || {}).find(d => !d.error && d.total);
  tray.setContextMenu(Menu.buildFromTemplate([
    {label: "Open Igloo", click: () => show()},
    {type: "separator"},
    {label: s.running ? `Running: ${s.running.name}` : s.starting ? "Starting a model…" : "No model running", enabled: false},
    ...(dl ? [{label: `Downloading: ${Math.round(dl.done / dl.total * 100)}%`, enabled: false}] : []),
    {label: s.phone ? `Phone play is on${s.devices ? ` · ${s.devices} paired` : ""}` : "Phone play is off", click: () => show("#console")},
    ...(update.state === "ready" ? [{type: "separator"}, {label: `Restart to update to ${update.version}`, click: installUpdate}] : []),
    {type: "separator"},
    {label: "Quit", click: () => { quitting = true; app.quit(); }}]));
}

app.whenReady().then(async () => {
  app.setAppUserModelId("io.github.cpaik.igloo");
  const {createStation, CATALOG_URL} = await import("./station.mjs");
  const opts = {mock, mockFresh: fresh, app: bridge, catalogUrl: mock ? "" : CATALOG_URL,
    home: fresh ? fs.mkdtempSync(path.join(os.tmpdir(), "igloo-demo-")) : undefined,
    root: app.isPackaged ? path.join(process.resourcesPath, "site") : undefined,
    engineDirs: [app.isPackaged ? path.join(process.resourcesPath, "engine") : path.join(__dirname, "vendor", "engine", `${MAC ? "mac" : WIN ? "win" : process.platform}-${process.arch}`)],
    tunnelDirs: [app.isPackaged ? path.join(process.resourcesPath, "tunnel") : path.join(__dirname, "vendor", "tunnel", `${MAC ? "mac" : WIN ? "win" : process.platform}-${process.arch}`)]};
  try { station = await createStation(opts); }
  catch (e) {
    // The usual cause: `node station.mjs` already holds the port. Use that one, but only if it really is a station:
    // this window must never show whatever other program happens to be listening there.
    if (e.code !== "EADDRINUSE") throw e;
    let theirs = null; try { theirs = await (await fetch("http://127.0.0.1:7717/igloo/hello", {signal: AbortSignal.timeout(3000)})).json(); } catch {}
    if (theirs?.app !== "igloo-station"){ dialog.showErrorBox("Igloo can't start", "Another program is using port 7717 on this computer. Close it and open Igloo again."); quitting = true; app.quit(); return; }
    station = {url: "http://127.0.0.1:7717", close: async () => {}, status: () => ({}), cfg: {}};
  }
  try {
    const img = nativeImage.createFromPath(path.join(__dirname, "assets", MAC ? "trayTemplate.png" : "tray.png"));
    if (MAC) img.setTemplateImage(true);
    tray = new Tray(img); tray.setToolTip("Igloo");
    refreshTray(); setInterval(refreshTray, 5000).unref();
    tray.on("click", () => { if (!MAC) show(); });
  } catch { tray = null; }   // no tray on this desktop: closing the window quits
  if (!(startedHidden() && tray)) show();
  startUpdater();
});
app.on("window-all-closed", () => { if (!tray || quitting) app.quit(); });
app.on("activate", () => show());
app.on("before-quit", e => {
  if (!station || station.closing) return;
  e.preventDefault(); quitting = true; station.closing = true;
  station.close().catch(() => {}).finally(() => app.quit());   // stop the model before leaving
});
