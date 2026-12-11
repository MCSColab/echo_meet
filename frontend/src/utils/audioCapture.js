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

/**
 * Capture microphone and/or tab/system audio directly from the browser
 * and stream 16kHz mono PCM16 frames to /ws/audio.
 */
export async function startBrowserAudioCapture({ meetingId, audioSource = 'mic' }) {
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
    const sysStream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: true,
    });
    sysStream.getVideoTracks().forEach((t) => t.stop());
    if (sysStream.getAudioTracks().length > 0) {
      streamsToMix.push(sysStream);
    }
  }

  if (streamsToMix.length === 0) {
    throw new Error('No audio track was captured. Make sure audio sharing is enabled.');
  }

  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const wsUrl = `${protocol}//${window.location.host}/ws/audio?meetingId=${encodeURIComponent(meetingId)}`;
  const audioWs = new WebSocket(wsUrl);

  const audioCtx = new AudioContext();
  const destination = audioCtx.createMediaStreamDestination();

  for (const stream of streamsToMix) {
    const src = audioCtx.createMediaStreamSource(stream);
    src.connect(destination);
  }

  const mixedSource = audioCtx.createMediaStreamSource(destination.stream);
  const processorNode = audioCtx.createScriptProcessor(4096, 1, 1);
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  processorNode.onaudioprocess = (e) => {
    if (audioWs.readyState !== WebSocket.OPEN) return;
    const input = e.inputBuffer.getChannelData(0);
    const pcmBuffer = float32ToPcm16(input, audioCtx.sampleRate, 16000);
    audioWs.send(pcmBuffer);
  };

  mixedSource.connect(processorNode);
  processorNode.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  return {
    stop() {
      processorNode.disconnect();
      audioCtx.close().catch(() => {});
      for (const stream of streamsToMix) {
        stream.getTracks().forEach((t) => t.stop());
      }
      if (audioWs.readyState === WebSocket.OPEN || audioWs.readyState === WebSocket.CONNECTING) {
        audioWs.close();
      }
    },
  };
}
