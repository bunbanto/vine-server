const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

let loaded = false;

/**
 * Load local environment and emulator secret files outside Cloud Functions production.
 */
const loadEnv = () => {
  if (loaded) return;
  loaded = true;

  if ((process.env.K_SERVICE || process.env.FUNCTION_TARGET) && !process.env.FUNCTIONS_EMULATOR) {
    return;
  }

  const rootDir = path.resolve(__dirname, '..');
  const envPaths = ['.env.local', '.secret.local', '.env']
    .map((file) => path.join(rootDir, file))
    .filter((filePath) => fs.existsSync(filePath));

  if (envPaths.length > 0) {
    dotenv.config({ path: envPaths, quiet: true });
  }
};

module.exports = loadEnv;
