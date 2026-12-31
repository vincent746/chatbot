const fs = require('fs-extra');
const path = require('path');
const ragService = require('../services/ragService');
const logger = require('../helper/logger');

class RagController {
    /**
     * Upload PDF knowledge base (menggantikan dokumen yang ada) lalu index
     * @param {Object} req - Express request (multipart, field "file")
     * @param {Object} res - Express response
     */
    async uploadDocument(req, res) {
        try {
            if (!req.file) {
                return res.status(400).json({
                    success: false,
                    message: 'File PDF wajib diupload pada field "file"'
                });
            }

            const buffer = req.file.buffer;
            if (buffer.subarray(0, 5).toString() !== '%PDF-') {
                return res.status(400).json({ success: false, message: 'File bukan PDF yang valid' });
            }

            const fileName = req.file.originalname;
            const title = (req.body.title || path.parse(fileName).name).substring(0, 200);

            // Simpan sebagai satu-satunya file PDF knowledge base
            await fs.ensureDir(path.dirname(ragService.pdfPath));
            await fs.writeFile(ragService.pdfPath, buffer);

            const result = await ragService.indexPdf({ buffer, fileName, title });

            logger.info('RAG document uploaded via API', { fileName, ...result });

            const statusCode = result.status === 'FAILED' ? 422 : 200;
            res.status(statusCode).json({
                success: result.status === 'INDEXED',
                message: result.skipped
                    ? 'Dokumen tidak berubah, embedding dilewati'
                    : (result.status === 'INDEXED' ? 'Dokumen berhasil di-index' : 'Dokumen gagal di-index'),
                data: result
            });

        } catch (error) {
            logger.logError(error, 'RagController.uploadDocument');
            res.status(500).json({
                success: false,
                message: 'Failed to upload document',
                error: error.message
            });
        }
    }

    /**
     * Daftar dokumen knowledge base beserta status index
     * @param {Object} req - Express request
     * @param {Object} res - Express response
     */
    async listDocuments(req, res) {
        try {
            const documents = await ragService.listDocuments();
            res.json({ success: true, data: documents });

        } catch (error) {
            logger.logError(error, 'RagController.listDocuments');
            res.status(500).json({
                success: false,
                message: 'Failed to list documents',
                error: error.message
            });
        }
    }
}

module.exports = new RagController();
