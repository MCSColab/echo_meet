const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const config = {
  port: Number(process.env.PORT) || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  mongodbUri: process.env.MONGODB_URI || 'mongodb://localhost:27017/zoom_companion',
  useInMemoryDb: process.env.USE_IN_MEMORY_DB === 'true',
  jwtSecret: process.env.JWT_SECRET || 'echomeet-local-dev-secret-change-in-prod',
  stt: {
    provider: (process.env.STT_PROVIDER || 'local').toLowerCase(),
    localModel: process.env.LOCAL_WHISPER_MODEL || 'large-v3',
    deepgramApiKey: process.env.DEEPGRAM_API_KEY || '',
    openaiApiKey: process.env.OPENAI_API_KEY || '',
  },
};

module.exports = config;
