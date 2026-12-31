/**
 * Handoff Service
 * Alur: AI memanggil handoff_ke_admin -> mode HUMAN + handoff_logs PENDING
 *       admin buka notifikasi -> TAKEN
 *       admin tekan Selesai   -> RESOLVED + mode kembali AI
 * Tanpa timeout dan tanpa status EXPIRED.
 */

const db = require('../config/database');
const logger = require('../helper/logger');

const httpError = (status, message) => Object.assign(new Error(message), { status });

class HandoffService {
    /**
     * Alihkan percakapan ke admin: set mode HUMAN dan buat baris handoff_logs PENDING.
     * Jika percakapan sudah HUMAN, tidak membuat handoff baru.
     * @param {Object} params - { conversationId, triggerMessageId, reason, triggeredBy }
     * @returns {Promise<Object>} { created, handoffId }
     */
    async createHandoff({ conversationId, triggerMessageId = null, reason, triggeredBy = 'AI' }) {
        const cleanReason = String(reason || 'Dialihkan ke admin').substring(0, 255);
        const conn = await db.getConnection();

        try {
            await conn.beginTransaction();

            const [rows] = await conn.execute(
                'SELECT mode FROM wa_conversations WHERE id = ? FOR UPDATE',
                [conversationId]
            );
            if (!rows[0]) {
                throw httpError(404, 'Percakapan tidak ditemukan');
            }
            if (rows[0].mode === 'HUMAN') {
                await conn.rollback();
                return { created: false, handoffId: null };
            }

            await conn.execute(
                `UPDATE wa_conversations
                 SET mode = 'HUMAN', handoff_reason = ?, handoff_at = NOW(), handled_by_admin_id = NULL
                 WHERE id = ?`,
                [cleanReason, conversationId]
            );

            const [result] = await conn.execute(
                `INSERT INTO handoff_logs (conversation_id, trigger_message_id, reason, triggered_by)
                 VALUES (?, ?, ?, ?)`,
                [conversationId, triggerMessageId, cleanReason, triggeredBy]
            );

            await conn.commit();
            logger.info('Handoff created', { conversationId, handoffId: result.insertId, reason: cleanReason });
            return { created: true, handoffId: result.insertId };

        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    /**
     * Admin membuka notifikasi: PENDING -> TAKEN
     * @param {number} handoffId
     * @param {number} adminId
     * @returns {Promise<Object>} Baris handoff_logs terbaru
     */
    async take(handoffId, adminId) {
        const conn = await db.getConnection();

        try {
            await conn.beginTransaction();
            const handoff = await this.lockHandoff(conn, handoffId);

            if (handoff.status === 'RESOLVED' || handoff.status === 'EXPIRED') {
                throw httpError(409, 'Handoff sudah selesai');
            }
            if (handoff.status === 'TAKEN') {
                if (handoff.admin_id === adminId) {
                    await conn.commit();
                    return handoff;
                }
                throw httpError(409, 'Handoff sudah diambil admin lain');
            }

            await conn.execute(
                `UPDATE handoff_logs SET status = 'TAKEN', admin_id = ?, taken_at = NOW() WHERE id = ?`,
                [adminId, handoffId]
            );
            await conn.execute(
                'UPDATE wa_conversations SET handled_by_admin_id = ? WHERE id = ?',
                [adminId, handoff.conversation_id]
            );

            await conn.commit();
            logger.info('Handoff taken', { handoffId, adminId });
            return { ...handoff, status: 'TAKEN', admin_id: adminId };

        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    /**
     * Admin menekan Selesai: PENDING/TAKEN -> RESOLVED, mode kembali AI
     * @param {number} handoffId
     * @returns {Promise<Object>} Baris handoff_logs terbaru
     */
    async resolve(handoffId) {
        const conn = await db.getConnection();

        try {
            await conn.beginTransaction();
            const handoff = await this.lockHandoff(conn, handoffId);

            if (handoff.status === 'RESOLVED' || handoff.status === 'EXPIRED') {
                throw httpError(409, 'Handoff sudah selesai');
            }

            await conn.execute(
                `UPDATE handoff_logs SET status = 'RESOLVED', resolved_at = NOW() WHERE id = ?`,
                [handoffId]
            );
            await conn.execute(
                `UPDATE wa_conversations SET mode = 'AI', handled_by_admin_id = NULL WHERE id = ?`,
                [handoff.conversation_id]
            );

            await conn.commit();
            logger.info('Handoff resolved', { handoffId, conversationId: handoff.conversation_id });
            return { ...handoff, status: 'RESOLVED' };

        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    /**
     * Ambil baris handoff_logs dengan kunci baris (dalam transaksi)
     * @param {Object} conn - Koneksi transaksi
     * @param {number} handoffId
     * @returns {Promise<Object>}
     */
    async lockHandoff(conn, handoffId) {
        const [rows] = await conn.execute('SELECT * FROM handoff_logs WHERE id = ? FOR UPDATE', [handoffId]);
        if (!rows[0]) {
            throw httpError(404, 'Handoff tidak ditemukan');
        }
        return rows[0];
    }
}

module.exports = new HandoffService();
