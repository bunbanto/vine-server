const admin = require('firebase-admin');
const { getFirestore } = require('firebase-admin/firestore');
const fs = require('node:fs');
const path = require('node:path');

let db;
let connectPromise;

const resolveProjectId = (credential) =>
  process.env.FIREBASE_PROJECT_ID ||
  process.env.ADMIN_PROJECT_ID ||
  process.env.GCLOUD_PROJECT ||
  process.env.GOOGLE_CLOUD_PROJECT ||
  process.env.GCP_PROJECT ||
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ||
  credential?.projectId;

const isFirebaseRuntime = () =>
  Boolean(
    process.env.K_SERVICE ||
      process.env.FUNCTION_TARGET ||
      process.env.FIREBASE_CONFIG ||
      process.env.GOOGLE_APPLICATION_CREDENTIALS,
  );

const initFirebaseApp = () => {
  if (admin.getApps().length > 0) {
    return admin.getApp();
  }

  // Always prefer the Firestore Emulator when running in Firebase Local Emulator Suite.
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    const projectId = resolveProjectId() || 'vine-cc3e9';
    return admin.initializeApp({ projectId });
  }

  const credentialsJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  const credentialsPath =
    process.env.FIREBASE_SERVICE_ACCOUNT_PATH ||
    process.env.ADMIN_SERVICE_ACCOUNT_PATH;

  if (credentialsJson) {
    const parsed = JSON.parse(credentialsJson);
    const credential = admin.cert(parsed);
    return admin.initializeApp({
      credential,
      projectId: resolveProjectId(parsed),
    });
  }

  if (credentialsPath) {
    const resolvedPath = path.resolve(credentialsPath);
    if (fs.existsSync(resolvedPath)) {
      const serviceAccount = require(resolvedPath);
      const credential = admin.cert(serviceAccount);
      return admin.initializeApp({
        credential,
        projectId: resolveProjectId(serviceAccount),
      });
    }

    if (!isFirebaseRuntime()) {
      throw new Error(
        `Service account file not found at "${resolvedPath}". Update ADMIN_SERVICE_ACCOUNT_PATH in .env.local or generate a new key in Firebase Console.`,
      );
    }
  }

  if (isFirebaseRuntime()) {
    const projectId = resolveProjectId();
    return admin.initializeApp(projectId ? { projectId } : undefined);
  }

  throw new Error(
    'Set ADMIN_SERVICE_ACCOUNT_PATH (or FIREBASE_SERVICE_ACCOUNT_PATH / FIREBASE_SERVICE_ACCOUNT_JSON) to connect to Firestore',
  );
};

const connectDB = async () => {
  if (db) return db;
  if (connectPromise) return connectPromise;

  connectPromise = (async () => {
    const app = initFirebaseApp();
    const databaseId = process.env.FIRESTORE_DATABASE_ID || '(default)';
    const instance = getFirestore(app, databaseId);
    console.log(`Firestore connection configured for database: ${databaseId}`);
    db = instance;
    return db;
  })();

  try {
    return await connectPromise;
  } catch (error) {
    connectPromise = null;
    throw error;
  }
};

const getDB = () => {
  if (!db) throw new Error('Firestore has not been initialized');
  return db;
};

module.exports = { connectDB, getDB };
