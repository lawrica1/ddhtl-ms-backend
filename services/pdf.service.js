const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const { uploadBuffer } = require('./cloudinary.service');

// Simple browser singleton with reconnect on crash
let _browser = null;
let _browserPromise = null;

async function getBrowser() {
  if (_browser && _browser.isConnected()) return _browser;
  if (_browserPromise) return _browserPromise;

  _browserPromise = puppeteer.launch({
    headless: 'new',
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
  }).then((b) => {
    _browser = b;
    _browserPromise = null;
    b.on('disconnected', () => { _browser = null; });
    return b;
  }).catch((err) => {
    _browserPromise = null;
    throw err;
  });

  return _browserPromise;
}

/**
 * Load an HTML template and replace {{PLACEHOLDER}} tokens.
 *
 * @param {string} templateName - File name under /templates (without .html)
 * @param {Object} data         - Key-value replacements
 * @returns {string} Rendered HTML string
 */
const renderTemplate = (templateName, data) => {
  const templatePath = path.join(__dirname, '..', 'templates', `${templateName}.html`);
  let html = fs.readFileSync(templatePath, 'utf8');
  for (const [key, value] of Object.entries(data)) {
    const regex = new RegExp(`{{${key}}}`, 'g');
    html = html.replace(regex, value ?? '—');
  }
  return html;
};

const imageDataUri = (relativePath) => {
  const imagePath = path.join(__dirname, '..', 'templates', relativePath);
  const ext = path.extname(imagePath).slice(1).toLowerCase();
  const mimeType = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
  const base64 = fs.readFileSync(imagePath).toString('base64');
  return `data:${mimeType};base64,${base64}`;
};

/**
 * Generate a PDF from an HTML template, upload to Cloudinary, and return the URL.
 *
 * @param {string} templateName - 'landTitle'
 * @param {Object} data         - Template data tokens
 * @param {string} filename     - Base filename for Cloudinary (no extension)
 * @param {string} lang         - 'en' | 'fr'
 * @returns {string} Cloudinary URL of the generated PDF
 */
const generatePDF = async (templateName, data, filename, lang = 'en') => {
  const templateData = { ...data, lang, generatedAt: new Date().toLocaleString(lang === 'fr' ? 'fr-FR' : 'en-GB') };

  if (templateName === 'landTitle') {
    for (let pageNumber = 1; pageNumber <= 5; pageNumber += 1) {
      templateData[`landCertificatePage${pageNumber}`] = imageDataUri(
        `assets/land-certificate-page-${pageNumber}.png`
      );
    }
  }

  const html = renderTemplate(templateName, templateData);

  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setContent(html, { waitUntil: 'networkidle0' });
    const pdfOptions = {
      format: 'A4',
      printBackground: true,
      margin: { top: '20mm', bottom: '20mm', left: '15mm', right: '15mm' },
    };

    if (templateName === 'landTitle') {
      pdfOptions.preferCSSPageSize = true;
      pdfOptions.margin = { top: '0', bottom: '0', left: '0', right: '0' };
    }

    const pdfBuffer = await page.pdf(pdfOptions);

    const pdfUrl = await uploadBuffer(
      Buffer.from(pdfBuffer),
      'pdfs',
      'raw',
      `${filename}-${lang}`
    );

    return pdfUrl;
  } finally {
    await page.close().catch(() => {});
  }
};

module.exports = { generatePDF };
