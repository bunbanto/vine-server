const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/user');
const Card = require('../models/card');
const createHttpError = require('../utils/httpError');
const {
  isCloudinaryConfigured,
  uploadDataUriToCloudinary,
} = require('../middlewares/upload');

// Допоміжна функція для отримання статистики користувача
const getUserStats = async (userId) => {
  const [cardCount, favoritesCount] = await Promise.all([
    Card.countDocuments({ owner: userId }),
    Card.countDocuments({ favorites: userId }),
  ]);
  return { cardCount, favoritesCount };
};

const ADMIN_EMAIL = 'bunbanto@gmail.com';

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
  createdAt: user.createdAt,
  cardCount: stats.cardCount,
  favoritesCount: stats.favoritesCount,
});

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

  const { secret, expiresIn } = getJwtConfig();
  const token = jwt.sign({ id: user._id }, secret, {
    expiresIn,
  });
  const stats = await getUserStats(user._id);

  res.json({
    token,
    user: buildPublicUser(user, stats),
  });
};

const googleAuth = async (req, res) => {
  const firebaseApiKey = getFirebaseApiKey();
  if (!firebaseApiKey) {
    return res.status(503).json({ message: 'Google authentication is not configured' });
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
    return res.status(401).json({ message: 'Invalid or unverified Firebase account' });
  }
  const email = firebaseUser.email?.trim().toLowerCase();
  if (!email || firebaseUser.localId == null) {
    return res.status(401).json({ message: 'Invalid Firebase account' });
  }

  let user = await User.findOne({ $or: [{ firebaseUid: firebaseUser.localId }, { email }] });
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
    return res.status(409).json({ message: 'Email is linked to another Firebase account' });
  }

  const { secret, expiresIn } = getJwtConfig();
  const token = jwt.sign({ id: user._id }, secret, { expiresIn });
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

module.exports = { register, login, googleAuth, getProfile, updateProfile };
