import base64
import json
import os
import re
import sys
import numpy as np
from faster_whisper import WhisperModel


def build_exact_sentences(segments_iter, total_duration_sec=0.0):
    """
    Build sentences using word-level timestamps, then make the timeline
    contiguous from 0.0s to total_duration_sec with zero gaps.
    """
    sentences = []
    current_words = []
    sent_start = None
    sent_end = None
    last_word_end = None

    for seg in segments_iter:
        if getattr(seg, "no_speech_prob", 0.0) > 0.85:
            continue
        if getattr(seg, "avg_logprob", 0.0) < -2.0:
            continue

        words = getattr(seg, "words", None)
        if not words:
            text = (seg.text or "").strip()
            if text:
                sentences.append({
                    "start": float(seg.start),
                    "end": float(seg.end),
                    "voice_start": float(seg.start),
                    "voice_end": float(seg.end),
                    "text": text,
                })
            continue

        for w in words:
            w_text = (w.word or "")
            if not w_text.strip():
                continue

            w_start = float(w.start)
            w_end = float(w.end)

            # Start new sentence if pause between words exceeds 2.0s
            if current_words and last_word_end is not None and (w_start - last_word_end) > 2.0:
                sentences.append(finalize_sentence({
                    "start": sent_start,
                    "end": sent_end,
                    "voice_start": sent_start,
                    "voice_end": sent_end,
                    "text": "".join(current_words),
                }))
                current_words = []
                sent_start = None
                sent_end = None

            if sent_start is None:
                sent_start = w_start
            sent_end = max(w_end, w_start + 0.05)
            last_word_end = w_end
            current_words.append(w_text)

            if re.search(r"[.!?][\"')\]]*$", w_text.strip()):
                sentences.append(finalize_sentence({
                    "start": sent_start,
                    "end": sent_end,
                    "voice_start": sent_start,
                    "voice_end": sent_end,
                    "text": "".join(current_words),
                }))
                current_words = []
                sent_start = None
                sent_end = None

    if current_words and sent_start is not None:
        sentences.append(finalize_sentence({
            "start": sent_start,
            "end": sent_end,
            "voice_start": sent_start,
            "voice_end": sent_end,
            "text": "".join(current_words),
        }))

    # Make timeline contiguous from 0.0 to total_duration_sec (no gaps left)
    if sentences:
        sentences[0]["start"] = 0.0
        for i in range(len(sentences) - 1):
            next_start = max(sentences[i]["start"], sentences[i + 1]["start"])
            sentences[i]["end"] = next_start
            sentences[i + 1]["start"] = next_start
        if total_duration_sec > sentences[-1]["start"]:
            sentences[-1]["end"] = round(total_duration_sec, 3)

    return sentences


def finalize_sentence(seg):
    text = re.sub(r"\s+", " ", seg["text"]).strip()
    if text:
        text = text[0].upper() + text[1:]
        if not re.search(r"[.!?][\"')\]]*$", text):
            text += "."
    return {
        "start": round(seg["start"], 3),
        "end": round(seg["end"], 3),
        "voice_start": round(seg.get("voice_start", seg["start"]), 3),
        "voice_end": round(seg.get("voice_end", seg["end"]), 3),
        "text": text,
    }


def extract_voice_embedding(audio_clip, sample_rate=16000):
    """
    Compute a compact spectral voice timbre vector for speaker clustering.
    """
    if len(audio_clip) < 1600:
        return None

    frame_len = 400
    hop = 160
    n_frames = max(1, (len(audio_clip) - frame_len) // hop)
    window = np.hanning(frame_len)

    spectra = []
    for i in range(0, min(n_frames, 300)):
        start = i * hop
        frame = audio_clip[start:start + frame_len]
        if len(frame) < frame_len:
            break
        if np.sqrt(np.mean(frame ** 2)) < 0.008:
            continue
        mag = np.abs(np.fft.rfft(frame * window))
        bands = np.array_split(np.log1p(mag[2:194]), 24)
        spectra.append(np.array([np.mean(b) for b in bands], dtype=np.float32))

    if len(spectra) < 3:
        return None

    spec_mat = np.vstack(spectra)
    mean_vec = np.mean(spec_mat, axis=0)
    mean_vec = mean_vec - np.mean(mean_vec)
    norm = np.linalg.norm(mean_vec)
    if norm < 1e-6:
        return None
    return mean_vec / norm


def assign_speakers(segments, audio_np, sample_rate=16000, similarity_threshold=0.86):
    """
    Cluster sentence segments by voice embedding similarity into Speaker 1, Speaker 2, etc.
    """
    if not segments:
        return segments

    centroids = []
    counts = []
    last_speaker = "Speaker 1"

    for seg in segments:
        s_idx = max(0, int(seg.get("voice_start", seg["start"]) * sample_rate))
        e_idx = min(len(audio_np), int(seg.get("voice_end", seg["end"]) * sample_rate))
        emb = extract_voice_embedding(audio_np[s_idx:e_idx], sample_rate)

        if emb is None:
            seg["speaker"] = last_speaker
            continue

        if not centroids:
            centroids.append(emb)
            counts.append(1)
            seg["speaker"] = "Speaker 1"
            last_speaker = "Speaker 1"
            continue

        sims = [float(np.dot(emb, c)) for c in centroids]
        best_idx = int(np.argmax(sims))
        best_sim = sims[best_idx]

        if best_sim >= similarity_threshold or len(centroids) >= 8:
            n = counts[best_idx]
            updated = (centroids[best_idx] * n + emb) / (n + 1)
            updated /= max(1e-6, float(np.linalg.norm(updated)))
            centroids[best_idx] = updated
            counts[best_idx] = n + 1
            label = f"Speaker {best_idx + 1}"
        else:
            centroids.append(emb)
            counts.append(1)
            label = f"Speaker {len(centroids)}"

        seg["speaker"] = label
        last_speaker = label

    return segments


def main():
    full_model_size = sys.argv[1] if len(sys.argv) > 1 else "large-v3"
    live_model_size = "small" if full_model_size in ("large-v3", "large-v3-turbo", "medium") else full_model_size

    live_model = WhisperModel(live_model_size, device="cpu", compute_type="int8")
    full_model = live_model if full_model_size == live_model_size else None

    print(
        json.dumps({"ready": True, "liveModel": live_model_size, "fullModel": full_model_size}),
        flush=True,
    )

    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = {}
        try:
            req = json.loads(line)
            req_id = req.get("id", "")
            wav_path = req.get("wavPath")
            audio_b64 = req.get("audioBase64", "")
            is_full_file = bool(wav_path)

            if wav_path and os.path.exists(wav_path):
                with open(wav_path, "rb") as f:
                    raw = f.read()
                pcm_bytes = raw[44:] if raw[:4] == b"RIFF" else raw
            elif audio_b64:
                pcm_bytes = base64.b64decode(audio_b64)
            else:
                print(json.dumps({"id": req_id, "text": "", "segments": []}), flush=True)
                continue

            audio_np = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0

            if len(audio_np) < 4800 or float(np.sqrt(np.mean(audio_np ** 2))) < 0.003:
                print(json.dumps({"id": req_id, "text": "", "segments": []}), flush=True)
                continue

            active_model = live_model
            if is_full_file:
                if full_model is None:
                    full_model = WhisperModel(full_model_size, device="cpu", compute_type="int8")
                active_model = full_model

            segments_iter, _ = active_model.transcribe(
                audio_np,
                beam_size=5 if is_full_file else 1,
                best_of=5 if is_full_file else 1,
                language="en",
                word_timestamps=is_full_file,
                # Disable vad_filter on full-file pass so word timestamps stay 100% locked to WAV timeline
                vad_filter=not is_full_file,
                vad_parameters={
                    "threshold": 0.25,
                    "min_silence_duration_ms": 700,
                    "speech_pad_ms": 350,
                },
                condition_on_previous_text=False,
                no_speech_threshold=0.85,
                log_prob_threshold=-2.0,
                compression_ratio_threshold=2.6,
            )

            if is_full_file:
                total_duration_sec = len(audio_np) / 16000.0
                segments_out = build_exact_sentences(segments_iter, total_duration_sec)
                segments_out = assign_speakers(segments_out, audio_np, 16000)
            else:
                segments_out = []
                for seg in segments_iter:
                    if getattr(seg, "no_speech_prob", 0.0) > 0.85:
                        continue
                    if getattr(seg, "avg_logprob", 0.0) < -2.0:
                        continue
                    text = (seg.text or "").strip()
                    if not text:
                        continue
                    segments_out.append({
                        "start": round(float(seg.start), 3),
                        "end": round(float(seg.end), 3),
                        "text": text,
                    })

            full_text = " ".join(s["text"] for s in segments_out).strip()
            print(
                json.dumps({"id": req_id, "text": full_text, "segments": segments_out}),
                flush=True,
            )
        except Exception as exc:
            print(
                json.dumps({"id": req.get("id", ""), "error": str(exc)}),
                flush=True,
            )


if __name__ == "__main__":
    main()
