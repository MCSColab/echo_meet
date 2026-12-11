const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const WebSocket = require('ws');

process.env.USE_IN_MEMORY_DB = 'true';
process.env.STT_PROVIDER = 'local';

const app = require('../src/app');
const { connectDB, disconnectDB } = require('../src/config/db');
const recordingManager = require('../src/services/recordingManager');
const { shutdownLocalWorker } = require('../src/services/sttService');

let server;
let baseUrl;
let wsBaseUrl;
let wavPath;

function attachWs(httpServer) {
  const audioWss = new WebSocket.Server({ noServer: true });
  audioWss.on('connection', (ws, req) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    const meetingId = url.searchParams.get('meetingId') || '';
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        recordingManager.ingestAudioChunk(meetingId, Buffer.from(data), {
          speaker: 'Zoom Audio',
        });
      }
    });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
    if (pathname === '/ws/audio') {
      audioWss.handleUpgrade(req, socket, head, (ws) => audioWss.emit('connection', ws, req));
    } else {
      socket.destroy();
    }
  });
}

describe('Zoom Companion Recording & Real Audio Pipeline', () => {
  before(async () => {
    await connectDB();
    server = http.createServer(app);
    attachWs(server);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
    wsBaseUrl = `ws://127.0.0.1:${port}`;

    // Generate a real 16kHz 16-bit mono spoken WAV file via Windows SpeechSynthesizer
    wavPath = path.join(os.tmpdir(), `echomeet-test-${Date.now()}.wav`);
    const psScript = [
      'Add-Type -AssemblyName System.Speech;',
      '$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer;',
      '$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono);',
      `$synth.SetOutputToWaveFile('${wavPath.replace(/'/g, "''")}', $fmt);`,
      "$synth.Speak('Hello team, welcome to the Zoom meeting. Audio capture is active.');",
      '$synth.Dispose();',
    ].join(' ');

    execFileSync('powershell', ['-NoProfile', '-Command', psScript]);
  });

  after(async () => {
    shutdownLocalWorker();
    if (wavPath && fs.existsSync(wavPath)) {
      fs.unlinkSync(wavPath);
    }
    await new Promise((resolve) => server.close(resolve));
    await disconnectDB();
  });

  it('records real spoken WAV audio over WebSocket, detects speech segments, and saves meeting to MongoDB', async () => {
    assert.ok(fs.existsSync(wavPath), 'Spoken WAV file should exist');
    const wavBuffer = fs.readFileSync(wavPath);
    // Strip 44-byte RIFF/WAV header to get raw 16kHz PCM16 mono frames
    const pcmData = wavBuffer.subarray(44);
    assert.ok(pcmData.length > 32000, 'Spoken PCM audio should be > 1 second');

    // 0. Register and sign in a user
    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Vishnu Test',
        email: 'vishnu@example.com',
        password: 'password123',
      }),
    });
    assert.equal(regRes.status, 201);
    const { token, user } = await regRes.json();
    assert.ok(token);
    assert.equal(user.email, 'vishnu@example.com');

    const authHeaders = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
    };

    // 1. Start recording with meeting details (simulating user clicking Allow)
    const startRes = await fetch(`${baseUrl}/api/meetings/start`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        title: 'Real Audio Integration Test',
        platform: 'Google Meet',
        participants: ['Vishnu', 'Sarah'],
        notes: 'Weekly architecture sync',
        zoomProcessName: 'Zoom.exe',
        audioSource: 'system+mic',
      }),
    });
    assert.equal(startRes.status, 201);
    const { meeting } = await startRes.json();
    assert.equal(meeting.status, 'recording');

    // 2. Stream real PCM16 frames in 4096-byte chunks over /ws/audio
    const ws = new WebSocket(`${wsBaseUrl}/ws/audio?meetingId=${meeting._id}`);
    await new Promise((resolve, reject) => {
      ws.on('open', resolve);
      ws.on('error', reject);
    });

    const chunkSize = 4096;
    for (let offset = 0; offset < pcmData.length; offset += chunkSize) {
      ws.send(pcmData.subarray(offset, offset + chunkSize));
    }
    // Append 800ms of silence so VAD finalizes the trailing speech segment
    ws.send(Buffer.alloc(25600));

    await new Promise((resolve) => {
      ws.on('close', resolve);
      setTimeout(() => ws.close(), 250);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));

    // 3. Stop recording (simulating user clicking Stop Recording)
    const stopRes = await fetch(`${baseUrl}/api/meetings/${meeting._id}/stop`, {
      method: 'POST',
    });
    assert.equal(stopRes.status, 200);
    const { meeting: stopped } = await stopRes.json();

    assert.equal(stopped.status, 'completed');
    assert.ok(stopped.endTime);
    assert.ok(stopped.audioMetadata.bytesReceived >= pcmData.length);
    assert.ok(stopped.audioFilePath && fs.existsSync(stopped.audioFilePath), 'Recorded WAV file should exist on disk');
    assert.equal(stopped.isReevaluated, true, 'Transcript should be re-evaluated from the recorded WAV file');
    assert.ok(stopped.transcriptEntries.length >= 1, 'Should record at least 1 timestamped transcript segment');
    assert.match(stopped.transcriptEntries[0].speaker, /^Speaker \d+$/);
    assert.ok(stopped.transcriptEntries[0].offsetMs >= 0);

    // Test speaker rename endpoint
    const renameRes = await fetch(`${baseUrl}/api/meetings/${meeting._id}/speakers`, {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify({
        fromSpeaker: stopped.transcriptEntries[0].speaker,
        toSpeaker: 'Alex',
      }),
    });
    assert.equal(renameRes.status, 200);
    const { meeting: renamed } = await renameRes.json();
    assert.equal(renamed.transcriptEntries[0].speaker, 'Alex');

    const fullText = stopped.transcriptEntries.map((e) => e.text.toLowerCase()).join(' ');
    assert.ok(
      fullText.includes('hello') || fullText.includes('zoom') || fullText.includes('meeting'),
      `Expected real Whisper transcription to contain spoken words, got: "${fullText}"`
    );

    // 4. Verify audio endpoint streams the recorded WAV file
    const audioRes = await fetch(`${baseUrl}/api/meetings/${meeting._id}/audio?token=${encodeURIComponent(token)}`);
    assert.equal(audioRes.status, 200);
    assert.equal(audioRes.headers.get('content-type'), 'audio/wav');

    // 5. Verify meeting details & transcript remain retrievable from MongoDB via GET /api/meetings/:id
    const getRes = await fetch(`${baseUrl}/api/meetings/${meeting._id}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(getRes.status, 200);
    const { meeting: fetched } = await getRes.json();
    assert.equal(fetched.title, 'Real Audio Integration Test');
    assert.equal(fetched.platform, 'Google Meet');
    assert.deepEqual(fetched.participants, ['Vishnu', 'Sarah']);
    assert.equal(fetched.notes, 'Weekly architecture sync');
    assert.equal(fetched.transcriptEntries.length, stopped.transcriptEntries.length);

    // 6. Verify strict account isolation: a second account cannot see Account A's meetings
    const regBRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Other User',
        email: 'other@example.com',
        password: 'password123',
      }),
    });
    assert.equal(regBRes.status, 201);
    const { token: tokenB } = await regBRes.json();

    const listBRes = await fetch(`${baseUrl}/api/meetings`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(listBRes.status, 200);
    const listBJson = await listBRes.json();
    assert.equal(listBJson.meetings.length, 0, 'Second account must not see first account meetings');

    const getBRes = await fetch(`${baseUrl}/api/meetings/${meeting._id}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert.equal(getBRes.status, 404, 'Second account must not access first account meeting detail');

    // Clean up test recording file via DELETE
    const delRes = await fetch(`${baseUrl}/api/meetings/${meeting._id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(stopped.audioFilePath), false);
  });
});
