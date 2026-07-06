const { body } = require('express-validator');

// Password must be ≥8 chars and contain at least one letter and one digit.
const PASSWORD_REGEX = /^(?=.*[A-Za-z])(?=.*\d)/;
const PASSWORD_MSG = 'Password must be at least 8 characters and contain a letter and a number.';

const passwordField = (fieldName = 'password') =>
  body(fieldName)
    .isLength({ min: 8 })
    .matches(PASSWORD_REGEX)
    .withMessage(PASSWORD_MSG);

const newPasswordField = (fieldName = 'newPassword') =>
  body(fieldName)
    .isLength({ min: 8 })
    .matches(PASSWORD_REGEX)
    .withMessage(PASSWORD_MSG);

module.exports = { PASSWORD_REGEX, PASSWORD_MSG, passwordField, newPasswordField };
