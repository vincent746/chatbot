const axios = require('axios');
const logger = require('../helper/logger');

class AiService {
    constructor() {
        this.apiToken = process.env.OPENROUTER_API_TOKEN;
        this.baseUrl = 'https://openrouter.ai/api/v1';
        this.defaultModel = process.env.OPENROUTER_DEFAULT_MODEL || 'openai/gpt-4o';
        
        if (!this.apiToken) {
            console.warn('Warning: OPENROUTER_API_TOKEN not found in environment variables');
        }
    }

    /**
     * Generate AI response using OpenRouter API
     * @param {string} prompt - The user's message/prompt
     * @param {string} context - Additional context from PDF or other sources
     * @param {string} model - AI model to use (optional)
     * @returns {Promise<string>} AI generated response
     */
    async generateResponse(prompt, context = '', model = null) {
        try {
            if (!this.apiToken) {
                throw new Error('OpenRouter API token is not configured');
            }

            const messages = [
                {
                    role: 'system',
                    content: context || ''
                },
                {
                    role: 'user',
                    content: prompt
                }
            ];

            const requestData = {
                model: model || this.defaultModel,
                messages: messages,
                max_tokens: 500,
                temperature: 0.7,
                top_p: 1,
                frequency_penalty: 0,
                presence_penalty: 0
            };

            console.log(`Sending request to OpenRouter API with model: ${requestData.model}`);

            const response = await axios.post(`${this.baseUrl}/chat/completions`, requestData, {
                headers: {
                    'Authorization': `Bearer ${this.apiToken}`,
                    'Content-Type': 'application/json',
                    'HTTP-Referer': 'https://github.com/your-repo', // Optional: for analytics
                    'X-Title': 'WhatsApp RAG Chatbot' // Optional: for analytics
                },
                timeout: 30000 // 30 seconds timeout
            });

            if (response.data && response.data.choices && response.data.choices.length > 0) {
                const aiResponse = response.data.choices[0].message.content.trim();
                console.log('AI response generated successfully');
                return aiResponse;
            } else {
                throw new Error('Invalid response format from OpenRouter API');
            }

        } catch (error) {
            console.error('Error generating AI response:', error.message);
            
            if (error.response) {
                console.error('API Error Status:', error.response.status);
                console.error('API Error Data:', error.response.data);
            }

            // Return fallback response
            return this.getFallbackResponse(prompt);
        }
    }

    /**
     * Chat dengan tool calling. AI boleh memanggil tool beberapa kali
     * sebelum memberi jawaban akhir.
     * @param {Object} params
     * @param {Array} params.messages - Pesan awal (system, riwayat, user) format OpenAI
     * @param {Array} params.tools - Definisi tool
     * @param {Function} params.executeTool - async (name, args) => { output, ... }
     * @param {number} [params.maxIterations=3] - Batas putaran pemanggilan tool
     * @returns {Promise<Object>} { content, toolCalls }
     */
    async chatWithTools({ messages, tools, executeTool, maxIterations = 3 }) {
        const conversation = [...messages];
        const toolCalls = [];

        try {
            if (!this.apiToken) {
                throw new Error('OpenRouter API token is not configured');
            }

            for (let round = 0; round <= maxIterations; round++) {
                // Putaran terakhir tanpa tool, memaksa AI memberi jawaban akhir
                const allowTools = round < maxIterations;

                const requestData = {
                    model: this.defaultModel,
                    messages: conversation,
                    max_tokens: 500,
                    temperature: 0.3,
                    ...(allowTools && { tools, tool_choice: 'auto' })
                };

                const response = await axios.post(`${this.baseUrl}/chat/completions`, requestData, {
                    headers: {
                        'Authorization': `Bearer ${this.apiToken}`,
                        'Content-Type': 'application/json',
                        'X-Title': 'WhatsApp RAG Chatbot'
                    },
                    timeout: 30000
                });

                const message = response.data?.choices?.[0]?.message;
                if (!message) {
                    throw new Error('Invalid response format from OpenRouter API');
                }

                if (!message.tool_calls || message.tool_calls.length === 0) {
                    return { content: (message.content || '').trim(), toolCalls };
                }

                // Simpan permintaan tool dari AI, lalu jalankan dan kembalikan hasilnya
                conversation.push({
                    role: 'assistant',
                    content: message.content || null,
                    tool_calls: message.tool_calls
                });

                for (const call of message.tool_calls) {
                    let args = {};
                    try {
                        args = JSON.parse(call.function.arguments || '{}');
                    } catch (parseError) {
                        logger.warn('Invalid tool arguments from AI', { arguments: call.function.arguments });
                    }

                    const result = await executeTool(call.function.name, args);
                    toolCalls.push({ name: call.function.name, arguments: args, ...result });
                    logger.info('Tool executed', {
                        tool: call.function.name,
                        arguments: args,
                        success: result.success,
                        summary: result.summary,
                        durationMs: result.durationMs
                    });

                    conversation.push({
                        role: 'tool',
                        tool_call_id: call.id,
                        content: result.output
                    });
                }
            }

            throw new Error('Tool calling loop ended without final answer');

        } catch (error) {
            console.error('Error in chatWithTools:', error.message);
            if (error.response) {
                console.error('API Error Status:', error.response.status);
                console.error('API Error Data:', error.response.data);
            }

            const lastUser = [...messages].reverse().find(m => m.role === 'user');
            return { content: this.getFallbackResponse(lastUser?.content || ''), toolCalls };
        }
    }

    /**
     * Get fallback response when AI service fails
     * @param {string} prompt - Original user prompt
     * @returns {string} Fallback response
     */
    getFallbackResponse(prompt) {
        const storeName = process.env.STORE_NAME || 'Profil Perusahaan VSN';
        
        // Simple keyword-based responses
        const lowerPrompt = prompt.toLowerCase();
        
        if (lowerPrompt.includes('halo') || lowerPrompt.includes('hai') || lowerPrompt.includes('hello')) {
            return `Halo! Selamat datang di ${storeName} 👋\nAda yang bisa saya bantu hari ini?`;
        }
        
        if (lowerPrompt.includes('jam') && lowerPrompt.includes('buka')) {
            return `Untuk informasi jam buka toko, mohon tunggu sebentar ya. Saya akan menghubungkan Anda dengan staff kami.`;
        }
        
        if (lowerPrompt.includes('stok') || lowerPrompt.includes('tersedia')) {
            return `Untuk informasi stok produk, mohon tunggu sebentar ya. Saya akan cek ketersediaan untuk Anda.`;
        }
        
        if (lowerPrompt.includes('harga') || lowerPrompt.includes('berapa')) {
            return `Untuk informasi harga, mohon tunggu sebentar ya. Saya akan menghubungkan Anda dengan staff kami.`;
        }
        
        // Default fallback
        return `Terima kasih atas pertanyaan Anda. Saat ini sistem sedang mengalami gangguan, ` +
               `tapi saya akan segera menghubungkan Anda dengan staff ${storeName} untuk membantu Anda. ` +
               `Mohon tunggu sebentar ya! 🙏`;
    }

    /**
     * Test API connection
     * @returns {Promise<boolean>} True if connection successful
     */
    async testConnection() {
        try {
            const testResponse = await this.generateResponse('Test connection', '', this.defaultModel);
            return testResponse && testResponse.length > 0;
        } catch (error) {
            console.error('API connection test failed:', error.message);
            return false;
        }
    }

}

module.exports = new AiService();
