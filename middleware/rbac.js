/**
 * Role-Based Access Control middleware factory.
 * Usage: authorize('admin') or authorize('admin', 'verifier')
 *
 * Must be used AFTER authenticate middleware (requires req.user).
 */
const authorize = (...allowedRoles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required.' });
    }
    if (!allowedRoles.includes(req.user.role)) {
      return res.status(403).json({
        message: `Access denied. Required role(s): ${allowedRoles.join(', ')}.`,
      });
    }
    next();
  };
};

/**
 * Institution-Based Access Control middleware factory.
 * Usage: authorizeInstitution('land_tenure')
 *
 * Single-institution deployment — kept as a defensive check rather than
 * removed, in case a future deployment reintroduces multiple institutions.
 * Must be used AFTER authenticate middleware.
 */
const authorizeInstitution = (...allowedInstitutions) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required.' });
    }
    if (!allowedInstitutions.includes(req.user.institution)) {
      return res.status(403).json({
        message: 'Access denied. This resource belongs to a different institution.',
      });
    }
    next();
  };
};

module.exports = { authorize, authorizeInstitution };
