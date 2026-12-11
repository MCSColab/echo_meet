const { verifyToken } = require('../services/authService');

function extractToken(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    return authHeader.slice(7).trim();
  }
  if (req.query && req.query.token) {
    return String(req.query.token).trim();
  }
  return '';
}

function requireAuth(req, res, next) {
  const token = extractToken(req);
  const user = verifyToken(token);
  if (!user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  req.user = user;
  return next();
}

function optionalAuth(req, _res, next) {
  const token = extractToken(req);
  const user = verifyToken(token);
  if (user) {
    req.user = user;
  }
  return next();
}

module.exports = {
  requireAuth,
  optionalAuth,
};
