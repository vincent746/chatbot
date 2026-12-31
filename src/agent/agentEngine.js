const aiService = require('../services/aiService');
const ragService = require('../services/ragService');
const tools = require('./tools');
const { buildSystemPrompt } = require('../config/prompts');
const logger = require('../helper/logger');

class AgentEngine {
    /**
     * Proses pertanyaan pelanggan: AI memutuskan sendiri tool mana yang dipanggil
     * @param {string} userQuery - Pesan pelanggan
     * @param {Object} options
     * @param {Array} [options.history] - Riwayat [{ role: 'user'|'assistant', content }], urut lama ke baru
     * @param {Object} [options.context] - { conversationId, triggerMessageId } untuk tool handoff
     * @returns {Promise<Object>} { answer, hasContext, toolCalls, query, timestamp }
     */
    async processQuery(userQuery, { history = [], context = {} } = {}) {
        try {
            console.log(`Processing agent query: "${userQuery}"`);

            const messages = [
                { role: 'system', content: buildSystemPrompt() },
                ...history,
                { role: 'user', content: userQuery }
            ];

            const { content, toolCalls } = await aiService.chatWithTools({
                messages,
                tools: tools.definitions,
                executeTool: (name, args) => tools.execute(name, args, context)
            });

            logger.info('Agent finished', {
                query: userQuery,
                historyCount: history.length,
                toolsUsed: toolCalls.map(t => t.name)
            });

            return {
                answer: content,
                hasContext: toolCalls.some(t => t.success && t.hasData),
                toolCalls,
                query: userQuery,
                timestamp: new Date().toISOString()
            };

        } catch (error) {
            console.error('Error in agent processing:', error.message);
            return {
                answer: this.getEmergencyFallback(),
                hasContext: false,
                toolCalls: [],
                query: userQuery,
                timestamp: new Date().toISOString(),
                error: 'Agent processing failed'
            };
        }
    }

    /**
     * Get emergency fallback response when everything fails
     * @returns {string} Emergency response
     */
    getEmergencyFallback() {
        const storeName = process.env.STORE_NAME || 'Victory System Network';

        return `Maaf, saat ini sistem sedang mengalami gangguan teknis. ` +
               `Untuk mendapatkan informasi yang Anda butuhkan, mohon hubungi langsung ` +
               `staf ${storeName}. Terima kasih atas pengertiannya! 🙏`;
    }

    /**
     * Get system status for debugging
     * @returns {Promise<Object>} System status
     */
    async getSystemStatus() {
        try {
            const documents = await ragService.listDocuments();
            const aiConnection = await aiService.testConnection();

            return {
                pdfService: {
                    available: documents.some(d => d.status === 'INDEXED'),
                    documents: documents.length
                },
                aiService: {
                    available: aiConnection,
                    apiToken: !!process.env.OPENROUTER_API_TOKEN
                },
                timestamp: new Date().toISOString()
            };
        } catch (error) {
            return {
                error: error.message,
                timestamp: new Date().toISOString()
            };
        }
    }
}

module.exports = new AgentEngine();
