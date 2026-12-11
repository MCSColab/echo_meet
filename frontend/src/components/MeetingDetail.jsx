import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Check,
  Clock,
  Copy,
  Download,
  Edit2,
  Mic,
  RefreshCw,
  Search,
  Square,
  Trash2,
  Video,
} from 'lucide-react';
import { formatDate, formatDuration, formatOffset, formatTime } from '../utils/format';
import { getMeetingAudioUrl } from '../api/meetings';
import { HighlightText } from '../utils/highlight';

const SPEAKER_COLORS = [
  { bg: '#eef2ff', text: '#4338ca', border: '#c7d2fe' },
  { bg: '#ecfdf5', text: '#047857', border: '#a7f3d0' },
  { bg: '#fffbeb', text: '#b45309', border: '#fde68a' },
  { bg: '#f0f9ff', text: '#0369a1', border: '#bae6fd' },
  { bg: '#fdf2f8', text: '#be185d', border: '#fbcfe8' },
  { bg: '#f5f3ff', text: '#6d28d9', border: '#ddd6fe' },
];

export default function MeetingDetail({
  meeting,
  loading,
  onDelete,
  onStop,
  onRenameSpeaker,
  onEditDialogue,
  onUpdateDetails,
  onReevaluate,
  interimText = '',
  globalSearch = '',
}) {
  const [transcriptFilter, setTranscriptFilter] = useState('');
  const [speakerFilter, setSpeakerFilter] = useState('all');
  const [copied, setCopied] = useState(false);
  const [currentAudioMs, setCurrentAudioMs] = useState(0);
  const [editingSpeaker, setEditingSpeaker] = useState(null);
  const [speakerDraft, setSpeakerDraft] = useState('');
  const [editingEntryId, setEditingEntryId] = useState(null);
  const [dialogueDraft, setDialogueDraft] = useState('');
  const [editingDetails, setEditingDetails] = useState(false);
  const [reevaluating, setReevaluating] = useState(false);
  const [detailsDraft, setDetailsDraft] = useState({
    title: '',
    platform: 'Zoom',
    participants: '',
    notes: '',
  });
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const audioRef = useRef(null);
  const feedRef = useRef(null);

  const isRecording = meeting?.status === 'recording';
  const canSeekAudio = Boolean(meeting?.audioFilePath && meeting?.status === 'completed');

  useEffect(() => {
    setSpeakerFilter('all');
    setEditingDetails(false);
    setEditingSpeaker(null);
    setEditingEntryId(null);
  }, [meeting?._id]);

  // Live elapsed timer while recording
  useEffect(() => {
    if (!isRecording || !meeting?.startTime) {
      setElapsedSeconds(0);
      return undefined;
    }
    const updateElapsed = () => {
      const diff = Math.max(0, Math.floor((Date.now() - new Date(meeting.startTime).getTime()) / 1000));
      setElapsedSeconds(diff);
    };
    updateElapsed();
    const timer = setInterval(updateElapsed, 1000);
    return () => clearInterval(timer);
  }, [isRecording, meeting?.startTime]);

  // Auto-scroll transcript feed while recording
  useEffect(() => {
    if (isRecording && feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight;
    }
  }, [isRecording, meeting?.transcriptEntries?.length, interimText]);

  const speakerColorMap = useMemo(() => {
    const map = new Map();
    let idx = 0;
    for (const entry of meeting?.transcriptEntries || []) {
      const name = entry.speaker || 'Speaker';
      if (!map.has(name)) {
        map.set(name, SPEAKER_COLORS[idx % SPEAKER_COLORS.length]);
        idx += 1;
      }
    }
    return map;
  }, [meeting]);

  const speakersList = useMemo(() => Array.from(speakerColorMap.keys()), [speakerColorMap]);
  const activeHighlightQuery = transcriptFilter.trim() || globalSearch.trim();

  const filteredEntries = useMemo(() => {
    if (!meeting?.transcriptEntries) return [];
    const q = transcriptFilter.trim().toLowerCase();
    return meeting.transcriptEntries.filter((entry) => {
      if (speakerFilter !== 'all' && entry.speaker !== speakerFilter) {
        return false;
      }
      if (!q) return true;
      return (
        entry.text.toLowerCase().includes(q) ||
        entry.speaker.toLowerCase().includes(q)
      );
    });
  }, [meeting, transcriptFilter, speakerFilter]);

  const handleSeekTo = (offsetMs) => {
    if (!canSeekAudio || !audioRef.current) return;
    const targetSeconds = Math.max(0, (offsetMs || 0) / 1000);
    audioRef.current.currentTime = targetSeconds;
    setCurrentAudioMs(offsetMs || 0);
    audioRef.current.play().catch(() => {});
  };

  if (loading) {
    return (
      <div className="detail-empty">
        <p>Loading meeting transcript...</p>
      </div>
    );
  }

  if (!meeting) {
    return (
      <div className="detail-empty">
        <Video size={40} className="muted-icon" />
        <h3>Select a meeting</h3>
        <p>Choose a recorded meeting from the list to view its start/end times, duration, and timestamped transcript.</p>
      </div>
    );
  }

  const buildPlainTranscript = () => {
    const header = [
      `Meeting: ${meeting.title}`,
      `Platform: ${meeting.platform || 'Zoom'}`,
      `Date: ${formatDate(meeting.startTime)}`,
      `Start: ${formatTime(meeting.startTime)}`,
      `End: ${meeting.endTime ? formatTime(meeting.endTime) : 'Recording'}`,
      `Duration: ${formatDuration(meeting.durationSeconds)}`,
      meeting.participants?.length ? `Participants: ${meeting.participants.join(', ')}` : '',
      meeting.notes ? `Notes: ${meeting.notes}` : '',
      '',
      '--- Transcript ---',
      '',
    ]
      .filter(Boolean)
      .join('\n');

    const lines = (meeting.transcriptEntries || []).map(
      (entry) => `[${formatOffset(entry.offsetMs)}] ${entry.speaker}: ${entry.text}`
    );

    return `${header}\n${lines.join('\n')}`;
  };

  const handleCopy = async () => {
    await navigator.clipboard.writeText(buildPlainTranscript());
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleDownload = () => {
    const blob = new Blob([buildPlainTranscript()], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${meeting.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-transcript.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const openDetailsEditor = () => {
    setDetailsDraft({
      title: meeting.title || '',
      platform: meeting.platform || 'Zoom',
      participants: (meeting.participants || []).join(', '),
      notes: meeting.notes || '',
    });
    setEditingDetails(true);
  };

  const handleSaveDetails = async (e) => {
    e.preventDefault();
    if (!onUpdateDetails) return;
    await onUpdateDetails(meeting._id, detailsDraft);
    setEditingDetails(false);
  };

  return (
    <div className="detail-container">
      <div className="detail-header">
        <div style={{ flex: 1, minWidth: 0 }}>
          {editingDetails ? (
            <form className="edit-details-form" onSubmit={handleSaveDetails}>
              <div className="edit-details-grid">
                <label className="modal-field">
                  <span>Title</span>
                  <input
                    type="text"
                    value={detailsDraft.title}
                    onChange={(e) => setDetailsDraft((d) => ({ ...d, title: e.target.value }))}
                    required
                  />
                </label>
                <label className="modal-field">
                  <span>Platform</span>
                  <select
                    value={detailsDraft.platform}
                    onChange={(e) => setDetailsDraft((d) => ({ ...d, platform: e.target.value }))}
                  >
                    <option value="Zoom">Zoom</option>
                    <option value="Google Meet">Google Meet</option>
                    <option value="Other">Other</option>
                  </select>
                </label>
                <label className="modal-field">
                  <span>Participants (comma-separated)</span>
                  <input
                    type="text"
                    value={detailsDraft.participants}
                    onChange={(e) => setDetailsDraft((d) => ({ ...d, participants: e.target.value }))}
                  />
                </label>
                <label className="modal-field">
                  <span>Notes</span>
                  <input
                    type="text"
                    value={detailsDraft.notes}
                    onChange={(e) => setDetailsDraft((d) => ({ ...d, notes: e.target.value }))}
                  />
                </label>
              </div>
              <div className="edit-details-actions">
                <button type="submit" className="btn-primary">Save Details</button>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setEditingDetails(false)}
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <>
              <div className="detail-title-row">
                <h2>{meeting.title}</h2>
                <span className={`status-badge status-${isRecording ? 'in_progress' : meeting.status}`}>
                  {isRecording
                    ? `Recording · ${formatOffset(elapsedSeconds * 1000)}`
                    : meeting.status}
                </span>
              </div>
              <div className="detail-meta-grid">
                <div className="detail-meta-chip">
                  <Calendar size={14} />
                  <span>Date: <strong>{formatDate(meeting.startTime)}</strong></span>
                </div>
                <div className="detail-meta-chip">
                  <Clock size={14} />
                  <span>Start: <strong>{formatTime(meeting.startTime)}</strong></span>
                </div>
                <div className="detail-meta-chip">
                  <Clock size={14} />
                  <span>End: <strong>{meeting.endTime ? formatTime(meeting.endTime) : 'In progress'}</strong></span>
                </div>
                <div className="detail-meta-chip">
                  <Clock size={14} />
                  <span>
                    Duration:{' '}
                    <strong>
                      {isRecording
                        ? formatDuration(elapsedSeconds)
                        : formatDuration(meeting.durationSeconds)}
                    </strong>
                  </span>
                </div>
                <div className="detail-meta-chip">
                  <Mic size={14} />
                  <span>Source: <strong>{meeting.audioSource || 'system+mic'}</strong></span>
                </div>
                <div className="detail-meta-chip">
                  <Video size={14} />
                  <span>Platform: <strong>{meeting.platform || 'Zoom'}</strong></span>
                </div>
              </div>
              {(meeting.participants?.length > 0 || meeting.notes) && (
                <div className="meeting-extra-details">
                  {meeting.participants?.length > 0 && (
                    <div><strong>Participants:</strong> {meeting.participants.join(', ')}</div>
                  )}
                  {meeting.notes && (
                    <div><strong>Notes:</strong> {meeting.notes}</div>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="detail-actions">
          {isRecording && onStop && (
            <button type="button" className="btn-danger" onClick={() => onStop(meeting._id)}>
              <Square size={14} />
              Stop Recording
            </button>
          )}
          {!editingDetails && onUpdateDetails && (
            <button type="button" className="btn-secondary" onClick={openDetailsEditor}>
              <Edit2 size={14} />
              Edit Details
            </button>
          )}
          {meeting.status === 'completed' && onReevaluate && (
            <button
              type="button"
              className="btn-secondary"
              disabled={reevaluating}
              onClick={async () => {
                setReevaluating(true);
                try {
                  await onReevaluate(meeting._id);
                } finally {
                  setReevaluating(false);
                }
              }}
              title="Re-evaluate transcript & 00:00–end timestamps from recording"
            >
              <RefreshCw size={14} />
              {reevaluating ? 'Re-evaluating...' : 'Re-evaluate'}
            </button>
          )}
          <button type="button" className="btn-secondary" onClick={handleCopy}>
            {copied ? <Check size={15} /> : <Copy size={15} />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button type="button" className="btn-secondary" onClick={handleDownload}>
            <Download size={15} />
            Export .txt
          </button>
          <button
            type="button"
            className="btn-danger"
            onClick={() => onDelete(meeting._id)}
            title="Delete meeting log"
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      <div className="sticky-player-wrap">
        <div className="transcript-toolbar">
          <h3>
            Transcript ({filteredEntries.length} segments)
            {meeting.isReevaluated && (
              <span style={{ fontSize: '11px', color: 'var(--emerald)', marginLeft: '8px', fontWeight: 500 }}>
                ✓ Re-evaluated from audio file
              </span>
            )}
          </h3>
          <div className="transcript-search">
            <Search size={14} />
            <input
              type="text"
              placeholder="Search within transcript..."
              value={transcriptFilter}
              onChange={(e) => setTranscriptFilter(e.target.value)}
            />
          </div>
        </div>

        {speakersList.length > 0 && (
          <div className="speaker-filter-bar">
            <button
              type="button"
              className={`speaker-filter-chip ${speakerFilter === 'all' ? 'active' : ''}`}
              onClick={() => setSpeakerFilter('all')}
            >
              All Speakers ({meeting.transcriptEntries?.length || 0})
            </button>
            {speakersList.map((spk) => {
              const color = speakerColorMap.get(spk) || SPEAKER_COLORS[0];
              const isActive = speakerFilter === spk;
              return (
                <button
                  key={spk}
                  type="button"
                  className={`speaker-filter-chip ${isActive ? 'active' : ''}`}
                  style={
                    isActive
                      ? { backgroundColor: color.text, color: '#fff', borderColor: color.text }
                      : { backgroundColor: color.bg, color: color.text, borderColor: color.border }
                  }
                  onClick={() => setSpeakerFilter(isActive ? 'all' : spk)}
                >
                  {spk}
                </button>
              );
            })}
          </div>
        )}

        {canSeekAudio && (
          <div className="audio-player-bar">
            <audio
              ref={audioRef}
              controls
              src={getMeetingAudioUrl(meeting._id)}
              onTimeUpdate={(e) => setCurrentAudioMs(Math.round(e.currentTarget.currentTime * 1000))}
              style={{ width: '100%', height: '36px' }}
            />
          </div>
        )}
      </div>

      <div className="transcript-feed" ref={feedRef}>
        {filteredEntries.length === 0 && !interimText ? (
          <div className="empty-transcript">
            {meeting.transcriptEntries?.length === 0
              ? 'Waiting for speech-to-text transcript segments...'
              : 'No transcript segments match your filter.'}
          </div>
        ) : (
          <>
            {filteredEntries.map((entry, idx) => {
              const isPlayingSegment =
                canSeekAudio &&
                currentAudioMs >= (entry.offsetMs || 0) &&
                currentAudioMs <= (entry.endOffsetMs || entry.offsetMs + 3000);
              const color = speakerColorMap.get(entry.speaker) || SPEAKER_COLORS[0];
              const isEditingThis = editingSpeaker === entry.speaker;
              const isEditingDialogue = editingEntryId && editingEntryId === entry._id;

              return (
                <div
                  key={entry._id || idx}
                  className={`transcript-entry ${isPlayingSegment ? 'active-segment' : ''}`}
                >
                  <div className="entry-gutter">
                    {canSeekAudio ? (
                      <button
                        type="button"
                        className="entry-offset entry-offset-btn"
                        onClick={() => handleSeekTo(entry.offsetMs)}
                        title={`Jump to ${formatOffset(entry.offsetMs)} in recording`}
                      >
                        {formatOffset(entry.offsetMs)}
                        {entry.endOffsetMs > entry.offsetMs
                          ? ` – ${formatOffset(entry.endOffsetMs)}`
                          : ''}
                      </button>
                    ) : (
                      <span className="entry-offset">
                        {formatOffset(entry.offsetMs)}
                        {entry.endOffsetMs > entry.offsetMs
                          ? ` – ${formatOffset(entry.endOffsetMs)}`
                          : ''}
                      </span>
                    )}
                    <span className="entry-walltime">{formatTime(entry.timestamp)}</span>
                  </div>
                  <div
                    className="entry-body"
                    style={{ borderLeft: `3px solid ${color.text}` }}
                  >
                    <div className="entry-speaker-row">
                      <div className="entry-speaker-left">
                        {isEditingThis ? (
                          <form
                            className="speaker-rename-form"
                            onSubmit={async (e) => {
                              e.preventDefault();
                              if (speakerDraft.trim() && onRenameSpeaker) {
                                await onRenameSpeaker(entry.speaker, speakerDraft.trim());
                              }
                              setEditingSpeaker(null);
                            }}
                          >
                            <input
                              type="text"
                              value={speakerDraft}
                              onChange={(e) => setSpeakerDraft(e.target.value)}
                              autoFocus
                            />
                            <button type="submit" className="btn-tiny">Save</button>
                            <button
                              type="button"
                              className="btn-tiny secondary"
                              onClick={() => setEditingSpeaker(null)}
                            >
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <>
                            <span
                              className="entry-speaker-pill"
                              style={{
                                backgroundColor: color.bg,
                                color: color.text,
                                borderColor: color.border,
                              }}
                            >
                              {entry.speaker}
                            </span>
                            {onRenameSpeaker && (
                              <button
                                type="button"
                                className="speaker-edit-btn"
                                title={`Rename ${entry.speaker}`}
                                onClick={() => {
                                  setEditingSpeaker(entry.speaker);
                                  setSpeakerDraft(entry.speaker);
                                }}
                              >
                                <Edit2 size={11} />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                      {entry._id && onEditDialogue && !isEditingDialogue && (
                        <button
                          type="button"
                          className="dialogue-edit-btn"
                          title="Edit dialogue text"
                          onClick={() => {
                            setEditingEntryId(entry._id);
                            setDialogueDraft(entry.text);
                          }}
                        >
                          <Edit2 size={12} />
                          Edit
                        </button>
                      )}
                    </div>
                    {isEditingDialogue ? (
                      <form
                        className="dialogue-edit-form"
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (dialogueDraft.trim() && onEditDialogue) {
                            await onEditDialogue(entry._id, dialogueDraft.trim());
                          }
                          setEditingEntryId(null);
                        }}
                      >
                        <textarea
                          rows={2}
                          value={dialogueDraft}
                          onChange={(e) => setDialogueDraft(e.target.value)}
                          autoFocus
                        />
                        <div className="dialogue-edit-actions">
                          <button type="submit" className="btn-tiny">Save</button>
                          <button
                            type="button"
                            className="btn-tiny secondary"
                            onClick={() => setEditingEntryId(null)}
                          >
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <p className="entry-text">
                        <HighlightText text={entry.text} query={activeHighlightQuery} />
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
            {isRecording && interimText && (
              <div className="transcript-entry" style={{ opacity: 0.68 }}>
                <div className="entry-gutter">
                  <span className="entry-offset">LIVE</span>
                </div>
                <div className="entry-body">
                  <div className="entry-speaker">Listening...</div>
                  <p className="entry-text">{interimText}</p>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
