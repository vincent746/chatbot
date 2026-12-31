const { Client, LocalAuth, MessageMedia } = require('whatsapp-web.js');
const qrcode = require('qrcode-terminal');
const qrImage = require('qr-image');
const fs = require('fs-extra');
const path = require('path');
const agentEngine = require('../agent/agentEngine');
const logger = require('../helper/logger');
const conversationService = require('../services/conversationService');

// Tipe pesan sistem WhatsApp yang bukan pesan dari pelanggan (diabaikan sepenuhnya)
const SYSTEM_MESSAGE_TYPES = [
    'e2e_notification', 'notification_template', 'gp2', 'call_log',
    'protocol', 'revoked', 'broadcast_notification', 'ciphertext'
];

const TEXT_ONLY_REPLY = 'Mohon maaf, saat ini kami hanya dapat melayani pesan teks. Silakan tulis pertanyaan Anda dalam bentuk teks 🙏';

class BotHandler {
    constructor() {
        this.client = null;
        this.isReady = false;
        this.isInitializing = false; // Guard against concurrent initialize() calls
        this.qrStoragePath = process.env.QR_STORAGE_PATH || './storage/qrcode';
        this.sessionPath = './storage/session';

        // Diagnostic counters
        this._initCallCount = 0;
        this._listenerSetupCount = 0;
        this._clientInstanceCount = 0;
        
        // Rate limiting
        this.messageQueue = new Map(); // userId -> last message timestamp
        this.rateLimitWindow = 2000; // 2 seconds between messages per user

        // ID pesan yang dikirim oleh bot/API, supaya tidak dicatat ulang sebagai pesan ADMIN dari HP
        this.botSentIds = new Set();
        // Cadangan jika ID pesan tidak tersedia: "chatId|isi pesan" yang baru dikirim bot/API
        this.botSentTexts = new Set();

        // QR terbaru untuk ditampilkan di dashboard (null jika tidak sedang menunggu scan)
        this.latestQr = null;
        this.qrUpdatedAt = null;
    }

    /**
     * Initialize WhatsApp client
     */
    async initialize() {
        this._initCallCount++;
        logger.waDiag(`initialize() called`, {
            callCount: this._initCallCount,
            isInitializing: this.isInitializing,
            isReady: this.isReady,
            hasExistingClient: !!this.client
        });

        if (this.isInitializing) {
            logger.warn('[DIAG] initialize() called while already initializing — BLOCKED (race condition detected)', {
                callCount: this._initCallCount
            });
            return;
        }

        if (this.isReady) {
            logger.warn('[DIAG] initialize() called while already ready — BLOCKED', {
                callCount: this._initCallCount
            });
            return;
        }

        this.isInitializing = true;

        try {
            logger.info('Initializing WhatsApp bot...');

            // Ensure storage directories exist
            await this.ensureDirectories();

            this._clientInstanceCount++;
            logger.waDiag(`Creating WhatsApp Client instance`, {
                instanceNumber: this._clientInstanceCount,
                previousClientExists: !!this.client
            });

            // Initialize WhatsApp Web client with local authentication
            this.client = new Client({
                authStrategy: new LocalAuth({
                    clientId: 'chatbot-rag',
                    dataPath: this.sessionPath
                }),
                puppeteer: {
                    headless: true,
                    args: [
                        '--no-sandbox',
                        '--disable-setuid-sandbox',
                        '--disable-dev-shm-usage',
                        '--disable-accelerated-2d-canvas',
                        '--no-first-run',
                        '--no-zygote',
                        '--disable-gpu'
                        // REMOVED: '--single-process' — flag ini menyebabkan Chromium
                        // tidak stabil dan bisa memicu re-auth loop di wwebjs
                    ]
                }
            });

            // Set up event listeners
            this.setupEventListeners();

            // Start the client
            await this.client.initialize();
            
            logger.success('WhatsApp bot initialization started');

        } catch (error) {
            this.isInitializing = false;
            logger.logError(error, 'BotHandler.initialize');
            throw error;
        }
    }

    /**
     * Setup event listeners for WhatsApp client
     */
    setupEventListeners() {
        this._listenerSetupCount++;
        const listenerSetupId = this._listenerSetupCount;
        const clientInstanceId = this._clientInstanceCount;

        logger.waDiag(`setupEventListeners() called`, {
            listenerSetupId,
            clientInstanceId,
            totalSetupsSoFar: this._listenerSetupCount
        });

        // validasi agar setupEventListeners() tidak dipanggil lebih dari sekali per instance client
        if (listenerSetupId > clientInstanceId) {
            logger.error('[DIAG] ⚠️ setupEventListeners() called MORE THAN ONCE — multiple listener registration detected!', {
                listenerSetupId,
                clientInstanceId
            });
        }

        // QR Code generation
        this.client.on('qr', async (qr) => {
            try {
                logger.waDiag(`[qr] event fired`, {
                    listenerSetupId,
                    clientInstanceId,
                    isReady: this.isReady,
                    isInitializing: this.isInitializing
                });

                // QR muncul padahal bot sudah ready = WhatsApp server force-invalidate session
                // (biasanya karena versi wwebjs/WhatsApp Web tidak kompatibel)
                if (this.isReady) {
                    logger.error('[DIAG] 🚨 QR received while bot was already READY — WhatsApp server force-invalidated the session!', {
                        listenerSetupId,
                        clientInstanceId,
                        possibleCause: 'wwebjs version mismatch with WhatsApp Web server'
                    });
                    // Reset state agar status bot akurat
                    this.isReady = false;
                    this.isInitializing = true;
                }

                this.latestQr = qr;
                this.qrUpdatedAt = new Date().toISOString();

                logger.info('QR Code received, generating...');
                
                // Display QR in terminal
                qrcode.generate(qr, { small: true });
                
                // Save QR code as image file
                await this.saveQRCode(qr);
                
                logger.info('QR Code generated. Please scan with WhatsApp mobile app.');
            } catch (error) {
                // Prevent unhandled promise rejection
                logger.logError(error, 'BotHandler.qr event handler');
            }
        });

        // Client ready
        this.client.on('ready', () => {
            this.isReady = true;
            this.isInitializing = false;
            this.clearQr();
            logger.success('WhatsApp bot is ready and connected!');
            
            // Log info tentang koneksi yang aktif
            try {
                if (this.client && this.client.info) {
                    logger.waDiag('WhatsApp client.info at ready', {
                        wid: this.client.info.wid,
                        platform: this.client.info.platform,
                        pushname: this.client.info.pushname
                    });
                }
            } catch (infoErr) {
                logger.waDiag('Could not read client.info at ready', { error: infoErr.message });
            }
            
            // Clean old logs on startup
            logger.cleanOldLogs();
        });

        // Authentication success
        this.client.on('authenticated', () => {
            this.clearQr();
            logger.waDiag(`[authenticated] event fired`, {
                listenerSetupId,
                clientInstanceId
            });
            logger.success('WhatsApp authentication successful');
        });

        // Authentication failure
        this.client.on('auth_failure', (msg) => {
            logger.waDiag(`[auth_failure] event fired`, {
                listenerSetupId,
                clientInstanceId,
                message: msg
            });
            this.isInitializing = false;
            this.clearQr();
            logger.error('WhatsApp authentication failed', { message: msg });
        });

        // Client disconnected
        this.client.on('disconnected', (reason) => {
            logger.waDiag(`[disconnected] event fired`, {
                listenerSetupId,
                clientInstanceId,
                reason,
                wasReady: this.isReady
            });
            this.isReady = false;
            this.isInitializing = false;
            this.clearQr();
            logger.warn('WhatsApp client disconnected', { reason });
        });

        // State change (tambahan untuk track semua perubahan state WA)
        this.client.on('change_state', (state) => {
            logger.waDiag(`[change_state] event fired`, {
                listenerSetupId,
                clientInstanceId,
                state
            });
        });

        // Incoming messages
        this.client.on('message', async (message) => {
            try {
                console.log('🔔 Message received event fired:', {
                    from: message.from,
                    body: message.body,
                    fromMe: message.fromMe,
                    hasMedia: !!message.hasMedia
                });
                await this.handleIncomingMessage(message);
            } catch (error) {
                // Prevent unhandled promise rejection that causes WhatsApp logout
                logger.logError(error, 'BotHandler.message event handler');
            }
        });

        // Message creation (for logging outgoing messages)
        this.client.on('message_create', async (message) => {
            try {
                if (message.fromMe) {
                    logger.logMessage(message.to, message.body, 'outgoing');
                    await this.recordAdminPhoneMessage(message);
                }
            } catch (error) {
                // Prevent unhandled promise rejection
                logger.logError(error, 'BotHandler.message_create event handler');
            }
        });
    }

    /**
     * Handle incoming WhatsApp messages
     * @param {Object} message - WhatsApp message object
     */
    async handleIncomingMessage(message) {
        try {
            logger.info('📥 Processing incoming message:', {
                from: message.from,
                body: message.body,
                fromMe: message.fromMe,
                isGroup: message.from.includes('@g.us')
            });
            
            // Skip messages from groups, status updates, or from bot itself
            if (message.from.includes('@g.us') || message.from.includes('status') || message.fromMe) {
                logger.info('⏭️ Skipping message (group/status/self)');
                return;
            }

            // Abaikan pesan sistem WhatsApp (enkripsi, notifikasi grup, dll)
            if (SYSTEM_MESSAGE_TYPES.includes(message.type)) {
                logger.info('⏭️ Skipping system message', { type: message.type });
                return;
            }

            const userId = message.from;
            const isTextMessage = message.type === 'chat' && !message.hasMedia;
            // User ketik di WhatsApp: "Jam buka berapa?"
            const messageBody = (message.body || '').trim();

            // Identitas pelanggan: nomor HP, nama kontak, nama profil WhatsApp
            const contactInfo = await this.getContactInfo(message);
            logger.info('👤 Customer identity', { waId: userId, ...contactInfo });

            // Log incoming message
            logger.logMessage(userId, messageBody || `[${message.type}]`, 'incoming');

            // Simpan percakapan + pesan pelanggan ke DB
            const conversation = await this.safeDb('upsertConversation', () =>
                conversationService.upsertConversation({ waId: userId, ...contactInfo })
            );

            let userMessageId = null;
            if (conversation) {
                userMessageId = await this.safeDb('saveUserMessage', () =>
                    conversationService.saveMessage({
                        conversationId: conversation.id,
                        waMessageId: this.getMessageId(message),
                        sender: 'USER',
                        content: isTextMessage ? messageBody : `[Pesan non-teks: ${message.type}]${messageBody ? ' ' + messageBody : ''}`
                    })
                );
            }

            // Mode HUMAN: bot diam total untuk pelanggan ini (pesan tetap tersimpan di DB)
            if (conversation && conversation.mode === 'HUMAN') {
                logger.info('🧑 Conversation in HUMAN mode, bot stays silent', { userId });
                return;
            }

            // Rate limit check untuk menghindari spam chat dalam 2 detik
            if (this.isRateLimited(userId)) {
                logger.warn('Rate limit exceeded', { userId, message: messageBody });
                return;
            }

            // Update rate limit cek spam di pesan berikutnya
            this.messageQueue.set(userId, Date.now());

            // Bot hanya melayani teks: gambar, video, audio, dokumen, dll ditolak sopan
            if (!isTextMessage) {
                await this.replyAndSave(userId, conversation, TEXT_ONLY_REPLY);
                return;
            }

            // Skip empty messages
            if (!messageBody) {
                return;
            }

            // durasi typing untuk memberi tahu user bahwa bot sedang mengetik
            await this.client.sendSeen(userId);
            await this.simulateTyping(userId);

            // Riwayat percakapan terakhir (tanpa pesan saat ini) agar AI paham konteks
            const historyLimit = Number(process.env.HISTORY_MESSAGE_LIMIT) || 6;
            const history = (conversation && userMessageId)
                ? (await this.safeDb('getRecentHistory', () =>
                    conversationService.getRecentHistory(conversation.id, historyLimit, userMessageId)) || [])
                : [];

            // Agent: AI memutuskan tool mana yang dipanggil (cek_barang / cari_info_perusahaan / handoff_ke_admin)
            const startTime = Date.now();
            const agentResponse = await agentEngine.processQuery(messageBody, {
                history,
                context: { conversationId: conversation?.id || null, triggerMessageId: userMessageId }
            });
            const processingTime = Date.now() - startTime;

            // Log bot response
            logger.logBotResponse(messageBody, agentResponse.answer, agentResponse.hasContext, processingTime);

            // Send response + simpan ke DB
            await this.replyAndSave(userId, conversation, agentResponse.answer, {
                hasContext: agentResponse.hasContext,
                processingTimeMs: processingTime,
                toolCalls: agentResponse.toolCalls
            });

        } catch (error) {
            logger.logError(error, 'BotHandler.handleIncomingMessage');
            
            // Send error message to user
            try {
                const errorMessage = 'Maaf, terjadi kesalahan sistem. Mohon coba lagi dalam beberapa saat. 🙏';
                await this.sendMessage(message.from, errorMessage);
            } catch (sendError) {
                logger.logError(sendError, 'BotHandler.sendErrorMessage');
            }
        }
    }

    /**
     * Ambil ID unik pesan WhatsApp. Jika _serialized tidak tersedia,
     * susun dari fromMe/remote/id (konsisten untuk pesan yang sama).
     * @param {Object} msg - Pesan whatsapp-web.js
     * @returns {string|null}
     */
    getMessageId(msg) {
        const id = msg?.id;
        if (!id) {
            return null;
        }
        if (id._serialized) {
            return id._serialized;
        }

        // Versi WhatsApp Web terbaru menyembunyikan _serialized (diganti nama internal),
        // jadi ID disusun sendiri dengan format yang sama
        if (id.id) {
            const remote = typeof id.remote === 'string'
                ? id.remote
                : (id.remote?._serialized || (id.remote?.user ? `${id.remote.user}@${id.remote.server}` : ''));
            return `${id.fromMe ? 'true' : 'false'}_${remote}_${id.id}`;
        }
        return null;
    }

    /**
     * Ambil nomor HP, nama kontak (di HP admin) dan nama profil WhatsApp pelanggan
     * @param {Object} message - WhatsApp message object
     * @returns {Promise<Object>} { phoneNumber, contactName, pushName }
     */
    async getContactInfo(message) {
        let contact = null;
        try {
            contact = await message.getContact();
        } catch (error) {
            logger.warn('Failed to get contact info', { error: error.message });
        }

        return {
            phoneNumber: await this.resolvePhoneNumber(message.from, contact),
            contactName: contact?.name || null,
            pushName: contact?.pushname || message._data?.notifyName || null
        };
    }

    /**
     * Ambil nomor HP asli pelanggan.
     * Untuk akun @lid, contact.number hanya berisi angka LID sehingga nomor
     * asli harus dipetakan lewat getContactLidAndPhone.
     * @param {string} waId - message.from
     * @param {Object|null} contact - Contact whatsapp-web.js
     * @returns {Promise<string|null>} Nomor format lokal (08xxx) atau null jika tidak ditemukan
     */
    async resolvePhoneNumber(waId, contact) {
        let digits = null;

        if (waId.endsWith('@lid')) {
            try {
                const [result] = await this.client.getContactLidAndPhone([waId]);
                digits = result?.pn ? result.pn.split('@')[0] : null;
            } catch (error) {
                logger.warn('Failed to map LID to phone number', { waId, error: error.message });
            }
        } else {
            digits = contact?.number || waId.split('@')[0];
        }

        if (!digits) {
            return null;
        }

        // 6281280630202 -> 081280630202
        return digits.startsWith('62') ? `0${digits.slice(2)}` : digits;
    }

    /**
     * Jalankan operasi DB tanpa menghentikan alur bot jika DB bermasalah
     * @param {string} label - Nama operasi untuk log
     * @param {Function} fn - Fungsi async operasi DB
     * @returns {Promise<*>} Hasil fn, atau null jika gagal
     */
    async safeDb(label, fn) {
        try {
            return await fn();
        } catch (error) {
            logger.error(`DB error (${label})`, { error: error.message });
            return null;
        }
    }

    /**
     * Kirim balasan bot ke pelanggan lalu simpan sebagai pesan AI
     * @param {string} userId - WhatsApp ID pelanggan
     * @param {Object|null} conversation - Baris wa_conversations
     * @param {string} text - Isi balasan
     * @param {Object} meta - { hasContext, processingTimeMs, toolCalls }
     */
    async replyAndSave(userId, conversation, text, meta = {}) {
        const sent = await this.sendMessage(userId, text);

        if (conversation) {
            const aiMessageId = await this.safeDb('saveAiMessage', () =>
                conversationService.saveMessage({
                    conversationId: conversation.id,
                    waMessageId: this.getMessageId(sent),
                    sender: 'AI',
                    content: text,
                    hasContext: meta.hasContext ?? null,
                    processingTimeMs: meta.processingTimeMs ?? null
                })
            );

            if (aiMessageId && meta.toolCalls?.length) {
                await this.safeDb('saveToolCalls', () =>
                    conversationService.saveToolCalls(aiMessageId, meta.toolCalls)
                );
            }
        }
    }

    /**
     * Catat pesan yang admin ketik langsung dari HP (bukan dari bot/API) sebagai sender ADMIN
     * @param {Object} message - WhatsApp message object (fromMe)
     */
    async recordAdminPhoneMessage(message) {
        const target = message.to || '';
        if (target.includes('@g.us') || target.includes('status') || SYSTEM_MESSAGE_TYPES.includes(message.type)) {
            return;
        }

        const messageId = this.getMessageId(message);

        // Beri waktu agar pesan yang dikirim bot/API sempat tercatat di botSentIds
        await new Promise(resolve => setTimeout(resolve, 1500));

        if (messageId && this.botSentIds.has(messageId)) {
            this.botSentIds.delete(messageId);
            return;
        }

        const textKey = `${target}|${(message.body || '').trim()}`;
        if (this.botSentTexts.has(textKey)) {
            this.botSentTexts.delete(textKey);
            return;
        }

        const content = message.type === 'chat'
            ? (message.body || '').trim()
            : `[Pesan non-teks: ${message.type}]`;
        if (!content) {
            return;
        }

        await this.safeDb('saveAdminPhoneMessage', async () => {
            const conversation = await conversationService.upsertConversation({ waId: target });
            await conversationService.saveMessage({
                conversationId: conversation.id,
                waMessageId: messageId,
                sender: 'ADMIN',
                content
            });
        });
    }

    /**
     * Kirim pesan dari admin dashboard, lalu simpan sebagai sender ADMIN
     * @param {string} to - WhatsApp ID tujuan
     * @param {string} text - Isi pesan
     * @param {number|null} adminId - ID admin di Laravel
     * @returns {Promise<Object>} Pesan WhatsApp yang terkirim
     */
    async sendAdminMessage(to, text, adminId = null) {
        const sent = await this.sendMessage(to, text);

        await this.safeDb('saveAdminMessage', async () => {
            const conversation = await conversationService.upsertConversation({ waId: to });
            await conversationService.saveMessage({
                conversationId: conversation.id,
                waMessageId: this.getMessageId(sent),
                sender: 'ADMIN',
                content: text,
                adminId
            });
        });

        return sent;
    }

    /**
     * Send message to WhatsApp user
     * @param {string} userId - User's WhatsApp ID
     * @param {string} message - Message to send
     * @returns {Promise<Object>} Pesan WhatsApp yang terkirim
     */
    async sendMessage(userId, message) {
        try {
            if (!this.isReady) {
                throw new Error('WhatsApp client is not ready');
            }

            const sent = await this.client.sendMessage(userId, message);

            // Tandai sebagai pesan bot/API agar tidak dianggap pesan admin dari HP
            const sentId = this.getMessageId(sent);
            if (sentId) {
                this.botSentIds.add(sentId);
                setTimeout(() => this.botSentIds.delete(sentId), 60000);
            }
            const textKey = `${userId}|${String(message).trim()}`;
            this.botSentTexts.add(textKey);
            setTimeout(() => this.botSentTexts.delete(textKey), 60000);

            logger.info('Message sent successfully', { userId, messageLength: message.length });
            return sent;

        } catch (error) {
            logger.logError(error, 'BotHandler.sendMessage');
            throw error;
        }
    }

    /**
     * Simulate typing indicator
     * @param {string} userId - User's WhatsApp ID
     * @param {number} duration - Typing duration in milliseconds
     */
    async simulateTyping(userId, duration = 1000) {
        try {
            // Calculate typing duration based on message length (simulate realistic typing)
            const typingDuration = Math.min(Math.max(duration, 500), 3000);
            
            await new Promise(resolve => setTimeout(resolve, typingDuration));
        } catch (error) {
            logger.logError(error, 'BotHandler.simulateTyping');
        }
    }

    /**
     * Check if user is rate limited
     * @param {string} userId - User's WhatsApp ID
     * @returns {boolean} True if rate limited
     */
    isRateLimited(userId) {
        const lastMessage = this.messageQueue.get(userId);
        if (!lastMessage) {
            return false;
        }

        return (Date.now() - lastMessage) < this.rateLimitWindow;
    }

    /**
     * Save QR code as image file with date-based folder structure
     * @param {string} qrData - QR code data
     */
    async saveQRCode(qrData) {
        try {
            const now = new Date();
            const year = now.getFullYear();
            const month = String(now.getMonth() + 1).padStart(2, '0');
            const day = String(now.getDate()).padStart(2, '0');
            const timestamp = now.toISOString().replace(/[:.]/g, '-').split('T')[1].split('.')[0];
            
            const qrDir = path.join(this.qrStoragePath, String(year), month, day);
            const qrFileName = `qr-${timestamp}.png`;
            const qrFilePath = path.join(qrDir, qrFileName);

            // Ensure directory exists
            await fs.ensureDir(qrDir);

            // Generate QR code as PNG image
            const qrImageBuffer = qrImage.image(qrData, { type: 'png', size: 10 });
            
            // Write to file
            const writeStream = fs.createWriteStream(qrFilePath);
            qrImageBuffer.pipe(writeStream);

            await new Promise((resolve, reject) => {
                writeStream.on('finish', resolve);
                writeStream.on('error', reject);
            });

            logger.success('QR code saved as PNG image', { 
                path: qrFilePath,
                directory: qrDir,
                format: 'PNG'
            });

        } catch (error) {
            logger.logError(error, 'BotHandler.saveQRCode');
        }
    }

    /**
     * Ensure required directories exist
     */
    async ensureDirectories() {
        try {
            // 1. Buat folder untuk QR codes
            await fs.ensureDir(this.qrStoragePath);

            // 2. Buat folder untuk WhatsApp session
            await fs.ensureDir(this.sessionPath);

            // 3. Buat folder untuk logs
            await fs.ensureDir('./logs');
            
            logger.info('Storage directories ensured');
        } catch (error) {
            logger.logError(error, 'BotHandler.ensureDirectories');
            throw error;
        }
    }

    /**
     * Hapus QR yang tersimpan (sudah di-scan, gagal, atau bot dimatikan)
     */
    clearQr() {
        this.latestQr = null;
        this.qrUpdatedAt = null;
    }

    /**
     * Status koneksi bot untuk dashboard
     * @returns {string} READY | WAITING_QR_SCAN | INITIALIZING | STOPPED
     */
    getConnectionState() {
        if (this.isReady) {
            return 'READY';
        }
        if (this.isInitializing) {
            return this.latestQr ? 'WAITING_QR_SCAN' : 'INITIALIZING';
        }
        return 'STOPPED';
    }

    /**
     * Data QR dan status bot untuk modul scan di dashboard
     * @returns {Object} { state, qr (data URL PNG atau null), qr_updated_at, account }
     */
    getQrInfo() {
        const state = this.getConnectionState();

        let qr = null;
        if (state === 'WAITING_QR_SCAN') {
            const png = qrImage.imageSync(this.latestQr, { type: 'png', size: 10, margin: 2 });
            qr = `data:image/png;base64,${png.toString('base64')}`;
        }

        const info = this.client?.info;
        return {
            state,
            qr,
            qr_updated_at: qr ? this.qrUpdatedAt : null,
            account: state === 'READY' && info
                ? { number: info.wid?.user || null, name: info.pushname || null }
                : null
        };
    }

    /**
     * Get bot status
     * @returns {Object} Bot status information
     */
    getStatus() {
        return {
            state: this.getConnectionState(),
            isReady: this.isReady,
            isInitializing: this.isInitializing,
            isConnected: this.client ? this.client.info : null,
            activeUsers: this.messageQueue.size,
            uptime: process.uptime(),
            diag: {
                initCallCount: this._initCallCount,
                listenerSetupCount: this._listenerSetupCount,
                clientInstanceCount: this._clientInstanceCount
            }
        };
    }

    /**
     * Gracefully shutdown the bot
     */
    async shutdown() {
        try {
            logger.info('Shutting down WhatsApp bot...');
            logger.waDiag('shutdown() called', {
                isReady: this.isReady,
                isInitializing: this.isInitializing,
                initCallCount: this._initCallCount,
                listenerSetupCount: this._listenerSetupCount,
                clientInstanceCount: this._clientInstanceCount
            });
            
            if (this.client) {
                await this.client.destroy();
            }

            this.isReady = false;
            this.isInitializing = false;
            this.clearQr();
            logger.success('WhatsApp bot shutdown complete');
            
        } catch (error) {
            logger.logError(error, 'BotHandler.shutdown');
        }
    }

    /**
     * Send broadcast message to multiple users
     * @param {Array} userIds - Array of user WhatsApp IDs
     * @param {string} message - Message to broadcast
     */
    async broadcast(userIds, message) {
        const results = [];
        
        for (const userId of userIds) {
            try {
                await this.sendMessage(userId, message);
                results.push({ userId, success: true });
                
                // Add delay between messages to avoid rate limiting
                await new Promise(resolve => setTimeout(resolve, 1000));
                
            } catch (error) {
                logger.logError(error, `BotHandler.broadcast to ${userId}`);
                results.push({ userId, success: false, error: error.message });
            }
        }
        
        return results;
    }
}

module.exports = new BotHandler();
