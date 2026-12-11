const { execFile } = require('child_process');
const EventEmitter = require('events');

const BROWSER_PROCESSES_WIN = ['chrome.exe', 'msedge.exe', 'brave.exe', 'firefox.exe'];
const MEETING_BROWSER_TITLE_RE =
  /(?:^zoom(?:\s+meeting|\s+workplace|\s+[-–—])|\bzoom\s+meeting\b|^meet\s+[-–—]|\bgoogle\s+meet\b)/i;

/**
 * Polls the OS process table to detect when the Zoom desktop client
 * or a browser-based Zoom meeting window opens or closes.
 */
class ZoomDetector extends EventEmitter {
  constructor({ pollIntervalMs = 2500 } = {}) {
    super();
    this.pollIntervalMs = pollIntervalMs;
    this.timer = null;
    this.checking = false;
    this.isZoomRunning = false;
    this.detectedProcess = '';
  }

  start() {
    if (this.timer) return;
    this._check();
    this.timer = setInterval(() => this._check(), this.pollIntervalMs);
  }

  stop() {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async checkNow() {
    return this._check();
  }

  _queryTasklist(imageName) {
    return new Promise((resolve) => {
      execFile(
        'tasklist',
        ['/NH', '/FO', 'CSV', '/FI', `IMAGENAME eq ${imageName}`, '/V'],
        { windowsHide: true, timeout: 4000 },
        (err, stdout) => {
          if (err || !stdout) return resolve([]);
          const rows = [];
          for (const line of stdout.split(/\r?\n/)) {
            if (!line.startsWith('"')) continue;
            const cols = line.match(/"([^"]*)"/g);
            if (!cols || cols.length === 0) continue;
            rows.push({
              imageName: cols[0].replace(/"/g, ''),
              windowTitle: cols.length >= 9 ? cols[8].replace(/"/g, '') : '',
            });
          }
          resolve(rows);
        }
      );
    });
  }

  async _check() {
    if (this.checking) return this.isZoomRunning;
    this.checking = true;

    try {
      if (process.platform === 'win32') {
        let found = '';

        // 1. Check Zoom desktop app
        const zoomRows = await this._queryTasklist('Zoom.exe');
        for (const row of zoomRows) {
          if (row.windowTitle && row.windowTitle !== 'N/A') {
            found = `${row.imageName} (${row.windowTitle})`;
            break;
          }
        }

        // 2. Check browser windows for Zoom Web Client or Google Meet ("Meet - ..." / "Google Meet")
        if (!found) {
          const browserResults = await Promise.all(
            BROWSER_PROCESSES_WIN.map((proc) => this._queryTasklist(proc))
          );
          for (const rows of browserResults) {
            for (const row of rows) {
              if (
                row.windowTitle &&
                row.windowTitle !== 'N/A' &&
                !/echomeet/i.test(row.windowTitle) &&
                MEETING_BROWSER_TITLE_RE.test(row.windowTitle)
              ) {
                found = `${row.imageName} (${row.windowTitle})`;
                break;
              }
            }
            if (found) break;
          }
        }

        this._updateState(Boolean(found), found || 'Zoom.exe');
        return Boolean(found);
      }

      return await new Promise((resolve) => {
        const pattern = process.platform === 'darwin' ? 'zoom.us' : 'zoom';
        execFile('pgrep', ['-i', pattern], { timeout: 4000 }, (err, stdout) => {
          const running = !err && Boolean(stdout.trim());
          this._updateState(running, pattern);
          resolve(running);
        });
      });
    } finally {
      this.checking = false;
    }
  }

  _updateState(running, processName) {
    if (running && !this.isZoomRunning) {
      this.isZoomRunning = true;
      this.detectedProcess = processName;
      this.emit('zoom:launched', { processName });
    } else if (!running && this.isZoomRunning) {
      this.isZoomRunning = false;
      this.detectedProcess = '';
      this.emit('zoom:closed');
    }
  }
}

module.exports = ZoomDetector;
