const { Joi } = require('./common');

const registerSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100).required(),
  email: Joi.string().trim().email().lowercase().required(),
  password: Joi.string().min(6).max(128).required(),
});

const loginSchema = Joi.object({
  email: Joi.string().trim().email().lowercase().required(),
  password: Joi.string().required(),
});

const googleAuthSchema = Joi.object({
  idToken: Joi.string().required(),
});

const updateProfileSchema = Joi.object({
  name: Joi.string().trim().min(2).max(100),
  email: Joi.string().trim().email().lowercase(),
  bio: Joi.string().trim().max(300).allow(''),
  avatar: Joi.string()
    .trim()
    .max(1000000)
    .allow('')
    .custom((value, helpers) => {
      if (!value) return value;
      const isHttpUrl = /^https?:\/\/.+/i.test(value);
      const isImageDataUrl =
        /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/i.test(value);
      if (!isHttpUrl && !isImageDataUrl) {
        return helpers.message(
          'avatar must be a valid HTTP(S) URL or JPEG/PNG/WEBP data URL',
        );
      }
      return value;
    }),
});

module.exports = {
  registerSchema,
  loginSchema,
  googleAuthSchema,
  updateProfileSchema,
};
