const EventEmitter = require('events');
const fs = require('fs');
const path = require('path');
const Meeting = require('../models/Meeting');
const {
  createSttSession,
  pcm16ToWav,
  resolveProvider,
  transcribeFullWavFile,
} = require('./sttService');

const RECORDINGS_DIR = path.resolve(__dirname, '../../recordings');

class RecordingManager extends EventEmitter {
  constructor() {
    super();
    this.sessions = new Map();
    if (!fs.existsSync(RECORDINGS_DIR)) {
      fs.mkdirSync(RECORDINGS_DIR, { recursive: true });
    }
  }

  /**
   * Start a new meeting recording session and open a local audio file stream.
   */
  async startRecording({
    userId = null,
    title = 'Zoom Meeting',
    platform = 'Zoom',
    participants = [],
    notes = '',
    zoomProcessName = 'Zoom.exe',
    audioSource = 'system+mic',
    sttProvider: requestedProvider = '',
    skipLiveStt = false,
    startTime = new Date(),
  } = {}) {
    const sttProvider = requestedProvider || resolveProvider();
    const meeting = await Meeting.create({
      userId,
      title,
      platform,
      participants: Array.isArray(participants) ? participants : [],
      notes,
      zoomProcessName,
      audioSource,
      status: 'recording',
      startTime: new Date(startTime),
      sttProvider,
    });

    const meetingId = meeting._id.toString();
    const pcmPath = path.join(RECORDINGS_DIR, `${meetingId}.pcm`);
    const wavPath = path.join(RECORDINGS_DIR, `${meetingId}.wav`);
    const pcmStream = fs.createWriteStream(pcmPath);

    const session = {
      meetingId,
      meeting,
      pcmPath,
      wavPath,
      pcmStream,
      bytesReceived: 0,
      lastSpeaker: 'Meeting Audio',
      skipLiveStt,
      sttSession: null,
      writeQueue: Promise.resolve(),
    };

    if (!skipLiveStt) {
      session.sttSession = createSttSession({
        startTime: meeting.startTime,
        onTranscript: (entry) => {
          session.writeQueue = session.writeQueue
            .then(() => this._appendTranscriptEntry(session, entry))
            .catch((err) => {
              console.error('[Recording] Failed to save transcript entry:', err.message);
            });
        },
        onError: (err) => {
          console.error(`[STT] Error for meeting ${meetingId}:`, err.message);
        },
      });
    }

    this.sessions.set(meetingId, session);
    this.emit('meeting:started', meeting.toObject());
    return meeting;
  }

  /**
   * Append incoming 16kHz PCM16 audio chunk to the recording file and live STT.
   */
  ingestAudioChunk(meetingId, buffer, meta = {}) {
    const session = this.sessions.get(String(meetingId));
    if (!session) {
      return false;
    }

    // Align meeting.startTime to the exact first audio byte so WAV 00:00 matches timestamps
    if (session.bytesReceived === 0 && buffer.length > 0) {
      const now = new Date();
      session.meeting.startTime = now;
      Meeting.findByIdAndUpdate(session.meetingId, { $set: { startTime: now } }).catch(() => {});
    }

    if (meta.speaker) {
      session.lastSpeaker = meta.speaker;
    }
    session.bytesReceived += buffer.length;

    if (session.pcmStream && !session.pcmStream.destroyed) {
      session.pcmStream.write(buffer);
    }

    if (session.sttSession) {
      session.sttSession.sendAudio(buffer, meta);
    }
    return true;
  }

  /**
   * Append a transcript entry sent directly from browser SpeechRecognition (Chrome model).
   */
  async addTranscriptEntry(meetingId, { speaker = 'Speaker', text, offsetMs = 0, endOffsetMs = 0 }) {
    const session = this.sessions.get(String(meetingId));
    const meetingStartMs = session
      ? new Date(session.meeting.startTime).getTime()
      : Date.now();
    const cleanOffset = Math.max(0, Math.round(offsetMs));
    const entry = {
      speaker,
      text: String(text || '').trim(),
      timestamp: new Date(meetingStartMs + cleanOffset),
      offsetMs: cleanOffset,
      endOffsetMs: Math.max(cleanOffset, Math.round(endOffsetMs || cleanOffset + 2000)),
      confidence: 0.95,
    };
    if (!entry.text) return null;

    if (session) {
      session.writeQueue = session.writeQueue.then(() => this._appendTranscriptEntry(session, entry));
      await session.writeQueue;
      return entry;
    }

    await Meeting.findByIdAndUpdate(meetingId, { $push: { transcriptEntries: entry } });
    this.emit('transcript:entry', { meetingId: String(meetingId), entry });
    return entry;
  }

  async _appendTranscriptEntry(session, entry) {
    const updateOps = {
      $push: { transcriptEntries: entry },
      $inc: { transcriptCount: 1 },
      $set: { 'audioMetadata.bytesReceived': session.bytesReceived },
    };
    if (!session.hasPreview) {
      updateOps.$set.previewText = `${entry.speaker}: ${entry.text}`;
      session.hasPreview = true;
    }
    const updated = await Meeting.findByIdAndUpdate(
      session.meetingId,
      updateOps,
      { new: true }
    );

    if (updated) {
      this.emit('transcript:entry', {
        meetingId: session.meetingId,
        userId: updated.userId ? updated.userId.toString() : null,
        entry,
      });
    }
  }

  /**
   * Stop recording, finalize the WAV file on disk, and re-evaluate the full
   * transcript from the recorded audio file before marking the meeting completed.
   */
  async stopRecording(meetingId, endTime = new Date(), { skipReevaluate = false } = {}) {
    const key = String(meetingId);
    const session = this.sessions.get(key);
    let finalBytesReceived = 0;
    let wavPath = '';
    let lastSpeaker = 'Meeting Audio';
    const shouldSkipReevaluate = skipReevaluate || Boolean(session?.skipLiveStt);

    if (session) {
      lastSpeaker = session.lastSpeaker;
      try {
        if (session.sttSession) {
          await session.sttSession.close();
        }
        await session.writeQueue;
        finalBytesReceived = session.bytesReceived;

        // Close PCM stream and convert to a valid 16kHz mono WAV file
        await new Promise((resolve) => {
          if (session.pcmStream && !session.pcmStream.closed) {
            session.pcmStream.end(resolve);
          } else {
            resolve();
          }
        });

        if (fs.existsSync(session.pcmPath)) {
          const pcmData = fs.readFileSync(session.pcmPath);
          if (pcmData.length > 0) {
            const wavBuffer = pcm16ToWav(pcmData, 16000, 1);
            fs.writeFileSync(session.wavPath, wavBuffer);
            wavPath = session.wavPath;
          }
          fs.unlinkSync(session.pcmPath);
        }
      } catch (err) {
        console.error('[Recording] Error finalizing audio file:', err.message);
      }
      this.sessions.delete(key);
    }

    const meeting = await Meeting.findById(key);
    if (!meeting) return null;

    if (finalBytesReceived > 0) {
      meeting.audioMetadata.bytesReceived = finalBytesReceived;
    }
    if (wavPath) {
      meeting.audioFilePath = wavPath;
    }

    // Re-evaluate full transcript from the saved WAV recording (skipped for Chrome Speech API)
    if (!shouldSkipReevaluate && wavPath && fs.existsSync(wavPath)) {
      meeting.status = 'processing';
      await meeting.save();
      this.emit('meeting:updated', meeting.toObject());

      try {
        const reevaluatedEntries = await transcribeFullWavFile(
          wavPath,
          meeting.startTime,
          lastSpeaker
        );
        if (Array.isArray(reevaluatedEntries) && reevaluatedEntries.length > 0) {
          meeting.transcriptEntries = reevaluatedEntries;
          meeting.isReevaluated = true;
        }
      } catch (err) {
        console.error('[Recording] Full-file re-evaluation failed, keeping live transcript:', err.message);
      }
    }

    meeting.finalize(new Date(endTime));
    await meeting.save();

    this.emit('meeting:ended', meeting.toObject());
    return meeting;
  }

  getActiveRecordings() {
    return Array.from(this.sessions.values()).map((s) => ({
      meetingId: s.meetingId,
      title: s.meeting.title,
      startTime: s.meeting.startTime,
      bytesReceived: s.bytesReceived,
    }));
  }
}

module.exports = new RecordingManager();
