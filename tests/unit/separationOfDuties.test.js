/**
 * Unit tests — separation of duties logic in the update controller.
 * Verifies that the same user who scanned a document cannot validate it.
 */

// Simulate the guard condition extracted from landTitles.controller.js
function separationOfDutiesViolation(settingValidated, alreadyValidated, hasImage, createdBy, requestUserId) {
  if (settingValidated && !alreadyValidated && hasImage) {
    return String(createdBy) === String(requestUserId);
  }
  return false;
}

describe('Separation of duties guard', () => {
  const userId = '64a1b2c3d4e5f6a7b8c9d0e1';
  const otherUserId = '64a1b2c3d4e5f6a7b8c9d0e2';
  const imageUrl = 'https://res.cloudinary.com/example/image.jpg';

  it('blocks validation by the same user who scanned', () => {
    expect(
      separationOfDutiesViolation(true, false, imageUrl, userId, userId)
    ).toBe(true);
  });

  it('allows validation by a different user', () => {
    expect(
      separationOfDutiesViolation(true, false, imageUrl, userId, otherUserId)
    ).toBe(false);
  });

  it('does not block non-validation updates by the same user', () => {
    expect(
      separationOfDutiesViolation(false, false, imageUrl, userId, userId)
    ).toBe(false);
  });

  it('does not block if record was already validated', () => {
    expect(
      separationOfDutiesViolation(true, true, imageUrl, userId, userId)
    ).toBe(false);
  });

  it('does not block if record has no scanned image (manual entry)', () => {
    expect(
      separationOfDutiesViolation(true, false, null, userId, userId)
    ).toBe(false);
  });

  it('does not block when htrValidated is string "true" and different user', () => {
    const settingValidated = 'true' === true || 'true' === 'true';
    expect(
      separationOfDutiesViolation(settingValidated, false, imageUrl, userId, otherUserId)
    ).toBe(false);
  });
});
