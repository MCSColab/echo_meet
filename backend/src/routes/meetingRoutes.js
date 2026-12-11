const express = require('express');
const fs = require('fs');
const mongoose = require('mongoose');
const Meeting = require('../models/Meeting');
const recordingManager = require('../services/recordingManager');
const { transcribeFullWavFile } = require('../services/sttService');
const { optionalAuth, requireAuth } = require('../middleware/auth');

const router = express.Router();

function buildUserScopeFilter(userId) {
  const objectId = mongoose.Types.ObjectId.isValid(userId)
    ? new mongoose.Types.ObjectId(userId)
    : userId;
  return { userId: objectId };
}

/**
 * GET /api/meetings/stats
 */
router.get('/stats', requireAuth, async (req, res) => {
  try {
    const scope = buildUserScopeFilter(req.user.id);
    const [totalMeetings, activeMeetings, agg] = await Promise.all([
      Meeting.countDocuments(scope),
      Meeting.countDocuments({ ...scope, status: 'recording' }),
      Meeting.aggregate([
        { $match: scope },
        {
          $group: {
            _id: null,
            totalDurationSeconds: { $sum: '$durationSeconds' },
            totalTranscriptEntries: {
              $sum: {
                $cond: [
                  { $gt: ['$transcriptCount', 0] },
                  '$transcriptCount',
                  { $size: { $ifNull: ['$transcriptEntries', []] } },
                ],
              },
            },
          },
        },
      ]),
    ]);

    const summary = agg[0] || { totalDurationSeconds: 0, totalTranscriptEntries: 0 };
    res.json({
      totalMeetings,
      activeMeetings,
      totalDurationSeconds: summary.totalDurationSeconds,
      totalTranscriptEntries: summary.totalTranscriptEntries,
    });
  } catch (err) {
    console.error('[API] Failed to fetch stats:', err);
    res.status(500).json({ error: 'Failed to load meeting stats' });
  }
});

/**
 * GET /api/meetings
 * List meetings with optional ?search=...&status=...&sort=newest|oldest
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    const { search = '', status = '', sort = 'newest' } = req.query;
    const conditions = [buildUserScopeFilter(req.user.id)];

    if (status && status !== 'all') {
      conditions.push({ status });
    }

    const trimmedSearch = String(search).trim();
    if (trimmedSearch) {
      const regex = new RegExp(escapeRegex(trimmedSearch), 'i');
      conditions.push({
        $or: [
          { title: regex },
          { platform: regex },
          { participants: regex },
          { notes: regex },
          { 'transcriptEntries.text': regex },
          { 'transcriptEntries.speaker': regex },
        ],
      });
    }

    const filter = conditions.length > 1 ? { $and: conditions } : conditions[0] || {};
    const sortOrder = sort === 'oldest' ? 1 : -1;

    // Fast path: when not searching transcript text, exclude heavy transcriptEntries array
    if (!trimmedSearch) {
      const meetings = await Meeting.find(filter)
        .select('-transcriptEntries -audioMetadata')
        .sort({ startTime: sortOrder })
        .lean();

      const formatted = meetings.map((m) => ({
        _id: m._id,
        title: m.title,
        platform: m.platform || 'Zoom',
        participants: m.participants || [],
        notes: m.notes || '',
        zoomProcessName: m.zoomProcessName,
        audioSource: m.audioSource,
        audioFilePath: Boolean(m.audioFilePath),
        isReevaluated: Boolean(m.isReevaluated),
        status: m.status,
        startTime: m.startTime,
        endTime: m.endTime,
        durationSeconds: m.durationSeconds,
        sttProvider: m.sttProvider,
        transcriptCount: m.transcriptCount || 0,
        previewText: m.previewText || '',
      }));

      return res.json({ meetings: formatted });
    }

    const meetings = await Meeting.find(filter).sort({ startTime: sortOrder }).lean();

    const formatted = meetings.map((m) => {
      let previewText = '';
      if (trimmedSearch && Array.isArray(m.transcriptEntries)) {
        const lower = trimmedSearch.toLowerCase();
        const match = m.transcriptEntries.find(
          (e) =>
            e.text.toLowerCase().includes(lower) ||
            e.speaker.toLowerCase().includes(lower)
        );
        if (match) {
          previewText = `${match.speaker}: ${match.text}`;
        }
      }
      if (!previewText && m.transcriptEntries?.length > 0) {
        const first = m.transcriptEntries[0];
        previewText = `${first.speaker}: ${first.text}`;
      }

      return {
        _id: m._id,
        title: m.title,
        platform: m.platform || 'Zoom',
        participants: m.participants || [],
        notes: m.notes || '',
        zoomProcessName: m.zoomProcessName,
        audioSource: m.audioSource,
        audioFilePath: Boolean(m.audioFilePath),
        isReevaluated: Boolean(m.isReevaluated),
        status: m.status,
        startTime: m.startTime,
        endTime: m.endTime,
        durationSeconds: m.durationSeconds,
        sttProvider: m.sttProvider,
        transcriptCount: m.transcriptEntries?.length || 0,
        previewText,
      };
    });

    res.json({ meetings: formatted });
  } catch (err) {
    console.error('[API] Failed to list meetings:', err);
    res.status(500).json({ error: 'Failed to list meetings' });
  }
});

/**
 * POST /api/meetings/start
 * Called by the Electron desktop companion or signed-in web dashboard.
 */
router.post('/start', optionalAuth, async (req, res) => {
  try {
    const {
      title,
      platform,
      participants,
      notes,
      zoomProcessName,
      audioSource,
      sttProvider,
      skipLiveStt,
    } = req.body || {};

    const normalizedParticipants = Array.isArray(participants)
      ? participants.map((p) => String(p).trim()).filter(Boolean)
      : String(participants || '')
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean);

    const meeting = await recordingManager.startRecording({
      userId: req.user ? req.user.id : null,
      title: title || `Meeting (${new Date().toLocaleTimeString()})`,
      platform: platform || (zoomProcessName && /meet/i.test(zoomProcessName) ? 'Google Meet' : 'Zoom'),
      participants: normalizedParticipants,
      notes: notes || '',
      zoomProcessName: zoomProcessName || 'Zoom.exe',
      audioSource: audioSource || 'system+mic',
      sttProvider: sttProvider || '',
      skipLiveStt: Boolean(skipLiveStt),
    });
    res.status(201).json({ meeting });
  } catch (err) {
    console.error('[API] Failed to start recording:', err);
    res.status(500).json({ error: 'Failed to start recording' });
  }
});

/**
 * POST /api/meetings/:id/transcript
 * Append a live transcript segment (e.g. from Google Chrome Web Speech API).
 */
router.post('/:id/transcript', optionalAuth, async (req, res) => {
  try {
    const { speaker, text, offsetMs, endOffsetMs } = req.body || {};
    if (!text || !String(text).trim()) {
      return res.status(400).json({ error: 'Transcript text is required' });
    }
    const entry = await recordingManager.addTranscriptEntry(req.params.id, {
      speaker: speaker || 'Speaker',
      text,
      offsetMs,
      endOffsetMs,
    });
    res.status(201).json({ entry });
  } catch (err) {
    console.error('[API] Failed to add transcript entry:', err);
    res.status(500).json({ error: 'Failed to save transcript entry' });
  }
});

/**
 * POST /api/meetings/:id/stop
 */
router.post('/:id/stop', optionalAuth, async (req, res) => {
  try {
    const skipReevaluate = Boolean(req.body?.skipReevaluate);
    const meeting = await recordingManager.stopRecording(req.params.id, new Date(), { skipReevaluate });
    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }
    res.json({ meeting });
  } catch (err) {
    console.error('[API] Failed to stop recording:', err);
    res.status(500).json({ error: 'Failed to stop recording' });
  }
});

/**
 * GET /api/meetings/:id
 */
router.get('/:id', requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({
      _id: req.params.id,
      ...buildUserScopeFilter(req.user.id),
    }).lean();
    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }
    res.json({ meeting });
  } catch (err) {
    if (err.name === 'CastError') {
      return res.status(400).json({ error: 'Invalid meeting ID' });
    }
    console.error('[API] Failed to fetch meeting:', err);
    res.status(500).json({ error: 'Failed to fetch meeting' });
  }
});

/**
 * PATCH /api/meetings/:id
 * Update meeting details (title, platform, participants, notes) in MongoDB.
 */
router.patch('/:id', requireAuth, async (req, res) => {
  try {
    const { title, platform, participants, notes } = req.body || {};
    const update = {};
    if (title !== undefined && String(title).trim()) update.title = String(title).trim();
    if (platform !== undefined) update.platform = String(platform).trim();
    if (notes !== undefined) update.notes = String(notes).trim();
    if (participants !== undefined) {
      update.participants = Array.isArray(participants)
        ? participants.map((p) => String(p).trim()).filter(Boolean)
        : String(participants)
            .split(',')
            .map((p) => p.trim())
            .filter(Boolean);
    }

    const meeting = await Meeting.findOneAndUpdate(
      { _id: req.params.id, ...buildUserScopeFilter(req.user.id) },
      { $set: update },
      { new: true }
    );
    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }
    res.json({ meeting });
  } catch (err) {
    console.error('[API] Failed to update meeting details:', err);
    res.status(500).json({ error: 'Failed to update meeting details' });
  }
});

/**
 * GET /api/meetings/:id/audio
 */
router.get('/:id/audio', requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({
      _id: req.params.id,
      ...buildUserScopeFilter(req.user.id),
    }).lean();
    if (!meeting || !meeting.audioFilePath || !fs.existsSync(meeting.audioFilePath)) {
      return res.status(404).json({ error: 'Audio recording file not found' });
    }
    res.setHeader('Content-Type', 'audio/wav');
    fs.createReadStream(meeting.audioFilePath).pipe(res);
  } catch (err) {
    res.status(500).json({ error: 'Failed to stream audio recording' });
  }
});

/**
 * PATCH /api/meetings/:id/speakers
 */
router.patch('/:id/speakers', requireAuth, async (req, res) => {
  try {
    const { fromSpeaker, toSpeaker } = req.body || {};
    if (!fromSpeaker || !toSpeaker || !String(toSpeaker).trim()) {
      return res.status(400).json({ error: 'Both fromSpeaker and toSpeaker are required' });
    }

    const meeting = await Meeting.findOne({
      _id: req.params.id,
      ...buildUserScopeFilter(req.user.id),
    });
    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    const cleanTarget = String(toSpeaker).trim();
    for (const entry of meeting.transcriptEntries) {
      if (entry.speaker === fromSpeaker) {
        entry.speaker = cleanTarget;
      }
    }

    await meeting.save();
    res.json({ meeting });
  } catch (err) {
    console.error('[API] Failed to rename speaker:', err);
    res.status(500).json({ error: 'Failed to rename speaker' });
  }
});

/**
 * PATCH /api/meetings/:id/transcript/:entryId
 * Edit the text of an individual transcript dialogue entry in MongoDB.
 */
router.patch('/:id/transcript/:entryId', requireAuth, async (req, res) => {
  try {
    const { text } = req.body || {};
    if (!text || !String(text).trim()) {
      return res.status(400).json({ error: 'Transcript text is required' });
    }

    const meeting = await Meeting.findOne({
      _id: req.params.id,
      ...buildUserScopeFilter(req.user.id),
    });
    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    const entry = meeting.transcriptEntries.id(req.params.entryId);
    if (!entry) {
      return res.status(404).json({ error: 'Transcript entry not found' });
    }

    entry.text = String(text).trim();
    await meeting.save();
    res.json({ meeting });
  } catch (err) {
    console.error('[API] Failed to update transcript entry:', err);
    res.status(500).json({ error: 'Failed to update transcript entry' });
  }
});

/**
 * POST /api/meetings/:id/reevaluate
 * Re-run full-file Whisper transcription, sentence merging, speaker distinction,
 * and contiguous 0-to-end timestamps on an already-recorded meeting.
 */
router.post('/:id/reevaluate', requireAuth, async (req, res) => {
  try {
    const meeting = await Meeting.findOne({
      _id: req.params.id,
      ...buildUserScopeFilter(req.user.id),
    });
    if (!meeting) {
      return res.status(404).json({ error: 'Meeting not found' });
    }

    if (meeting.audioFilePath && fs.existsSync(meeting.audioFilePath)) {
      const entries = await transcribeFullWavFile(
        meeting.audioFilePath,
        meeting.startTime,
        'Speaker 1'
      );
      if (Array.isArray(entries) && entries.length > 0) {
        meeting.transcriptEntries = entries;
        meeting.isReevaluated = true;
      }
    } else if (meeting.transcriptEntries.length > 0) {
      // Make existing entries contiguous from 00:00 to durationSeconds * 1000
      const startMs = new Date(meeting.startTime).getTime();
      const totalMs = Math.max(0, (meeting.durationSeconds || 0) * 1000);
      meeting.transcriptEntries[0].offsetMs = 0;
      meeting.transcriptEntries[0].timestamp = new Date(startMs);
      for (let i = 0; i < meeting.transcriptEntries.length - 1; i += 1) {
        const nextStart = Math.max(
          meeting.transcriptEntries[i].offsetMs,
          meeting.transcriptEntries[i + 1].offsetMs
        );
        meeting.transcriptEntries[i].endOffsetMs = nextStart;
        meeting.transcriptEntries[i + 1].offsetMs = nextStart;
        meeting.transcriptEntries[i + 1].timestamp = new Date(startMs + nextStart);
      }
      const last = meeting.transcriptEntries[meeting.transcriptEntries.length - 1];
      if (totalMs > last.offsetMs) {
        last.endOffsetMs = totalMs;
      }
    }

    await meeting.save();
    res.json({ meeting });
  } catch (err) {
    console.error('[API] Failed to re-evaluate meeting:', err);
    res.status(500).json({ error: 'Failed to re-evaluate meeting' });
  }
});

/**
 * DELETE /api/meetings/:id
 */
router.delete('/:id', requireAuth, async (req, res) => {
  try {
    const deleted = await Meeting.findOneAndDelete({
      _id: req.params.id,
      ...buildUserScopeFilter(req.user.id),
    });
    if (!deleted) {
      return res.status(404).json({ error: 'Meeting not found' });
    }
    if (deleted.audioFilePath && fs.existsSync(deleted.audioFilePath)) {
      fs.unlinkSync(deleted.audioFilePath);
    }
    res.json({ deleted: true, id: req.params.id });
  } catch (err) {
    res.status(500).json({ error: 'Failed to delete meeting' });
  }
});

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

module.exports = router;
