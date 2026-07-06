/**
 * Unit tests — AES-256-GCM encryption utility.
 */
const { encrypt, decrypt } = require('../../utils/encryption');

describe('AES-256-GCM encryption utility', () => {
  const plaintext = 'CM-12345-NIN';

  it('encrypt returns a non-empty colon-delimited hex string', () => {
    const result = encrypt(plaintext);
    expect(typeof result).toBe('string');
    const parts = result.split(':');
    expect(parts.length).toBe(3); // iv:authTag:ciphertext
    parts.forEach((p) => expect(p.length).toBeGreaterThan(0));
  });

  it('encrypt produces different ciphertext each call (random IV)', () => {
    const a = encrypt(plaintext);
    const b = encrypt(plaintext);
    expect(a).not.toBe(b);
  });

  it('decrypt reverses encrypt', () => {
    const cipher = encrypt(plaintext);
    const result = decrypt(cipher);
    expect(result).toBe(plaintext);
  });

  it('decrypt returns null on invalid input instead of throwing', () => {
    const result = decrypt('bad:data:here');
    expect(result).toBeNull();
  });

  it('decrypt returns null for empty string', () => {
    const result = decrypt('');
    expect(result).toBeNull();
  });

  it('round-trips a GPS coordinate string', () => {
    const lat = '4.155267';
    expect(decrypt(encrypt(lat))).toBe(lat);
  });

  it('round-trips a long NIN value', () => {
    const nin = 'CM1990-BUEA-FAKO-0009182736450';
    expect(decrypt(encrypt(nin))).toBe(nin);
  });
});
