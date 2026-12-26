const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/user');
const Card = require('../models/card');
const createHttpError = require('../utils/httpError');
const {
  isCloudinaryConfigured,
  uploadDataUriToCloudinary,
} = require('../middlewares/upload');
const {
  isEmailConfigured,
  sendPasswordResetEmail,
  sendPasswordChangedEmail,
} = require('../services/email');

// Допоміжна функція для отримання статистики користувача
const getUserStats = async (userId) => {
  const [cardCount, favoritesCount] = await Promise.all([
    Card.countDocuments({ owner: userId }),
    Card.countDocuments({ favorites: userId }),
  ]);
  return { cardCount, favoritesCount };
};

const ADMIN_EMAIL = 'bunbanto@gmail.com';
const DEFAULT_FRONTEND_URL = 'https://degustazione.app';
const DEFAULT_RESET_TTL_MINUTES = 60;

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const findUserByEmailCaseInsensitive = (email) => {
  const normalized = email.trim().toLowerCase();
  return User.findOne({
    email: { $regex: `^${escapeRegExp(normalized)}$`, $options: 'i' },
  });
};

const getJwtConfig = () => {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw createHttpError(500, 'JWT_SECRET is not configured');
  }
  return {
    secret,
    expiresIn: process.env.JWT_EXPIRES_IN || '24h',
  };
};

const issueAuthToken = (userId) => {
  const { secret, expiresIn } = getJwtConfig();
  return jwt.sign({ id: userId }, secret, { expiresIn });
};

const getFirebaseApiKey = () =>
  process.env.FIREBASE_WEB_API_KEY || process.env.NEXT_PUBLIC_FIREBASE_API_KEY;

const getUserRole = (user) =>
  user?.email?.trim().toLowerCase() === ADMIN_EMAIL || user?.role === 'admin'
    ? 'admin'
    : 'user';

const buildPublicUser = (user, stats = { cardCount: 0, favoritesCount: 0 }) => ({
  _id: user._id,
  id: user._id ? user._id.toString() : undefined,
  name: user.name || '',
  username: user.username || user.name || '',
  email: user.email,
  role: getUserRole(user),
  bio: user.bio || '',
  avatar: user.avatar || '',
  hasPassword: Boolean(user.password),
  createdAt: user.createdAt,
  cardCount: stats.cardCount,
  favoritesCount: stats.favoritesCount,
});

const normalizeOrigin = (value) => {
  if (!value || typeof value !== 'string') return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
};

const resolveFrontendBaseUrl = (req) => {
  const allowedOrigins = new Set(
    [
      process.env.FRONTEND_URL,
      ...(process.env.CORS_ORIGINS || '').split(','),
      DEFAULT_FRONTEND_URL,
      'https://vine-cc3e9.web.app',
      'http://localhost:3000',
      'http://127.0.0.1:3000',
    ]
      .map(normalizeOrigin)
      .filter(Boolean),
  );

  const requestOrigin = normalizeOrigin(req.headers?.origin);
  if (requestOrigin && allowedOrigins.has(requestOrigin)) {
    return requestOrigin;
  }

  return normalizeOrigin(process.env.FRONTEND_URL) || DEFAULT_FRONTEND_URL;
};

const getResetTokenTtlMinutes = () => {
  const parsed = Number.parseInt(
    process.env.PASSWORD_RESET_TTL_MINUTES || '',
    10,
  );
  return Number.isFinite(parsed) && parsed > 0
    ? parsed
    : DEFAULT_RESET_TTL_MINUTES;
};

const hashResetToken = (rawToken) =>
  crypto.createHash('sha256').update(String(rawToken)).digest('hex');

const findUserByValidResetToken = async (rawToken) => {
  const tokenHash = hashResetToken(rawToken);
  const user = await User.findOne({ resetPasswordTokenHash: tokenHash });
  if (!user || !user.resetPasswordExpiresAt) {
    return null;
  }

  const expiresAtMs = new Date(user.resetPasswordExpiresAt).getTime();
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    return null;
  }

  return user;
};

const applyNewPassword = async (user, plainPassword) => {
  user.password = await bcrypt.hash(plainPassword, 10);
  user.resetPasswordTokenHash = null;
  user.resetPasswordExpiresAt = null;
  user.passwordUpdatedAt = new Date();
  await user.save();
};

const notifyPasswordChanged = async (user, lang) => {
  if (!isEmailConfigured()) return;
  try {
    await sendPasswordChangedEmail({
      to: user.email,
      name: user.name || user.username,
      lang,
    });
  } catch (emailErr) {
    console.error(
      'Failed to send password changed notification:',
      emailErr.message,
    );
  }
};

const register = async (req, res) => {
  const { name, email, password } = req.body;
  const normalizedEmail = email.trim().toLowerCase();
  const user = await findUserByEmailCaseInsensitive(normalizedEmail);

  if (user) {
    return res.status(409).json({ message: 'Email in use' });
  }

  const hashPassword = await bcrypt.hash(password, 10);
  const newUser = await User.create({
    name,
    username: name,
    email: normalizedEmail,
    password: hashPassword,
  });

  res.status(201).json({
    user: buildPublicUser(newUser, { cardCount: 0, favoritesCount: 0 }),
  });
};

const login = async (req, res) => {
  const { email, password } = req.body;
  const user = await findUserByEmailCaseInsensitive(email);

  if (!user) {
    return res.status(401).json({ message: 'Email or password is wrong' });
  }

  const passwordCompare = user.password
    ? await bcrypt.compare(password, user.password)
    : false;
  if (!passwordCompare) {
    return res.status(401).json({ message: 'Email or password is wrong' });
  }

  const token = issueAuthToken(user._id);
  const stats = await getUserStats(user._id);

  res.json({
    token,
    user: buildPublicUser(user, stats),
  });
};

const googleAuth = async (req, res) => {
  const firebaseApiKey = getFirebaseApiKey();
  if (!firebaseApiKey) {
    return res
      .status(503)
      .json({ message: 'Google authentication is not configured' });
  }

  const lookupResponse = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(firebaseApiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ idToken: req.body.idToken }),
    },
  );
  const lookup = await lookupResponse.json();
  const firebaseUser = lookup.users?.[0];

  const signedInWithGoogle = firebaseUser?.providerUserInfo?.some(
    ({ providerId }) => providerId === 'google.com',
  );
  if (
    !lookupResponse.ok ||
    !firebaseUser ||
    firebaseUser.emailVerified !== true ||
    !signedInWithGoogle
  ) {
    return res
      .status(401)
      .json({ message: 'Invalid or unverified Firebase account' });
  }
  const email = firebaseUser.email?.trim().toLowerCase();
  if (!email || firebaseUser.localId == null) {
    return res.status(401).json({ message: 'Invalid Firebase account' });
  }

  let user = await User.findOne({
    $or: [{ firebaseUid: firebaseUser.localId }, { email }],
  });
  if (!user) {
    const fallbackName =
      firebaseUser.displayName?.trim() || email.split('@')[0] || 'Google User';
    user = await User.create({
      name: fallbackName,
      username: fallbackName,
      email,
      firebaseUid: firebaseUser.localId,
      avatar: firebaseUser.photoUrl || '',
    });
  } else if (!user.firebaseUid) {
    user.firebaseUid = firebaseUser.localId;
    if (!user.avatar && firebaseUser.photoUrl) {
      user.avatar = firebaseUser.photoUrl;
    }
    await user.save();
  } else if (user.firebaseUid !== firebaseUser.localId) {
    return res
      .status(409)
      .json({ message: 'Email is linked to another Firebase account' });
  }

  const token = issueAuthToken(user._id);
  const stats = await getUserStats(user._id);
  res.json({
    token,
    user: buildPublicUser(user, stats),
  });
};

const getProfile = async (req, res) => {
  const stats = await getUserStats(req.user._id);

  res.json({
    user: buildPublicUser(req.user, stats),
  });
};

const updateProfile = async (req, res) => {
  const { name, email, bio, avatar } = req.body;
  const hasAvatarFile = Boolean(req.file?.path);

  if (
    !hasAvatarFile &&
    name === undefined &&
    email === undefined &&
    bio === undefined &&
    avatar === undefined
  ) {
    return res.status(400).json({ message: 'No data provided for update' });
  }

  if (email !== undefined) {
    const normalizedEmail = email.trim().toLowerCase();
    const currentEmail = (req.user.email || '').trim().toLowerCase();

    if (normalizedEmail !== currentEmail) {
      const existingUser = await findUserByEmailCaseInsensitive(normalizedEmail);
      if (existingUser && String(existingUser._id) !== String(req.user._id)) {
        return res.status(409).json({ message: 'Email in use' });
      }
    }
    req.user.email = normalizedEmail;
  }

  if (name !== undefined) {
    req.user.name = name;
    req.user.username = name;
  }

  if (bio !== undefined) {
    req.user.bio = bio;
  }

  if (hasAvatarFile) {
    req.user.avatar = req.file.path;
  } else if (avatar !== undefined) {
    if (avatar.startsWith('data:image/') && isCloudinaryConfigured()) {
      req.user.avatar = await uploadDataUriToCloudinary(avatar, 'avatars');
    } else {
      req.user.avatar = avatar;
    }
  }

  await req.user.save();
  const stats = await getUserStats(req.user._id);

  res.json({
    user: buildPublicUser(req.user, stats),
  });
};

const forgotPassword = async (req, res) => {
  if (!isEmailConfigured()) {
    return res.status(503).json({ message: 'Email service is not configured' });
  }

  const { email, lang } = req.body;
  const user = await findUserByEmailCaseInsensitive(email);
  const responseMessage =
    'If an account with that email exists, a password reset link has been sent.';

  if (!user) {
    return res.json({ message: responseMessage });
  }

  const ttlMinutes = getResetTokenTtlMinutes();
  const rawToken = crypto.randomBytes(32).toString('hex');
  user.resetPasswordTokenHash = hashResetToken(rawToken);
  user.resetPasswordExpiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);
  await user.save();

  const frontendBaseUrl = resolveFrontendBaseUrl(req);
  const resetUrl = `${frontendBaseUrl}/${lang}/reset-password?token=${encodeURIComponent(rawToken)}`;

  try {
    await sendPasswordResetEmail({
      to: user.email,
      name: user.name || user.username,
      resetUrl,
      lang,
      ttlMinutes,
    });
  } catch (error) {
    user.resetPasswordTokenHash = null;
    user.resetPasswordExpiresAt = null;
    await user.save();
    throw error;
  }

  res.json({ message: responseMessage });
};

const verifyResetToken = async (req, res) => {
  const user = await findUserByValidResetToken(req.query.token);
  if (!user) {
    return res
      .status(400)
      .json({ message: 'Invalid or expired password reset token' });
  }

  res.json({ valid: true });
};

const resetPassword = async (req, res) => {
  const { token, password, lang } = req.body;
  const user = await findUserByValidResetToken(token);
  if (!user) {
    return res
      .status(400)
      .json({ message: 'Invalid or expired password reset token' });
  }

  await applyNewPassword(user, password);
  await notifyPasswordChanged(user, lang);

  res.json({ message: 'Password has been reset successfully' });
};

const changePassword = async (req, res) => {
  const { currentPassword, newPassword, lang } = req.body;

  if (req.user.password) {
    if (!currentPassword) {
      return res.status(400).json({ message: 'Current password is required' });
    }

    const passwordCompare = await bcrypt.compare(
      currentPassword,
      req.user.password,
    );
    if (!passwordCompare) {
      return res
        .status(400)
        .json({ message: 'Current password is incorrect' });
    }

    if (currentPassword === newPassword) {
      return res.status(400).json({
        message: 'New password must be different from current password',
      });
    }
  }

  await applyNewPassword(req.user, newPassword);
  const token = issueAuthToken(req.user._id);
  const stats = await getUserStats(req.user._id);
  await notifyPasswordChanged(req.user, lang);

  res.json({
    message: 'Password updated successfully',
    token,
    user: buildPublicUser(req.user, stats),
  });
};

module.exports = {
  register,
  login,
  googleAuth,
  getProfile,
  updateProfile,
  forgotPassword,
  verifyResetToken,
  resetPassword,
  changePassword,
};
