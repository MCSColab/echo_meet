import { authHeaders, getStoredToken } from './auth';

const API_BASE = '/api';

export async function fetchMeetings({ search = '', status = 'all', sort = 'newest' } = {}) {
  const params = new URLSearchParams();
  if (search.trim()) params.set('search', search.trim());
  if (status && status !== 'all') params.set('status', status);
  if (sort) params.set('sort', sort);

  const res = await fetch(`${API_BASE}/meetings?${params.toString()}`, {
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to fetch meetings');
  return res.json();
}

export async function fetchStats() {
  const res = await fetch(`${API_BASE}/meetings/stats`, {
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to fetch stats');
  return res.json();
}

export async function fetchMeetingById(id) {
  const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(id)}`, {
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to fetch meeting details');
  return res.json();
}

export async function startMeetingRecording({
  title,
  platform = 'Zoom',
  participants = '',
  notes = '',
  audioSource = 'mic',
  sttProvider = '',
  skipLiveStt = false,
} = {}) {
  const res = await fetch(`${API_BASE}/meetings/start`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({
      title: title || `Meeting (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`,
      platform,
      participants,
      notes,
      zoomProcessName: 'Web Dashboard',
      audioSource,
      sttProvider,
      skipLiveStt,
    }),
  });
  if (!res.ok) throw new Error('Failed to start recording');
  return res.json();
}

export async function updateMeetingDetails(id, details) {
  const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(details),
  });
  if (!res.ok) throw new Error('Failed to update meeting details');
  return res.json();
}

export async function postTranscriptEntry(meetingId, entry) {
  const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(meetingId)}/transcript`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify(entry),
  });
  if (!res.ok) throw new Error('Failed to save transcript entry');
  return res.json();
}

export async function stopMeetingRecording(id, { skipReevaluate = false } = {}) {
  const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(id)}/stop`, {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ skipReevaluate }),
  });
  if (!res.ok) throw new Error('Failed to stop recording');
  return res.json();
}

export async function renameSpeaker(meetingId, { fromSpeaker, toSpeaker }) {
  const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(meetingId)}/speakers`, {
    method: 'PATCH',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ fromSpeaker, toSpeaker }),
  });
  if (!res.ok) throw new Error('Failed to rename speaker');
  return res.json();
}

export async function updateTranscriptEntry(meetingId, entryId, text) {
  const res = await fetch(
    `${API_BASE}/meetings/${encodeURIComponent(meetingId)}/transcript/${encodeURIComponent(entryId)}`,
    {
      method: 'PATCH',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ text }),
    }
  );
  if (!res.ok) throw new Error('Failed to update dialogue');
  return res.json();
}

export async function reevaluateMeeting(meetingId) {
  const res = await fetch(
    `${API_BASE}/meetings/${encodeURIComponent(meetingId)}/reevaluate`,
    {
      method: 'POST',
      headers: authHeaders(),
    }
  );
  if (!res.ok) throw new Error('Failed to re-evaluate meeting');
  return res.json();
}

export async function deleteMeeting(id) {
  const res = await fetch(`${API_BASE}/meetings/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: authHeaders(),
  });
  if (!res.ok) throw new Error('Failed to delete meeting');
  return res.json();
}

export function getMeetingAudioUrl(id) {
  const token = getStoredToken();
  return `${API_BASE}/meetings/${encodeURIComponent(id)}/audio?token=${encodeURIComponent(token)}`;
}
