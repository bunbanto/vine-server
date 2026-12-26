const Card = require('../models/card');
const jwt = require('jsonwebtoken');
const { WINE_SWEETNESS } = require('../constants/wine');
const {
  normalizeCountry,
  getCountryQueryVariants,
} = require('../constants/countries');

const ADMIN_EMAIL = 'bunbanto@gmail.com';

const roundToHalf = (value) => Math.round(Number(value) / 0.5) * 0.5;

const isAdmin = (user) =>
  user?.email?.trim().toLowerCase() === ADMIN_EMAIL || user?.role === 'admin';

const getEditableCardFilter = (id, user) =>
  isAdmin(user) ? { _id: id } : { _id: id, owner: user._id };

const normalizeChangeValue = (value) => {
  if (value === undefined) {
    return null;
  }

  if (value && typeof value.toObject === 'function') {
    return value.toObject();
  }

  return value;
};

const valuesAreEqual = (oldValue, newValue) =>
  JSON.stringify(normalizeChangeValue(oldValue)) ===
  JSON.stringify(normalizeChangeValue(newValue));

const buildAdminEditEntry = (card, updateData, admin) => {
  const changes = Object.keys(updateData)
    .filter((field) => !valuesAreEqual(card.get(field), updateData[field]))
    .map((field) => ({
      field,
      oldValue: normalizeChangeValue(card.get(field)),
      newValue: normalizeChangeValue(updateData[field]),
    }));

  if (changes.length === 0) {
    return null;
  }

  return {
    adminId: admin._id,
    adminName: admin.name,
    adminEmail: admin.email,
    changedAt: new Date(),
    changes,
  };
};

const getCurrentUserIdFromAuthHeader = (authHeader) => {
  const jwtSecret = process.env.JWT_SECRET;
  if (!authHeader || !authHeader.startsWith('Bearer ') || !jwtSecret) {
    return null;
  }

  try {
    const decoded = jwt.verify(authHeader.split(' ')[1], jwtSecret);
    return decoded._id || decoded.id || null;
  } catch (error) {
    return null;
  }
};

const legacyWineTypeFilter = { type: { $in: ['wine', ...WINE_SWEETNESS] } };

const serializeCardForUser = (card, currentUserId) => {
  const cardObj = card.toObject();
  cardObj.rating = roundToHalf(cardObj.rating);
  if (currentUserId && Array.isArray(card.favorites)) {
    cardObj.isFavorite = card.favorites.some(
      (fav) => fav.toString() === currentUserId.toString(),
    );
  } else {
    cardObj.isFavorite = false;
  }
  return cardObj;
};

const buildCardsFilter = (query, currentUserId) => {
  const {
    color,
    type,
    country,
    minPrice,
    maxPrice,
    minRating,
    winery,
    region,
    frizzante,
    unfiltered,
    sweetness,
    search,
    mine,
    ownerId,
  } = query;

  const filter = {};

  if (mine === true || mine === 'true') {
    filter.owner = currentUserId;
  } else if (ownerId) {
    filter.owner = ownerId;
  }

  if (color) {
    filter.color = color;
  }

  if (type) {
    filter.type = type === 'wine' ? legacyWineTypeFilter.type : type;
  }

  if (sweetness) {
    filter.$and = filter.$and || [];
    filter.$and.push({
      $or: [{ sweetness }, { type: sweetness }],
    });
  }

  if (country) {
    const countryVariants = getCountryQueryVariants(country);
    filter.country =
      countryVariants.length > 1
        ? { $in: countryVariants }
        : countryVariants[0];
  }

  if (winery) {
    filter.winery = { $regex: winery, $options: 'i' };
  }

  if (region) {
    filter.region = { $regex: region, $options: 'i' };
  }

  if (frizzante !== undefined) {
    filter.frizzante = frizzante === true || frizzante === 'true';
  }

  if (unfiltered !== undefined) {
    filter.unfiltered = unfiltered === true || unfiltered === 'true';
  }

  if (minPrice !== undefined || maxPrice !== undefined) {
    filter.price = {};
    if (minPrice !== undefined) {
      filter.price.$gte = Number(minPrice);
    }
    if (maxPrice !== undefined) {
      filter.price.$lte = Number(maxPrice);
    }
  }

  if (minRating !== undefined) {
    filter.rating = { $gte: Number(minRating) };
  }

  if (search) {
    filter.$or = [
      { name: { $regex: search, $options: 'i' } },
      { winery: { $regex: search, $options: 'i' } },
    ];
  }

  return filter;
};

// Отримати всі картки з пагінацією, фільтрацією та сортуванням
const getAll = async (req, res) => {
  const {
    page = 1,
    limit = 10,
    sortBy = 'createdAt',
    sortOrder = 'desc',
    sortField,
    sortDirection,
    mine,
  } = req.query;

  const currentUserId = getCurrentUserIdFromAuthHeader(req.headers.authorization);
  if ((mine === true || mine === 'true') && !currentUserId) {
    return res.status(401).json({ message: 'Not authorized' });
  }

  const skip = (Number(page) - 1) * Number(limit);

  // Визначаємо поле сортування: нові параметри sortField/sortDirection або старі sortBy/sortOrder
  const effectiveSortBy = sortField || sortBy;
  const effectiveSortOrder = sortDirection || sortOrder;

  const filter = buildCardsFilter(req.query, currentUserId);

  // Сортування
  const sortOptions = {};
  const validSortFields = ['price', 'rating', 'anno', 'name', 'createdAt'];
  const sortFieldValid = validSortFields.includes(effectiveSortBy)
    ? effectiveSortBy
    : 'createdAt';
  sortOptions[sortFieldValid] = effectiveSortOrder === 'asc' ? 1 : -1;

  // Виконуємо запит
  const [result, total] = await Promise.all([
    Card.find(filter, '-createdAt -updatedAt')
      .sort(sortOptions)
      .skip(skip)
      .limit(Number(limit))
      .populate('owner', 'name email'),
    Card.countDocuments(filter),
  ]);

  const resultsWithFavorite = result.map((card) =>
    serializeCardForUser(card, currentUserId),
  );

  const totalPages = Math.ceil(total / Number(limit));

  res.json({
    results: resultsWithFavorite,
    total,
    page: Number(page),
    limit: Number(limit),
    totalPages,
    hasNextPage: Number(page) < totalPages,
    hasPrevPage: Number(page) > 1,
  });
};

// Отримати випадкову картку з каталогу (з урахуванням фільтрів)
const getRandom = async (req, res) => {
  const currentUserId = getCurrentUserIdFromAuthHeader(req.headers.authorization);
  const { mine, excludeId } = req.query;

  if ((mine === true || mine === 'true') && !currentUserId) {
    return res.status(401).json({ message: 'Not authorized' });
  }

  const filter = buildCardsFilter(req.query, currentUserId);
  const matchesList = await Card.find(filter)
    .populate('owner', 'name email')
    .populate('ratings.userId', 'name');

  if (matchesList.length === 0) {
    return res.status(404).json({ message: 'No matching cards found' });
  }

  const pool =
    excludeId && matchesList.length > 1
      ? matchesList.filter((card) => String(card._id) !== String(excludeId))
      : matchesList;

  const picked = pool[Math.floor(Math.random() * pool.length)] || matchesList[0];
  res.json(serializeCardForUser(picked, currentUserId));
};

// Отримати одну картку
const getById = async (req, res) => {
  const { id } = req.params;
  const result = await Card.findById(id)
    .populate('owner', 'name email')
    .populate('ratings.userId', 'name');

  if (!result) {
    return res.status(404).json({ message: 'Not found' });
  }

  const currentUserId = getCurrentUserIdFromAuthHeader(req.headers.authorization);
  res.json(serializeCardForUser(result, currentUserId));
};

// Додати картку
const add = async (req, res) => {
  const img = req.file
    ? req.file.path
    : 'https://res.cloudinary.com/demo/image/upload/wines/default.jpg';

  const createData = { ...req.body, img, owner: req.user._id };
  if (createData.country) {
    createData.country = normalizeCountry(createData.country);
  }

  const result = await Card.create(createData);
  res.status(201).json(result);
};

// Видалити картку
const remove = async (req, res) => {
  const { id } = req.params;
  const result = await Card.findOneAndDelete(
    getEditableCardFilter(id, req.user),
  );
  if (!result) {
    return res.status(404).json({ message: 'Not found' });
  }
  res.json({ message: 'Card deleted' });
};

// Редагувати картку (всі поля)
const update = async (req, res) => {
  const { id } = req.params;
  const { removeImage } = req.body;

  const updateData = { ...req.body };

  // Якщо є новий файл - використовуємо його
  if (req.file) {
    updateData.img = req.file.path;
  }
  // Якщо removeImage = true і немає нового файлу - видаляємо зображення
  else if (removeImage === true || removeImage === 'true') {
    updateData.img =
      'https://res.cloudinary.com/demo/image/upload/wines/default.jpg';
  }

  // Видаляємо непотрібні поля з updateData
  delete updateData.removeImage;

  if (!req.file && Object.keys(updateData).length === 0) {
    return res.status(400).json({ message: 'No data provided for update' });
  }

  const card = await Card.findOne(getEditableCardFilter(id, req.user));
  if (!card) {
    return res.status(404).json({ message: 'Not found' });
  }

  if (
    updateData.country &&
    normalizeCountry(updateData.country) !== normalizeCountry(card.country || '')
  ) {
    updateData.country = normalizeCountry(updateData.country);
  }

  const adminEdit = isAdmin(req.user)
    ? buildAdminEditEntry(card, updateData, req.user)
    : null;

  Object.assign(card, updateData);

  if (adminEdit) {
    card.adminEdits = card.adminEdits || [];
    card.adminEdits.push(adminEdit);
  }

  const result = await card.save();
  res.json(result);
};

// Проставити рейтинг
const rateCard = async (req, res) => {
  const { id } = req.params;
  const { rating, username } = req.body;
  const userId = req.user._id;

  // Валідація рейтингу
  const ratingValue = Number(rating);
  if (isNaN(ratingValue) || ratingValue < 0 || ratingValue > 10) {
    return res
      .status(400)
      .json({ message: 'Rating must be a number between 0 and 10' });
  }

  const card = await Card.findById(id);
  if (!card) {
    return res.status(404).json({ message: 'Not found' });
  }

  // Перевіряємо, чи користувач вже голосував
  const existingRatingIndex = card.ratings.findIndex(
    (r) => r.userId.toString() === userId.toString(),
  );

  if (existingRatingIndex !== -1) {
    // Оновлюємо існуючий рейтинг
    card.ratings[existingRatingIndex].value = ratingValue;
    // Оновлюємо username, якщо змінився
    if (username) {
      card.ratings[existingRatingIndex].username = username;
    }
  } else {
    // Додаємо новий
    card.ratings.push({ userId, value: ratingValue, username });
  }

  // Перерахунок середнього рейтингу
  const totalRating = card.ratings.reduce((acc, curr) => acc + curr.value, 0);
  card.rating = roundToHalf(totalRating / card.ratings.length);

  await card.save();

  // Повертаємо картку з populated даними
  const result = await Card.findById(id)
    .populate('owner', 'name email')
    .populate('ratings.userId', 'name');

  const cardObj = result.toObject();
  cardObj.rating = roundToHalf(cardObj.rating);

  res.json(cardObj);
};

// Отримати коментарі картки з пагінацією
const getComments = async (req, res) => {
  const { id } = req.params;
  const page = parseInt(req.query.page) || 1;
  const limit = parseInt(req.query.limit) || 10;

  const card = await Card.findById(id);
  if (!card) {
    return res.status(404).json({ message: 'Not found' });
  }

  // Сортуємо за датою створення (нові спочатку)
  const sortedComments = [...card.comments].sort(
    (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
  );

  // Пагінація
  const total = sortedComments.length;
  const startIndex = (page - 1) * limit;
  const endIndex = startIndex + limit;
  const paginatedComments = sortedComments.slice(startIndex, endIndex);

  const totalPages = Math.ceil(total / limit);

  res.json({
    comments: paginatedComments,
    total,
    page,
    limit,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  });
};

// Додати коментар
const addComment = async (req, res) => {
  const { id } = req.params;
  const { text } = req.body;
  const userId = req.user._id;
  const username = req.user.name || req.user.username || '';

  // Валідація
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    return res.status(400).json({ message: 'Comment text is required' });
  }

  if (text.length > 1000) {
    return res
      .status(400)
      .json({ message: 'Comment cannot exceed 1000 characters' });
  }

  const card = await Card.findById(id);
  if (!card) {
    return res.status(404).json({ message: 'Card not found' });
  }

  card.comments.push({
    userId,
    username,
    text: text.trim(),
    createdAt: new Date(),
  });

  await card.save();

  // Повертаємо оновлену картку з коментарями
  const result = await Card.findById(id)
    .populate('owner', 'name email')
    .populate('ratings.userId', 'name');

  res.status(201).json(result);
};

// Видалити коментар
const deleteComment = async (req, res) => {
  const { id, commentId } = req.params;
  const userId = req.user._id;

  const card = await Card.findById(id);
  if (!card) {
    return res.status(404).json({ message: 'Card not found' });
  }

  // Знаходимо коментар
  const commentIndex = card.comments.findIndex(
    (c) => c._id.toString() === commentId,
  );

  if (commentIndex === -1) {
    return res.status(404).json({ message: 'Comment not found' });
  }

  // Перевіряємо, чи користувач є автором коментаря
  const comment = card.comments[commentIndex];
  if (comment.userId.toString() !== userId.toString()) {
    return res
      .status(403)
      .json({ message: 'You can only delete your own comments' });
  }

  // Видаляємо коментар
  card.comments.splice(commentIndex, 1);
  await card.save();

  res.json({ message: 'Comment deleted', cardId: id });
};

module.exports = {
  getAll,
  getRandom,
  getById,
  add,
  remove,
  update,
  rateCard,
  getComments,
  addComment,
  deleteComment,
};
