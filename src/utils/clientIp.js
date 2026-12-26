const createClientIpExtractor = () => (req) => {
  const forwardedFor = req.headers['x-forwarded-for'];
  const firstForwarded =
    typeof forwardedFor === 'string'
      ? forwardedFor.split(',')[0].trim()
      : Array.isArray(forwardedFor)
        ? forwardedFor[0]
        : '';

  return (
    req.ip ||
    req.headers['fastly-client-ip'] ||
    firstForwarded ||
    req.socket?.remoteAddress ||
    'unknown'
  );
};

module.exports = {
  getClientIp: createClientIpExtractor(),
};
