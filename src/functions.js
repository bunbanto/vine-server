const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const app = require('./index');

const jwtSecret = defineSecret('JWT_SECRET');
const cloudinaryApiKey = defineSecret('API_KEY');
const cloudinaryApiSecret = defineSecret('API_SECRET');
const resendApiKey = defineSecret('RESEND_API_KEY');

exports.api = onRequest(
  {
    region: 'europe-west1',
    memory: '512MiB',
    timeoutSeconds: 60,
    secrets: [jwtSecret, cloudinaryApiKey, cloudinaryApiSecret, resendApiKey],
  },
  app,
);
