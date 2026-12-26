const busboy = require('busboy');
const cloudinary = require('cloudinary').v2;
const createHttpError = require('../utils/httpError');

const MAX_FILE_SIZE = 5 * 1024 * 1024;
const allowedMimeTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);

const isCloudinaryConfigured = () =>
  Boolean(
    process.env.CLOUD_NAME && process.env.API_KEY && process.env.API_SECRET,
  );

const configureCloudinary = () => {
  const cloud_name = process.env.CLOUD_NAME;
  const api_key = process.env.API_KEY;
  const api_secret = process.env.API_SECRET;

  if (!cloud_name || !api_key || !api_secret) {
    throw createHttpError(503, 'Image upload service is not configured');
  }

  cloudinary.config({ cloud_name, api_key, api_secret });
};

const appendField = (body, name, value) => {
  if (!Object.prototype.hasOwnProperty.call(body, name)) {
    body[name] = value;
    return;
  }
  body[name] = Array.isArray(body[name])
    ? [...body[name], value]
    : [body[name], value];
};

/**
 * Parse a single multipart file field while supporting both live streams and Cloud Functions rawBody buffers.
 */
const singleFileMiddleware = (expectedField) => (req, res, next) => {
  if (!req.is('multipart/form-data')) {
    next();
    return;
  }

  let parser;
  try {
    parser = busboy({
      headers: req.headers,
      limits: { files: 1, fileSize: MAX_FILE_SIZE },
    });
  } catch (error) {
    next(createHttpError(400, error.message || 'Invalid multipart request'));
    return;
  }

  req.body = {};
  req.file = undefined;

  let settled = false;
  let uploadError = null;
  let fileReadPromise = null;

  const finish = (err) => {
    if (settled) return;
    settled = true;
    next(err);
  };

  parser.on('field', (name, val) => {
    appendField(req.body, name, val);
  });

  parser.on('file', (fieldname, fileStream, info) => {
    const { filename, encoding, mimeType } = info;

    if (fieldname !== expectedField) {
      uploadError ||= createHttpError(400, `Unexpected upload field "${fieldname}"`);
      fileStream.resume();
      return;
    }

    if (!filename) {
      fileStream.resume();
      return;
    }

    if (!allowedMimeTypes.has(mimeType)) {
      uploadError ||= createHttpError(
        400,
        'Only JPG, PNG, and WEBP images are allowed',
      );
      fileStream.resume();
      return;
    }

    const chunks = [];
    let truncated = false;

    fileStream.on('limit', () => {
      truncated = true;
    });

    fileStream.on('data', (chunk) => {
      if (!truncated) {
        chunks.push(chunk);
      }
    });

    fileReadPromise = new Promise((resolve, reject) => {
      fileStream.on('end', () => {
        if (truncated) {
          uploadError ||= createHttpError(400, 'Image size cannot exceed 5MB');
          resolve();
          return;
        }

        const buffer = Buffer.concat(chunks);
        req.file = {
          fieldname,
          originalname: filename,
          encoding,
          mimetype: mimeType,
          buffer,
          size: buffer.length,
        };
        resolve();
      });
      fileStream.on('error', reject);
    });
  });

  parser.on('filesLimit', () => {
    uploadError ||= createHttpError(400, 'Only one image file can be uploaded');
  });

  parser.on('error', (error) => {
    finish(createHttpError(400, error.message || 'Invalid multipart form data'));
  });

  parser.on('close', async () => {
    try {
      if (fileReadPromise) {
        await fileReadPromise;
      }
      finish(uploadError);
    } catch (error) {
      finish(error);
    }
  });

  if (Buffer.isBuffer(req.rawBody)) {
    parser.end(req.rawBody);
  } else {
    req.pipe(parser);
  }
};

const upload = {
  single: singleFileMiddleware,
};

const uploadDataUriToCloudinary = async (
  dataUri,
  folder = 'avatars',
) => {
  configureCloudinary();
  try {
    const result = await cloudinary.uploader.upload(dataUri, {
      folder,
      resource_type: 'image',
      transformation: [{ width: 512, height: 512, crop: 'limit' }],
    });
    return result.secure_url;
  } catch (error) {
    if (error.status) {
      throw error;
    }
    throw createHttpError(502, 'Failed to upload image');
  }
};

const uploadToCloudinaryFolder = (folder = 'wines') => async (req, res, next) => {
  if (!req.file) {
    next();
    return;
  }

  try {
    configureCloudinary();
    const result = await new Promise((resolve, reject) => {
      const stream = cloudinary.uploader.upload_stream(
        {
          folder,
          resource_type: 'image',
        },
        (error, response) => {
          if (error) {
            reject(error);
            return;
          }
          resolve(response);
        },
      );

      stream.end(req.file.buffer);
    });

    req.file.path = result.secure_url;
    req.file.filename = result.public_id;
    next();
  } catch (error) {
    if (error.status) {
      next(error);
      return;
    }
    next(createHttpError(502, 'Failed to upload image'));
  }
};

const uploadToCloudinary = uploadToCloudinaryFolder('wines');

module.exports = {
  upload,
  uploadToCloudinary,
  uploadToCloudinaryFolder,
  uploadDataUriToCloudinary,
  isCloudinaryConfigured,
};
