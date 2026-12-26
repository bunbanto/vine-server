const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const cloudinary = require('cloudinary').v2;

const createInMemoryDb = (initialUsers = [], initialWines = []) => {
  const collections = {
    users: initialUsers.map((u) => ({ ...u })),
    wines: initialWines.map((w) => ({ ...w })),
  };

  return {
    collections,
    db: {
      collection: (name) => {
        const rows = collections[name] || (collections[name] = []);
        return {
          get: async () => ({
            docs: rows.map((doc) => ({
              id: doc._id,
              data: () => doc,
            })),
          }),
          doc: (docId) => ({
            get: async () => {
              const found = rows.find((item) => String(item._id) === String(docId));
              return { exists: Boolean(found), data: () => found };
            },
            set: async (payload) => {
              const idx = rows.findIndex((item) => String(item._id) === String(docId));
              const next = { ...payload, _id: String(docId) };
              if (idx >= 0) rows[idx] = next;
              else rows.push(next);
            },
            delete: async () => {
              const idx = rows.findIndex((item) => String(item._id) === String(docId));
              if (idx >= 0) rows.splice(idx, 1);
            },
          }),
        };
      },
    },
  };
};

const requestJson = (server, method, urlPath, { body, token } = {}) =>
  new Promise((resolve, reject) => {
    const { port } = server.address();
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const headers = {};
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers,
      },
      (res) => {
        let raw = '';
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            data: raw ? JSON.parse(raw) : null,
          });
        });
      },
    );
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });

test('PUT/PATCH /auth/profile persists profile edits and GET /cards supports random and mine filters', async () => {
  const prevJwtSecret = process.env.JWT_SECRET;
  const prevCloudName = process.env.CLOUD_NAME;
  const prevApiKey = process.env.API_KEY;
  const prevApiSecret = process.env.API_SECRET;
  process.env.JWT_SECRET = 'test-secret-key';
  process.env.CLOUD_NAME = 'test-cloud';
  process.env.API_KEY = 'test-key';
  process.env.API_SECRET = 'test-secret';

  const originalCloudinaryUpload = cloudinary.uploader.upload;
  const uploadedPayloads = [];
  cloudinary.uploader.upload = async (dataUri, options) => {
    uploadedPayloads.push({ dataUri, options });
    return {
      secure_url: 'https://res.cloudinary.com/test-cloud/image/upload/avatars/u1.webp',
    };
  };

  const connectionPath = require.resolve('../src/db/connection');
  const originalConnectionModule = require.cache[connectionPath];
  const modulesToClear = [
    '../src/index',
    '../src/routes/api/auth',
    '../src/routes/api/cards',
    '../src/controllers/auth',
    '../src/controllers/cards',
    '../src/middlewares/auth',
    '../src/middlewares/validate',
    '../src/models/user',
    '../src/models/card',
    '../src/db/documentModel',
  ];

  const user1Id = '65f2d95a6f7d0e4f7f8f2d11';
  const user2Id = '65f2d95a6f7d0e4f7f8f2d22';
  const passwordHash = await bcrypt.hash('secret123', 4);

  const { db } = createInMemoryDb(
    [
      {
        _id: user1Id,
        name: 'Yurii',
        username: 'Yurii',
        email: 'yurii@example.com',
        password: passwordHash,
        createdAt: new Date('2026-01-01T00:00:00.000Z'),
      },
      {
        _id: user2Id,
        name: 'Olena',
        username: 'Olena',
        email: 'olena@example.com',
        password: passwordHash,
        createdAt: new Date('2026-01-02T00:00:00.000Z'),
      },
    ],
    [
      {
        _id: '65f2e2d6b8e6ce4f3c1d9f01',
        name: 'Barolo Riserva',
        type: 'wine',
        color: 'rosso',
        country: 'Italy',
        price: 45,
        rating: 9,
        owner: user1Id,
        favorites: [user1Id],
        ratings: [],
        comments: [],
        adminEdits: [],
      },
      {
        _id: '65f2e2d6b8e6ce4f3c1d9f02',
        name: 'Chianti Classico',
        type: 'wine',
        color: 'rosso',
        country: 'Italy',
        price: 22,
        rating: 8.5,
        owner: user2Id,
        favorites: [],
        ratings: [],
        comments: [],
        adminEdits: [],
      },
    ],
  );

  require.cache[connectionPath] = {
    id: connectionPath,
    filename: connectionPath,
    loaded: true,
    exports: {
      connectDB: async () => db,
      getDB: () => db,
    },
  };
  for (const mod of modulesToClear) {
    delete require.cache[require.resolve(mod)];
  }

  const app = require('../src/index');
  const server = app.listen(0);
  const token1 = jwt.sign({ id: user1Id }, process.env.JWT_SECRET, {
    expiresIn: '1h',
  });

  try {
    // Unauthenticated profile update -> 401
    const unauthRes = await requestJson(server, 'PUT', '/auth/profile', {
      body: { name: 'Hacker' },
    });
    assert.equal(unauthRes.status, 401);

    // Empty body -> 400
    const emptyRes = await requestJson(server, 'PUT', '/auth/profile', {
      token: token1,
      body: {},
    });
    assert.equal(emptyRes.status, 400);

    // Invalid avatar format -> 400
    const badAvatarRes = await requestJson(server, 'PUT', '/auth/profile', {
      token: token1,
      body: { avatar: 'javascript:alert(1)' },
    });
    assert.equal(badAvatarRes.status, 400);

    // Duplicate email (case-insensitive) -> 409
    const dupEmailRes = await requestJson(server, 'PUT', '/auth/profile', {
      token: token1,
      body: { email: 'OLENA@example.com' },
    });
    assert.equal(dupEmailRes.status, 409);

    // Valid PUT update with name, email, bio, avatar
    const putRes = await requestJson(server, 'PUT', '/auth/profile', {
      token: token1,
      body: {
        name: 'Yurii Fishbakh',
        email: 'yurii.updated@example.com',
        bio: 'Nebbiolo and Barolo fan',
        avatar: 'data:image/webp;base64,AAAA',
      },
    });
    assert.equal(putRes.status, 200);
    assert.equal(putRes.data.user.name, 'Yurii Fishbakh');
    assert.equal(putRes.data.user.username, 'Yurii Fishbakh');
    assert.equal(putRes.data.user.email, 'yurii.updated@example.com');
    assert.equal(putRes.data.user.bio, 'Nebbiolo and Barolo fan');
    assert.equal(
      putRes.data.user.avatar,
      'https://res.cloudinary.com/test-cloud/image/upload/avatars/u1.webp',
    );
    assert.equal(uploadedPayloads.length, 1);
    assert.equal(uploadedPayloads[0].options.folder, 'avatars');
    assert.equal(putRes.data.user.cardCount, 1);
    assert.equal(putRes.data.user.favoritesCount, 1);

    // PATCH clears avatar and updates bio
    const patchRes = await requestJson(server, 'PATCH', '/auth/profile', {
      token: token1,
      body: { bio: 'Updated bio', avatar: '' },
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.data.user.bio, 'Updated bio');
    assert.equal(patchRes.data.user.avatar, '');

    // GET /auth/profile returns updated fields
    const getRes = await requestJson(server, 'GET', '/auth/profile', {
      token: token1,
    });
    assert.equal(getRes.status, 200);
    assert.equal(getRes.data.user.name, 'Yurii Fishbakh');
    assert.equal(getRes.data.user.email, 'yurii.updated@example.com');
    assert.equal(getRes.data.user.bio, 'Updated bio');
    assert.equal(getRes.data.user.avatar, '');

    // GET /cards?mine=true without auth -> 401
    const unauthMineRes = await requestJson(server, 'GET', '/cards?mine=true');
    assert.equal(unauthMineRes.status, 401);

    // GET /cards?mine=true with auth -> only user1's card
    const mineRes = await requestJson(server, 'GET', '/cards?mine=true', {
      token: token1,
    });
    assert.equal(mineRes.status, 200);
    assert.deepEqual(
      mineRes.data.results.map((c) => c._id),
      ['65f2e2d6b8e6ce4f3c1d9f01'],
    );
    assert.equal(mineRes.data.results[0].owner.name, 'Yurii Fishbakh');

    // GET /cards/random respects excludeId and returns the other card
    const randomRes = await requestJson(
      server,
      'GET',
      '/cards/random?type=wine&excludeId=65f2e2d6b8e6ce4f3c1d9f01',
      { token: token1 },
    );
    assert.equal(randomRes.status, 200);
    assert.equal(randomRes.data._id, '65f2e2d6b8e6ce4f3c1d9f02');

    // GET /cards/random with no matching category -> 404
    const randomMissingRes = await requestJson(
      server,
      'GET',
      '/cards/random?type=gin',
    );
    assert.equal(randomMissingRes.status, 404);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    cloudinary.uploader.upload = originalCloudinaryUpload;
    if (prevJwtSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevJwtSecret;
    if (prevCloudName === undefined) delete process.env.CLOUD_NAME;
    else process.env.CLOUD_NAME = prevCloudName;
    if (prevApiKey === undefined) delete process.env.API_KEY;
    else process.env.API_KEY = prevApiKey;
    if (prevApiSecret === undefined) delete process.env.API_SECRET;
    else process.env.API_SECRET = prevApiSecret;

    for (const mod of modulesToClear) {
      delete require.cache[require.resolve(mod)];
    }
    if (originalConnectionModule) {
      require.cache[connectionPath] = originalConnectionModule;
    } else {
      delete require.cache[connectionPath];
    }
  }
});
