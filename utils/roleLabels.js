/**
 * Human-readable role labels, aligned with the dissertation's RBAC terminology
 * (Field Agent / Verifier / Administrator). The underlying role values stored
 * in the database and checked by RBAC middleware are 'field_agent', 'verifier',
 * and 'admin' — this module only maps those to display text.
 */
const ROLE_LABELS = {
  admin: 'Administrator',
  verifier: 'Verifier',
  field_agent: 'Field Agent',
};

const roleLabel = (role) => ROLE_LABELS[role] || role;

module.exports = { ROLE_LABELS, roleLabel };
