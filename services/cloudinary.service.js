const cloudinary = require('cloudinary').v2;

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
});

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/tiff', 'image/webp', 'image/gif']);
const MAX_UPLOAD_BYTES = parseInt(process.env.MAX_UPLOAD_BYTES || String(15 * 1024 * 1024)); // 15 MB

/**
 * Upload a file buffer to Cloudinary.
 *
 * @param {Buffer} buffer       - File data as a Node.js Buffer
 * @param {string} folder       - Cloudinary folder ('birth-certificates' | 'land-titles' | 'pdfs')
 * @param {string} resourceType - 'image' | 'raw' (use 'raw' for PDFs)
 * @param {string} [publicId]   - Optional fixed public_id (e.g., certificate number)
 * @param {string} [mimeType]   - MIME type for validation when resourceType is 'image'
 * @returns {string} Secure HTTPS URL of the uploaded file
 */
const uploadBuffer = (buffer, folder, resourceType = 'image', publicId, mimeType) => {
  if (buffer.length > MAX_UPLOAD_BYTES) {
    return Promise.reject(new Error(`File exceeds maximum allowed size of ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`));
  }
  if (resourceType === 'image' && mimeType && !ALLOWED_IMAGE_TYPES.has(mimeType)) {
    return Promise.reject(new Error(`Unsupported file type "${mimeType}". Allowed: JPEG, PNG, TIFF, WebP.`));
  }

  return new Promise((resolve, reject) => {
    const options = {
      folder: `ddhtlms/${folder}`,
      resource_type: resourceType,
      ...(publicId && { public_id: publicId, overwrite: true }),
    };

    const uploadStream = cloudinary.uploader.upload_stream(options, (error, result) => {
      if (error) return reject(new Error(`Cloudinary upload failed: ${error.message}`));
      resolve(result.secure_url);
    });

    uploadStream.end(buffer);
  });
};

/**
 * Upload a base64-encoded image string to Cloudinary.
 *
 * @param {string} base64Data  - Base64-encoded image data (no data URL prefix)
 * @param {string} mimeType    - MIME type of the image
 * @param {string} folder      - Destination folder
 * @returns {string} Secure HTTPS URL
 */
const uploadBase64 = async (base64Data, mimeType, folder) => {
  const dataUri = `data:${mimeType};base64,${base64Data}`;
  const result = await cloudinary.uploader.upload(dataUri, {
    folder: `ddhtlms/${folder}`,
    resource_type: 'image',
  });
  return result.secure_url;
};

module.exports = { uploadBuffer, uploadBase64 };
