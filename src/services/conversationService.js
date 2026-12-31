/**
 * Conversation Service
 * Menyimpan percakapan (wa_conversations) dan pesan (wa_messages) ke MySQL
 */

const db = require('../config/database');
const logger = require('../helper/logger');

class ConversationService {
    /**
     * Buat percakapan baru atau perbarui identitas pelanggan yang sudah ada
     * @param {Object} data - { waId, phoneNumber, contactName, pushName }
     * @returns {Promise<Object>} Baris wa_conversations
     */
    async upsertConversation({ waId, phoneNumber = null, contactName = null, pushName = null }) {
        await db.execute(
            `INSERT INTO wa_conversations (wa_id, phone_number, contact_name, push_name)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE
                phone_number = COALESCE(VALUES(phone_number), phone_number),
                contact_name = COALESCE(VALUES(contact_name), contact_name),
                push_name    = COALESCE(VALUES(push_name), push_name)`,
            [waId, phoneNumber, contactName, pushName]
        );

        return this.getByWaId(waId);
    }

    /**
     * @param {string} waId
     * @returns {Promise<Object|null>}
     */
    async getByWaId(waId) {
        const [rows] = await db.execute('SELECT * FROM wa_conversations WHERE wa_id = ? LIMIT 1', [waId]);
        return rows[0] || null;
    }

    /**
     * Simpan satu pesan lalu perbarui ringkasan percakapan
     * @param {Object} data - { conversationId, waMessageId, sender, content, hasContext, processingTimeMs, adminId }
     * @returns {Promise<number|null>} ID pesan, atau null jika duplikat (wa_message_id sudah ada)
     */
    async saveMessage({ conversationId, waMessageId = null, sender, content, hasContext = null, processingTimeMs = null, adminId = null }) {
        const [result] = await db.execute(
            `INSERT IGNORE INTO wa_messages
                (conversation_id, wa_message_id, sender, content, has_context, processing_time_ms, admin_id)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [conversationId, waMessageId, sender, content, hasContext === null ? null : (hasContext ? 1 : 0), processingTimeMs, adminId]
        );

        if (result.affectedRows === 0) {
            return null;
        }

        await db.execute(
            `UPDATE wa_conversations
             SET last_message_at = NOW(),
                 last_message_preview = ?,
                 unread_count = unread_count + ?
             WHERE id = ?`,
            [content.substring(0, 255), sender === 'USER' ? 1 : 0, conversationId]
        );

        return result.insertId;
    }

    /**
     * Ambil pesan terbaru sebagai riwayat untuk AI (urut lama ke baru)
     * @param {number} conversationId
     * @param {number} limit - Jumlah pesan
     * @param {number} beforeId - Hanya pesan dengan id lebih kecil (mengecualikan pesan saat ini)
     * @returns {Promise<Array>} [{ role: 'user'|'assistant', content }]
     */
    async getRecentHistory(conversationId, limit, beforeId) {
        const [rows] = await db.execute(
            `SELECT sender, content FROM wa_messages
             WHERE conversation_id = ? AND id < ?
             ORDER BY id DESC LIMIT ${Number(limit) || 0}`,
            [conversationId, beforeId]
        );

        return rows.reverse().map(row => ({
            role: row.sender === 'USER' ? 'user' : 'assistant',
            content: row.content
        }));
    }

    /**
     * Simpan log pemanggilan tool untuk satu pesan AI
     * @param {number} messageId - ID pesan AI di wa_messages
     * @param {Array} toolCalls - [{ name, arguments, success, summary, topSimilarity, durationMs }]
     */
    async saveToolCalls(messageId, toolCalls) {
        for (const call of toolCalls) {
            await db.execute(
                `INSERT INTO tool_call_logs
                    (message_id, tool_name, arguments, result_summary, success, top_similarity, duration_ms)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [
                    messageId,
                    call.name,
                    JSON.stringify(call.arguments || {}),
                    (call.summary || '').substring(0, 500),
                    call.success ? 1 : 0,
                    call.topSimilarity != null ? Number(call.topSimilarity.toFixed(4)) : null,
                    call.durationMs ?? null
                ]
            );
        }
    }

    /**
     * Cek apakah pesan WhatsApp sudah tersimpan
     * @param {string} waMessageId
     * @returns {Promise<boolean>}
     */
    async messageExists(waMessageId) {
        const [rows] = await db.execute('SELECT 1 FROM wa_messages WHERE wa_message_id = ? LIMIT 1', [waMessageId]);
        return rows.length > 0;
    }
}

module.exports = new ConversationService();
