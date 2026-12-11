import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Clock,
  FileText,
  LogOut,
  Mic,
  Moon,
  Play,
  RefreshCw,
  Search,
  Square,
  Sun,
  Video,
} from 'lucide-react';
import { fetchCurrentUser, getStoredToken, logoutUser } from './api/auth';
import AuthScreen from './components/AuthScreen';
import {
  deleteMeeting,
  fetchMeetingById,
  fetchMeetings,
  fetchStats,
  postTranscriptEntry,
  reevaluateMeeting,
  renameSpeaker,
  startMeetingRecording,
  stopMeetingRecording,
  updateMeetingDetails,
  updateTranscriptEntry,
} from './api/meetings';
import MeetingList from './components/MeetingList';
import MeetingDetail from './components/MeetingDetail';
import { formatDuration } from './utils/format';
import { startBrowserAudioCapture } from './utils/audioCapture';
import {
  isChromeSpeechSupported,
  startChromeSpeechRecognition,
} from './utils/chromeSpeech';

export default function App() {
  const [user, setUser] = useState(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [meetings, setMeetings] = useState([]);
  const [stats, setStats] = useState({
    totalMeetings: 0,
    activeMeetings: 0,
    totalDurationSeconds: 0,
    totalTranscriptEntries: 0,
  });
  const [selectedId, setSelectedId] = useState(null);
  const [selectedMeeting, setSelectedMeeting] = useState(null);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [sortOrder, setSortOrder] = useState('newest');
  const [listLoading, setListLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [error, setError] = useState('');
  const [theme, setTheme] = useState(() => localStorage.getItem('echomeet_theme') || 'light');
  const [showStartModal, setShowStartModal] = useState(false);
  const [manualTitle, setManualTitle] = useState('');
  const [manualPlatform, setManualPlatform] = useState('Zoom');
  const [manualNotes, setManualNotes] = useState('');
  const [manualSource, setManualSource] = useState('system+mic');
  const [sttMode, setSttMode] = useState(isChromeSpeechSupported() ? 'chrome' : 'whisper');
  const [interimText, setInterimText] = useState('');
  const [browserRecordingId, setBrowserRecordingId] = useState(null);

  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const captureHandleRef = useRef(null);
  const chromeSpeechRef = useRef(null);

  const loadListAndStats = useCallback(async () => {
    if (!user) return;
    try {
      setListLoading(true);
      const listPromise = fetchMeetings({ search, status: statusFilter, sort: sortOrder }).then(
        (listData) => {
          setMeetings(listData.meetings || []);
          setError('');
          setListLoading(false);
          if (!selectedIdRef.current && listData.meetings?.length > 0) {
            setSelectedId(listData.meetings[0]._id);
          }
        }
      );
      const statsPromise = fetchStats().then((statsData) => setStats(statsData));
      await Promise.all([listPromise, statsPromise]);
    } catch (err) {
      setError(err.message || 'Unable to connect to backend server');
      setListLoading(false);
    }
  }, [user, search, statusFilter, sortOrder]);

  const loadMeetingDetail = useCallback(async (id) => {
    if (!id) {
      setSelectedMeeting(null);
      return;
    }
    try {
      setDetailLoading(true);
      const data = await fetchMeetingById(id);
      setSelectedMeeting(data.meeting);
    } catch (err) {
      setError(err.message || 'Failed to load meeting transcript');
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('echomeet_theme', theme);
  }, [theme]);

  useEffect(() => {
    fetchCurrentUser()
      .then((u) => setUser(u))
      .finally(() => setAuthChecking(false));
  }, []);

  useEffect(() => {
    if (!user) return undefined;
    if (!search.trim()) {
      loadListAndStats();
      return undefined;
    }
    const timer = setTimeout(() => {
      loadListAndStats();
    }, 180);
    return () => clearTimeout(timer);
  }, [user, search, loadListAndStats]);

  useEffect(() => {
    if (!user) return;
    loadMeetingDetail(selectedId);
  }, [user, selectedId, loadMeetingDetail]);

  useEffect(() => {
    if (!user) return undefined;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const token = getStoredToken();
    const wsUrl = `${protocol}//${window.location.host}/ws/dashboard?token=${encodeURIComponent(token)}`;
    const ws = new WebSocket(wsUrl);

    ws.onopen = () => setWsConnected(true);
    ws.onclose = () => setWsConnected(false);
    ws.onerror = () => setWsConnected(false);

    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (
          msg.type === 'meeting:started' ||
          msg.type === 'meeting:updated' ||
          msg.type === 'meeting:ended'
        ) {
          loadListAndStats();
          if (msg.payload?._id === selectedIdRef.current) {
            loadMeetingDetail(msg.payload._id);
          }
        } else if (msg.type === 'transcript:entry') {
          if (msg.payload?.meetingId === selectedIdRef.current) {
            setSelectedMeeting((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                transcriptEntries: [...(prev.transcriptEntries || []), msg.payload.entry],
              };
            });
          }
          loadListAndStats();
        }
      } catch {
        // Ignore malformed WebSocket frames
      }
    };

    return () => ws.close();
  }, [user, loadListAndStats, loadMeetingDetail]);

  const handleStop = async (id) => {
    try {
      const usedChromeSpeech = Boolean(chromeSpeechRef.current);
      if (chromeSpeechRef.current) {
        chromeSpeechRef.current.stop();
        chromeSpeechRef.current = null;
        setInterimText('');
      }
      if (captureHandleRef.current && id === browserRecordingId) {
        captureHandleRef.current.stop();
        captureHandleRef.current = null;
        setBrowserRecordingId(null);
      }
      await stopMeetingRecording(id, { skipReevaluate: usedChromeSpeech });
      await loadListAndStats();
      await loadMeetingDetail(id);
    } catch (err) {
      setError(err.message);
    }
  };

  const handleOpenManualStart = () => {
    setManualTitle(`Meeting (${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })})`);
    setManualNotes('');
    setShowStartModal(true);
  };

  const handleManualStart = async (e) => {
    e.preventDefault();
    let createdMeetingId = null;
    try {
      setError('');
      const useChrome = sttMode === 'chrome' && isChromeSpeechSupported();
      const { meeting } = await startMeetingRecording({
        title: manualTitle.trim(),
        platform: manualPlatform,
        notes: manualNotes,
        audioSource: manualSource,
        sttProvider: useChrome ? 'chrome-speech' : '',
        skipLiveStt: useChrome,
      });
      createdMeetingId = meeting._id;
      const handle = await startBrowserAudioCapture({
        meetingId: meeting._id,
        audioSource: manualSource,
      });
      captureHandleRef.current = handle;

      if (useChrome) {
        chromeSpeechRef.current = startChromeSpeechRecognition({
          lang: navigator.language || 'en-US',
          meetingStartMs: new Date(meeting.startTime).getTime(),
          onInterim: (text) => setInterimText(text),
          onFinal: async ({ text, offsetMs, endOffsetMs }) => {
            try {
              await postTranscriptEntry(meeting._id, {
                speaker: 'Speaker',
                text,
                offsetMs,
                endOffsetMs,
              });
            } catch {
              // Ignore transient save failure
            }
          },
          onError: (err) => setError(err.message),
        });
      }

      setBrowserRecordingId(meeting._id);
      setShowStartModal(false);
      setSelectedMeeting(meeting);
      setSelectedId(meeting._id);
      await loadListAndStats();
    } catch (err) {
      if (chromeSpeechRef.current) {
        chromeSpeechRef.current.stop();
        chromeSpeechRef.current = null;
      }
      if (createdMeetingId) {
        await stopMeetingRecording(createdMeetingId, { skipReevaluate: true }).catch(() => {});
      }
      setError(err.message || 'Microphone or screen audio permission was denied');
    }
  };

  const handleDelete = async (id) => {
    try {
      await deleteMeeting(id);
      if (selectedId === id) {
        setSelectedId(null);
        setSelectedMeeting(null);
      }
      await loadListAndStats();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleRenameSpeaker = async (fromSpeaker, toSpeaker) => {
    if (!selectedMeeting?._id) return;
    try {
      const { meeting } = await renameSpeaker(selectedMeeting._id, {
        fromSpeaker,
        toSpeaker,
      });
      setSelectedMeeting(meeting);
      await loadListAndStats();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleUpdateDetails = async (id, details) => {
    try {
      const { meeting } = await updateMeetingDetails(id, details);
      setSelectedMeeting(meeting);
      await loadListAndStats();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleEditDialogue = async (entryId, text) => {
    if (!selectedMeeting?._id) return;
    try {
      const { meeting } = await updateTranscriptEntry(selectedMeeting._id, entryId, text);
      setSelectedMeeting(meeting);
      await loadListAndStats();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleReevaluate = async (id) => {
    try {
      const { meeting } = await reevaluateMeeting(id);
      setSelectedMeeting(meeting);
      await loadListAndStats();
    } catch (err) {
      setError(err.message);
    }
  };

  const handleLogout = () => {
    logoutUser();
    setUser(null);
    setMeetings([]);
    setSelectedId(null);
    setSelectedMeeting(null);
  };

  if (authChecking) {
    return (
      <div className="auth-shell">
        <p style={{ color: '#64748b', fontSize: '14px' }}>Loading EchoMeet...</p>
      </div>
    );
  }

  if (!user) {
    return <AuthScreen onAuthenticated={setUser} />;
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-icon">
            <Mic size={20} />
          </div>
          <div>
            <h1>EchoMeet</h1>
            <span className="brand-subtitle">Zoom Companion Recording &amp; Live Transcription</span>
          </div>
        </div>

        <div className="topbar-actions">
          <span className={`connection-pill ${wsConnected ? 'online' : 'offline'}`}>
            <span className="dot" />
            {wsConnected ? 'Live Sync Connected' : 'Reconnecting'}
          </span>
          {browserRecordingId ? (
            <button
              type="button"
              className="btn-danger"
              onClick={() => handleStop(browserRecordingId)}
            >
              <Square size={14} />
              Stop Recording
            </button>
          ) : (
            <button
              type="button"
              className="btn-primary"
              onClick={handleOpenManualStart}
            >
              <Play size={14} />
              Start Recording
            </button>
          )}
          <button
            type="button"
            className="btn-icon"
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
            title={theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode'}
          >
            {theme === 'dark' ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={loadListAndStats}
            title="Refresh meetings"
          >
            <RefreshCw size={16} />
          </button>
          <div className="user-chip">
            <span>{user.name}</span>
            <button
              type="button"
              className="btn-icon"
              onClick={handleLogout}
              title="Sign Out"
            >
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </header>

      {showStartModal && (
        <div className="modal-backdrop">
          <form className="modal-card" onSubmit={handleManualStart}>
            <h3>Start Manual Recording</h3>
            <p>
              Record audio directly from your browser if you closed the desktop prompt.
            </p>
            <label className="modal-field">
              <span>Meeting Title</span>
              <input
                type="text"
                value={manualTitle}
                onChange={(e) => setManualTitle(e.target.value)}
                required
              />
            </label>
            <label className="modal-field">
              <span>Platform</span>
              <select
                value={manualPlatform}
                onChange={(e) => setManualPlatform(e.target.value)}
              >
                <option value="Zoom">Zoom</option>
                <option value="Google Meet">Google Meet</option>
                <option value="Other">Other</option>
              </select>
            </label>
            <label className="modal-field">
              <span>Notes / Agenda (optional)</span>
              <input
                type="text"
                placeholder="e.g. Weekly sprint sync"
                value={manualNotes}
                onChange={(e) => setManualNotes(e.target.value)}
              />
            </label>
            <label className="modal-field">
              <span>Audio Source</span>
              <select
                value={manualSource}
                onChange={(e) => setManualSource(e.target.value)}
              >
                <option value="system+mic">Microphone + Tab/System Audio</option>
                <option value="mic">Microphone Only</option>
                <option value="system">Tab/System Audio Only</option>
              </select>
            </label>
            <label className="modal-field">
              <span>Speech Recognition Model</span>
              <select
                value={sttMode}
                onChange={(e) => setSttMode(e.target.value)}
              >
                {isChromeSpeechSupported() && (
                  <option value="chrome">Google Chrome Speech (Instant, All Accents)</option>
                )}
                <option value="whisper">Local Whisper large-v3 (Mic + System Audio)</option>
              </select>
            </label>
            <div className="modal-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setShowStartModal(false)}
              >
                Cancel
              </button>
              <button type="submit" className="btn-primary">
                Allow &amp; Start
              </button>
            </div>
          </form>
        </div>
      )}

      {error && (
        <div className="error-banner">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')}>Dismiss</button>
        </div>
      )}

      <section className="stats-grid">
        <div className="stat-card">
          <div className="stat-icon indigo">
            <Video size={18} />
          </div>
          <div>
            <span className="stat-label">Recorded Meetings</span>
            <strong className="stat-value">{stats.totalMeetings}</strong>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-icon emerald">
            <Activity size={18} />
          </div>
          <div>
            <span className="stat-label">Active Recordings</span>
            <strong className="stat-value">{stats.activeMeetings}</strong>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-icon amber">
            <Clock size={18} />
          </div>
          <div>
            <span className="stat-label">Total Duration</span>
            <strong className="stat-value">{formatDuration(stats.totalDurationSeconds)}</strong>
          </div>
        </div>
        <div className="stat-card">
          <div className="stat-icon sky">
            <FileText size={18} />
          </div>
          <div>
            <span className="stat-label">Transcript Segments</span>
            <strong className="stat-value">{stats.totalTranscriptEntries}</strong>
          </div>
        </div>
      </section>

      <main className="workspace">
        <aside className="sidebar-pane">
          <div className="search-controls">
            <div className="search-input-wrap">
              <Search size={16} />
              <input
                type="text"
                placeholder="Search meeting title or transcript..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>

            <div className="filter-row">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                aria-label="Filter by status"
              >
                <option value="all">All Statuses</option>
                <option value="recording">Recording</option>
                <option value="completed">Completed</option>
              </select>

              <select
                value={sortOrder}
                onChange={(e) => setSortOrder(e.target.value)}
                aria-label="Sort meetings"
              >
                <option value="newest">Newest First</option>
                <option value="oldest">Oldest First</option>
              </select>
            </div>
          </div>

          <MeetingList
            meetings={meetings}
            selectedId={selectedId}
            onSelect={setSelectedId}
            loading={listLoading}
            searchQuery={search}
          />
        </aside>

        <section className="detail-pane">
          <MeetingDetail
            meeting={selectedMeeting}
            loading={detailLoading}
            onDelete={handleDelete}
            onStop={handleStop}
            onRenameSpeaker={handleRenameSpeaker}
            onEditDialogue={handleEditDialogue}
            onUpdateDetails={handleUpdateDetails}
            onReevaluate={handleReevaluate}
            interimText={selectedMeeting?._id === browserRecordingId ? interimText : ''}
            globalSearch={search}
          />
        </section>
      </main>
    </div>
  );
}
