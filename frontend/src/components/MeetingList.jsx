import { Calendar, Clock, MessageSquareText, Radio } from 'lucide-react';
import { formatDate, formatDuration, formatTime } from '../utils/format';
import { HighlightText } from '../utils/highlight';

const STATUS_LABELS = {
  recording: 'Recording',
  processing: 'Re-evaluating',
  completed: 'Completed',
  failed: 'Failed',
};

export default function MeetingList({ meetings, selectedId, onSelect, loading, searchQuery = '' }) {
  if (loading && meetings.length === 0) {
    return (
      <div className="empty-state">
        <p>Loading meetings...</p>
      </div>
    );
  }

  if (meetings.length === 0) {
    return (
      <div className="empty-state">
        <MessageSquareText size={32} className="muted-icon" />
        <h3>No recorded meetings yet</h3>
        <p>
          Launch Zoom or Google Meet with EchoMeet Companion running, or click{' '}
          <strong>Start Recording</strong> above.
        </p>
      </div>
    );
  }

  return (
    <div className="meeting-list">
      {meetings.map((meeting) => {
        const isSelected = meeting._id === selectedId;
        const isRecording = meeting.status === 'recording';

        return (
          <button
            key={meeting._id}
            type="button"
            className={`meeting-card ${isSelected ? 'selected' : ''}`}
            onClick={() => onSelect(meeting._id)}
          >
            <div className="meeting-card-top">
              <span className="meeting-title">
                <HighlightText text={meeting.title} query={searchQuery} />
              </span>
              <span className={`status-badge status-${isRecording ? 'in_progress' : meeting.status}`}>
                {isRecording && <Radio size={12} />}
                {STATUS_LABELS[meeting.status] || meeting.status}
              </span>
            </div>

            <div className="meeting-meta-row">
              <span className="meta-item">
                <Calendar size={13} />
                {formatDate(meeting.startTime)}
              </span>
              <span className="meta-item">
                <Clock size={13} />
                {formatTime(meeting.startTime)} – {meeting.endTime ? formatTime(meeting.endTime) : 'Live'}
              </span>
            </div>

            <div className="meeting-meta-row secondary">
              <span>
                {meeting.platform || 'Zoom'} ·{' '}
                {isRecording ? 'Recording...' : formatDuration(meeting.durationSeconds)}
              </span>
              <span>{meeting.transcriptCount} segments</span>
            </div>

            {meeting.previewText && (
              <p className="meeting-preview">
                <HighlightText text={meeting.previewText} query={searchQuery} />
              </p>
            )}
          </button>
        );
      })}
    </div>
  );
}
