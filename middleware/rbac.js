/**
 * Role-Based Access Control middleware factory.
 * Usage: authorize('admin') or authorize('admin', 'clerk')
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
 * Usage: authorizeInstitution('civil_status') or authorizeInstitution('land_tenure')
 *
 * Users with institution='both' (admins) always pass.
 * Must be used AFTER authenticate middleware.
 */
const authorizeInstitution = (...allowedInstitutions) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({ message: 'Authentication required.' });
    }
    if (req.user.institution === 'both') return next();
    if (!allowedInstitutions.includes(req.user.institution)) {
      return res.status(403).json({
        message: 'Access denied. This resource belongs to a different institution.',
      });
    }
    next();
  };
};

module.exports = { authorize, authorizeInstitution };
