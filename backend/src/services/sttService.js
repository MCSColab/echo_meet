const { spawn } = require('child_process');
const path = require('path');
const readline = require('readline');
const WebSocket = require('ws');
const config = require('../config/env');

let localWorker = null;
let localWorkerReadyPromise = null;
let localReqCounter = 0;
const pendingLocalRequests = new Map();

/**
 * Lazily start and keep a persistent Python faster-whisper worker warm in memory.
 */
function ensureLocalWhisperWorker() {
  if (localWorkerReadyPromise) {
    return localWorkerReadyPromise;
  }

  localWorkerReadyPromise = new Promise((resolve, reject) => {
    const scriptPath = path.join(__dirname, 'local_stt.py');
    const modelName = config.stt.localModel || 'large-v3';
    const proc = spawn('python', [scriptPath, modelName], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    localWorker = proc;

    const rl = readline.createInterface({ input: proc.stdout });
    let isReady = false;

    rl.on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.ready) {
          isReady = true;
          console.log(
            `[STT] Local Whisper ready (live: ${msg.liveModel || msg.model}, post-meeting: ${msg.fullModel || msg.model})`
          );
          resolve(proc);
          return;
        }
        if (msg.id && pendingLocalRequests.has(msg.id)) {
          const { resolveReq, rejectReq } = pendingLocalRequests.get(msg.id);
          pendingLocalRequests.delete(msg.id);
          if (msg.error) {
            rejectReq(new Error(msg.error));
          } else {
            resolveReq({
              text: msg.text || '',
              segments: Array.isArray(msg.segments) ? msg.segments : [],
            });
          }
        }
      } catch {
        // Ignore non-JSON output
      }
    });

    proc.stderr.on('data', (chunk) => {
      const text = chunk.toString().trim();
      if (text) {
        console.error('[STT-Local]', text);
      }
    });

    proc.on('exit', (code) => {
      localWorker = null;
      localWorkerReadyPromise = null;
      for (const { rejectReq } of pendingLocalRequests.values()) {
        rejectReq(new Error(`Local Whisper worker exited with code ${code}`));
      }
      pendingLocalRequests.clear();
      if (!isReady) {
        reject(new Error(`Local Whisper worker failed to start (exit code ${code})`));
      }
    });
  });

  return localWorkerReadyPromise;
}

async function transcribeWithLocalWhisper(pcmBuffer) {
  await ensureLocalWhisperWorker();
  const id = String(++localReqCounter);
  const res = await new Promise((resolveReq, rejectReq) => {
    pendingLocalRequests.set(id, { resolveReq, rejectReq });
    const payload = JSON.stringify({
      id,
      audioBase64: pcmBuffer.toString('base64'),
    });
    localWorker.stdin.write(`${payload}\n`);
  });
  return res.text || '';
}

/**
 * Re-evaluate an entire recorded WAV file after the meeting ends for higher accuracy
 * and exact segment timestamps.
 */
async function transcribeFullWavFile(wavPath, meetingStartTime, speaker = 'Meeting Audio') {
  const meetingStartMs = new Date(meetingStartTime).getTime();
  const provider = resolveProvider();

  if (provider === 'local') {
    await ensureLocalWhisperWorker();
    const id = String(++localReqCounter);
    const res = await new Promise((resolveReq, rejectReq) => {
      pendingLocalRequests.set(id, { resolveReq, rejectReq });
      const payload = JSON.stringify({ id, wavPath });
      localWorker.stdin.write(`${payload}\n`);
    });

    return (res.segments || []).map((seg) => {
      const offsetMs = Math.max(0, Math.round(seg.start * 1000));
      const endOffsetMs = Math.max(offsetMs, Math.round(seg.end * 1000));
      return {
        speaker: seg.speaker || speaker,
        text: seg.text,
        timestamp: new Date(meetingStartMs + offsetMs),
        offsetMs,
        endOffsetMs,
        confidence: 0.94,
      };
    });
  }

  return null;
}

/**
 * Resolve which Speech-to-Text engine is active based on env configuration.
 */
function resolveProvider() {
  const configured = config.stt.provider;
  if (configured === 'deepgram' && config.stt.deepgramApiKey) {
    return 'deepgram';
  }
  if (configured === 'openai' && config.stt.openaiApiKey) {
    return 'openai';
  }
  return 'local';
}

/**
 * Create a live Speech-to-Text session for an active meeting recording.
 * Expects 16kHz, 16-bit signed little-endian mono PCM audio buffers.
 */
function createSttSession({ startTime, onTranscript, onError }) {
  const provider = resolveProvider();
  const meetingStartMs = new Date(startTime).getTime();

  if (provider === 'deepgram') {
    return createDeepgramSession({ meetingStartMs, onTranscript, onError });
  }

  if (provider === 'openai') {
    return createOpenAiChunkedSession({ meetingStartMs, onTranscript, onError });
  }

  return createLocalWhisperSession({ meetingStartMs, onTranscript, onError });
}

function createDeepgramSession({ meetingStartMs, onTranscript, onError }) {
  const url =
    'wss://api.deepgram.com/v1/listen?model=nova-2&encoding=linear16&sample_rate=16000&channels=1&punctuate=true&diarize=true&smart_format=true';

  const ws = new WebSocket(url, {
    headers: {
      Authorization: `Token ${config.stt.deepgramApiKey}`,
    },
  });

  let isOpen = false;
  const pendingChunks = [];

  ws.on('open', () => {
    isOpen = true;
    while (pendingChunks.length > 0) {
      ws.send(pendingChunks.shift());
    }
  });

  ws.on('message', (raw) => {
    try {
      const data = JSON.parse(raw.toString());
      const alt = data?.channel?.alternatives?.[0];
      if (!alt || !alt.transcript || !alt.transcript.trim() || !data.is_final) {
        return;
      }

      const firstWord = alt.words?.[0];
      const lastWord = alt.words?.[alt.words.length - 1];
      const speakerIndex = firstWord?.speaker ?? 0;
      const offsetMs = firstWord
        ? Math.round(firstWord.start * 1000)
        : Math.max(0, Date.now() - meetingStartMs);
      const endOffsetMs = lastWord ? Math.round(lastWord.end * 1000) : offsetMs + 2000;

      onTranscript({
        speaker: `Speaker ${speakerIndex + 1}`,
        text: alt.transcript.trim(),
        timestamp: new Date(meetingStartMs + offsetMs),
        offsetMs,
        endOffsetMs,
        confidence: typeof alt.confidence === 'number' ? alt.confidence : 0.95,
      });
    } catch (err) {
      onError?.(err);
    }
  });

  ws.on('error', (err) => onError?.(err));

  return {
    provider: 'deepgram',
    sendAudio(buffer) {
      if (!buffer || buffer.length === 0) return;
      if (isOpen && ws.readyState === WebSocket.OPEN) {
        ws.send(buffer);
      } else if (ws.readyState === WebSocket.CONNECTING) {
        pendingChunks.push(buffer);
      }
    },
    async close() {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'CloseStream' }));
        ws.close();
      }
    },
  };
}

function createOpenAiChunkedSession({ meetingStartMs, onTranscript, onError }) {
  const SAMPLE_RATE = 16000;
  const BYTES_PER_SEC = SAMPLE_RATE * 2;
  const FLUSH_THRESHOLD_BYTES = BYTES_PER_SEC * 5;

  let bufferedChunks = [];
  let bufferedBytes = 0;
  let totalBytesProcessed = 0;
  let speakerLabel = 'Meeting Audio';

  async function flushChunk() {
    if (bufferedBytes === 0) return;
    const pcm = Buffer.concat(bufferedChunks);
    const chunkStartOffsetMs = Math.round((totalBytesProcessed / BYTES_PER_SEC) * 1000);
    totalBytesProcessed += pcm.length;
    bufferedChunks = [];
    bufferedBytes = 0;

    try {
      const wavBuffer = pcm16ToWav(pcm, SAMPLE_RATE, 1);
      const form = new FormData();
      form.append('file', new Blob([wavBuffer], { type: 'audio/wav' }), 'segment.wav');
      form.append('model', 'whisper-1');
      form.append('response_format', 'verbose_json');
      form.append('timestamp_granularities[]', 'segment');

      const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.stt.openaiApiKey}`,
        },
        body: form,
      });

      if (!response.ok) {
        throw new Error(`OpenAI Whisper error: ${response.status} ${response.statusText}`);
      }

      const result = await response.json();
      const segments =
        Array.isArray(result.segments) && result.segments.length > 0
          ? result.segments
          : [{ start: 0, end: pcm.length / BYTES_PER_SEC, text: result.text || '' }];

      for (const seg of segments) {
        if (!seg.text || !seg.text.trim()) continue;
        const offsetMs = chunkStartOffsetMs + Math.round((seg.start || 0) * 1000);
        const endOffsetMs = chunkStartOffsetMs + Math.round((seg.end || seg.start || 0) * 1000);
        onTranscript({
          speaker: speakerLabel,
          text: seg.text.trim(),
          timestamp: new Date(meetingStartMs + offsetMs),
          offsetMs,
          endOffsetMs,
          confidence: 0.94,
        });
      }
    } catch (err) {
      onError?.(err);
    }
  }

  return {
    provider: 'openai',
    sendAudio(buffer, meta = {}) {
      if (meta.speaker) speakerLabel = meta.speaker;
      if (!buffer || buffer.length === 0) return;
      bufferedChunks.push(Buffer.from(buffer));
      bufferedBytes += buffer.length;
      if (bufferedBytes >= FLUSH_THRESHOLD_BYTES) {
        flushChunk();
      }
    },
    async close() {
      await flushChunk();
    },
  };
}

/**
 * Local in-built Whisper (faster-whisper tiny.en) session.
 * Uses PCM16 RMS VAD to segment speech chunks and transcribes them offline.
 */
function createLocalWhisperSession({ meetingStartMs, onTranscript, onError }) {
  const SAMPLE_RATE = 16000;
  const BYTES_PER_MS = (SAMPLE_RATE * 2) / 1000;
  const RMS_THRESHOLD = 120;
  const MAX_CHUNK_MS = 3000;

  let totalBytes = 0;
  let inSpeech = false;
  let speechStartMs = 0;
  let silenceAccumMs = 0;
  let speechBuffers = [];
  let lastSpeaker = 'Meeting Audio';
  let transcribeQueue = Promise.resolve();

  // Warm up the local Whisper model as soon as a recording starts
  ensureLocalWhisperWorker().catch((err) => onError?.(err));

  function enqueueFlush(endMs) {
    if (speechBuffers.length === 0) return;
    const pcm = Buffer.concat(speechBuffers);
    const segStartMs = Math.round(speechStartMs);
    const segEndMs = Math.round(endMs);
    const speaker = lastSpeaker;
    speechBuffers = [];

    if (segEndMs - segStartMs < 250) return;

    transcribeQueue = transcribeQueue.then(async () => {
      try {
        const text = await transcribeWithLocalWhisper(pcm);
        if (text && text.trim()) {
          onTranscript({
            speaker,
            text: text.trim(),
            timestamp: new Date(meetingStartMs + segStartMs),
            offsetMs: segStartMs,
            endOffsetMs: segEndMs,
            confidence: 0.92,
          });
        }
      } catch (err) {
        onError?.(err);
      }
    });
  }

  return {
    provider: 'local',
    sendAudio(buffer, meta = {}) {
      if (meta.speaker) lastSpeaker = meta.speaker;
      if (!buffer || buffer.length < 2) return;

      const rms = computePcm16Rms(buffer);
      const chunkStartMs = totalBytes / BYTES_PER_MS;
      const chunkDurationMs = buffer.length / BYTES_PER_MS;
      totalBytes += buffer.length;
      const chunkEndMs = chunkStartMs + chunkDurationMs;

      if (rms >= RMS_THRESHOLD) {
        if (!inSpeech) {
          inSpeech = true;
          speechStartMs = chunkStartMs;
        }
        speechBuffers.push(Buffer.from(buffer));
        silenceAccumMs = 0;

        if (chunkEndMs - speechStartMs >= MAX_CHUNK_MS) {
          enqueueFlush(chunkEndMs);
          speechStartMs = chunkEndMs;
        }
      } else if (inSpeech) {
        speechBuffers.push(Buffer.from(buffer));
        silenceAccumMs += chunkDurationMs;
        if (silenceAccumMs >= 600) {
          enqueueFlush(chunkEndMs - silenceAccumMs);
          inSpeech = false;
          silenceAccumMs = 0;
        }
      }
    },
    async close() {
      if (inSpeech) {
        enqueueFlush(totalBytes / BYTES_PER_MS);
        inSpeech = false;
      }
      await transcribeQueue;
    },
  };
}

function computePcm16Rms(buffer) {
  const sampleCount = Math.floor(buffer.length / 2);
  if (sampleCount === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    const sample = buffer.readInt16LE(i * 2);
    sumSquares += sample * sample;
  }
  return Math.sqrt(sumSquares / sampleCount);
}

function pcm16ToWav(pcmBuffer, sampleRate = 16000, channels = 1) {
  const byteRate = sampleRate * channels * 2;
  const blockAlign = channels * 2;
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);

  return Buffer.concat([header, pcmBuffer]);
}

function shutdownLocalWorker() {
  if (localWorker) {
    localWorker.kill();
    localWorker = null;
    localWorkerReadyPromise = null;
  }
}

module.exports = {
  createSttSession,
  resolveProvider,
  pcm16ToWav,
  computePcm16Rms,
  transcribeFullWavFile,
  ensureLocalWhisperWorker,
  shutdownLocalWorker,
};
