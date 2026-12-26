const express = require('express');
const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = rateLimit;
const ctrl = require('../../controllers/auth');
const authenticate = require('../../middlewares/auth');
const { upload, uploadToCloudinaryFolder } = require('../../middlewares/upload');
const { validateBody, validateQuery } = require('../../middlewares/validate');
const { getClientIp } = require('../../utils/clientIp');
const {
  registerSchema,
  loginSchema,
  googleAuthSchema,
  forgotPasswordSchema,
  verifyResetTokenQuerySchema,
  resetPasswordSchema,
  changePasswordSchema,
  updateProfileSchema,
} = require('../../validation/auth');
const router = express.Router();

// Обгортка для відлову помилок (try/catch)
const ctrlWrapper = (ctrl) => {
  return async (req, res, next) => {
    try {
      await ctrl(req, res, next);
    } catch (error) {
      next(error);
    }
  };
};

const passwordRecoveryLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many password recovery attempts, please try again later' },
  keyGenerator: (req) => {
    const ip = getClientIp(req);
    return ip === 'unknown' ? ip : ipKeyGenerator(ip);
  },
});

router.post('/register', validateBody(registerSchema), ctrlWrapper(ctrl.register));
router.post('/login', validateBody(loginSchema), ctrlWrapper(ctrl.login));
router.post('/google', validateBody(googleAuthSchema), ctrlWrapper(ctrl.googleAuth));
router.post(
  '/forgot-password',
  passwordRecoveryLimiter,
  validateBody(forgotPasswordSchema),
  ctrlWrapper(ctrl.forgotPassword),
);
router.get(
  '/reset-password/verify',
  passwordRecoveryLimiter,
  validateQuery(verifyResetTokenQuerySchema),
  ctrlWrapper(ctrl.verifyResetToken),
);
router.post(
  '/reset-password',
  passwordRecoveryLimiter,
  validateBody(resetPasswordSchema),
  ctrlWrapper(ctrl.resetPassword),
);
router.get('/profile', authenticate, ctrlWrapper(ctrl.getProfile));
router.put(
  '/profile',
  authenticate,
  upload.single('avatar'),
  uploadToCloudinaryFolder('avatars'),
  validateBody(updateProfileSchema),
  ctrlWrapper(ctrl.updateProfile),
);
router.patch(
  '/profile',
  authenticate,
  upload.single('avatar'),
  uploadToCloudinaryFolder('avatars'),
  validateBody(updateProfileSchema),
  ctrlWrapper(ctrl.updateProfile),
);
router.put(
  '/password',
  authenticate,
  validateBody(changePasswordSchema),
  ctrlWrapper(ctrl.changePassword),
);

module.exports = router;
