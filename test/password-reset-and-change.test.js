const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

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
              const found = rows.find(
                (item) => String(item._id) === String(docId),
              );
              return { exists: Boolean(found), data: () => found };
            },
            set: async (payload) => {
              const idx = rows.findIndex(
                (item) => String(item._id) === String(docId),
              );
              const next = { ...payload, _id: String(docId) };
              if (idx >= 0) rows[idx] = next;
              else rows.push(next);
            },
            delete: async () => {
              const idx = rows.findIndex(
                (item) => String(item._id) === String(docId),
              );
              if (idx >= 0) rows.splice(idx, 1);
            },
          }),
        };
      },
    },
  };
};

const requestJson = (server, method, urlPath, { body, token, headers = {} } = {}) =>
  new Promise((resolve, reject) => {
    const { port } = server.address();
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const reqHeaders = { ...headers };
    if (payload !== undefined) {
      reqHeaders['content-type'] = 'application/json';
      reqHeaders['content-length'] = Buffer.byteLength(payload);
    }
    if (token) {
      reqHeaders.authorization = `Bearer ${token}`;
    }

    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path: urlPath,
        method,
        headers: reqHeaders,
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

test('Password recovery via Resend and authenticated password change flow', async () => {
  const prevEnv = {
    JWT_SECRET: process.env.JWT_SECRET,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    RESEND_FROM: process.env.RESEND_FROM,
    FRONTEND_URL: process.env.FRONTEND_URL,
  };
  const originalFetch = global.fetch;

  process.env.JWT_SECRET = 'test-jwt-secret';
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.RESEND_FROM = 'Degustazione <noreply@degustazione.app>';
  process.env.FRONTEND_URL = 'https://degustazione.app';

  const sentEmails = [];
  let failNextResend = false;
  global.fetch = async (url, options = {}) => {
    if (String(url) === 'https://api.resend.com/emails') {
      const body = JSON.parse(options.body || '{}');
      sentEmails.push({
        url: String(url),
        authorization: options.headers?.Authorization,
        body,
      });
      if (failNextResend) {
        return {
          ok: false,
          status: 500,
          json: async () => ({ message: 'Resend temporary error' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ id: 'email_123' }),
      };
    }
    throw new Error(`Unexpected fetch call: ${url}`);
  };

  const connectionPath = require.resolve('../src/db/connection');
  const originalConnectionModule = require.cache[connectionPath];
  const modulesToClear = [
    '../src/index',
    '../src/routes/api/auth',
    '../src/controllers/auth',
    '../src/services/email',
    '../src/middlewares/auth',
    '../src/middlewares/validate',
    '../src/models/user',
    '../src/models/card',
    '../src/db/documentModel',
  ];

  const user1Id = '65f2d95a6f7d0e4f7f8f2d11';
  const googleUserId = '65f2d95a6f7d0e4f7f8f2d33';
  const initialHash = await bcrypt.hash('oldPass123', 4);

  const { db, collections } = createInMemoryDb([
    {
      _id: user1Id,
      name: 'Yurii',
      username: 'Yurii',
      email: 'yurii@example.com',
      password: initialHash,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    },
    {
      _id: googleUserId,
      name: 'Google User',
      username: 'Google User',
      email: 'google@example.com',
      firebaseUid: 'firebase-uid-1',
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
    },
  ]);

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

  try {
    // 1. Missing RESEND_API_KEY -> 503
    delete process.env.RESEND_API_KEY;
    const unconfiguredRes = await requestJson(
      server,
      'POST',
      '/auth/forgot-password',
      { body: { email: 'yurii@example.com', lang: 'uk' } },
    );
    assert.equal(unconfiguredRes.status, 503);
    process.env.RESEND_API_KEY = 're_test_key';

    // 2. Non-existent email returns 200 (anti-enumeration) without sending email
    const unknownRes = await requestJson(
      server,
      'POST',
      '/auth/forgot-password',
      { body: { email: 'missing@example.com', lang: 'uk' } },
    );
    assert.equal(unknownRes.status, 200);
    assert.equal(sentEmails.length, 0);

    // 3. Resend failure clears saved token and returns 502
    failNextResend = true;
    const providerFailRes = await requestJson(
      server,
      'POST',
      '/auth/forgot-password',
      { body: { email: 'yurii@example.com', lang: 'uk' } },
    );
    assert.equal(providerFailRes.status, 502);
    assert.equal(collections.users[0].resetPasswordTokenHash, null);
    assert.equal(collections.users[0].resetPasswordExpiresAt, null);
    failNextResend = false;
    sentEmails.length = 0;

    // 4. Valid forgot-password request with untrusted Origin falls back to FRONTEND_URL
    const forgotRes = await requestJson(
      server,
      'POST',
      '/auth/forgot-password',
      {
        body: { email: 'YURII@example.com', lang: 'uk' },
        headers: { Origin: 'https://evil.example' },
      },
    );
    assert.equal(forgotRes.status, 200);
    assert.equal(sentEmails.length, 1);
    assert.equal(sentEmails[0].authorization, 'Bearer re_test_key');
    assert.equal(sentEmails[0].body.from, 'Degustazione <noreply@degustazione.app>');
    assert.deepEqual(sentEmails[0].body.to, ['yurii@example.com']);
    assert.match(sentEmails[0].body.subject, /Відновлення пароля/);

    const linkMatch = sentEmails[0].body.text.match(
      /https:\/\/degustazione\.app\/uk\/reset-password\?token=([a-f0-9]{64})/,
    );
    assert.ok(linkMatch, 'Reset email must contain localized reset link');
    const rawToken = linkMatch[1];

    // Stored hash must not equal raw token
    assert.equal(
      collections.users[0].resetPasswordTokenHash,
      crypto.createHash('sha256').update(rawToken).digest('hex'),
    );

    // 5. Verify reset token endpoint
    const verifyOk = await requestJson(
      server,
      'GET',
      `/auth/reset-password/verify?token=${rawToken}`,
    );
    assert.equal(verifyOk.status, 200);
    assert.equal(verifyOk.data.valid, true);

    const verifyBad = await requestJson(
      server,
      'GET',
      `/auth/reset-password/verify?token=${'a'.repeat(64)}`,
    );
    assert.equal(verifyBad.status, 400);

    // Expired token is rejected on both verify and reset
    const savedExpiry = collections.users[0].resetPasswordExpiresAt;
    collections.users[0].resetPasswordExpiresAt = new Date(Date.now() - 1000);
    const verifyExpired = await requestJson(
      server,
      'GET',
      `/auth/reset-password/verify?token=${rawToken}`,
    );
    assert.equal(verifyExpired.status, 400);
    const resetExpired = await requestJson(
      server,
      'POST',
      '/auth/reset-password',
      { body: { token: rawToken, password: 'newResetPass123', lang: 'uk' } },
    );
    assert.equal(resetExpired.status, 400);
    collections.users[0].resetPasswordExpiresAt = savedExpiry;

    // 6. Issue an older JWT prior to reset to verify revocation
    const oldToken = jwt.sign(
      { id: user1Id, iat: Math.floor(Date.now() / 1000) - 60 },
      process.env.JWT_SECRET,
      { expiresIn: '1h' },
    );

    // 7. Reset password with valid token
    const resetRes = await requestJson(server, 'POST', '/auth/reset-password', {
      body: { token: rawToken, password: 'newResetPass123', lang: 'uk' },
    });
    assert.equal(resetRes.status, 200);
    assert.equal(collections.users[0].resetPasswordTokenHash, null);
    assert.equal(sentEmails.length, 2);
    assert.match(sentEmails[1].body.subject, /Пароль змінено/);

    // Token reuse must fail
    const reuseRes = await requestJson(server, 'POST', '/auth/reset-password', {
      body: { token: rawToken, password: 'anotherPass123', lang: 'uk' },
    });
    assert.equal(reuseRes.status, 400);

    // Old JWT issued before password reset must be rejected with 401
    const oldTokenProfileRes = await requestJson(server, 'GET', '/auth/profile', {
      token: oldToken,
    });
    assert.equal(oldTokenProfileRes.status, 401);

    // Login fails with old password and succeeds with new password
    const badLogin = await requestJson(server, 'POST', '/auth/login', {
      body: { email: 'yurii@example.com', password: 'oldPass123' },
    });
    assert.equal(badLogin.status, 401);

    const goodLogin = await requestJson(server, 'POST', '/auth/login', {
      body: { email: 'yurii@example.com', password: 'newResetPass123' },
    });
    assert.equal(goodLogin.status, 200);
    assert.equal(goodLogin.data.user.hasPassword, true);
    const activeToken = goodLogin.data.token;

    // 8. Authenticated password change: unauthenticated -> 401
    const unauthChange = await requestJson(server, 'PUT', '/auth/password', {
      body: { currentPassword: 'newResetPass123', newPassword: 'changedPass123' },
    });
    assert.equal(unauthChange.status, 401);

    // Wrong currentPassword returns 400 (not 401 so client keeps session)
    const wrongCurrent = await requestJson(server, 'PUT', '/auth/password', {
      token: activeToken,
      body: { currentPassword: 'wrongPassword', newPassword: 'changedPass123' },
    });
    assert.equal(wrongCurrent.status, 400);

    // Same newPassword returns 400
    const samePass = await requestJson(server, 'PUT', '/auth/password', {
      token: activeToken,
      body: { currentPassword: 'newResetPass123', newPassword: 'newResetPass123' },
    });
    assert.equal(samePass.status, 400);

    // Valid password change issues new token and updates password
    const changeOk = await requestJson(server, 'PUT', '/auth/password', {
      token: activeToken,
      body: {
        currentPassword: 'newResetPass123',
        newPassword: 'changedPass123',
        lang: 'en',
      },
    });
    assert.equal(changeOk.status, 200);
    assert.ok(changeOk.data.token);
    assert.equal(changeOk.data.user.hasPassword, true);
    assert.equal(sentEmails.length, 3);
    assert.match(sentEmails[2].body.subject, /Your password was changed/);

    // New token works on /auth/profile
    const profileAfterChange = await requestJson(server, 'GET', '/auth/profile', {
      token: changeOk.data.token,
    });
    assert.equal(profileAfterChange.status, 200);
    assert.equal(profileAfterChange.data.user.hasPassword, true);

    // Login works with changed password
    const loginAfterChange = await requestJson(server, 'POST', '/auth/login', {
      body: { email: 'yurii@example.com', password: 'changedPass123' },
    });
    assert.equal(loginAfterChange.status, 200);

    // 9. Google-only user (no password yet) can set an initial password
    const googleToken = jwt.sign({ id: googleUserId }, process.env.JWT_SECRET, {
      expiresIn: '1h',
    });
    const googleProfileBefore = await requestJson(server, 'GET', '/auth/profile', {
      token: googleToken,
    });
    assert.equal(googleProfileBefore.status, 200);
    assert.equal(googleProfileBefore.data.user.hasPassword, false);

    const googleSetPass = await requestJson(server, 'PUT', '/auth/password', {
      token: googleToken,
      body: { newPassword: 'googleUserPass123', lang: 'it' },
    });
    assert.equal(googleSetPass.status, 200);
    assert.equal(googleSetPass.data.user.hasPassword, true);

    const googleLoginWithPass = await requestJson(server, 'POST', '/auth/login', {
      body: { email: 'google@example.com', password: 'googleUserPass123' },
    });
    assert.equal(googleLoginWithPass.status, 200);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    global.fetch = originalFetch;

    for (const [key, value] of Object.entries(prevEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }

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
