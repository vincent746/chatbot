const pdf = require('pdf-parse');
const crypto = require('crypto');

class PdfService {
    /**
     * Hitung SHA-256 dari isi file (untuk deteksi PDF berubah)
     * @param {Buffer} buffer
     * @returns {string} Hash hex 64 karakter
     */
    hash(buffer) {
        return crypto.createHash('sha256').update(buffer).digest('hex');
    }

    /**
     * Ekstrak teks dari PDF
     * @param {Buffer} buffer
     * @returns {Promise<string>} Teks PDF
     */
    async extractText(buffer) {
        const data = await pdf(buffer);
        return data.text || '';
    }
}

module.exports = new PdfService();
