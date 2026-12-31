/**
 * RAG Service
 * Indeks dokumen PDF (rag_documents + rag_chunks) dan pencarian semantik
 * dengan embedding + cosine similarity. Selalu hanya ada satu dokumen.
 */

const fs = require('fs-extra');
const db = require('../config/database');
const pdfService = require('./pdfService');
const embeddingService = require('./embeddingService');
const logger = require('../helper/logger');

class RagService {
    constructor() {
        this.pdfPath = process.env.PDF_RULES_PATH || './storage/rules/profil_perusahaan_vsn.pdf';
        this.chunkMaxChars = Number(process.env.RAG_CHUNK_MAX_CHARS) || 800;
        this.topK = Number(process.env.RAG_TOP_K) || 3;
        this.minSimilarity = Number(process.env.RAG_MIN_SIMILARITY) || 0.25;

        // Cache chunk + embedding di memori, dimuat ulang setelah indexing
        this.chunkCache = null;
    }

    /**
     * Pecah teks per topik/paragraf (dipisah baris kosong), tanpa overlap.
     * Blok yang lebih panjang dari chunkMaxChars dipecah lagi per baris.
     * @param {string} text
     * @returns {string[]} Daftar chunk
     */
    chunkText(text) {
        const blocks = text
            .split(/\n\s*\n/)
            .map(block => block.split('\n').map(line => line.trim()).filter(Boolean).join('\n'))
            .filter(block => block.length > 0);

        const chunks = [];
        for (const block of blocks) {
            if (block.length <= this.chunkMaxChars) {
                chunks.push(block);
                continue;
            }

            let current = '';
            for (const line of block.split('\n')) {
                if (current && (current.length + line.length + 1) > this.chunkMaxChars) {
                    chunks.push(current);
                    current = line;
                } else {
                    current = current ? `${current}\n${line}` : line;
                }
            }
            if (current) {
                chunks.push(current);
            }
        }

        return chunks;
    }

    /**
     * Cosine similarity antara dua vektor
     * @param {number[]} a
     * @param {number[]} b
     * @returns {number} Nilai -1 sampai 1
     */
    cosineSimilarity(a, b) {
        let dot = 0;
        let normA = 0;
        let normB = 0;
        for (let i = 0; i < a.length; i++) {
            dot += a[i] * b[i];
            normA += a[i] * a[i];
            normB += b[i] * b[i];
        }
        return dot / (Math.sqrt(normA) * Math.sqrt(normB) || 1);
    }

    /**
     * Index PDF: ganti dokumen lama dengan yang baru. Jika hash sama dan sudah
     * INDEXED, embedding dilewati.
     * @param {Object} params - { buffer, fileName, title }
     * @returns {Promise<Object>} { skipped, status, documentId, chunkCount, ... }
     */
    async indexPdf({ buffer, fileName, title }) {
        const fileHash = pdfService.hash(buffer);
        const model = embeddingService.model;

        const [existing] = await db.execute(
            'SELECT id, status, chunk_count FROM rag_documents WHERE file_hash = ? LIMIT 1',
            [fileHash]
        );
        if (existing[0] && existing[0].status === 'INDEXED') {
            logger.info('RAG document unchanged, skipping embedding', { documentId: existing[0].id });
            return { skipped: true, status: 'INDEXED', documentId: existing[0].id, chunkCount: existing[0].chunk_count };
        }

        let chunks = [];
        let embeddings = [];
        let errorMessage = null;

        try {
            const text = await pdfService.extractText(buffer);
            chunks = this.chunkText(text);
            if (chunks.length === 0) {
                throw new Error('PDF tidak berisi teks yang dapat dibaca');
            }
            embeddings = await embeddingService.embed(chunks);
        } catch (error) {
            errorMessage = error.message.substring(0, 500);
            logger.error('RAG indexing failed', { error: error.message });
        }

        const status = errorMessage ? 'FAILED' : 'INDEXED';

        // Hanya satu dokumen: hapus semua dokumen lama (chunk ikut terhapus lewat CASCADE)
        const conn = await db.getConnection();
        try {
            await conn.beginTransaction();
            await conn.execute('DELETE FROM rag_documents');

            const [result] = await conn.execute(
                `INSERT INTO rag_documents
                    (title, file_name, file_hash, embedding_model, chunk_count, status, error_message, indexed_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ${errorMessage ? 'NULL' : 'NOW()'})`,
                [title, fileName, fileHash, model, errorMessage ? 0 : chunks.length, status, errorMessage]
            );
            const documentId = result.insertId;

            for (let i = 0; i < chunks.length && !errorMessage; i++) {
                await conn.execute(
                    `INSERT INTO rag_chunks (document_id, chunk_index, content, token_count, embedding)
                     VALUES (?, ?, ?, ?, ?)`,
                    [documentId, i, chunks[i], Math.ceil(chunks[i].length / 4), JSON.stringify(embeddings[i])]
                );
            }

            await conn.commit();
            this.chunkCache = null;

            logger.info('RAG document indexed', { documentId, status, chunkCount: chunks.length });
            return { skipped: false, status, documentId, chunkCount: errorMessage ? 0 : chunks.length, error: errorMessage };

        } catch (error) {
            await conn.rollback();
            throw error;
        } finally {
            conn.release();
        }
    }

    /**
     * Pastikan dokumen di PDF_RULES_PATH sudah ter-index (dipanggil saat bot start)
     * @returns {Promise<Object|null>} Hasil indexPdf, atau null jika file tidak ada
     */
    async ensureIndexed() {
        if (!await fs.pathExists(this.pdfPath)) {
            logger.warn('RAG PDF file not found, skipping index', { path: this.pdfPath });
            return null;
        }

        const buffer = await fs.readFile(this.pdfPath);
        const fileName = this.pdfPath.split(/[\\/]/).pop();
        return this.indexPdf({ buffer, fileName, title: fileName.replace(/\.pdf$/i, '') });
    }

    /**
     * Muat semua chunk beserta embedding (dengan cache memori)
     * @returns {Promise<Array>}
     */
    async loadChunks() {
        if (this.chunkCache) {
            return this.chunkCache;
        }

        const [rows] = await db.execute(
            `SELECT c.id, c.chunk_index, c.content, c.embedding
             FROM rag_chunks c
             JOIN rag_documents d ON d.id = c.document_id
             WHERE d.status = 'INDEXED'
             ORDER BY c.document_id, c.chunk_index`
        );

        this.chunkCache = rows.map(row => ({
            id: row.id,
            chunkIndex: row.chunk_index,
            content: row.content,
            // mysql2 sudah mengubah kolom JSON menjadi array; fallback jika berupa string
            embedding: typeof row.embedding === 'string' ? JSON.parse(row.embedding) : row.embedding
        }));
        return this.chunkCache;
    }

    /**
     * Cari potongan dokumen paling relevan dengan makna pertanyaan
     * @param {string} query
     * @returns {Promise<Array<{content: string, similarity: number, chunkIndex: number}>>}
     *          Diurutkan dari yang paling mirip; hanya yang >= minSimilarity
     */
    async search(query) {
        const chunks = await this.loadChunks();
        if (chunks.length === 0) {
            return [];
        }

        const queryVector = await embeddingService.embedOne(query);

        const scored = chunks
            .map(chunk => ({
                content: chunk.content,
                chunkIndex: chunk.chunkIndex,
                similarity: this.cosineSimilarity(queryVector, chunk.embedding)
            }))
            .sort((a, b) => b.similarity - a.similarity);

        logger.info('RAG similarity scores', {
            query,
            scores: scored.map(s => ({ chunkIndex: s.chunkIndex, similarity: Number(s.similarity.toFixed(4)) }))
        });

        return scored
            .filter(s => s.similarity >= this.minSimilarity)
            .slice(0, this.topK);
    }

    /**
     * Daftar dokumen yang tersimpan (untuk menu Knowledge Base)
     * @returns {Promise<Array>}
     */
    async listDocuments() {
        const [rows] = await db.execute(
            `SELECT id, title, file_name, embedding_model, chunk_count, status, error_message, indexed_at, created_at
             FROM rag_documents ORDER BY id DESC`
        );
        return rows;
    }
}

module.exports = new RagService();
