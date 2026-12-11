const statusBadge = document.getElementById('statusBadge');
const zoomStatusText = document.getElementById('zoomStatusText');
const timerText = document.getElementById('timerText');
const levelFill = document.getElementById('levelFill');
const promptBtn = document.getElementById('promptBtn');
const stopBtn = document.getElementById('stopBtn');
const dashboardBtn = document.getElementById('dashboardBtn');
const transcriptList = document.getElementById('transcriptList');
const audioSourceLabel = document.getElementById('audioSourceLabel');

let audioCtx = null;
let mediaStreams = [];
let processorNode = null;
let audioWs = null;
let dashboardWs = null;
let timerInterval = null;
let recordingStartMs = 0;

function formatTimer(ms) {
  const secs = Math.max(0, Math.floor(ms / 1000));
  const m = String(Math.floor(secs / 60)).padStart(2, '0');
  const s = String(secs % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function updateUi(state) {
  zoomStatusText.textContent = state.zoomRunning
    ? `Zoom Desktop: Detected (${state.zoomProcessName})`
    : 'Zoom Desktop: Not running';

  if (state.isRecording) {
    statusBadge.textContent = 'Recording';
    statusBadge.className = 'badge recording';
    promptBtn.style.display = 'none';
    stopBtn.style.display = 'inline-block';
  } else if (state.zoomRunning) {
    statusBadge.textContent = 'Zoom Detected';
    statusBadge.className = 'badge zoom-on';
    promptBtn.style.display = 'inline-block';
    stopBtn.style.display = 'none';
  } else {
    statusBadge.textContent = 'Watching for Zoom';
    statusBadge.className = 'badge';
    promptBtn.style.display = 'inline-block';
    stopBtn.style.display = 'none';
  }
}

function float32ToPcm16(float32Array, inputSampleRate, outputSampleRate = 16000) {
  if (inputSampleRate === outputSampleRate) {
    const pcm = new Int16Array(float32Array.length);
    for (let i = 0; i < float32Array.length; i += 1) {
      const s = Math.max(-1, Math.min(1, float32Array[i]));
      pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return pcm.buffer;
  }

  const ratio = inputSampleRate / outputSampleRate;
  const newLength = Math.floor(float32Array.length / ratio);
  const pcm = new Int16Array(newLength);

  for (let i = 0; i < newLength; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(float32Array.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j += 1) {
      sum += float32Array[j];
      count += 1;
    }
    const sample = Math.max(-1, Math.min(1, count > 0 ? sum / count : 0));
    pcm[i] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
  }
  return pcm.buffer;
}

async function startAudioCapture({ meeting, audioSource, backendUrl }) {
  stopAudioCapture();
  transcriptList.innerHTML = '';
  audioSourceLabel.textContent = `Source: ${audioSource}`;

  const wsBase = backendUrl.replace(/^http/, 'ws');
  audioWs = new WebSocket(`${wsBase}/ws/audio?meetingId=${encodeURIComponent(meeting._id)}`);
  dashboardWs = new WebSocket(`${wsBase}/ws/dashboard`);

  dashboardWs.onmessage = (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'transcript:entry' && msg.payload?.meetingId === meeting._id) {
        const entry = msg.payload.entry;
        const div = document.createElement('div');
        div.className = 'entry';
        div.innerHTML = `<span class="entry-time">[${formatTimer(entry.offsetMs)}]</span> <strong>${entry.speaker}:</strong> ${entry.text}`;
        transcriptList.appendChild(div);
        transcriptList.scrollTop = transcriptList.scrollHeight;
      }
    } catch {
      // Ignore malformed frames
    }
  };

  audioCtx = new AudioContext();
  const destination = audioCtx.createMediaStreamDestination();
  const streamsToMix = [];

  if (audioSource.includes('mic')) {
    const micStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    streamsToMix.push(micStream);
  }

  if (audioSource.includes('system')) {
    const sysStream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
    // Stop video track immediately since we only need system loopback audio
    sysStream.getVideoTracks().forEach((t) => t.stop());
    if (sysStream.getAudioTracks().length > 0) {
      streamsToMix.push(sysStream);
    }
  }

  mediaStreams = streamsToMix;
  for (const stream of streamsToMix) {
    const src = audioCtx.createMediaStreamSource(stream);
    src.connect(destination);
  }

  const mixedSource = audioCtx.createMediaStreamSource(destination.stream);
  processorNode = audioCtx.createScriptProcessor(4096, 1, 1);

  processorNode.onaudioprocess = (e) => {
    const input = e.inputBuffer.getChannelData(0);
    let sum = 0;
    for (let i = 0; i < input.length; i += 1) {
      sum += input[i] * input[i];
    }
    const rms = Math.sqrt(sum / input.length);
    levelFill.style.width = `${Math.min(100, Math.round(rms * 400))}%`;

    if (audioWs && audioWs.readyState === WebSocket.OPEN) {
      const pcmBuffer = float32ToPcm16(input, audioCtx.sampleRate, 16000);
      audioWs.send(pcmBuffer);
    }
  };

  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  mixedSource.connect(processorNode);
  processorNode.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  recordingStartMs = Date.now();
  timerInterval = setInterval(() => {
    timerText.textContent = formatTimer(Date.now() - recordingStartMs);
  }, 500);
}

function stopAudioCapture() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  levelFill.style.width = '0%';
  timerText.textContent = '00:00';
  audioSourceLabel.textContent = 'Idle';

  if (processorNode) {
    processorNode.disconnect();
    processorNode = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
  for (const stream of mediaStreams) {
    stream.getTracks().forEach((t) => t.stop());
  }
  mediaStreams = [];
  if (audioWs) {
    audioWs.close();
    audioWs = null;
  }
  if (dashboardWs) {
    dashboardWs.close();
    dashboardWs = null;
  }
}

promptBtn.addEventListener('click', () => window.companionApi.triggerPrompt());
stopBtn.addEventListener('click', () => window.companionApi.stopRecording());
dashboardBtn.addEventListener('click', () => window.companionApi.openDashboard());

window.companionApi.onStateChange(updateUi);
window.companionApi.onStartCapture((payload) => {
  startAudioCapture(payload).catch((err) => {
    transcriptList.innerHTML = `<div class="empty">Audio capture error: ${err.message}</div>`;
  });
});
window.companionApi.onStopCapture(stopAudioCapture);

window.companionApi.getState().then(updateUi);
