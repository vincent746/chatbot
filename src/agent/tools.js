/**
 * Tool yang dapat dipanggil AI (function calling).
 * Setiap executor mengembalikan { output, success, hasData, summary, topSimilarity }.
 */

const sheetService = require('../services/sheetService');
const ragService = require('../services/ragService');
const handoffService = require('../services/handoffService');
const logger = require('../helper/logger');

const definitions = [
    {
        type: 'function',
        function: {
            name: 'cek_barang',
            description: 'Ambil daftar semua barang beserta stok dan harga satuan. ' +
                'Gunakan untuk pertanyaan pelanggan tentang ketersediaan, stok, atau harga barang.',
            parameters: { type: 'object', properties: {} }
        }
    },
    {
        type: 'function',
        function: {
            name: 'cari_info_perusahaan',
            description: 'Cari informasi perusahaan (profil, alamat/lokasi, jam dan hari operasional) ' +
                'dari dokumen perusahaan berdasarkan makna pertanyaan.',
            parameters: {
                type: 'object',
                properties: {
                    pertanyaan: {
                        type: 'string',
                        description: 'Pertanyaan pelanggan tentang perusahaan, dalam bahasa Indonesia'
                    }
                },
                required: ['pertanyaan']
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'handoff_ke_admin',
            description: 'Alihkan percakapan ke staf (admin manusia). Gunakan jika pertanyaan tidak terkait ' +
                'informasi perusahaan maupun barang, jawabannya tidak ditemukan dari tool lain, ' +
                'atau pelanggan meminta berbicara dengan staf atau menyampaikan komplain. ' +
                'Setelah dipanggil, bot berhenti membalas pelanggan ini sampai admin menyelesaikan.',
            parameters: {
                type: 'object',
                properties: {
                    alasan: {
                        type: 'string',
                        description: 'Alasan singkat pengalihan, contoh: "Pelanggan menanyakan hal di luar informasi perusahaan dan barang"'
                    }
                },
                required: ['alasan']
            }
        }
    }
];

const executors = {
    async cek_barang() {
        const products = await sheetService.getProducts();

        if (products.length === 0) {
            return { output: 'Tidak ada data barang.', success: true, hasData: false, summary: '0 barang' };
        }

        // Kolom id tidak berguna bagi pelanggan, jadi tidak dikirim ke AI
        const lines = products.map((product, index) => {
            const fields = Object.entries(product)
                .filter(([key]) => key !== 'id')
                .map(([key, value]) => `${key}: ${value}`)
                .join(', ');
            return `${index + 1}. ${fields}`;
        });

        return {
            output: `Daftar barang:\n${lines.join('\n')}`,
            success: true,
            hasData: true,
            summary: `${products.length} barang`
        };
    },

    async cari_info_perusahaan({ pertanyaan }) {
        if (!pertanyaan || typeof pertanyaan !== 'string') {
            throw new Error('Argumen "pertanyaan" wajib diisi');
        }

        const results = await ragService.search(pertanyaan);

        if (results.length === 0) {
            return {
                output: 'Informasi tidak ditemukan di dokumen perusahaan.',
                success: true,
                hasData: false,
                summary: 'tidak ada potongan relevan',
                topSimilarity: null
            };
        }

        return {
            output: results.map(r => r.content).join('\n\n'),
            success: true,
            hasData: true,
            summary: `${results.length} potongan, teratas: ${results[0].content.split('\n')[0]}`,
            topSimilarity: results[0].similarity
        };
    },

    async handoff_ke_admin({ alasan }, context = {}) {
        if (!context.conversationId) {
            return {
                output: 'Pengalihan ke staf tidak dapat dilakukan pada percakapan ini. ' +
                    'Sarankan pelanggan menghubungi staf secara langsung.',
                success: false,
                hasData: false,
                summary: 'tidak ada conversationId'
            };
        }

        const handoff = await handoffService.createHandoff({
            conversationId: context.conversationId,
            triggerMessageId: context.triggerMessageId || null,
            reason: alasan,
            triggeredBy: 'AI'
        });

        // Jam operasional diambil lewat pencarian RAG yang sama dengan cari_info_perusahaan
        let jamOperasional = '';
        try {
            const info = await executors.cari_info_perusahaan({ pertanyaan: 'jam dan hari operasional' });
            jamOperasional = info.hasData ? info.output : '';
        } catch (error) {
            logger.warn('Gagal mengambil jam operasional untuk handoff', { error: error.message });
        }

        return {
            output: 'Percakapan sudah diteruskan ke staf. Sampaikan kepada pelanggan bahwa pertanyaannya ' +
                'diteruskan ke staf dan akan dibalas pada jam operasional. Jangan menjawab pertanyaan aslinya.' +
                (jamOperasional ? `

Informasi jam operasional:
${jamOperasional}` : ''),
            success: true,
            hasData: true,
            summary: handoff.created
                ? `handoff #${handoff.handoffId}: ${String(alasan).substring(0, 150)}`
                : 'percakapan sudah dalam mode HUMAN'
        };
    }
};

/**
 * Jalankan tool berdasarkan nama. Error tidak dilempar ke atas;
 * hasilnya dikembalikan ke AI agar bisa menjawab dengan sopan.
 * @param {string} name - Nama tool
 * @param {Object} args - Argumen dari AI
 * @param {Object} context - { conversationId, triggerMessageId } percakapan yang sedang diproses
 * @returns {Promise<Object>} { output, success, hasData, summary, topSimilarity, durationMs }
 */
async function execute(name, args = {}, context = {}) {
    const startTime = Date.now();
    const executor = executors[name];

    if (!executor) {
        return {
            output: `Tool "${name}" tidak tersedia.`,
            success: false,
            hasData: false,
            summary: 'tool tidak dikenal',
            durationMs: Date.now() - startTime
        };
    }

    try {
        const result = await executor(args, context);
        return { ...result, durationMs: Date.now() - startTime };
    } catch (error) {
        logger.error(`Tool ${name} failed`, { error: error.message });
        return {
            output: 'Gagal mengambil data saat ini. Sampaikan permohonan maaf kepada pelanggan, lalu panggil tool handoff_ke_admin agar staf membantu.',
            success: false,
            hasData: false,
            summary: error.message.substring(0, 200),
            durationMs: Date.now() - startTime
        };
    }
}

module.exports = { definitions, execute };
