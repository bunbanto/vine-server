const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const { upload } = require('../src/middlewares/upload');

const buildMultipartPayload = ({ boundary, fields = {}, file }) => {
  const parts = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`,
      ),
    );
  }
  if (file) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${file.fieldName}"; filename="${file.filename}"\r\nContent-Type: ${file.mimeType}\r\n\r\n`,
      ),
    );
    parts.push(file.buffer);
    parts.push(Buffer.from('\r\n'));
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(parts);
};

test('Cloud Functions entrypoint exports api without requiring runtime secrets at import time', () => {
  const previousKeys = {
    JWT_SECRET: process.env.JWT_SECRET,
    API_KEY: process.env.API_KEY,
    API_SECRET: process.env.API_SECRET,
    ADMIN_SERVICE_ACCOUNT_PATH: process.env.ADMIN_SERVICE_ACCOUNT_PATH,
    FIREBASE_SERVICE_ACCOUNT_PATH: process.env.FIREBASE_SERVICE_ACCOUNT_PATH,
  };

  delete process.env.JWT_SECRET;
  delete process.env.API_KEY;
  delete process.env.API_SECRET;
  delete process.env.ADMIN_SERVICE_ACCOUNT_PATH;
  delete process.env.FIREBASE_SERVICE_ACCOUNT_PATH;
  process.env.K_SERVICE = 'api';
  delete process.env.FUNCTIONS_EMULATOR;

  try {
    delete require.cache[require.resolve('../src/functions')];
    delete require.cache[require.resolve('../src/index')];
    delete require.cache[require.resolve('../src/env')];
    delete require.cache[require.resolve('../src/controllers/auth')];

    const fnModule = require('../src/functions');
    assert.equal(typeof fnModule.api, 'function');
    assert.equal(fnModule.api.__endpoint.platform, 'gcfv2');
    assert.deepEqual(fnModule.api.__endpoint.region, ['europe-west1']);
  } finally {
    delete process.env.K_SERVICE;
    for (const [key, value] of Object.entries(previousKeys)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    delete require.cache[require.resolve('../src/functions')];
    delete require.cache[require.resolve('../src/index')];
    delete require.cache[require.resolve('../src/env')];
    delete require.cache[require.resolve('../src/controllers/auth')];
  }
});

test('upload.single parses live multipart stream and text fields', async () => {
  const boundary = '----TestBoundaryStream123';
  const payload = buildMultipartPayload({
    boundary,
    fields: { name: 'Barolo', price: '42' },
    file: {
      fieldName: 'img',
      filename: 'bottle.png',
      mimeType: 'image/png',
      buffer: Buffer.from('fake-png-bytes'),
    },
  });

  const req = new PassThrough();
  req.headers = {
    'content-type': `multipart/form-data; boundary=${boundary}`,
    'content-length': String(payload.length),
  };
  req.is = (type) => type === 'multipart/form-data';

  const middlewareDone = new Promise((resolve, reject) => {
    upload.single('img')(req, {}, (err) => (err ? reject(err) : resolve()));
  });

  req.end(payload);
  await middlewareDone;

  assert.deepEqual(req.body, { name: 'Barolo', price: '42' });
  assert.equal(req.file.fieldname, 'img');
  assert.equal(req.file.originalname, 'bottle.png');
  assert.equal(req.file.mimetype, 'image/png');
  assert.equal(req.file.buffer.toString('utf8'), 'fake-png-bytes');
});

test('upload.single parses Cloud Functions req.rawBody buffer', async () => {
  const boundary = '----TestBoundaryRawBody456';
  const rawBody = buildMultipartPayload({
    boundary,
    fields: { name: 'Chianti', country: 'Italy' },
    file: {
      fieldName: 'img',
      filename: 'chianti.webp',
      mimeType: 'image/webp',
      buffer: Buffer.from('webp-image-data'),
    },
  });

  const req = {
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'content-length': String(rawBody.length),
    },
    is: (type) => type === 'multipart/form-data',
    rawBody,
  };

  await new Promise((resolve, reject) => {
    upload.single('img')(req, {}, (err) => (err ? reject(err) : resolve()));
  });

  assert.deepEqual(req.body, { name: 'Chianti', country: 'Italy' });
  assert.equal(req.file.originalname, 'chianti.webp');
  assert.equal(req.file.mimetype, 'image/webp');
  assert.equal(req.file.buffer.toString('utf8'), 'webp-image-data');
});

test('upload.single rejects unsupported mime type and oversized file', async () => {
  const boundary = '----TestBoundaryInvalid789';
  const badTypeRaw = buildMultipartPayload({
    boundary,
    fields: { name: 'Test' },
    file: {
      fieldName: 'img',
      filename: 'doc.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4'),
    },
  });

  const badTypeReq = {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    is: (type) => type === 'multipart/form-data',
    rawBody: badTypeRaw,
  };

  await assert.rejects(
    () =>
      new Promise((resolve, reject) => {
        upload.single('img')(badTypeReq, {}, (err) =>
          err ? reject(err) : resolve(),
        );
      }),
    (err) => err.status === 400 && /Only JPG, PNG, and WEBP/.test(err.message),
  );

  const oversizedRaw = buildMultipartPayload({
    boundary,
    fields: { name: 'Large' },
    file: {
      fieldName: 'img',
      filename: 'huge.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.alloc(5 * 1024 * 1024 + 10, 65),
    },
  });

  const oversizedReq = {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    is: (type) => type === 'multipart/form-data',
    rawBody: oversizedRaw,
  };

  await assert.rejects(
    () =>
      new Promise((resolve, reject) => {
        upload.single('img')(oversizedReq, {}, (err) =>
          err ? reject(err) : resolve(),
        );
      }),
    (err) => err.status === 400 && /5MB/.test(err.message),
  );
});

test('Express app configures trust proxy for rate limiter and handles pre-parsed rawBody JSON', async () => {
  const prevEmulator = process.env.FIRESTORE_EMULATOR_HOST;
  process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
  const app = require('../src/index');
  assert.equal(app.get('trust proxy'), 1);

  const req = new PassThrough();
  req.method = 'POST';
  req.url = '/auth/login';
  req.originalUrl = '/auth/login';
  req.headers = {
    'content-type': 'application/json',
    'x-forwarded-for': '203.0.113.10',
  };
  req.connection = { remoteAddress: '127.0.0.1' };
  req.socket = req.connection;
  req.rawBody = Buffer.from('{}');
  req.body = {};

  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.locals = {};
  res.setHeader = (k, v) => {
    res.headers[k.toLowerCase()] = v;
  };
  res.getHeader = (k) => res.headers[k.toLowerCase()];
  res.removeHeader = (k) => {
    delete res.headers[k.toLowerCase()];
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };

  const bodyPromise = new Promise((resolve) => {
    res.end = (chunk) => {
      res.bodyText = chunk ? chunk.toString('utf8') : '';
      res.emit('finish');
      resolve();
    };
    res.json = (payload) => {
      res.bodyText = JSON.stringify(payload);
      res.emit('finish');
      resolve();
    };
  });

  try {
    app(req, res);
    await bodyPromise;

    assert.equal(res.statusCode, 400);
  const parsed = JSON.parse(res.bodyText);
  assert.equal(parsed.message, 'Validation error');
  } finally {
    if (prevEmulator === undefined) delete process.env.FIRESTORE_EMULATOR_HOST;
    else process.env.FIRESTORE_EMULATOR_HOST = prevEmulator;
  }
});

test('connectDB reports missing service account file clearly outside Firebase runtime', () => {
  const { spawnSync } = require('node:child_process');
  const result = spawnSync(
    process.execPath,
    [
      '-e',
      "const { connectDB } = require('./src/db/connection'); connectDB().catch((err) => { console.error(err.message); process.exit(1); });",
    ],
    {
      cwd: require('node:path').resolve(__dirname, '..'),
      env: {
        PATH: process.env.PATH,
        ADMIN_SERVICE_ACCOUNT_PATH: '/nonexistent/path/service-account.json',
      },
      encoding: 'utf8',
    },
  );

  assert.equal(result.status, 1);
  assert.match(result.stderr, /Service account file not found/);
});

test('Card.create preserves description, img, frizzante, and unfiltered values over defaults', async () => {
  const connectionPath = require.resolve('../src/db/connection');
  const documentModelPath = require.resolve('../src/db/documentModel');
  const originalConnectionModule = require.cache[connectionPath];
  const savedDocs = new Map();

  require.cache[connectionPath] = {
    id: connectionPath,
    filename: connectionPath,
    loaded: true,
    exports: {
      getDB: () => ({
        collection: (name) => ({
          doc: (docId) => ({
            set: async (payload) => {
              savedDocs.set(`${name}/${docId}`, payload);
            },
          }),
        }),
      }),
    },
  };
  delete require.cache[documentModelPath];

  try {
    const { createModel } = require('../src/db/documentModel');
    const Card = createModel('wines');

    const created = await Card.create({
      name: 'Bolla Prosecco',
      type: 'wine',
      color: 'bianco',
      alcohol: 11,
      winery: 'Bolla',
      country: 'Italy',
      region: 'Veneto',
      price: 14.5,
      frizzante: true,
      unfiltered: false,
      description: 'Crisp and fruity sparkling wine.',
      img: 'https://res.cloudinary.com/demo/image/upload/wines/bolla.png',
    });

    assert.equal(created.description, 'Crisp and fruity sparkling wine.');
    assert.equal(
      created.img,
      'https://res.cloudinary.com/demo/image/upload/wines/bolla.png',
    );
    assert.equal(created.frizzante, true);
    assert.equal(created.unfiltered, false);

    const persisted = savedDocs.get(`wines/${created._id}`);
    assert.equal(persisted.description, 'Crisp and fruity sparkling wine.');
    assert.equal(
      persisted.img,
      'https://res.cloudinary.com/demo/image/upload/wines/bolla.png',
    );
    assert.equal(persisted.frizzante, true);

    const withDefaults = await Card.create({
      name: 'Minimal Wine',
      description: undefined,
    });
    assert.equal(withDefaults.description, '');
    assert.equal(
      withDefaults.img,
      'https://res.cloudinary.com/demo/image/upload/wines/default.jpg',
    );
    assert.equal(withDefaults.frizzante, false);
    assert.equal(withDefaults.unfiltered, false);
  } finally {
    delete require.cache[documentModelPath];
    if (originalConnectionModule) {
      require.cache[connectionPath] = originalConnectionModule;
    } else {
      delete require.cache[connectionPath];
    }
  }
});

test('country normalization and query variants unify uk, en, and it country names', () => {
  const {
    normalizeCountry,
    getCountryQueryVariants,
  } = require('../src/constants/countries');
  const { matches } = require('../src/db/documentModel');

  assert.equal(normalizeCountry('Італія'), 'Italy');
  assert.equal(normalizeCountry('Italia'), 'Italy');
  assert.equal(normalizeCountry('Italy'), 'Italy');
  assert.equal(normalizeCountry('Шотландія'), 'Scotland');
  assert.equal(normalizeCountry('Scozia'), 'Scotland');
  assert.equal(normalizeCountry('США'), 'United States of America');
  assert.equal(normalizeCountry('USA'), 'United States of America');
  assert.equal(normalizeCountry('United States'), 'United States of America');

  const italyVariants = getCountryQueryVariants('Italy');
  assert.equal(matches({ country: 'Італія' }, { country: { $in: italyVariants } }), true);
  assert.equal(matches({ country: 'Italia' }, { country: { $in: italyVariants } }), true);
  assert.equal(matches({ country: 'Italy' }, { country: { $in: italyVariants } }), true);
  assert.equal(matches({ country: 'France' }, { country: { $in: italyVariants } }), false);

  const usVariants = getCountryQueryVariants('США');
  assert.equal(matches({ country: 'USA' }, { country: { $in: usVariants } }), true);
  assert.equal(matches({ country: 'United States' }, { country: { $in: usVariants } }), true);
  assert.equal(matches({ country: 'United States of America' }, { country: { $in: usVariants } }), true);
});

test('GET /cards handles Joi-coerced frizzante, unfiltered, and localized country queries', async () => {
  const http = require('node:http');
  const connectionPath = require.resolve('../src/db/connection');
  const originalConnectionModule = require.cache[connectionPath];
  const modulesToClear = [
    '../src/index',
    '../src/routes/api/cards',
    '../src/controllers/cards',
    '../src/middlewares/validate',
    '../src/models/card',
    '../src/db/documentModel',
  ];

  const seededWines = [
    {
      _id: 'w1',
      name: 'Bolla Prosecco',
      type: 'wine',
      color: 'bianco',
      country: 'Італія',
      frizzante: true,
      unfiltered: false,
      price: 14,
      rating: 9,
      favorites: [],
      ratings: [],
      comments: [],
      adminEdits: [],
    },
    {
      _id: 'w2',
      name: 'Barolo',
      type: 'wine',
      color: 'rosso',
      country: 'Italia',
      frizzante: false,
      unfiltered: false,
      price: 40,
      rating: 8.5,
      favorites: [],
      ratings: [],
      comments: [],
      adminEdits: [],
    },
    {
      _id: 'b1',
      name: 'Cloudy IPA',
      type: 'beer',
      color: 'light',
      country: 'Ukraine',
      frizzante: false,
      unfiltered: true,
      price: 5,
      rating: 8,
      favorites: [],
      ratings: [],
      comments: [],
      adminEdits: [],
    },
  ];

  const fakeDB = {
    collection: (name) => ({
      get: async () => ({
        docs: (name === 'wines' ? seededWines : []).map((doc) => ({
          id: doc._id,
          data: () => doc,
        })),
      }),
      doc: (docId) => ({
        get: async () => {
          const found = name === 'wines' ? seededWines.find((w) => w._id === docId) : null;
          return { exists: Boolean(found), data: () => found };
        },
      }),
    }),
  };

  require.cache[connectionPath] = {
    id: connectionPath,
    filename: connectionPath,
    loaded: true,
    exports: {
      connectDB: async () => fakeDB,
      getDB: () => fakeDB,
    },
  };
  for (const mod of modulesToClear) {
    delete require.cache[require.resolve(mod)];
  }

  const app = require('../src/index');
  const server = app.listen(0);

  const requestJson = (urlPath) =>
    new Promise((resolve, reject) => {
      const { port } = server.address();
      http
        .get(`http://127.0.0.1:${port}${urlPath}`, (res) => {
          let body = '';
          res.on('data', (chunk) => {
            body += chunk;
          });
          res.on('end', () => {
            resolve({ status: res.statusCode, data: JSON.parse(body) });
          });
        })
        .on('error', reject);
    });

  try {
    const frizzanteRes = await requestJson('/cards?frizzante=true');
    assert.equal(frizzanteRes.status, 200);
    assert.deepEqual(
      frizzanteRes.data.results.map((c) => c._id),
      ['w1'],
    );

    const unfilteredRes = await requestJson('/cards?unfiltered=true');
    assert.equal(unfilteredRes.status, 200);
    assert.deepEqual(
      unfilteredRes.data.results.map((c) => c._id),
      ['b1'],
    );

    const italyRes = await requestJson('/cards?country=Italy');
    assert.equal(italyRes.status, 200);
    assert.deepEqual(
      italyRes.data.results.map((c) => c._id).sort(),
      ['w1', 'w2'],
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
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
