export function isChromeSpeechSupported() {
  return Boolean(
    typeof window !== 'undefined' &&
      (window.SpeechRecognition || window.webkitSpeechRecognition)
  );
}

/**
 * Start Google Chrome's built-in Web Speech API recognition.
 * Automatically restarts on silence pauses until stop() is called.
 */
export function startChromeSpeechRecognition({
  lang = 'en-IN',
  meetingStartMs = Date.now(),
  onFinal,
  onInterim,
  onError,
}) {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    throw new Error('Google Chrome SpeechRecognition is not supported in this browser.');
  }

  const recognition = new SpeechRecognition();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = lang;

  let stopped = false;
  let segmentStartMs = Math.max(0, Date.now() - meetingStartMs);

  recognition.onresult = (event) => {
    let interimText = '';
    for (let i = event.resultIndex; i < event.results.length; i += 1) {
      const result = event.results[i];
      const transcript = (result[0]?.transcript || '').trim();
      if (!transcript) continue;

      if (result.isFinal) {
        const nowOffsetMs = Math.max(0, Date.now() - meetingStartMs);
        onFinal?.({
          text: transcript,
          offsetMs: segmentStartMs,
          endOffsetMs: nowOffsetMs,
        });
        segmentStartMs = nowOffsetMs;
      } else {
        interimText += `${transcript} `;
      }
    }
    onInterim?.(interimText.trim());
  };

  recognition.onerror = (event) => {
    if (event.error === 'no-speech' || event.error === 'aborted') {
      return;
    }
    onError?.(new Error(`Chrome Speech error: ${event.error}`));
  };

  recognition.onend = () => {
    onInterim?.('');
    if (!stopped) {
      try {
        segmentStartMs = Math.max(0, Date.now() - meetingStartMs);
        recognition.start();
      } catch {
        // Ignore rapid restart race
      }
    }
  };

  recognition.start();

  return {
    stop() {
      stopped = true;
      onInterim?.('');
      try {
        recognition.stop();
      } catch {
        // Ignore if already stopped
      }
    },
  };
}
