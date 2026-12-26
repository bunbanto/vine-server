const { Joi } = require('./common');

const SUPPORTED_LANGS = ['uk', 'en', 'it'];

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

const forgotPasswordSchema = Joi.object({
  email: Joi.string().trim().email().lowercase().required(),
  lang: Joi.string()
    .valid(...SUPPORTED_LANGS)
    .default('en'),
});

const verifyResetTokenQuerySchema = Joi.object({
  token: Joi.string().trim().hex().length(64).required(),
});

const resetPasswordSchema = Joi.object({
  token: Joi.string().trim().hex().length(64).required(),
  password: Joi.string().min(6).max(128).required(),
  lang: Joi.string()
    .valid(...SUPPORTED_LANGS)
    .default('en'),
});

const changePasswordSchema = Joi.object({
  currentPassword: Joi.string().max(128).allow('').optional(),
  newPassword: Joi.string().min(6).max(128).required(),
  lang: Joi.string()
    .valid(...SUPPORTED_LANGS)
    .default('en'),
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
  forgotPasswordSchema,
  verifyResetTokenQuerySchema,
  resetPasswordSchema,
  changePasswordSchema,
  updateProfileSchema,
};
