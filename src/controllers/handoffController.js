const handoffService = require('../services/handoffService');
const logger = require('../helper/logger');

class HandoffController {
    /**
     * Admin mengambil handoff (PENDING -> TAKEN)
     * @param {Object} req - Express request (params.id, body.admin_id)
     * @param {Object} res - Express response
     */
    async take(req, res) {
        try {
            const handoffId = Number(req.params.id);
            const adminId = Number(req.body.admin_id);

            if (!Number.isInteger(handoffId) || handoffId <= 0 || !Number.isInteger(adminId) || adminId <= 0) {
                return res.status(400).json({
                    success: false,
                    message: 'id handoff dan admin_id harus berupa angka positif'
                });
            }

            const data = await handoffService.take(handoffId, adminId);
            res.json({ success: true, message: 'Handoff diambil', data });

        } catch (error) {
            HandoffController.sendError(res, error, 'HandoffController.take');
        }
    }

    /**
     * Admin menekan Selesai (-> RESOLVED, mode kembali AI)
     * @param {Object} req - Express request (params.id)
     * @param {Object} res - Express response
     */
    async resolve(req, res) {
        try {
            const handoffId = Number(req.params.id);

            if (!Number.isInteger(handoffId) || handoffId <= 0) {
                return res.status(400).json({ success: false, message: 'id handoff harus berupa angka positif' });
            }

            const data = await handoffService.resolve(handoffId);
            res.json({ success: true, message: 'Handoff selesai, percakapan kembali ke mode AI', data });

        } catch (error) {
            HandoffController.sendError(res, error, 'HandoffController.resolve');
        }
    }

    static sendError(res, error, context) {
        if (!error.status) {
            logger.logError(error, context);
        }
        res.status(error.status || 500).json({
            success: false,
            message: error.status ? error.message : 'Terjadi kesalahan pada server',
            ...(error.status ? {} : { error: error.message })
        });
    }
}

module.exports = new HandoffController();
