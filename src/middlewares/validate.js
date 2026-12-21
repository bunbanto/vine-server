const createHttpError = require('../utils/httpError');

const formatJoiError = (error) =>
  error.details.map((detail) => ({
    field: detail.path.join('.'),
    message: detail.message,
  }));

const validate = (schema, dataKey) => (req, res, next) => {
  const { value, error } = schema.validate(req[dataKey], {
    abortEarly: false,
    stripUnknown: true,
    convert: true,
  });

  if (error) {
    return next(
      createHttpError(400, 'Validation error', {
        source: dataKey,
        fields: formatJoiError(error),
      }),
    );
  }

  if (dataKey === 'query') {
    const descriptor = Object.getOwnPropertyDescriptor(req, 'query');
    if (!descriptor || descriptor.configurable) {
      Object.defineProperty(req, 'query', {
        value,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    } else if (descriptor.writable) {
      req.query = value;
    }
  } else {
    req[dataKey] = value;
  }
  next();
};

const validateBody = (schema) => validate(schema, 'body');
const validateQuery = (schema) => validate(schema, 'query');
const validateParams = (schema) => validate(schema, 'params');

module.exports = {
  validateBody,
  validateQuery,
  validateParams,
};
