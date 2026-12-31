/**
 * Barang Service (API Database)
 * Mengambil data barang dari REST API backend (API_BASE_URL + /api/barang/)
 * Supports dynamic fields - no need to hardcode column names
 */

const axios = require('axios');
const logger = require('../helper/logger');

class SheetService {
    constructor() {
        // Base URL diambil dari .env (API_BASE_URL), endpoint ditambahkan di sini
        const apiBaseUrl = (process.env.API_BASE_URL || 'http://127.0.0.1:8000').replace(/\/+$/, '');
        this.baseUrl = `${apiBaseUrl}/api/barang/`;

        // Cache singkat agar stok tidak basi tapi API tidak dipanggil di setiap pesan
        this.cachedData = null;
        this.cacheExpiry = (Number(process.env.BARANG_CACHE_SECONDS) || 60) * 1000;
        this.lastFetchTime = null;
    }

    /**
     * Ambil semua barang dari API
     * @returns {Promise<Array>} Array barang (bisa kosong jika API tidak punya data)
     * @throws {Error} Jika API tidak dapat dihubungi atau response tidak valid
     */
    async getProducts() {
        if (this.cachedData && this.lastFetchTime &&
            (Date.now() - this.lastFetchTime) < this.cacheExpiry) {
            logger.info('Using cached barang data');
            return this.cachedData;
        }

        logger.info('Fetching data from API', { url: this.baseUrl });

        try {
            const response = await axios.get(this.baseUrl, {
                timeout: 8000 // 8 seconds timeout
            });

            // Response API: { status, message, data: [...] }
            const products = response.data?.data;
            if (response.data?.status !== 'success' || !Array.isArray(products)) {
                throw new Error('Response API barang tidak valid');
            }

            this.cachedData = products;
            this.lastFetchTime = Date.now();

            logger.info('Data fetched successfully from API', { rowCount: products.length });
            return products;

        } catch (error) {
            logger.error('Error fetching from API', {
                error: error.message,
                url: this.baseUrl,
                code: error.code,
                response: error.response?.status ? {
                    status: error.response.status,
                    statusText: error.response.statusText
                } : undefined
            });
            throw error;
        }
    }
}

module.exports = new SheetService();
