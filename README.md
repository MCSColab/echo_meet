# EchoMeet — Zoom Desktop Companion & Meeting Transcription

A lightweight meeting recording and live transcription application that runs alongside the Zoom desktop app.

## Architecture

1. **Desktop Companion (`desktop/`, Electron + Node.js)**:
   - Polls the OS process list (`Zoom.exe` / `ZoomWorkplace.exe` on Windows, `zoom.us` on macOS) to detect when Zoom launches.
   - Displays an explicit **Allow / Deny** permission prompt before any audio capture begins.
   - Captures **Microphone + System Audio** (via `getUserMedia` + `desktopCapturer` loopback), mixes to 16kHz mono PCM16, and streams audio over WebSocket (`/ws/audio`).
   - Provides live recording status, audio level meter, live transcript feed, and a **Stop Recording** button.
2. **Backend (`backend/`, Node.js + Express + MongoDB)**:
   - Manages recording sessions (`POST /api/meetings/start`, `POST /api/meetings/:id/stop`).
   - Streams PCM16 audio to **Deepgram Nova-2** (`DEEPGRAM_API_KEY`), **OpenAI Whisper** (`OPENAI_API_KEY`), or the built-in **Local PCM16 Voice Activity Detector** (`STT_PROVIDER=local`) when no external API key is configured.
   - Persists meeting start time, end time, duration, and timestamped transcript segments in MongoDB, and broadcasts live updates over `/ws/dashboard`.
3. **Web Dashboard (`frontend/`, React + Vite)**:
   - Displays recorded and active meetings with dates, start/end times, and durations.
   - Searchable meeting list and timestamped transcript viewer with `.txt` export.

## Permissions & External Services

- **OS Permissions**: Recording requires explicit user approval in the EchoMeet prompt, plus OS microphone and screen/system-audio capture permissions granted to Electron.
- **Speech-to-Text**: Set `STT_PROVIDER=deepgram` (with `DEEPGRAM_API_KEY`) or `STT_PROVIDER=openai` (with `OPENAI_API_KEY`) in `backend/.env` for cloud word-level transcription. Without an API key, `STT_PROVIDER=local` runs local PCM16 speech-activity detection.

## Running the Application

1. **Backend**:
   ```bash
   cd backend
   npm install
   npm run dev
   ```
2. **Frontend Dashboard**:
   ```bash
   cd frontend
   npm install
   npm run dev
   ```
3. **Electron Desktop Companion**:
   ```bash
   cd desktop
   npm install
   npm start
   ```
4. **Run Backend Real-Audio Test**:
   ```bash
   cd backend
   npm test
   ```
