const mongoose = require('mongoose');

const transcriptEntrySchema = new mongoose.Schema(
  {
    speaker: {
      type: String,
      required: true,
      default: 'Meeting Audio',
      trim: true,
    },
    text: {
      type: String,
      required: true,
      trim: true,
    },
    timestamp: {
      type: Date,
      required: true,
      default: Date.now,
    },
    offsetMs: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
    },
    endOffsetMs: {
      type: Number,
      default: 0,
      min: 0,
    },
    confidence: {
      type: Number,
      default: 1.0,
      min: 0,
      max: 1,
    },
  },
  { _id: true }
);

const meetingSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true,
    },
    title: {
      type: String,
      required: true,
      default: 'Zoom Meeting',
      trim: true,
    },
    platform: {
      type: String,
      default: 'Zoom',
      trim: true,
    },
    participants: {
      type: [String],
      default: [],
    },
    notes: {
      type: String,
      default: '',
      trim: true,
    },
    zoomProcessName: {
      type: String,
      default: 'Zoom.exe',
      trim: true,
    },
    audioSource: {
      type: String,
      default: 'system+mic',
      trim: true,
    },
    status: {
      type: String,
      enum: ['recording', 'processing', 'completed', 'failed'],
      default: 'recording',
      index: true,
    },
    audioFilePath: {
      type: String,
      default: '',
    },
    isReevaluated: {
      type: Boolean,
      default: false,
    },
    startTime: {
      type: Date,
      required: true,
      default: Date.now,
      index: true,
    },
    endTime: {
      type: Date,
      default: null,
    },
    durationSeconds: {
      type: Number,
      default: 0,
      min: 0,
    },
    sttProvider: {
      type: String,
      default: 'local',
    },
    transcriptCount: {
      type: Number,
      default: 0,
    },
    previewText: {
      type: String,
      default: '',
    },
    transcriptEntries: {
      type: [transcriptEntrySchema],
      default: [],
    },
    audioMetadata: {
      sampleRate: { type: Number, default: 16000 },
      channels: { type: Number, default: 1 },
      bytesReceived: { type: Number, default: 0 },
    },
  },
  {
    timestamps: true,
  }
);

meetingSchema.index({ userId: 1, startTime: -1 });

meetingSchema.index({
  title: 'text',
  'transcriptEntries.text': 'text',
  'transcriptEntries.speaker': 'text',
});

meetingSchema.pre('save', function syncSummaryFields(next) {
  if (Array.isArray(this.transcriptEntries)) {
    this.transcriptCount = this.transcriptEntries.length;
    if (this.transcriptEntries.length > 0) {
      const first = this.transcriptEntries[0];
      this.previewText = `${first.speaker}: ${first.text}`;
    } else {
      this.previewText = '';
    }
  }
  next();
});

meetingSchema.methods.finalize = function finalize(endTime = new Date()) {
  this.endTime = endTime;
  const diffMs = Math.max(0, new Date(endTime).getTime() - new Date(this.startTime).getTime());
  this.durationSeconds = Math.round(diffMs / 1000);
  this.status = 'completed';
};

module.exports = mongoose.model('Meeting', meetingSchema);
