const express = require('express');
const handoffController = require('../controllers/handoffController');

const router = express.Router();

/**
 * @swagger
 * /api/handoff/{id}/take:
 *   post:
 *     summary: Admin mengambil handoff
 *     description: Mengubah status handoff PENDING menjadi TAKEN dan mengisi admin yang menangani.
 *     tags: [Handoff]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: ID di tabel handoff_logs
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - admin_id
 *             properties:
 *               admin_id:
 *                 type: integer
 *                 example: 1
 *     responses:
 *       200:
 *         description: Handoff diambil (atau sudah diambil admin yang sama)
 *       400:
 *         description: Parameter tidak valid
 *       404:
 *         description: Handoff tidak ditemukan
 *       409:
 *         description: Handoff sudah selesai atau diambil admin lain
 */
router.post('/:id/take', handoffController.take);

/**
 * @swagger
 * /api/handoff/{id}/resolve:
 *   post:
 *     summary: Admin menekan Selesai
 *     description: Mengubah status handoff menjadi RESOLVED, mode percakapan kembali ke AI, dan handled_by_admin_id dikosongkan.
 *     tags: [Handoff]
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *         description: ID di tabel handoff_logs
 *     responses:
 *       200:
 *         description: Handoff selesai, percakapan kembali ke mode AI
 *       400:
 *         description: Parameter tidak valid
 *       404:
 *         description: Handoff tidak ditemukan
 *       409:
 *         description: Handoff sudah selesai
 */
router.post('/:id/resolve', handoffController.resolve);

module.exports = router;
