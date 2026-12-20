const express = require('express');
const path = require('path');
const logger = require('morgan');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = rateLimit;
require('./env')();

const { connectDB } = require('./db/connection');
const createHttpError = require('./utils/httpError');
const authRouter = require('./routes/api/auth');
const cardsRouter = require('./routes/api/cards');
const favoritesRouter = require('./routes/api/favorites');

const app = express();

// Trust one proxy hop (Firebase Hosting / Cloud Functions / Cloud Run) for rate limiting.
app.set('trust proxy', 1);

const formatsLogger = app.get('env') === 'development' ? 'dev' : 'short';

// Security middleware
app.use(helmet());

const getClientIp = (req) => {
  const forwardedFor = req.headers['x-forwarded-for'];
  const firstForwarded =
    typeof forwardedFor === 'string'
      ? forwardedFor.split(',')[0].trim()
      : Array.isArray(forwardedFor)
        ? forwardedFor[0]
        : '';

  return (
    req.ip ||
    req.headers['fastly-client-ip'] ||
    firstForwarded ||
    req.socket?.remoteAddress ||
    'unknown'
  );
};

// Rate limiting
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100, // limit each IP to 100 requests per windowMs
  message: 'Too many requests from this IP, please try again later',
  keyGenerator: (req) => {
    const ip = getClientIp(req);
    return ip === 'unknown' ? ip : ipKeyGenerator(ip);
  },
});
app.use(limiter);

// Simplified CORS: allow requests from any origin dynamically
app.use(
  cors({
    origin: true,
    credentials: true,
  }),
);

app.use(logger(formatsLogger));

const jsonParser = express.json();
app.use((req, res, next) => {
  if (req.body !== undefined && req.rawBody !== undefined) {
    next();
    return;
  }
  if (
    req.body === undefined &&
    Buffer.isBuffer(req.rawBody) &&
    req.is('application/json')
  ) {
    try {
      const text = req.rawBody.toString('utf8').trim();
      req.body = text ? JSON.parse(text) : {};
      next();
    } catch {
      next(createHttpError(400, 'Invalid JSON payload'));
    }
    return;
  }
  jsonParser(req, res, next);
});

const docsPath = path.resolve(__dirname, '../docs');
app.use('/docs', express.static(docsPath));

const ensureDatabase = async (req, res, next) => {
  try {
    await connectDB();
    next();
  } catch (error) {
    next(error);
  }
};

app.use('/auth', ensureDatabase, authRouter);
app.use('/cards', ensureDatabase, cardsRouter);
app.use('/favorites', ensureDatabase, favoritesRouter);

app.use((req, res) => {
  res.status(404).json({ message: 'Page Not found' });
});

app.use((err, req, res, next) => {
  let { status = 500, message = 'Server error', details } = err;

  if (err.name === 'CastError') {
    status = 400;
    message = 'Invalid identifier format';
  }

  if (err.name === 'ValidationError') {
    status = 400;
    message = err.message;
  }

  if (err.code === 11000) {
    status = 409;
    const duplicatedField = Object.keys(err.keyPattern || {})[0] || 'field';
    message = `${duplicatedField} already exists`;
  }

  if (err.name === 'MulterError' || err.code === 'LIMIT_FILE_SIZE') {
    status = 400;
    if (err.code === 'LIMIT_FILE_SIZE') {
      message = 'Image size cannot exceed 5MB';
    } else {
      message = err.message;
    }
  }

  if (status >= 500) {
    console.error(err);
  }

  const response = { message };
  if (details) {
    response.details = details;
  }

  res.status(status).json(response);
});

module.exports = app;
// Express app setup
