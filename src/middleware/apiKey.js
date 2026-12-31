const crypto = require('crypto');
const logger = require('../helper/logger');

/**
 * Validasi header X-API-Key untuk request dari dashboard Laravel
 */
module.exports = function apiKeyAuth(req, res, next) {
    const expected = process.env.API_KEY;

    if (!expected) {
        logger.error('API_KEY belum diset di .env, semua request API ditolak');
        return res.status(500).json({ success: false, message: 'API key belum dikonfigurasi di server' });
    }

    const provided = req.get('X-API-Key') || '';
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);

    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
        return res.status(401).json({ success: false, message: 'API key tidak valid' });
    }

    next();
};
