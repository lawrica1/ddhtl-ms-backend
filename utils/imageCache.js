const https = require('https');
const http = require('http');

// In-memory cache: url → { base64, mimeType, expiresAt }
const cache = new Map();
const TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Fetch a remote image URL and return its base64 encoding + MIME type.
 * Results are cached in memory for TTL_MS to avoid re-fetching the same
 * training example images on every HTR request.
 *
 * @param {string} url - Full URL to the image (http or https)
 * @returns {Promise<{ base64: string, mimeType: string }>}
 */
const fetchImageAsBase64 = (url) => {
  const cached = cache.get(url);
  if (cached && Date.now() < cached.expiresAt) {
    return Promise.resolve({ base64: cached.base64, mimeType: cached.mimeType });
  }

  return new Promise((resolve, reject) => {
    const client = url.startsWith('https') ? https : http;
    const req = client.get(url, { timeout: 10000 }, (res) => {
      // Follow redirects (Cloudinary sometimes issues 301)
      if (res.statusCode === 301 || res.statusCode === 302) {
        return fetchImageAsBase64(res.headers.location).then(resolve).catch(reject);
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`HTTP ${res.statusCode} fetching image: ${url}`));
      }

      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const buf = Buffer.concat(chunks);
        const base64 = buf.toString('base64');
        const mimeType = (res.headers['content-type'] || 'image/jpeg').split(';')[0].trim();
        const entry = { base64, mimeType, expiresAt: Date.now() + TTL_MS };
        cache.set(url, entry);
        resolve({ base64, mimeType });
      });
      res.on('error', reject);
    });

    req.on('timeout', () => {
      req.destroy();
      reject(new Error(`Timeout fetching image: ${url}`));
    });
    req.on('error', reject);
  });
};

/** Clear the entire cache (e.g. in tests) */
const clearCache = () => cache.clear();

module.exports = { fetchImageAsBase64, clearCache };
