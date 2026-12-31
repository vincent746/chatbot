const express = require('express');
const multer = require('multer');
const ragController = require('../controllers/ragController');

const router = express.Router();

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 10 * 1024 * 1024 }, // 10MB
    fileFilter: (req, file, cb) => {
        if (file.mimetype !== 'application/pdf') {
            const error = new Error('Hanya file PDF yang diperbolehkan');
            error.status = 400;
            return cb(error);
        }
        cb(null, true);
    }
});

/**
 * @swagger
 * /api/rag/documents:
 *   post:
 *     summary: Upload PDF knowledge base
 *     description: Menggantikan dokumen yang ada, memotong teks per paragraf, membuat embedding, dan menyimpannya ke rag_documents/rag_chunks. Jika hash file sama, embedding dilewati.
 *     tags: [Knowledge Base]
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - file
 *             properties:
 *               file:
 *                 type: string
 *                 format: binary
 *               title:
 *                 type: string
 *                 description: Judul dokumen (opsional, default nama file)
 *     responses:
 *       200:
 *         description: Dokumen berhasil di-index (atau dilewati karena hash sama)
 *       400:
 *         description: File tidak valid
 *       422:
 *         description: Indexing gagal (status FAILED)
 */
router.post('/documents', upload.single('file'), ragController.uploadDocument);

/**
 * @swagger
 * /api/rag/documents:
 *   get:
 *     summary: Daftar dokumen knowledge base
 *     tags: [Knowledge Base]
 *     responses:
 *       200:
 *         description: Daftar dokumen beserta status index
 */
router.get('/documents', ragController.listDocuments);

module.exports = router;
