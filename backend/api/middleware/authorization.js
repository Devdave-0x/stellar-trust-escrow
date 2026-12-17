import { createModuleLogger } from '../../config/logger.js';

const log = createModuleLogger('middleware.authorization');

/** In-process decision counters, keyed by outcome (exposed for metrics scraping). */
const authorizationMetrics = { allowed: 0, no_wallet: 0, missing_address: 0, invalid_address: 0, forbidden: 0 };

function record(outcome, req) {
  authorizationMetrics[outcome] += 1;
  if (outcome !== 'allowed') {
    log.warn({ message: 'authorization_denied', outcome, method: req.method, path: req.path });
  }
}

const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;

function getAuthenticatedWalletAddress(req) {
  return req.user?.address ?? null;
}

function requireWalletAddress(req, res, next) {
  if (getAuthenticatedWalletAddress(req)) {
    record('allowed', req);
    return next();
  }

  record('no_wallet', req);
  return res.status(403).json({
    error: 'Authenticated user is not linked to a wallet address.',
  });
}

function authorizeAddressAccess(getRequestedAddress) {
  return (req, res, next) => {
    const authenticatedAddress = getAuthenticatedWalletAddress(req);
    if (!authenticatedAddress) {
      record('no_wallet', req);
      return res.status(403).json({
        error: 'Authenticated user is not linked to a wallet address.',
      });
    }

    const requestedAddress = getRequestedAddress(req);
    if (!requestedAddress) {
      record('missing_address', req);
      return res.status(400).json({ error: 'Stellar address is required.' });
    }

    if (typeof requestedAddress !== 'string' || !STELLAR_ADDRESS_RE.test(requestedAddress)) {
      record('invalid_address', req);
      return res.status(400).json({ error: 'Invalid Stellar address' });
    }

    if (requestedAddress !== authenticatedAddress) {
      record('forbidden', req);
      return res.status(403).json({ error: 'Forbidden: cannot access another wallet address.' });
    }

    record('allowed', req);
    return next();
  };
}

const authorizeParamAddress = (paramName = 'address') =>
  authorizeAddressAccess((req) => req.params?.[paramName]);

const authorizeBodyAddress = (fieldName = 'address') =>
  authorizeAddressAccess((req) => req.body?.[fieldName]);

export {
  STELLAR_ADDRESS_RE,
  authorizationMetrics,
  authorizeAddressAccess,
  authorizeBodyAddress,
  authorizeParamAddress,
  getAuthenticatedWalletAddress,
  requireWalletAddress,
};
