/* ============================================================
   PharmaCare - Electron desktop wrapper
   Runs server.js using Electron's own built-in Node (no separate
   Node.js install needed) and shows the app in its own window.
   User data (database + prescriptions) is kept in the userData
   folder so it stays writable after packaging into an .exe.
   ============================================================ */
const { app, BrowserWindow, dialog, ipcMain, Menu, shell } = require('electron');
const { spawn } = require('child_process');
const net = require('net');
const http = require('http');
const path = require('path');
const fs = require('fs');

let win = null, serverProc = null, serverLog = '';

// Only one copy of the app at a time
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

function waitForServer(port, timeoutMs = 20000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const tryOnce = () => {
      if (serverProc && serverProc.exitCode !== null) return reject(new Error('Server stopped:\n' + serverLog));
      http.get({ host: '127.0.0.1', port, path: '/', timeout: 1000 }, res => { res.resume(); resolve(); })
        .on('error', () => {
          if (Date.now() - start > timeoutMs) reject(new Error('Server did not start in time.\n' + serverLog));
          else setTimeout(tryOnce, 250);
        });
    };
    tryOnce();
  });
}

function startServer(port) {
  // Writable folder: C:\Users\<name>\AppData\Roaming\PharmaCare
  const dataDir = app.getPath('userData');
  fs.mkdirSync(dataDir, { recursive: true });

  // First run: if a starter database is bundled, copy it. Otherwise server.js creates a fresh one.
  const dbSrc = path.join(__dirname, 'pharmacy.db');
  const dbDest = path.join(dataDir, 'pharmacy.db');
  try { if (!fs.existsSync(dbDest) && fs.existsSync(dbSrc)) fs.copyFileSync(dbSrc, dbDest); } catch (e) { serverLog += String(e); }

  // Electron's own Node runs server.js (needs Electron 33+ for node:sqlite)
  serverProc = spawn(process.execPath, [path.join(__dirname, 'server.js')], {
    cwd: dataDir,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', PORT: String(port), DATA_DIR: dataDir },
    windowsHide: true
  });
  serverProc.stdout.on('data', d => { serverLog += d; });
  serverProc.stderr.on('data', d => { serverLog += d; });
  serverProc.on('error', err => { serverLog += String(err); });
}

async function createWindow() {
  try {
    const port = await freePort();
    startServer(port);
    await waitForServer(port);

    win = new BrowserWindow({
      width: 1366, height: 820, minWidth: 1000, minHeight: 640,
      title: 'PharmaCare - Pharmacy Inventory Management',
      autoHideMenuBar: true,
      backgroundColor: '#f3f6fa',
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false }
    });
    win.maximize();
    win.loadURL(`http://127.0.0.1:${port}/`);
    win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });
    win.on('closed', () => { win = null; });
  } catch (err) {
    dialog.showErrorBox('PharmaCare could not start', String(err.message || err));
    app.quit();
  }
}

// "Save as PDF" for invoices / return slips (prints only the open receipt)
ipcMain.handle('save-pdf', async (_e, name) => {
  if (!win) return false;
  const data = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: (String(name || 'invoice').replace(/[^\w.-]/g, '_')) + '.pdf',
    filters: [{ name: 'PDF', extensions: ['pdf'] }]
  });
  if (canceled || !filePath) return false;
  fs.writeFileSync(filePath, data);
  return filePath;
});

app.whenReady().then(() => { Menu.setApplicationMenu(null); createWindow(); });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => { if (serverProc && serverProc.exitCode === null) serverProc.kill(); });
