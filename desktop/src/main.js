const path = require('path');
const {
  app,
  BrowserWindow,
  desktopCapturer,
  ipcMain,
  Menu,
  nativeImage,
  session,
  shell,
  Tray,
} = require('electron');
const ZoomDetector = require('./zoomDetector');

const BACKEND_URL = process.env.BACKEND_URL || 'http://localhost:5000';
const DASHBOARD_URL = process.env.DASHBOARD_URL || 'http://localhost:5173';

let mainWindow = null;
let promptWindow = null;
let tray = null;
let isQuitting = false;
const zoomDetector = new ZoomDetector({ pollIntervalMs: 3000 });

const state = {
  zoomRunning: false,
  zoomProcessName: 'Zoom.exe',
  isRecording: false,
  activeMeeting: null,
  audioSource: 'system+mic',
  backendUrl: BACKEND_URL,
};

function broadcastState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('companion:state-updated', state);
  }
}

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 480,
    height: 640,
    title: 'EchoMeet Companion',
    resizable: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'companion.html'));
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

function createTray() {
  // 16x16 indigo square PNG icon encoded as data URL
  const icon = nativeImage.createFromDataURL(
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAIklEQVQ4T2Nk+M/wnwEPYBw1YNSAUSNGDRg1YNSAIWMAAF2vAhH5k9z/AAAAAElFTkSuQmCC'
  );
  tray = new Tray(icon);
  tray.setToolTip('EchoMeet Companion — Watching for Zoom');
  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show EchoMeet Companion',
      click: () => {
        if (mainWindow) {
          mainWindow.show();
          mainWindow.focus();
        }
      },
    },
    {
      label: 'Request Recording Now',
      click: () => showPermissionPrompt(),
    },
    {
      label: 'Open Web Dashboard',
      click: () => shell.openExternal(DASHBOARD_URL),
    },
    { type: 'separator' },
    {
      label: 'Quit EchoMeet',
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
  tray.on('double-click', () => {
    if (mainWindow) {
      mainWindow.show();
      mainWindow.focus();
    }
  });
}

function showPermissionPrompt() {
  if (state.isRecording) return;
  if (promptWindow && !promptWindow.isDestroyed()) {
    promptWindow.focus();
    return;
  }

  promptWindow = new BrowserWindow({
    width: 430,
    height: 310,
    title: 'Zoom Meeting Detected',
    alwaysOnTop: true,
    resizable: false,
    minimizable: false,
    maximizable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  promptWindow.loadFile(path.join(__dirname, 'renderer', 'prompt.html'));
  promptWindow.once('ready-to-show', () => {
    promptWindow.show();
    promptWindow.focus();
  });
  promptWindow.on('closed', () => {
    promptWindow = null;
  });
}

function configureMediaPermissions() {
  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media' || permission === 'display-capture' || permission === 'audioCapture') {
      return callback(true);
    }
    callback(false);
  });

  // Enable system audio loopback capture via desktopCapturer when getDisplayMedia is called
  session.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
    try {
      const sources = await desktopCapturer.getSources({ types: ['screen'] });
      callback({ video: sources[0], audio: 'loopback' });
    } catch {
      callback({});
    }
  });
}

app.whenReady().then(() => {
  configureMediaPermissions();
  createTray();
  createMainWindow();

  zoomDetector.on('zoom:launched', ({ processName }) => {
    state.zoomRunning = true;
    state.zoomProcessName = processName;
    broadcastState();
    // Always ask explicit user permission before recording
    showPermissionPrompt();
  });

  zoomDetector.on('zoom:closed', () => {
    state.zoomRunning = false;
    broadcastState();
  });

  zoomDetector.start();
});

app.on('window-all-closed', () => {
  // Keep running in system tray so Zoom detection continues in the background
});

app.on('before-quit', () => {
  isQuitting = true;
  zoomDetector.stop();
});

// IPC Handlers
ipcMain.handle('companion:get-state', () => state);

ipcMain.handle('companion:trigger-prompt', () => {
  showPermissionPrompt();
  return true;
});

ipcMain.handle('prompt:deny', () => {
  if (promptWindow && !promptWindow.isDestroyed()) {
    promptWindow.close();
  }
  return { allowed: false };
});

ipcMain.handle('prompt:allow', async (_event, { title, audioSource } = {}) => {
  if (promptWindow && !promptWindow.isDestroyed()) {
    promptWindow.close();
  }

  const response = await fetch(`${BACKEND_URL}/api/meetings/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: title || `Zoom Meeting (${new Date().toLocaleTimeString()})`,
      zoomProcessName: state.zoomProcessName,
      audioSource: audioSource || 'system+mic',
    }),
  });

  if (!response.ok) {
    throw new Error(`Backend rejected recording start (${response.status})`);
  }

  const { meeting } = await response.json();
  state.isRecording = true;
  state.activeMeeting = meeting;
  state.audioSource = audioSource || 'system+mic';
  broadcastState();

  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    mainWindow.webContents.send('recorder:start-capture', {
      meeting,
      audioSource: state.audioSource,
      backendUrl: BACKEND_URL,
    });
  }

  return { allowed: true, meeting };
});

ipcMain.handle('companion:stop-recording', async () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('recorder:stop-capture');
  }

  if (state.activeMeeting?._id) {
    await fetch(`${BACKEND_URL}/api/meetings/${state.activeMeeting._id}/stop`, {
      method: 'POST',
    });
  }

  state.isRecording = false;
  state.activeMeeting = null;
  broadcastState();
  return { stopped: true };
});

ipcMain.handle('companion:open-dashboard', () => {
  shell.openExternal(DASHBOARD_URL);
  return true;
});
