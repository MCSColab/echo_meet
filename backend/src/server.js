const http = require('http');
const { URL } = require('url');
const WebSocket = require('ws');
const app = require('./app');
const config = require('./config/env');
const { connectDB } = require('./config/db');
const recordingManager = require('./services/recordingManager');
const { resolveProvider, ensureLocalWhisperWorker } = require('./services/sttService');
const { verifyToken } = require('./services/authService');

function attachWebSockets(server) {
  const dashboardWss = new WebSocket.Server({ noServer: true });
  const audioWss = new WebSocket.Server({ noServer: true });

  const broadcastToDashboard = (type, payload) => {
    const targetUserId = payload?.userId ? String(payload.userId) : null;
    const message = JSON.stringify({ type, payload });
    for (const client of dashboardWss.clients) {
      if (client.readyState !== WebSocket.OPEN) continue;
      if (targetUserId && client.userId !== targetUserId) continue;
      client.send(message);
    }
  };

  dashboardWss.on('connection', (ws, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const token = url.searchParams.get('token') || '';
    const user = verifyToken(token);
    if (!user) {
      ws.close(4001, 'Unauthorized');
      return;
    }
    ws.userId = String(user.id);
  });

  recordingManager.on('meeting:started', (meeting) => broadcastToDashboard('meeting:started', meeting));
  recordingManager.on('meeting:updated', (meeting) => broadcastToDashboard('meeting:updated', meeting));
  recordingManager.on('transcript:entry', (data) => broadcastToDashboard('transcript:entry', data));
  recordingManager.on('meeting:ended', (meeting) => broadcastToDashboard('meeting:ended', meeting));

  audioWss.on('connection', (ws, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const meetingId = url.searchParams.get('meetingId') || '';
    const speaker = url.searchParams.get('speaker') || 'Meeting Audio';

    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        recordingManager.ingestAudioChunk(meetingId, Buffer.from(data), { speaker });
      } else {
        try {
          const msg = JSON.parse(data.toString());
          if (msg.audioBase64) {
            recordingManager.ingestAudioChunk(
              meetingId,
              Buffer.from(msg.audioBase64, 'base64'),
              { speaker: msg.speaker || speaker }
            );
          }
        } catch {
          // Ignore malformed JSON frames
        }
      }
    });
  });

  server.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
    if (pathname === '/ws/dashboard') {
      dashboardWss.handleUpgrade(req, socket, head, (ws) => {
        dashboardWss.emit('connection', ws, req);
      });
    } else if (pathname === '/ws/audio') {
      audioWss.handleUpgrade(req, socket, head, (ws) => {
        audioWss.emit('connection', ws, req);
      });
    } else {
      socket.destroy();
    }
  });
}

async function startServer() {
  await connectDB();

  const server = http.createServer(app);
  attachWebSockets(server);

  server.listen(config.port, () => {
    console.log(`[Server] Listening on http://localhost:${config.port}`);
    if (resolveProvider() === 'local') {
      ensureLocalWhisperWorker().catch((err) => {
        console.error('[STT] Failed to pre-warm local Whisper model:', err.message);
      });
    }
  });
}

startServer().catch((err) => {
  console.error('[Server] Fatal startup error:', err);
  process.exit(1);
});
