const express = require('express');
const cors = require('cors');
const config = require('./config/env');
const authRoutes = require('./routes/authRoutes');
const meetingRoutes = require('./routes/meetingRoutes');
const recordingManager = require('./services/recordingManager');
const { resolveProvider } = require('./services/sttService');

const app = express();

app.use(
  cors({
    origin: config.clientUrl,
    credentials: true,
  })
);

app.use(express.json({ limit: '5mb' }));

app.get('/api/health', (_req, res) => {
  res.json({
    status: 'ok',
    sttProvider: resolveProvider(),
    activeRecordings: recordingManager.getActiveRecordings().length,
    timestamp: new Date().toISOString(),
  });
});

app.use('/api/auth', authRoutes);
app.use('/api/meetings', meetingRoutes);

module.exports = app;
