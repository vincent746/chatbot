const axios = require('axios');
const logger = require('../helper/logger');

class EmbeddingService {
    constructor() {
        this.apiToken = process.env.OPENROUTER_API_TOKEN;
        this.baseUrl = 'https://openrouter.ai/api/v1';
        this.model = process.env.EMBEDDING_MODEL || 'openai/text-embedding-3-small';
    }

    /**
     * Ubah teks menjadi vektor embedding lewat OpenRouter
     * @param {string[]} texts - Daftar teks
     * @returns {Promise<number[][]>} Vektor embedding, urutan sama dengan texts
     */
    async embed(texts) {
        if (!this.apiToken) {
            throw new Error('OpenRouter API token is not configured');
        }
        if (!Array.isArray(texts) || texts.length === 0) {
            return [];
        }

        try {
            const response = await axios.post(`${this.baseUrl}/embeddings`, {
                model: this.model,
                input: texts
            }, {
                headers: {
                    'Authorization': `Bearer ${this.apiToken}`,
                    'Content-Type': 'application/json'
                },
                timeout: 30000
            });

            const items = response.data?.data;
            if (!Array.isArray(items) || items.length !== texts.length) {
                throw new Error('Invalid embedding response from OpenRouter');
            }

            // Urutkan berdasarkan index agar sesuai urutan input
            return items
                .slice()
                .sort((a, b) => a.index - b.index)
                .map(item => item.embedding);

        } catch (error) {
            logger.error('Error generating embeddings', {
                error: error.message,
                status: error.response?.status,
                data: error.response?.data
            });
            throw error;
        }
    }

    /**
     * Embedding untuk satu teks
     * @param {string} text
     * @returns {Promise<number[]>}
     */
    async embedOne(text) {
        const [vector] = await this.embed([text]);
        return vector;
    }
}

module.exports = new EmbeddingService();
