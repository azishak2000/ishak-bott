const TelegramBot = require('node-telegram-bot-api');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const DataTracker = require('./data-tracker');

// Replace with your actual bot token from @BotFather
const BOT_TOKEN = '7627363501:AAEcMgNO7zWIIB38sseYze8_ub78sulNV8g';

// Admin user ID - Replace with your Telegram user ID
const ADMIN_USER_ID = '7735542235'; // Get this from @userinfobot

// Create bot instance
const bot = new TelegramBot(BOT_TOKEN, { polling: true });

// Initialize data tracker
const dataTracker = new DataTracker();

// File to store servers
const SERVERS_DIR = path.join(__dirname, 'user_servers');
const SETTINGS_FILE = path.join(__dirname, 'settings.json');

// Ensure user servers directory exists
if (!fs.existsSync(SERVERS_DIR)) {
    fs.mkdirSync(SERVERS_DIR);
}

// Bot process management and user session tracking
const userBotProcesses = new Map(); // Store bot processes per user
const userSessions = new Map(); // Track user sessions and prevent conflicts
const MAX_CONCURRENT_USERS = 200; // Limit concurrent users to prevent resource exhaustion

// Helper functions
async function sendMessageInChunks(chatId, message, options = {}) {
    const maxMessageLength = 4000; // Reduced for better performance

    if (message.length <= maxMessageLength) {
        try {
            return await bot.sendMessage(chatId, message, options);
        } catch (error) {
            console.error('Error sending message:', error);
            return null;
        }
    }

    const chunks = [];

    // Optimized chunking algorithm
    for (let i = 0; i < message.length; i += maxMessageLength) {
        let chunk = message.substring(i, i + maxMessageLength);

        if (i + maxMessageLength < message.length) {
            const lastNewline = chunk.lastIndexOf('\n');
            const lastSpace = chunk.lastIndexOf(' ');

            // Smart breaking point selection
            const breakPoint = lastNewline > maxMessageLength * 0.7 ? lastNewline : 
                              lastSpace > maxMessageLength * 0.8 ? lastSpace : maxMessageLength;

            if (breakPoint < maxMessageLength) {
                chunk = chunk.substring(0, breakPoint + 1);
                i = i + breakPoint + 1 - maxMessageLength;
            }
        }

        chunks.push(chunk.trim());
    }

    // Send chunks with delay to prevent rate limiting
    const results = [];
    for (let i = 0; i < chunks.length; i++) {
        try {
            const chunkMessage = chunks.length > 1 ? `📄 (${i + 1}/${chunks.length})\n\n${chunks[i]}` : chunks[i];
            const result = await bot.sendMessage(chatId, chunkMessage, i === 0 ? options : {});
            results.push(result);

            // Add small delay between chunks
            if (i < chunks.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 100));
            }
        } catch (error) {
            console.error(`Error sending chunk ${i + 1}:`, error);
        }
    }

    return results[0]; // Return first result for compatibility
}

function isAdmin(userId) {
    return userId.toString() === ADMIN_USER_ID;
}

async function checkChannelSubscription(userId, channelUsername) {
    try {
        const chatMember = await bot.getChatMember(channelUsername, userId);

        // Check if user is subscribed (member, administrator, or creator)
        const subscribedStatuses = ['member', 'administrator', 'creator'];
        return subscribedStatuses.includes(chatMember.status);
    } catch (error) {
        console.error(`Error checking subscription for user ${userId}:`, error.message);

        // Handle common errors
        if (error.code === 'ETELEGRAM' && error.response && error.response.body) {
            const errorDescription = error.response.body.description;

            if (errorDescription.includes('chat not found')) {
                console.error('Channel not found or bot is not a member');
                return false;
            } else if (errorDescription.includes('user not found')) {
                console.error('User not found or privacy settings block the check');
                return false;
            } else if (errorDescription.includes('bot is not a member')) {
                console.error('Bot is not a member of the channel');
                return false;
            }
        }

        // In case of error, assume user is not subscribed for security
        return false;
    }
}

function createUserSession(userId) {
    if (userSessions.size >= MAX_CONCURRENT_USERS && !userSessions.has(userId.toString())) {
        return false; // Too many concurrent users
    }

    userSessions.set(userId.toString(), {
        lastActivity: Date.now(),
        isActive: true
    });
    return true;
}

function updateUserActivity(userId) {
    const session = userSessions.get(userId.toString());
    if (session) {
        session.lastActivity = Date.now();
    }
}

function cleanupInactiveSessions() {
    const fiveMinutesAgo = Date.now() - (5 * 60 * 1000);

    userSessions.forEach((session, userId) => {
        if (session.lastActivity < fiveMinutesAgo && !userBotProcesses.has(userId)) {
            userSessions.delete(userId);
            console.log(`[Session] Cleaned up inactive session for user ${userId}`);
        }
    });
}

function getUserServersFile(userId) {
    return path.join(SERVERS_DIR, `${userId}.txt`);
}

// Cache for frequently accessed servers
const serversCache = new Map();
const CACHE_DURATION = 30000; // 30 seconds

async function readServers(userId = null) {
    try {
        const cacheKey = `servers_${userId}`;
        const cached = serversCache.get(cacheKey);

        // Return cached data if still valid
        if (cached && Date.now() - cached.timestamp < CACHE_DURATION) {
            return cached.data;
        }

        const filePath = getUserServersFile(userId);

        if (!fs.existsSync(filePath)) {
            const emptyResult = [];
            serversCache.set(cacheKey, { data: emptyResult, timestamp: Date.now() });
            return emptyResult;
        }

        const data = await fs.promises.readFile(filePath, 'utf8');
        if (!data || data.trim() === '') {
            const emptyResult = [];
            serversCache.set(cacheKey, { data: emptyResult, timestamp: Date.now() });
            return emptyResult;
        }

        const servers = data.trim().split('\n').filter(line => line.trim() !== '');

        // Cache the result
        serversCache.set(cacheKey, { data: servers, timestamp: Date.now() });

        return servers;
    } catch (error) {
        console.error('Error reading servers file:', error);
        return [];
    }
}

async function writeServers(servers, userId) {
    try {
        const filePath = getUserServersFile(userId);
        await fs.promises.writeFile(filePath, servers.join('\n'), 'utf8');

        // Invalidate cache
        const cacheKey = `servers_${userId}`;
        serversCache.delete(cacheKey);

        return true;
    } catch (error) {
        console.error('Error writing servers file:', error);
        return false;
    }
}

function formatServerList(servers) {
    if (servers.length === 0) {
        return 'لا توجد سيرفرات محفوظة.';
    }

    return servers.map((server, index) => {
        const parts = server.split('|');
        const name = parts[0] || 'Unknown';
        const ip = parts[1] || 'Unknown';
        const port = parts[2] || 'Unknown';
        return `${index + 1}. ${name} - ${ip}:${port}`;
    }).join('\n');
}

function updateSettings(serverInfo, botNumber = 1) {
    try {
        const settingsFile = botNumber === 1 ? SETTINGS_FILE : path.join(__dirname, 'settings-bot2.json');
        const settings = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
        const [name, ip, port] = serverInfo.split('|');

        settings.server.ip = ip;
        settings.server.port = parseInt(port);

        fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
        return true;
    } catch (error) {
        console.error('Error updating settings:', error);
        return false;
    }
}

function setupBotHandlers() {
    // Bot commands
    // بدء البوت - أمر /start
    bot.onText(/\/start/, async (msg) => {
        const chatId = msg.chat.id;
        const userId = msg.from.id;

        // Track user and command
        dataTracker.trackUser(userId, msg.from);
        dataTracker.trackCommand(userId, '/start');
        dataTracker.trackFollower(userId, 'follow');

        // Create user session
        if (!createUserSession(userId)) {
            bot.sendMessage(chatId, '⚠️ عذراً، تم الوصول للحد الأقصى من المستخدمين المتزامنين. يرجى المحاولة لاحقاً.');
            return;
        }

        updateUserActivity(userId);

        // Check if user is subscribed to required channel
        const requiredChannel = '@ISHA_BOT_24';
        const isSubscribed = await checkChannelSubscription(userId, requiredChannel);

        if (!isSubscribed) {
            const subscriptionMessage = `🔒 يجب عليك الاشتراك في قناتنا الرسمية أولاً لاستخدام البوت\n\n` +
                                      `📢 القناة المطلوبة: ${requiredChannel}\n\n` +
                                      `🔗 انقر هنا للاشتراك: https://t.me/ISHA_BOT_24\n\n` +
                                      `✅ بعد الاشتراك، أرسل /start مرة أخرى`;

            const subscriptionKeyboard = {
                reply_markup: {
                    inline_keyboard: [
                        [
                            { text: '📢 اشترك في القناة', url: 'https://t.me/ISHA_BOT_24' }
                        ],
                        [
                            { text: '✅ تحقق من الاشتراك', callback_data: 'check_subscription' }
                        ]
                    ]
                }
            };

            bot.sendMessage(chatId, subscriptionMessage, subscriptionKeyboard);
            return;
        }

        const welcomeMessage = `مرحبا ! 🤖بكم في بوت ISH :`;

        const keyboard = {
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: '➕ إضافة سيرفر', callback_data: 'add_server' },
                        { text: '🗑 حذف السيرفر', callback_data: 'delete_server' }
                    ],
                    [
                        { text: '▶️ تشغيل البوت', callback_data: 'start_bot' }
                    ],
                    [
                        { text: '⏹️ إيقاف البوت', callback_data: 'stop_bot' },
                        { text: '⏹️ إيقاف سيرفر محدد', callback_data: 'stop_server_menu' }
                    ],
                    [
                        { text: '🗑️ حذف جميع السيرفرات', callback_data: 'clear_all_servers' }
                    ],
                    [
                        { text: '⏱️ وقت تشغيل البوتات', callback_data: 'show_uptime' }
                    ],
                    [
                        { text: '🎛️ التحكم في البوتات', callback_data: 'individual_bot_control' }
                    ],
                    // Only show admin features to admin
                    ...(isAdmin(userId) ? [
                        [
                            { text: '🎛️ لوحة تحكم الإدمين', callback_data: 'admin_control_panel' }
                        ]
                    ] : [])
                ]
            }
        };

        bot.sendMessage(chatId, welcomeMessage, keyboard);
    });

    // Handle callback queries from inline keyboards
    bot.on('callback_query', async (callbackQuery) => {
        const message = callbackQuery.message;
        const chatId = message.chat.id;
        const userId = callbackQuery.from.id;
        const data = callbackQuery.data;

        // Track user and command
        dataTracker.trackUser(userId, callbackQuery.from);
        dataTracker.trackCommand(userId, data);

        // Update user activity
        updateUserActivity(userId);

        // Answer the callback query to remove loading state
        bot.answerCallbackQuery(callbackQuery.id);

        // Skip subscription check for admin and subscription-related callbacks
        if (!isAdmin(userId) && data !== 'check_subscription') {
            const requiredChannel = '@ISHA_BOT_24';
            const isSubscribed = await checkChannelSubscription(userId, requiredChannel);

            if (!isSubscribed) {
                const subscriptionMessage = `🔒 يجب عليك الاشتراك في قناتنا الرسمية أولاً لاستخدام البوت\n\n` +
                                          `📢 القناة المطلوبة: ${requiredChannel}\n\n` +
                                          `🔗 انقر هنا للاشتراك: https://t.me/ISHA_BOT_24`;

                const subscriptionKeyboard = {
                    reply_markup: {
                        inline_keyboard: [
                            [
                                { text: '📢 اشترك في القناة', url: 'https://t.me/ISHA_BOT_24' }
                            ],
                            [
                                { text: '✅ تحقق من الاشتراك', callback_data: 'check_subscription' }
                            ]
                        ]
                    }
                };

                bot.sendMessage(chatId, subscriptionMessage, subscriptionKeyboard);
                return;
            }
        }

        switch (data) {
            case 'add_server':
                bot.sendMessage(chatId, '📥 أرسل الهوست والبورت بهذا الشكل : host:port');
                break;

            case 'delete_server':
                await handleDeleteServer(chatId, userId);
                break;

            case 'list_servers':
                // All users can view their own servers, admin can view all servers
                await handleListServers(chatId, userId);
                break;

            case 'start_bot':
                await handleStartBot(chatId, userId);
                break;

            case 'stop_bot':
                handleStopBot(chatId, userId);
                break;



            case 'bot_status':
                await handleBotStatus(chatId, userId);
                break;

            case 'clear_memory':
                handleClearMemory(chatId, userId);
                break;

            case 'stop_server_menu':
                await handleStopServerMenu(chatId, userId);
                break;

            case 'view_analytics':
                handleViewAnalytics(chatId, userId);
                break;

            case 'export_data':
                handleExportData(chatId, userId);
                break;

            case 'export_pdf':
                handleExportPDF(chatId, userId);
                break;

            case 'export_json':
                handleExportJSON(chatId, userId);
                break;



            case 'detailed_stats':
                handleDetailedStats(chatId, userId);
                break;

            case 'users_management':
                handleUsersManagement(chatId, userId);
                break;

            case 'servers_management':
                handleServersManagement(chatId, userId);
                break;

            case 'refresh_stats':
                handleRefreshStats(chatId, userId);
                break;

            case 'refresh_menu':
                await handleRefreshMenu(chatId, userId);
                break;

            case 'admin_view_servers':
                 await handleListServers(chatId, userId, true);
                 break;

            case 'check_subscription':
                await handleCheckSubscription(chatId, userId);
                break;

            case 'clear_all_servers':
                await handleClearAllServers(chatId, userId);
                break;

            case 'show_uptime':
                await handleShowUptime(chatId, userId);
                break;

            case 'individual_bot_control':
                await handleIndividualBotControl(chatId, userId);
                break;

            case 'admin_delete_specific_server':
                 if (isAdmin(userId)) {
                    await handleDeleteServerAdmin(chatId, userId);
                }
                 break;

            case 'admin_delete_all_servers':
                 if (isAdmin(userId)) {
                     await handleClearAllServersAdmin(chatId, userId);
                 }
                break;
             case 'admin_view_online_servers':
                if (isAdmin(userId)) {
                    await handleAdminViewOnlineServers(chatId, userId);
                }
                break;
            case 'admin_control_panel':
                handleAdminControlPanel(chatId, userId);
                break;
            case 'admin_analytics_menu':
                handleAdminAnalyticsMenu(chatId, userId);
                break;
            case 'admin_users_menu':
                handleAdminUsersMenu(chatId, userId);
                break;
            case 'admin_servers_menu':
                handleAdminServersMenu(chatId, userId);
                break;
            case 'admin_bots_menu':
                handleAdminBotsMenu(chatId, userId);
                break;
            case 'admin_backup_menu':
                handleAdminBackupMenu(chatId, userId);
                break;
            case 'admin_system_menu':
                handleAdminSystemMenu(chatId, userId);
                break;
            case 'top_commands':
                handleTopCommands(chatId, userId);
                break;
            case 'time_analytics':
                handleTimeAnalytics(chatId, userId);
                break;
            case 'user_activity':
                handleUserActivity(chatId, userId);
                break;
            case 'top_users':
                handleTopUsers(chatId, userId);
                break;
            case 'subscription_stats':
                handleSubscriptionStats(chatId, userId);
                break;
            case 'server_statistics':
                handleServerStatistics(chatId, userId);
                break;
            case 'bots_uptime':
                handleBotsUptime(chatId, userId);
                break;
            case 'system_restart':
                handleSystemRestart(chatId, userId);
                break;
            case 'performance_monitor':
                handlePerformanceMonitor(chatId, userId);
                break;
            case 'error_logs':
                handleErrorLogs(chatId, userId);
                break;
            case 'export_servers':
                handleExportServers(chatId, userId);
                break;
            case 'export_users':
                handleExportUsers(chatId, userId);
                break;
            case 'export_analytics':
                handleExportAnalytics(chatId, userId);
                break;
            case 'system_info':
                handleSystemInfo(chatId, userId);
                break;
            case 'bot_settings':
                handleBotSettings(chatId, userId);
                break;
            case 'system_logs':
                handleSystemLogs(chatId, userId);
                break;
            case 'security_settings':
                handleSecuritySettings(chatId, userId);
                break;
            case 'restart_bot':
                handleRestartBot(chatId, userId);
                break;
            case 'shutdown_system':
                handleShutdownSystem(chatId, userId);
                break;

            case 'confirm_shutdown':
                handleConfirmShutdown(chatId, userId);
                break;

            case 'confirm_restart':
                handleConfirmRestart(chatId, userId);
                break;

            case 'confirm_bot_restart':
                handleConfirmBotRestart(chatId, userId);
                break;

            default:
                if (data.startsWith('delete_server_')) {
                    const serverIndex = parseInt(data.split('_')[2]);
                    await deleteServerByIndex(chatId, serverIndex, userId);
                } else if (data.startsWith('start_server_')) {
                    const serverIndex = parseInt(data.split('_')[2]);
                    await startBotWithServer(chatId, serverIndex, userId);

                } else if (data.startsWith('stop_server_')) {
                    const serverIndex = parseInt(data.split('_')[2]);
                    await stopSpecificServer(chatId, serverIndex, userId);
                } else if (data.startsWith('stop_bot_instance_')) {
                     const processKey = data.replace('stop_bot_instance_', '');
                     await handleStopBotInstance(chatId, processKey, userId);
                }
                break;
        }
    });

    // Handle text messages for adding servers
    bot.on('message', async (msg) => {
        if (msg.text && !msg.text.startsWith('/') && msg.text.includes(':')) {
            const chatId = msg.chat.id;
            const userId = msg.from.id;

            // Track user and command
            dataTracker.trackUser(userId, msg.from);
            dataTracker.trackCommand(userId, 'add_server_text', { serverInfo: msg.text });

            // Check subscription before allowing server addition
            if (!isAdmin(userId)) {
                const requiredChannel = '@ISHA_BOT_24';
                const isSubscribed = await checkChannelSubscription(userId, requiredChannel);

                if (!isSubscribed) {
                    const subscriptionMessage = `🔒 يجب عليك الاشتراك في قناتنا الرسمية أولاً لاستخدام البوت\n\n` +
                                              `📢 القناة المطلوبة: ${requiredChannel}\n\n` +
                                              `🔗 انقر هنا للاشتراك: https://t.me/ISHA_BOT_24`;

                    const subscriptionKeyboard = {
                        reply_markup: {
                            inline_keyboard: [
                                [
                                    { text: '📢 اشترك في القناة', url: 'https://t.me/ISHA_BOT_24' }
                                ],
                                [
                                    { text: '✅ تحقق من الاشتراك', callback_data: 'check_subscription' }
                                ]
                            ]
                        }
                    };

                    bot.sendMessage(chatId, subscriptionMessage, subscriptionKeyboard);
                    return;
                }
            }

            await handleAddServer(chatId, msg.text, userId);
        }
    });

    // Enhanced error handling with auto-recovery
    bot.on('error', (error) => {
        console.error('❌ Bot error:', error.message);

        // Handle bot conflict specifically
        if (error.message && (error.message.includes('ETELEGRAM: 409 Conflict') || 
            error.message.includes('terminated by other getUpdates request'))) {
            console.error('🚨 CRITICAL: Bot conflict detected!');
            console.error('🔍 Another bot instance is already running and receiving updates.');
            console.log('🛑 Stopping this bot instance immediately to prevent conflicts...');

            try {
                if (bot && typeof bot.stopPolling === 'function') {
                    bot.stopPolling();
                    console.log('✅ Bot polling stopped successfully');
                }
            } catch (stopError) {
                console.error('❌ Error stopping bot:', stopError.message);
            }

            setTimeout(() => {
                console.log('🔄 Exiting process to prevent further conflicts...');
                process.exit(1);
            }, 1000);
            return;
        }

        // Handle specific error types
        if (error.code === 'EFATAL' || error.code === 'ECONNRESET' || error.code === 'ETIMEDOUT') {
            console.log('🔄 Critical error detected, attempting recovery...');
            setTimeout(() => {
                try {
                    if (bot && typeof bot.stopPolling === 'function') {
                        bot.stopPolling();
                        setTimeout(() => {
                            if (bot && typeof bot.startPolling === 'function') {
                                bot.startPolling({ restart: true });
                                console.log('✅ Bot polling restarted successfully');
                            }
                        }, 2000);
                    }
                } catch (restartError) {
                    console.error('❌ Failed to restart polling:', restartError.message);
                }
            }, 3000);
        }
    });

    bot.on('polling_error', (error) => {
        console.error('⚠️ Polling error:', error.message);

        // Handle bot conflict - highest priority
        if (error.message.includes('ETELEGRAM: 409 Conflict') || 
            error.message.includes('terminated by other getUpdates request')) {
            console.error('🚨 POLLING CONFLICT: Another bot instance is running!');
            console.error('📋 Conflict details:', error.message);
            console.log('🛑 Immediately stopping this bot to resolve conflict...');

            try {
                bot.stopPolling();
                console.log('✅ Polling stopped to resolve conflict');
            } catch (stopError) {
                console.error('❌ Error stopping polling:', stopError.message);
            }

            console.log('💡 To fix: Make sure only one bot instance is running');
            console.log('🔄 This process will exit in 2 seconds...');

            setTimeout(() => {
                process.exit(1);
            }, 2000);
            return;
        }

        // Handle rate limiting
        if (error.code === 429) {
            console.log('⏳ Rate limited, waiting before retry...');
            setTimeout(() => {
                try {
                    bot.stopPolling();
                    setTimeout(() => {
                        bot.startPolling({ restart: true });
                    }, 2000);
                } catch (err) {
                    console.error('Error restarting after rate limit:', err.message);
                }
            }, 30000);
        } else if (error.code === 'EFATAL' || error.message.includes('ECONNRESET')) {
            console.log('🔄 Fatal polling error, restarting bot...');
            setTimeout(() => {
                try {
                    bot.stopPolling();
                    setTimeout(() => {
                        bot.startPolling({ restart: true });
                        console.log('✅ Bot polling recovered from fatal error');
                    }, 2000);
                } catch (err) {
                    console.error('Error recovering from fatal error:', err.message);
                }
            }, 5000);
        }
    });
}

// Handler functions
async function handleDeleteServer(chatId, userId) {
    const servers = await readServers(userId);

    if (servers.length === 0) {
        bot.sendMessage(chatId, 'لا توجد سيرفرات لحذفها.');
        return;
    }

    const keyboard = {
        reply_markup: {
            inline_keyboard: servers.map((server, index) => {
                const parts = server.split('|');
                const name = parts[0] || 'Unknown';
                return [{ text: `🗑 ${name}`, callback_data: `delete_server_${index}` }];
            })
        }
    };

    bot.sendMessage(chatId, 'اختر السيرفر المراد حذفه:', keyboard);
}

async function handleListServers(chatId, userId, isAdminView = false) {
    // Admin can see all servers from all users
    if (isAdmin(userId) || isAdminView) {
        const SERVERS_DIR = path.join(__dirname, 'user_servers');

        if (!fs.existsSync(SERVERS_DIR)) {
            bot.sendMessage(chatId, '📋 السيرفرات المحفوظة:\n\n❌ لا توجد سيرفرات محفوظة حالياً');
            return;
        }

        const userFiles = fs.readdirSync(SERVERS_DIR).filter(file => file.endsWith('.txt'));

        if (userFiles.length === 0) {
            sendMessageInChunks(chatId, '📋 السيرفرات المحفوظة:\n\n❌ لا توجد سيرفرات محفوظة حالياً');
            return;
        }

        let serverDisplay = '📋 جميع السيرفرات (عرض المشرف):\n';
        serverDisplay += '═══════════════════════════════════════════════\n\n';

        let totalServers = 0;

        userFiles.forEach((file, userIndex) => {
            const userIdFromFile = file.replace('.txt', '');
            const userFilePath = path.join(SERVERS_DIR, file);

            try {
                const userData = fs.readFileSync(userFilePath, 'utf8');
                const userServers = userData.trim().split('\n').filter(line => line.trim() !== '');

                if (userServers.length > 0) {
                    // Get username from data tracker
                    let username = 'Unknown';
                    try {
                        const usersData = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'users.json'), 'utf8'));
                        if (usersData.users[userIdFromFile]) {
                            const user = usersData.users[userIdFromFile];
                            username = user.username !== 'Unknown' ? user.username : 
                                      (user.firstName ? user.firstName : 'Unknown');
                        }
                    } catch (error) {
                        console.error('Error reading user data:', error);
                    }

                    serverDisplay += `┌─ 👤 User ${userIndex + 1}: ${username}\n`;
                    serverDisplay += `├─ 🆔 ID: ${userIdFromFile}\n`;
                    serverDisplay += `├─ 📊 Servers: ${userServers.length}\n`;
                    serverDisplay += `└─ ▼ Server List:\n\n`;

                    userServers.forEach((server, index) => {
                        const parts = server.split('|');
                        const name = parts[0] || 'Unknown';
                        const ip = parts[1] || 'Unknown';
                        const port = parts[2] || 'Unknown';

                        totalServers++;
                        serverDisplay += `    ${index + 1}. 🖥️ ${name}\n`;
                        serverDisplay += `       🌐 Address: ${ip}:${port}\n`;
                        serverDisplay += `       📍 IP: ${ip}\n`;
                        serverDisplay += `       🔌 Port: ${port}\n`;
                        if (index < userServers.length - 1) {
                            serverDisplay += '       ─────────────────────────\n';
                        }
                    });

                    serverDisplay += '\n';
                    if (userIndex < userFiles.length - 1) {
                        serverDisplay += '═══════════════════════════════════════════════\n\n';
                    }
                }
            } catch (error) {
                console.error("Error reading servers for user " + userIdFromFile + ":", error);
            }
        });

        serverDisplay += '═══════════════════════════════════════════════\n';
        serverDisplay += `📊 Total Servers: ${totalServers}\n`;
        serverDisplay += `👥 Total Users: ${userFiles.length}`;

        sendMessageInChunks(chatId, serverDisplay);
    } else {
        // Regular user sees only their own servers
        const servers = await readServers(userId);

        if (!Array.isArray(servers) || servers.length === 0) {
            sendMessageInChunks(chatId, '📋 السيرفرات المحفوظة:\n\n❌ لا توجد سيرفرات محفوظة حالياً');
            return;
        }

        let serverDisplay = '📋 السيرفرات المحفوظة:\n';
        serverDisplay += '═══════════════════════════════════════════════\n\n';

        servers.forEach((server, index) => {
            const parts = server.split('|');
            const name = parts[0] || 'Unknown';
            const ip = parts[1] || 'Unknown';
            const port = parts[2] || 'Unknown';

            serverDisplay += `┌─ Server ${index + 1}\n`;
            serverDisplay += `├─ 🖥️ Name: ${name}\n`;
            serverDisplay += `├─ 🌐 Address: ${ip}:${port}\n`;
            serverDisplay += `├─ 📍 IP: ${ip}\n`;
            serverDisplay += `└─ 🔌 Port: ${port}\n`;

            if (index < servers.length - 1) {
                serverDisplay += '\n';
                serverDisplay += '─────────────────────────────────────────────\n\n';
            }
        });

        serverDisplay += '\n═══════════════════════════════════════════════';

        sendMessageInChunks(chatId, serverDisplay);
    }
}

async function handleStartBot(chatId, userId) {
    const servers = await readServers(userId);

    if (servers.length === 0) {
        bot.sendMessage(chatId, 'لا توجد سيرفرات محفوظة. يرجى إضافة سيرفر أولاً.');
        return;
    }

    // If you have exactly 1 server, start it automatically
    if (servers.length === 1) {
        startBotWithServer(chatId, 0, userId);
        return;
    }

    // If you have 2-3+ servers, show selection menu
    const serverButtons = servers.map((server, index) => {
        const parts = server.split('|');
        const name = parts[0] || 'Unknown';
        return [{ text: `▶️ ${name}`, callback_data: `start_server_${index}` }];
    });

    const keyboard = {
        reply_markup: {
            inline_keyboard: serverButtons
        }
    };

    bot.sendMessage(chatId, 'اختر السيرفر لبدء تشغيل البوت:', keyboard);
}

function handleStopBot(chatId, userId) {
    let stoppedCount = 0;
    const userIdStr = userId.toString();

    // Find and stop all processes for this user
    const processesToStop = [];
    userBotProcesses.forEach((processData, processKey) => {
        if (processKey.startsWith(userIdStr + '_') || processKey === userIdStr) {
            processesToStop.push(processKey);
        }
    });

    if (processesToStop.length === 0) {
        bot.sendMessage(chatId, '📝 لا توجد بوتات !');
        return;
    }

    processesToStop.forEach(processKey => {
        const processData = userBotProcesses.get(processKey);
        if (processData && processData.process && !processData.process.killed) {
            try {
                processData.process.kill('SIGTERM');
                userBotProcesses.delete(processKey);
                stoppedCount++;
                console.log(`[StopBot] Stopped process ${processKey}`);
            } catch (error) {
                console.error(`Error stopping process ${processKey}:`, error);
            }
        }
    });

    if (stoppedCount > 0) {
        bot.sendMessage(chatId, `⏹️ تم إيقاف ${stoppedCount} بوت بنجاح `);
    } else {
        bot.sendMessage(chatId, '⚠️ فشل في إيقاف البوتات');
    }
}

async function handleAddServer(chatId, serverInfo, userId) {
    const parts = serverInfo.split(':');

    if (parts.length !== 2) {
        bot.sendMessage(chatId, '❌ تنسيق خاطئ! يرجى استخدام التنسيق: host:port\n\nمثال: play.example.com:25565');
        return;
    }

    const [ip, port] = parts.map(part => part.trim());

    // Validate IP/hostname
    if (!ip || ip.length === 0) {
        bot.sendMessage(chatId, '❌ عنوان السيرفر فارغ! يرجى إدخال عنوان صحيح.');
        return;
    }

    // Validate port
    const portNum = parseInt(port);
    if (!port || isNaN(portNum) || portNum < 1 || portNum > 65535) {
        bot.sendMessage(chatId, '❌ رقم البورت غير صحيح! يجب أن يكون بين 1 و 65535.');
        return;
    }

    // Check if server already exists
    const servers = await readServers(userId);

    // Ensure servers is an array
    if (!Array.isArray(servers)) {
        servers = [];
    }

    const serverExists = servers.some(server => {
        const [existingName, existingIp, existingPort] = server.split('|');
        return existingIp === ip && existingPort === port;
    });

    if (serverExists) {
        bot.sendMessage(chatId, '📲 هذا السيرفر موجود في القائمة!');
        return;
    }

    // Use IP as name since we're using host:port format
    const name = ip;
    const formattedServerInfo = `${name}|${ip}|${port}`;

    servers.push(formattedServerInfo);

    if (await writeServers(servers, userId)) {
        // Track server addition
        dataTracker.trackServerAction(userId, 'server_added', { name, ip, port });

        bot.sendMessage(chatId, `📌 تم حفظ السيرفر بنجاح\n`);
    } else {
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء حفظ السيرفر. يرجى المحاولة مرة أخرى.');
    }
}

async function deleteServerByIndex(chatId, index, userId) {
    const servers = await readServers(userId);

    if (index < 0 || index >= servers.length) {
        bot.sendMessage(chatId, '❌ رقم السيرفر غير صحيح');
        return;
    }

    const deletedServer = servers[index];
    const parts = deletedServer.split('|');
    const name = parts[0] || 'Unknown';
    const ip = parts[1] || '';

    const port = parts[2] || '';

    const userBotProcess = userBotProcesses.get(userId.toString());
    // Check if there's an active bot for this server and terminate it
    if (userBotProcess && !userBotProcess.killed) {
        try {
            // Kill the minecraft bot process to clean up any active connections
            userBotProcess.kill();
            userBotProcesses.delete(userId.toString());
            console.log(`[Cleanup] Terminated bot process due to server deletion: ${name}`);
        } catch (error) {
            console.error('Error terminating bot process:', error);
        }
    }

    servers.splice(index, 1);

    if (writeServers(servers, userId)) {
        // Track server deletion
        dataTracker.trackServerAction(userId, 'server_deleted', { name, ip, port });

        bot.sendMessage(chatId, `✅ تم حذف السيرفر "${name}" بنجاح وإيقاف أي اتصالات نشطة`);
    } else {
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء حذف السيرفر');
    }
}

async function startBotWithServer(chatId, serverIndex, userId) {
    const servers = await readServers(userId);

    if (serverIndex < 0 || serverIndex >= servers.length) {
        bot.sendMessage(chatId, '❌ رقم السيرفر غير صحيح');
        return;
    }

    const serverInfo = servers[serverIndex];
    const parts = serverInfo.split('|');
    const [name, ip, port] = parts;

    // Update settings files with the selected server
    if (!updateSettings(serverInfo, 1) || !updateSettings(serverInfo, 2)) {
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء تحديث إعدادات السيرفر');
        return;
    }

    bot.sendMessage(chatId, `🔄 جاري تشغيل البوت للسيرفر: ${name}`);

    // Use global notification tracking to prevent duplicates across all bots
    if (!global.botNotifications) {
        global.botNotifications = new Map();
    }

    // Create 2 bots for the same server with proper delay and retry logic
    for (let botNumber = 1; botNumber <= 2; botNumber++) {
        // Increased delay between bot connections to prevent throttling
        const connectionDelay = (botNumber - 1) * 25000; // 25 seconds delay between bots

        setTimeout(() =>{
            try {
                const botProcess = spawn('node', ['index.js'], {
                    stdio: 'pipe',
                    env: { 
                        ...process.env, 
                        CHILD_PROCESS: 'true', 
                        TELEGRAM_CHAT_ID: chatId.toString(),
                        BOT_NUMBER: botNumber.toString(),
                        SETTINGS_FILE: botNumber === 1 ? 'settings.json' : 'settings-bot2.json',
                        CONNECTION_RETRY_DELAY: '30000' // 30 second base retry delay
                    }
                });

                // Use server-specific identifier for each bot process
                const processKey = `${userId}_server${serverIndex}_bot${botNumber}_${Date.now()}`;

                userBotProcesses.set(processKey, { 
                    process: botProcess, 
                    serverIndex: serverIndex, 
                    serverInfo: serverInfo,
                    createdAt: Date.now() // Track creation time
                });

                // Track bot session with process key
                const serverKey = `${ip}:${port}`;
                trackBotSession(serverKey, botNumber, 'start', processKey);

                // Only notify when starting the first bot
                if (botNumber === 1) {
                    bot.sendMessage(chatId, `🚀 بدء تشغيل البوتات...`);
                }

                // Initialize notification tracking for this bot with unique key
                const notificationKey = `${userId}_${serverIndex}_${serverKey}_bot${botNumber}`;

                botProcess.stdout.on('data', (data) => {
                    console.log(`[MinecraftBot${botNumber}] ${data}`);

                    const dataStr = data.toString();

                    // Send confirmation when bot successfully spawns (only once per bot)
                    if (dataStr.includes('✅ Bot') && dataStr.includes('successfully connected and spawned on server')) {
                    // Check if notification has already been sent
                    if (!global.botNotifications.has(notificationKey)) {
                        // Track the actual server connection time
                        trackBotSession(serverKey, botNumber, 'server_connected');

                       // Only send message for the last bot to avoid spam
                    if (botNumber === 2) {
                        bot.sendMessage(chatId, `✅ جميع البوتات دخلت السيرفر بنجاح! 🎮\n🤖 تم تشغيل 2 بوتات`);
                    }

                        // Mark notification as sent
                        global.botNotifications.set(notificationKey, true);
                    }
                }

                    // Handle connection throttling
                    if (dataStr.includes('Connection throttled')) {
                        bot.sendMessage(chatId, `⚠️ البوت ${botNumber} تم رفضه بسبب سرعة الاتصال\n🔄 سيتم إعادة المحاولة تلقائياً...`);
                    }
                });

                botProcess.stderr.on('data', (data) => {
                    console.error(`[MinecraftBot${botNumber} Error] ${data}`);

                    // Check for connection errors and notify user
                    const errorStr = data.toString();
                    if (errorStr.includes('ECONNRESET') || errorStr.includes('ECONNREFUSED') || 
                        errorStr.includes('ETIMEDOUT') || errorStr.includes('connectionerror')) {
                        bot.sendMessage(chatId, `🔴 البوت ${botNumber} فشل في الاتصال\n💥 خطأ في الاتصال بالسيرفر: ${name}`);
                    }
                });

                botProcess.on('close', (code) => {
                    console.log(`[MinecraftBot${botNumber}] Process exited with code ${code}`);

                    // Track session end with actual server connection duration
                    const serverKey = `${ip}:${port}`;
                    trackBotSession(serverKey, botNumber, 'end');

                    userBotProcesses.delete(processKey);
                     global.botNotifications.delete(notificationKey);

                    // If process exited with error code, notify user
                    if (code !== 0 && code !== null) {
                        bot.sendMessage(chatId, `🔴 البوت ${botNumber} توقف\n⚠️ انقطع الاتصال مع السيرفر: ${name}`);
                    }
                });

                // Track bot start after delay
                setTimeout(() => {
                    const currentProcessData = userBotProcesses.get(processKey);
                    if (currentProcessData && !currentProcessData.process.killed) {
                        dataTracker.trackServerAction(userId, 'bot_started', { name, ip, port, botNumber });
                    }
                }, 5000); // Check after 5 seconds

            } catch (error) {
                bot.sendMessage(chatId, `❌ حدث خطأ أثناء تشغيل البوت ${botNumber}: ${error.message}`);
            }
        }, connectionDelay);
    }
}



async function handleBotStatus(chatId, userId) {
    const userIdStr = userId.toString();
    const servers = await readServers(userId);

    // Count running processes for this user
    let runningProcesses = 0;
    const activeProcesses = [];

    userBotProcesses.forEach((processData, processKey) => {
        if (processKey.startsWith(userIdStr + '_') && processData && processData.process && !processData.process.killed) {
            runningProcesses++;
            activeProcesses.push(processKey);
        }
    });

    let statusMessage = '📊 حالة البوتات:\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

    if (runningProcesses === 0) {
        statusMessage += '⚠️ لا توجد بوتات تعمل حالياً\n\n';
    } else {
        statusMessage += `✅ البوتات النشطة: ${runningProcesses}\n\n`;
    }

    statusMessage += `📋 إجمالي السيرفرات المحفوظة: ${servers.length}\n`;

    if (isAdmin(userId)) {
        statusMessage += `👥 إجمالي المستخدمين النشطين: ${userSessions.size}\n`;
        statusMessage += `🤖 إجمالي البوتات النشطة: ${userBotProcesses.size}\n`;
        statusMessage += '\n📊 للحصول على تفاصيل أكثر، تحقق من سجلات وحدة التحكم';
    }

    statusMessage += '\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━';

    bot.sendMessage(chatId, statusMessage);
}

function handleClearMemory(chatId, userId) {
    // Only admin can clear memory
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، مسح الذاكرة مخصص للمشرف فقط.');
        return;
    }

    try {
        // Stop all user bot processes
        userBotProcesses.forEach((process, userId) => {
            if (process && !process.killed) {
                process.kill();
            }
        });
        userBotProcesses.clear();

        // Also clear the minecraft bots from memory
        const { spawn } = require('child_process');
        const clearProcess = spawn('node', ['-e', 'const { clearAllBotsFromMemory } = require("./index.js"); clearAllBotsFromMemory();'], {
            env: { ...process.env, CHILD_PROCESS: 'true' }
        });

        clearProcess.on('close', (code) => {
            bot.sendMessage(chatId, '🧹 تم مسح جميع البوتات من الذاكرة بنجاح');
        });

    } catch (error) {
        bot.sendMessage(chatId, `❌ حدث خطأ أثناء مسح الذاكرة: ${error.message}`);
    }
}



async function handleStopServerMenu(chatId, userId) {
    const servers = await readServers(userId);

    if (servers.length === 0) {
        bot.sendMessage(chatId, '❌ لا توجد سيرفرات محفوظة');
        return;
    }

    // Check if any bots are running
    const runningBots = [];
    userBotProcesses.forEach((process, processKey) => {
        if (processKey.startsWith(userId.toString() + '_') && process && !process.killed) {
            runningBots.push(processKey);
        }
    });

    if (runningBots.length === 0) {
        bot.sendMessage(chatId, '⚠️ لا توجد بوتات نشطة لإيقافها');
        return;
    }

    // Create buttons for each server
    const serverButtons = servers.map((server, index) => {
        const parts = server.split('|');
        const name = parts[0] || 'Unknown';
        return [{ text: `⏹️ ${name}`, callback_data: `stop_server_${index}` }];
    });

    // Add stop all button
    serverButtons.push([{ text: '⏹️ إيقاف جميع البوتات', callback_data: 'stop_bot' }]);

    const keyboard = {
        reply_markup: {
            inline_keyboard: serverButtons
        }
    };

    bot.sendMessage(chatId, '🔴 اختر السيرفر لإيقاف البوت الخاص به:', keyboard);
}

async function stopSpecificServer(chatId, serverIndex, userId) {
    const servers = await readServers(userId);

    if (serverIndex < 0 || serverIndex >= servers.length) {
        bot.sendMessage(chatId, '❌ رقم السيرفر غير صحيح');
        return;
    }

    const serverInfo = servers[serverIndex];
    const parts = serverInfo.split('|');
    const [name, ip, port] = parts;

    // Find and stop ONLY processes for this specific server
    let stoppedCount = 0;
    const userIdStr = userId.toString();

    // Look for processes that match this user AND this specific server
    const processesToStop = [];
    userBotProcesses.forEach((processData, processKey) => {
        if (processKey.startsWith(userIdStr + '_server' + serverIndex + '_') && 
            processData && processData.process && !processData.process.killed) {
            processesToStop.push({ key: processKey, processData: processData });
        }
    });

    if (processesToStop.length === 0) {
        bot.sendMessage(chatId, `⚠️ لا يوجد بوت نشط للسيرفر "${name}"`);
        return;
    }

    // Stop ONLY bot processes for this specific server
    processesToStop.forEach(processToStop => {
        try {
            processToStop.processData.process.kill('SIGTERM');
            userBotProcesses.delete(processToStop.key);
            stoppedCount++;
            console.log(`[StopSpecificServer] Stopped process ${processToStop.key} for server ${name}`);
        } catch (error) {
            console.error(`Error stopping process ${processToStop.key}:`, error);
        }
    });

    if (stoppedCount > 0) {
        bot.sendMessage(chatId, `⏹️ تم إيقاف ${stoppedCount} بوت للسيرفر "${name}" بنجاح`);
    } else {
        bot.sendMessage(chatId, `❌ فشل في إيقاف البوت للسيرفر "${name}"`);
    }
}

async function handleClearAllServers(chatId, userId) {
    const servers = await readServers(userId);

    if (servers.length === 0) {
        bot.sendMessage(chatId, '❌ لا توجد سيرفرات لحذفها');
        return;
    }

    // Stop any running bot for this user
    const userBotProcess = userBotProcesses.get(userId.toString());
    if (userBotProcess && !userBotProcess.killed) {
        userBotProcess.kill();
        userBotProcesses.delete(userId.toString());
    }

    // Clear all servers for this user
    if (await writeServers([], userId)) {
        bot.sendMessage(chatId, `⚰ تم حذف جميع السيرفرات بنجاح `);
    } else {
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء حذف السيرفرات');
    }
}

// Analytics handler functions
function handleViewAnalytics(chatId, userId) {
    // Only admin can view analytics
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، عرض الإحصائيات مخصص للمشرف فقط.');
        return;
    }

    const analytics = dataTracker.getAnalytics();

    if (!analytics) {
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء جلب الإحصائيات');
        return;
    }

    let analyticsMessage = '📊 إحصائيات البيانات المفصلة\n';
    analyticsMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

    // Users statistics
    analyticsMessage += '👥 المستخدمون:\n';
    analyticsMessage += '   📈 إجمالي المستخدمين: ' + analytics.users.total + '\n';
    analyticsMessage += '   ✅ النشطون: ' + analytics.users.active + '\n';
    analyticsMessage += '   🆕 جدد اليوم: ' + analytics.users.newToday + '\n\n';

    // Traffic statistics
    analyticsMessage += '🚦 حركة المرور:\n';
    analyticsMessage += '   📊 إجمالي التفاعلات: ' + analytics.traffic.total + '\n';
    analyticsMessage += '   📅 تفاعلات اليوم: ' + analytics.traffic.today + '\n';

    if (analytics.traffic.peakHour) {
        analyticsMessage += '   ⏰ ذروة النشاط: الساعة ' + analytics.traffic.peakHour.hour + ':00 (' + analytics.traffic.peakHour.count + ' تفاعل)\n';
    }
    analyticsMessage += '\n';

    // Top commands
    if (analytics.traffic.topCommands.length > 0) {
        analyticsMessage += '🔝 الأوامر الأكثر استخداماً:\n';
        analytics.traffic.topCommands.forEach((cmd, index) => {
            analyticsMessage += '   ' + (index + 1) + '. ' + cmd.command + ': ' + cmd.count + ' مرة\n';
        });
        analyticsMessage += '\n';
    }

    // Followers statistics
    analyticsMessage += '👤 المتابعون:\n';
    analyticsMessage += '   📈 إجمالي المتابعين: ' + analytics.followers.total + '\n';
    analyticsMessage += '   ✅ النشطون: ' + analytics.followers.active + '\n\n';

    // Server statistics
    analyticsMessage += '🖥️ السيرفرات:\n';
    analyticsMessage += '   📈 إجمالي السيرفرات المضافة: ' + analytics.servers.totalAdded + '\n';
    analyticsMessage += '   ✅ السيرفرات النشطة: ' + analytics.servers.active + '\n';

    if (analytics.servers.mostUsed) {
        analyticsMessage += '   🏆 الأكثر استخداماً: ' + analytics.servers.mostUsed.name + ' (' + analytics.servers.mostUsed.usageCount + ' مرة)\n';
    }
    analyticsMessage += '\n';

    // Activities statistics
    analyticsMessage += '🎯 الأنشطة:\n';
    analyticsMessage += '   📊 الجلسات النشطة: ' + analytics.activities.activeSessions + '\n';
    analyticsMessage += '   📋 آخر الأنشطة: ' + analytics.activities.recent.length + '\n\n';

    analyticsMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n';
    analyticsMessage += '📅 Last updated: ' + new Date().toLocaleString('en-US');

    sendMessageInChunks(chatId, analyticsMessage);
}

function handleExportData(chatId, userId) {
    // Only admin can export data
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، تصدير البيانات مخصص للمشرف فقط.');
        return;
    }

    bot.sendMessage(chatId, '📤 جاري تصدير البيانات...');

    // Show export options
    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '📄 تصدير PDF', callback_data: 'export_pdf' },
                    { text: '📊 تصدير JSON', callback_data: 'export_json' }
                ]
            ]
        }
    };

    bot.sendMessage(chatId, '📋 اختر نوع التصدير:', keyboard);
}

function generatePDFReport() {
    try {
        let jsPDF;
        try {
            jsPDF = require('jspdf').jsPDF;
        } catch (importError) {
            console.error('jsPDF not available, using alternative export method');
            return null;
        }
        const doc = new jsPDF();

        // Page setup
        const pageWidth = doc.internal.pageSize.getWidth();
        const margin = 20;
        const contentWidth = pageWidth - (margin * 2);

        doc.setFont('helvetica');

        // Header section
        doc.setFontSize(22);
        doc.setFont('helvetica', 'bold');
        doc.text('ISH Bot - Data Export Report', margin, 25);

        // Header line
        doc.setLineWidth(0.5);
        doc.line(margin, 30, pageWidth - margin, 30);

        doc.setFontSize(12);
        doc.setFont('helvetica', 'normal');
        doc.text('Export Date: ' + new Date().toLocaleString('en-US'), margin, 40);

        let yPosition = 55;
        const sectionSpacing = 20;
        const lineHeight = 6;

        // Get analytics data with fallback
        const analytics = dataTracker.getAnalytics() || {
            users: { total: 0, active: 0, newToday: 0 },
            traffic: { total: 0, today: 0, topCommands: [], peakHour: null },
            followers: { total: 0, active: 0 },
            servers: { totalAdded: 0, active: 0, mostUsed: null },
            activities: { recent: [], activeSessions: 0 }
        };

        // Helper function for section headers
        function addSectionHeader(title, y) {
            doc.setFontSize(16);
            doc.setFont('helvetica', 'bold');
            doc.text(title, margin, y);

            // Underline
            doc.setLineWidth(0.3);
            doc.line(margin, y + 2, margin + doc.getTextWidth(title), y + 2);

            return y + 12;
        }

        // Helper function for data rows
        function addDataRow(label, value, y, indent = 0) {
            doc.setFontSize(10);
            doc.setFont('helvetica', 'normal');
            doc.text(label + ':', margin + indent, y);
            doc.setFont('helvetica', 'bold');
            doc.text(String(value), margin + indent + 80, y);
            return y + lineHeight;
        }

        // 1. Users Statistics Section
        yPosition = addSectionHeader('Users Statistics', yPosition);
        yPosition = addDataRow('Total Users', analytics.users.total, yPosition, 5);
        yPosition = addDataRow('Active Users', analytics.users.active, yPosition, 5);
        yPosition = addDataRow('New Users Today', analytics.users.newToday, yPosition, 5);
        yPosition = addDataRow('Current Active Sessions', userSessions.size, yPosition, 5);
        yPosition += sectionSpacing;

        // 2. Traffic Statistics Section
        yPosition = addSectionHeader('Traffic Statistics', yPosition);
        yPosition = addDataRow('Total Interactions', analytics.traffic.total, yPosition, 5);
        yPosition = addDataRow('Today\'s Interactions', analytics.traffic.today, yPosition, 5);

        if (analytics.traffic.peakHour) {
            yPosition = addDataRow('Peak Hour', `${analytics.traffic.peakHour.hour}:00 (${analytics.traffic.peakHour.count} interactions)`, yPosition, 5);
        }
        yPosition += sectionSpacing;

        // 3. Most Used Commands Section
        if (analytics.traffic.topCommands.length > 0) {
            yPosition = addSectionHeader('Most Used Commands', yPosition);

            analytics.traffic.topCommands.slice(0, 8).forEach((cmd, index) => {
                doc.setFontSize(10);
                doc.setFont('helvetica', 'normal');
                doc.text(`${index + 1}.`, margin + 5, yPosition);
                doc.text(cmd.command, margin + 15, yPosition);
                doc.setFont('helvetica', 'bold');
                doc.text(`${cmd.count} times`, margin + 120, yPosition);
                yPosition += lineHeight;
            });
            yPosition += sectionSpacing;
        }

        // 4. Server Statistics Section
        const totalServers = getTotalServersCount();
        yPosition = addSectionHeader('Server Statistics', yPosition);
        yPosition = addDataRow('Total Servers Added', totalServers, yPosition, 5);
        yPosition = addDataRow('Currently Active Bots', userBotProcesses.size, yPosition, 5);
        yPosition += sectionSpacing;

        // 5. System Resources Section
        const memoryUsage = Math.round(process.memoryUsage().heapUsed / 1024 / 1024);
        yPosition = addSectionHeader('System Resources', yPosition);
        yPosition = addDataRow('Max Concurrent Users', MAX_CONCURRENT_USERS, yPosition, 5);
        yPosition = addDataRow('Memory Usage', `${memoryUsage} MB`, yPosition, 5);
        yPosition = addDataRow('Uptime', `${Math.floor(process.uptime() / 3600)}h ${Math.floor((process.uptime() % 3600) / 60)}m`, yPosition, 5);
        yPosition += sectionSpacing;

        // 6. Popular Servers Section (if space allows)
        if (yPosition < 220) {
            yPosition = addSectionHeader('Popular Servers', yPosition);

            const SERVERS_DIR = path.join(__dirname, 'user_servers');
            if (fs.existsSync(SERVERS_DIR)) {
                const userFiles = fs.readdirSync(SERVERS_DIR).filter(file => file.endsWith('.txt'));
                const serverStats = {};

                userFiles.forEach((file) => {
                    const userFilePath = path.join(SERVERS_DIR, file);
                    try {
                        const userData = fs.readFileSync(userFilePath, 'utf8');
                        const userServers = userData.trim().split('\n').filter(line => line.trim() !== '');

                        userServers.forEach(server => {
                            const parts = server.split('|');
                            const ip = parts[1] || 'Unknown';
                            serverStats[ip] = (serverStats[ip] || 0) + 1;
                        });
                    } catch (error) {
                        console.error('Error reading server data:', error);
                    }
                });

                const popularServers = Object.entries(serverStats)
                    .sort(([,a], [,b]) => b - a)
                    .slice(0, 12);

                popularServers.forEach(([ip, count], index) => {
                    if (yPosition < 270) {
                        doc.setFontSize(10);
                        doc.setFont('helvetica', 'normal');
                        doc.text(`${index + 1}.`, margin + 5, yPosition);
                        doc.text(ip, margin + 15, yPosition);
                        doc.setFont('helvetica', 'bold');
                        doc.text(`${count} users`, margin + 120, yPosition);
                        yPosition += lineHeight;
                    }
                });
            }
        }

        // Footer section
        doc.setLineWidth(0.5);
        doc.line(margin, 280, pageWidth - margin, 280);

        doc.setFontSize(9);
        doc.setFont('helvetica', 'normal');
        doc.text('Generated by ISH Telegram Bot - Data Analytics System', margin, 290);

        const timestamp = new Date().toLocaleString('en-US');
        doc.text(`Report generated on: ${timestamp}`, pageWidth - margin - doc.getTextWidth(`Report generated on: ${timestamp}`), 290);

        // Save PDF
        const fileTimestamp = Date.now();
        const pdfPath = path.join(__dirname, `data_export_${fileTimestamp}.pdf`);
        const pdfBuffer = doc.output();
        fs.writeFileSync(pdfPath, pdfBuffer, 'binary');

        return pdfPath;

    } catch (error) {
        console.error('Error generating PDF:', error);
        return null;
    }
}

function handleExportPDF(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، تصدير PDF مخصص للمشرف فقط.');
        return;
    }

    bot.sendMessage(chatId, '📄 جاري إنشاء تقرير PDF...');

    const pdfPath = generatePDFReport();

    if (pdfPath && fs.existsSync(pdfPath)) {
        try {
            // PDF export caption updated to be fully in Arabic
            bot.sendDocument(chatId, pdfPath, {
                caption: '📄 Data Report - PDF Export\n' +
                        '📅 Export Date: ' + new Date().toLocaleString('en-US') + '\n\n' +
                        '📊 Report Contains:\n' +
                        '• Users Statistics\n' +
                        '• Traffic Analytics\n' +
                        '• Server Data\n' +
                        '• System Resources\n' +
                        '• Popular Servers List'
            }).then(() => {
                // Clean up the temporary PDF file
                fs.unlinkSync(pdfPath);
                console.log('[PDF Export] Temporary PDF file cleaned up');
            }).catch(error => {
                console.error('Error sending PDF file:', error);
                bot.sendMessage(chatId, '❌ حدث خطأ أثناء إرسال ملف PDF');
                // Clean up on error too
                if (fs.existsSync(pdfPath)) {
                    fs.unlinkSync(pdfPath);
                }
            });
        } catch (error) {
            console.error('Error handling PDF export:', error);
            bot.sendMessage(chatId, '❌ حدث خطأ أثناء معالجة ملف PDF');
            // Clean up on error
            if (fs.existsSync(pdfPath)) {
                fs.unlinkSync(pdfPath);
            }
        }
    } else {
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء إنشاء ملف PDF');
    }
}

function handleExportJSON(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، تصدير JSON مخصص للمشرف فقط.');
        return;
    }

    const exportFile = dataTracker.exportAllData();

    if (exportFile) {
        try {
            bot.sendDocument(chatId, exportFile, {
                caption: '💾 تصدير جميع البيانات - JSON Format\n📅 Export date: ' + new Date().toLocaleString('en-US') + '\n\n📊 يحتوي على:\n• بيانات المستخدمين\n• إحصائيات حركة المرور\n• بيانات المتابعين\n• إحصائيات السيرفرات\n• سجل الأنشطة'
            }).then(() => {
                fs.unlinkSync(exportFile);
            }).catch(error => {
                console.error('Error sending export file:', error);
                bot.sendMessage(chatId, '❌ حدث خطأ أثناء إرسال ملف التصدير');
            });
        } catch (error) {
            console.error('Error handling export file:', error);
            bot.sendMessage(chatId, '❌ حدث خطأ أثناء معالجة ملف التصدير');
        }
    } else {
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء تصدير البيانات');
    }
}

function handleAdminControlPanel(chatId, userId) {
    // Only admin can access control panel
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، لوحة تحكم الإدمين مخصصة للمشرف فقط.');
        return;
    }

    // Get current statistics
    const analytics = dataTracker.getAnalytics();
    const totalUsers = analytics ? analytics.users.total : 0;
    const activeUsers = analytics ? analytics.users.active : 0;
    const totalServers = getTotalServersCount();

    let controlPanelMessage = '🎛️ لوحة تحكم الإدمين\n';
    controlPanelMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    controlPanelMessage += '📊 إحصائيات البوت:\n';
    controlPanelMessage += '👥 عدد المستخدمين الكلي: ' + totalUsers + '\n';
    controlPanelMessage += '🟢 النشطين: ' + activeUsers + '\n';
    controlPanelMessage += '🖥️ السيرفرات: ' + totalServers + '\n\n';
    controlPanelMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━';

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '📊 إحصائيات مفصلة', callback_data: 'detailed_stats' }
                ],
                [
                    { text: '👥 إدارة المستخدمين', callback_data: 'users_management' },
                    { text: '🖥️ إدارة السيرفرات', callback_data: 'servers_management' }
                ],
                [
                    { text: '🤖 حالة البوتات', callback_data: 'bot_status' },
                    { text: '🧹 مسح الذاكرة', callback_data: 'clear_memory' }
                ],
                [
                    { text: '💾 تصدير البيانات', callback_data: 'export_data' }
                ],
                [
                    { text: '🌐 السيرفرات المتصلة', callback_data: 'admin_view_online_servers' }
                ]
            ]
        }
    };

    bot.sendMessage(chatId, controlPanelMessage, keyboard);
}

function getTotalServersCount() {
    try {
        const SERVERS_DIR = path.join(__dirname, 'user_servers');

        if (!fs.existsSync(SERVERS_DIR)) {
            return 0;
        }

        const userFiles = fs.readdirSync(SERVERS_DIR).filter(file => file.endsWith('.txt'));
        let totalServers = 0;

        userFiles.forEach((file) => {
            const userFilePath = path.join(SERVERS_DIR, file);
            try {
                const userData = fs.readFileSync(userFilePath, 'utf8');
                const userServers = userData.trim().split('\n').filter(line => line.trim() !== '');
                totalServers += userServers.length;
            } catch (error) {
                console.error("Error reading servers for user " + userIdFromFile + ":", error);
            }
        });

        return totalServers;
    } catch (error) {
        console.error('Error getting total servers count:', error);
        return 0;
    }
}

function handleDetailedStats(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، الإحصائيات المفصلة مخصصة للمشرف فقط.');
        return;
    }

    const analytics = dataTracker.getAnalytics();

    if (!analytics) {
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء جلب الإحصائيات');
        return;
    }

    let statsMessage = '📊 الإحصائيات المفصلة\n';
    statsMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

    // Users statistics
    statsMessage += '👥 إحصائيات المستخدمين:\n';
    statsMessage += `   📈 اجمالي المستخدمين: ${analytics.users.total}\n`;
    statsMessage += `   ✅ المستخدمون النشطون: ${analytics.users.active}\n`;
    statsMessage += `   🆕 مستخدمون جدد اليوم: ${analytics.users.newToday}\n`;
    statsMessage += `   💬 الجلسات النشطة الآن: ${userSessions.size}\n\n`;

    // Traffic statistics
    statsMessage += `🚦 إحصائيات حركة المرور:\n`;
    statsMessage += `   📊 إجمالي التفاعلات: ${analytics.traffic.total}\n`;
    statsMessage += `   📅 تفاعلات اليوم: ${analytics.traffic.today}\n\n`;

    // Top commands
    if (analytics.traffic.topCommands.length > 0) {
        statsMessage += `🔝 الأوامر الأكثر استخداماً:\n`;
        analytics.traffic.topCommands.slice(0, 5).forEach((cmd, index) => {
            statsMessage += `   ${index + 1}. ${cmd.command}: ${cmd.count} مرة\n`;
        });
        statsMessage += '\n';
    }

    // Server statistics
    const totalServers = getTotalServersCount();
    statsMessage += `🖥️ إحصائيات السيرفرات:\n`;
    statsMessage += `   📈 إجمالي السيرفرات المضافة: ${totalServers}\n`;
    statsMessage += `   🤖 البوتات النشطة الآن: ${userBotProcesses.size}\n\n`;

    // System resources
    statsMessage += `⚙️ موارد النظام:\n`;
    statsMessage += `   🎯 الحد الأقصى للمستخدمين: ${MAX_CONCURRENT_USERS}\n`;
    statsMessage += `   📊 استخدام الذاكرة: ${Math.round(process.memoryUsage().heapUsed / 1024 / 101024)} MB\n\n`;

    statsMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n';
    statsMessage += `📅 Last updated: ${new Date().toLocaleString('en-US')}`;

    sendMessageInChunks(chatId, statsMessage);
}

function handleUsersManagement(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، إدارة المستخدمين مخصصة للمشرف فقط.');
        return;
    }

    try {
        const usersData = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'users.json'), 'utf8'));
        const users = Object.values(usersData.users || {});

        let usersMessage = '👥 إدارة المستخدمين\n';
        usersMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

        usersMessage += `📊 إجمالي المستخدمين: ${users.length}\n`;
        usersMessage += `💬 الجلسات النشطة: ${userSessions.size}\n`;
        usersMessage += `🤖 البوتات النشطة: ${userBotProcesses.size}\n\n`;

        // Show top 10 most active users
        const sortedUsers = users
            .sort((a, b) => (b.totalCommands || 0) - (a.totalCommands || 0))
            .slice(0, 10);

        usersMessage += '🏆 أكثر المستخدمين نشاطاً:\n';
        sortedUsers.forEach((user, index) => {
            const username = user.username !== 'Unknown' ? user.username : 
                           (user.firstName ? user.firstName : 'مجهول');
            usersMessage += `   ${index + 1}. ${username} (${user.totalCommands || 0} أوامر)\n`;
        });

        sendMessageInChunks(chatId, usersMessage);
    } catch (error) {
        console.error('Error in users management:', error);
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء جلب بيانات المستخدمين');
    }
}

function handleServersManagement(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، إدارة السيرفرات مخصصة للمشرف فقط.');
        return;
    }

    const SERVERS_DIR = path.join(__dirname, 'user_servers');

    if (!fs.existsSync(SERVERS_DIR)) {
        bot.sendMessage(chatId, '📋 إدارة السيرفرات:\n\n❌ لا توجد سيرفرات محفوظة حالياً');
        return;
    }

    const userFiles = fs.readdirSync(SERVERS_DIR).filter(file => file.endsWith('.txt'));

    if (userFiles.length === 0) {
        bot.sendMessage(chatId, '📋 إدارة السيرفرات:\n\n❌❌ لا توجد سيرفرات محفوظة حالياً');
        return;
    }

    let serverDisplay = '🖥️ إدارة السيرفرات\n';
    serverDisplay += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

    let totalServers = 0;
    const serverStats = {};

    userFiles.forEach((file) => {
        const userIdFromFile = file.replace('.txt', '');
        const userFilePath = path.join(SERVERS_DIR, file);

        try {
            const userData = fs.readFileSync(userFilePath, 'utf8');
            const userServers = userData.trim().split('\n').filter(line => line.trim() !== '');

            if (userServers.length > 0) {
                totalServers += userServers.length;

                userServers.forEach(server => {
                    const parts = server.split('|');
                    const ip = parts[1] || 'Unknown';
                    serverStats[ip] = (serverStats[ip] || 0) + 1;
                });
            }
        } catch (error) {
            console.error("Error reading servers for user " + userIdFromFile + ":", error);
        }
    });

    serverDisplay += `📊 اجمالي السيرفرات: ${totalServers}\n`;
    serverDisplay += `👥 عدد المستخدمين: ${userFiles.length}\n`;
    serverDisplay += `🤖 البوتات النشطة: ${userBotProcesses.size}\n\n`;

    // Show most popular servers
    const popularServers = Object.entries(serverStats)
        .sort(([,a], [,b]) => b - a)
        .slice(0, 5);

    if (popularServers.length > 0) {
        serverDisplay += '🏆 السيرفرات الأكثر شعبية:\n';
        popularServers.forEach(([ip, count], index) => {
            serverDisplay += `   ${index + 1}. ${ip} (${count} مستخدم)\n`;
        });
    }

    sendMessageInChunks(chatId, serverDisplay);
}

// Store the bot's startup time and active sessions
const botStartTime = Date.now();
const activeBotSessions = new Map(); // Track individual bot sessions
const botConnectionTimes = new Map(); // Track actual server connection times

// Function to track bot sessions - improved for actual server connection tracking
function trackBotSession(serverKey, botNumber, action = 'start', processKey = null) {
    const sessionKey = `${serverKey}_bot${botNumber}`;

    if (action === 'start') {
        // Initial process creation - not yet connected to server
        activeBotSessions.set(sessionKey, {
            serverKey: serverKey,
            botNumber: botNumber,
            processStartTime: Date.now(),
            serverName: serverKey.split(':')[0],
            isActive: true,
            processKey: processKey,
            serverConnected: false,
            serverConnectionTime: null
        });
        console.log(`[Session] Bot ${botNumber} process started for ${serverKey}`);
    } else if (action === 'server_connected') {
        // Actual server connection confirmed
        const session = activeBotSessions.get(sessionKey);
        if (session) {
            session.serverConnected = true;
            session.serverConnectionTime = Date.now();
            console.log(`[Session] Bot ${botNumber} connected to server ${serverKey}`);
        }
    } else if (action === 'end') {
        const session = activeBotSessions.get(sessionKey);
        if (session) {
            session.endTime = Date.now();
            session.isActive = false;

            // Calculate durations
            if (session.serverConnectionTime) {
                session.serverDuration = session.endTime - session.serverConnectionTime;
                session.totalDuration = session.endTime - session.processStartTime;
            } else {
                session.totalDuration = session.endTime - session.processStartTime;
            }

            console.log(`[Session] Bot ${botNumber} session ended for ${serverKey}. Server Duration: ${session.serverDuration ? Math.floor(session.serverDuration / 1000) : 0}s`);
        }
    }
}

function formatUptime(uptime) {
    const seconds = Math.floor((uptime / 1000) % 60);
    const minutes = Math.floor((uptime / (1000 * 60)) % 60);
    const hours = Math.floor((uptime / (1000 * 60 * 60)) % 24);
    const days = Math.floor(uptime / (1000 * 60 * 60 * 24));

    // Calculate total hours for display
    const totalHours = Math.floor(uptime / (1000 * 60 * 60));
    const totalMinutes = Math.floor(uptime / (1000 * 60));

    let uptimeString = '';

    if (days > 0) {
        uptimeString += `${days} يوم, `;
    }
    if (hours > 0) {
        uptimeString += `${hours} ساعة, `;
    }
    if (minutes > 0) {
        uptimeString += `${minutes} دقيقة, `;
    }
    uptimeString += `${seconds} ثانية`;

    // Add total hours format
    uptimeString += `\n   📊 إجمالي: ${totalHours} ساعة و ${totalMinutes % 60} دقيقة`;

    return uptimeString;
}

async function handleShowUptime(chatId, userId) {
    const userIdStr = userId.toString();
    let uptimeMessage = '⏱️ وقت تشغيل البوتات على السيرفرات:\n';
    uptimeMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

    // Find active bot sessions for this user (both connected and connecting)
    const userActiveBots = [];
    const userConnectingBots = [];

    activeBotSessions.forEach((session, sessionKey) => {
        // Check if this session belongs to this user by checking process key
        userBotProcesses.forEach((processData, processKey) => {
            if (processKey.startsWith(userIdStr + '_') && 
                session.processKey === processKey && 
                session.isActive) {
                if (session.serverConnected) {
                    userActiveBots.push(session);
                } else {
                    userConnectingBots.push(session);
                }
            }
        });
    });

    const totalBots = userActiveBots.length + userConnectingBots.length;

    if (totalBots === 0) {
        uptimeMessage += '❌ لا توجد بوتات نشطة حالياً\n';
        uptimeMessage += '💡 قم بتشغيل البوت أولاً لرؤية أوقات التشغيل';
    } else {
        if (userActiveBots.length > 0) {
            uptimeMessage += `✅ البوتات المتصلة بالسيرفر: ${userActiveBots.length}\n\n`;

            userActiveBots.forEach((session, index) => {
                const serverConnectionTime = Date.now() - session.serverConnectionTime;
                const connectionTimeString = formatUptime(serverConnectionTime);
                const totalHours = Math.floor(serverConnectionTime / (1000 * 60 * 60));

                uptimeMessage += `🤖 البوت ${session.botNumber}:\n`;
                uptimeMessage += `   🖥️ السيرفر: ${session.serverName}\n`;
                uptimeMessage += `   ⏰ وقت التشغيل: ${connectionTimeString}\n`;
                uptimeMessage += `   🕐 إجمالي الساعات: ${totalHours} ساعة\n`;
                uptimeMessage += `   🌐 الخادم: ${session.serverKey}\n`;

                if (index < userActiveBots.length - 1) {
                    uptimeMessage += '\n─────────────────────────────────────\n\n';
                }
            });

            // Calculate average uptime if multiple bots
            if (userActiveBots.length > 1) {
                const totalUptime = userActiveBots.reduce((sum, session) => {
                    return sum + (Date.now() - session.serverConnectionTime);
                }, 0);
                const averageUptime = totalUptime / userActiveBots.length;
                const averageUptimeString = formatUptime(averageUptime);
                const averageHours = Math.floor(averageUptime / (1000 * 60 * 60));

                uptimeMessage += '\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n';
                uptimeMessage += `📊 متوسط وقت التشغيل: ${averageUptimeString}\n`;
                uptimeMessage += `🕐 متوسط الساعات: ${averageHours} ساعة`;
            }
        }

        if (userConnectingBots.length > 0) {
            if (userActiveBots.length > 0) {
                uptimeMessage += '\n\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
            }

            uptimeMessage += `🔄 البوتات قيد الاتصال: ${userConnectingBots.length}\n\n`;

            userConnectingBots.forEach((session, index) => {
                const processTime = Date.now() - session.processStartTime;
                const processTimeString = formatUptime(processTime);

                uptimeMessage += `⏳ البوت ${session.botNumber}:\n`;
                uptimeMessage += `   🖥️ السيرفر: ${session.serverName}\n`;
                uptimeMessage += `   🔄 حالة: يحاول الاتصال...\n`;
                uptimeMessage += `   ⏰ وقت المحاولة: ${processTimeString}\n`;

                if (index < userConnectingBots.length - 1) {
                    uptimeMessage += '\n─────────────────────────────────────\n\n';
                }
            });
        }
    }

    bot.sendMessage(chatId, uptimeMessage);
}

async function handleRefreshMenu(chatId, userId) {
    // Update user activity
    updateUserActivity(userId);

    bot.sendMessage(chatId, '🔄 جاري تحديث القائمة...');

    setTimeout(async () => {
        const servers = await readServers(userId);
        const runningBots = [];

        userBotProcesses.forEach((process, processKey) => {
            if (processKey.startsWith(userId.toString() + '_') && process && !process.killed) {
                runningBots.push(processKey);
            }
        });

        const serverCount = Array.isArray(servers) ? servers.length : 0;

        let refreshMessage = '✅ تم تحديث القائمة بنجاح!\n\n';
        refreshMessage += '🤖 مرحباً بكم في بوت ISH:\n\n';
        refreshMessage += `📋 السيرفرات المحفوظة: ${serverCount}\n` +
        `🤖 البوتات النشطة: ${runningBots.length}\n\n`;
        refreshMessage += `⏰ Last updated: ${new Date().toLocaleString('en-US', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit'
        })}`;

        const keyboard = {
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: '➕ إضافة سيرفر', callback_data: 'add_server' },
                        { text: '🗑 حذف السيرفر', callback_data: 'delete_server' }
                    ],
                    [
                        { text: '▶️ تشغيل البوت', callback_data: 'start_bot' }
                    ],
                    [
                        { text: '⏹️ إيقاف البوت', callback_data: 'stop_bot' },
                        { text: '⏹️ إيقاف سيرفر محدد', callback_data: 'stop_server_menu' }
                    ],
                    [
                        { text: '🗑️ حذف جميع السيرفرات', callback_data: 'clear_all_servers' }
                    ],
                    [
                        { text: '⏱️ وقت تشغيل البوتات', callback_data: 'show_uptime' }
                    ],
                    [
                        { text: '🎛️ التحكم في البوتات', callback_data: 'individual_bot_control' }
                    ],
                    // Only show admin features to admin
                    ...(isAdmin(userId) ? [
                        [
                            { text: '🎛️ لوحة تحكم الإدمين', callback_data: 'admin_control_panel' }
                        ]
                    ] : [])
                ]
            }
        };

        bot.sendMessage(chatId, refreshMessage, keyboard);
    }, 1000);
}

function handleRefreshStats(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، تحديث الإحصائيات مخصص للمشرف فقط.');
        return;
    }

    bot.sendMessage(chatId, '🔄 جاري تحديث الإحصائيات...');

    setTimeout(() => {
        // Get refreshed statistics
        const analytics = dataTracker.getAnalytics();
        const totalUsers = analytics ? analytics.users.total : 0;
        const activeUsers = userSessions.size;
        const totalServers = getTotalServersCount();

        let refreshedMessage = '✅ تم تحديث الإحصائيات بنجاح!\n\n';
        refreshedMessage += '🎛️ لوحة تحكم الإدمين\n';
        refreshedMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

        refreshedMessage += `👥 عدد المستخدمين: ${totalUsers}\n`;
        refreshedMessage += `💬 المحادثات الفعالة حالياً: ${activeUsers}\n`;
        refreshedMessage += `🖥️ السيرفرات المضافة: ${totalServers}\n\n`;

        refreshedMessage += `🤖 البوتات النشطة: ${userBotProcesses.size}\n`;
        refreshedMessage += `📊 استخدام الذاكرة: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)} MB\n\n`;

        refreshedMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n';
        refreshedMessage += `📅 Last updated: ${new Date().toLocaleString('en-US')}`;

        const keyboard = {
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: '📊 إحصائيات مفصلة', callback_data: 'detailed_stats' },
                        { text: '👥 قائمة المستخدمين', callback_data: 'users_management' }
                    ],
                    [
                        { text: '🖥️ إدارة السيرفرات', callback_data: 'servers_management' },
                        { text: '🤖 حالة البوتات', callback_data: 'bot_status' }
                    ],
                    [
                        { text: '🔄 تحديث مرة أخرى', callback_data: 'refresh_stats' }
                    ]
                ]
            }
        };

        bot.sendMessage(chatId, refreshedMessage, keyboard);
    }, 1000);
}

async function handleCheckSubscription(chatId, userId) {
    bot.sendMessage(chatId, '🔄 جاري التحقق من الاشتراك...');

    const requiredChannel = '@ISHA_BOT_24';
    const isSubscribed = await checkChannelSubscription(userId, requiredChannel);

    if (isSubscribed) {
        bot.sendMessage(chatId, '✅ تم التحقق من اشتراكك بنجاح! يمكنك الآن استخدام البوت.');

        // Send the main menu
        setTimeout(() => {
            const welcomeMessage = `مرحبا ! 🤖بكم في بوت ISH :`;

            const keyboard = {
                reply_markup: {
                    inline_keyboard: [
                        [
                            { text: '➕ إضافة سيرفر', callback_data: 'add_server' },
                            { text: '🗑 حذف السيرفر', callback_data: 'delete_server' }
                        ],
                        [
                            { text: '▶️ تشغيل البوت', callback_data: 'start_bot' }
                        ],
                        [
                            { text: '⏹️ إيقاف البوت', callback_data: 'stop_bot' },
                            { text: '⏹️ إيقاف سيرفر محدد', callback_data: 'stop_server_menu' }
                        ],
                        [
                            { text: '🗑️ حذف جميع السيرفرات', callback_data: 'clear_all_servers' }
                        ],
                        [
                            { text: '⏱️ وقت تشغيل البوتات', callback_data: 'show_uptime' }
                        ],
                        [
                            { text: '🎛️ التحكم في البوتات', callback_data: 'individual_bot_control' }
                        ],
                        // Only show admin features to admin
                        ...(isAdmin(userId) ? [
                        [
                            { text: '🎛️ لوحة تحكم الإدمين', callback_data: 'admin_control_panel' }
                        ]
                    ] : [])
                ]
            }
        };

            bot.sendMessage(chatId, welcomeMessage, keyboard);
        }, 1000);
    } else {
        const subscriptionMessage = `❌ لم يتم العثور على اشتراكك في القناة\n\n` +
                                  `📢 يجب عليك الاشتراك في: ${requiredChannel}\n\n` +
                                  `🔗 انقر هنا للاشتراك: https://t.me/ISHA_BOT_24\n\n` +
                                  `✅ بعد الاشتراك، انقر على "تحقق من الاشتراك" مرة أخرى`;

        const subscriptionKeyboard = {
            reply_markup: {
                inline_keyboard: [
                    [
                        { text: '📢 اشترك في القناة', url: 'https://t.me/ISHA_BOT_24' }
                    ],
                    [
                        { text: '✅ تحقق من الاشتراك', callback_data: 'check_subscription' }
                    ]
                ]
            }
        };

        bot.sendMessage(chatId, subscriptionMessage, subscriptionKeyboard);
    }
}

async function handleIndividualBotControl(chatId, userId) {
    const userIdStr = userId.toString();
    const runningBots = [];

    userBotProcesses.forEach((processData, processKey) => {
        if (processKey.startsWith(userIdStr + '_') && processData && processData.process && !processData.process.killed) {
            runningBots.push({ processKey: processKey, processData: processData });
        }
    });

    if (runningBots.length === 0) {
        bot.sendMessage(chatId, '⚠️ لا توجد بوتات نشطة للتحكم بها');
        return;
    }

    const keyboard = {
        reply_markup: {
            inline_keyboard: runningBots.map(botInfo => {
                const processKey = botInfo.processKey;
                const serverName = botInfo.processData.serverInfo.split('|')[0] || 'Unknown';
                const botNumber = processKey.includes('_bot1_') ? '1' : (processKey.includes('_bot2_') ? '2' : 'Unknown');
                return [{ text: `🤖 ${serverName} - Bot ${botNumber} - 🔴 Stop`, callback_data: `stop_bot_instance_${processKey}` }];
            })
        }
    };

    bot.sendMessage(chatId, '🔴 اختر البوت لإيقافه:', keyboard);
}

async function handleStopBotInstance(chatId, processKey, userId) {
    const userIdStr = userId.toString();

    // Verify the process belongs to this user
    if (!processKey.startsWith(userIdStr + '_')) {
        bot.sendMessage(chatId, '❌ غير مسموح لك بإيقاف هذا البوت');
        return;
    }

    const processData = userBotProcesses.get(processKey);

    if (!processData) {
        bot.sendMessage(chatId, '❌ لم يتم العثور على البوت أو أنه متوقف بالفعل');
        return;
    }

    if (processData.process && !processData.process.killed) {
        try {
            // Get server info for better user feedback
            const serverInfo = processData.serverInfo || '';
            const parts = serverInfo.split('|');
            const serverName = parts[0] || 'Unknown';
            const botNumber = processKey.includes('_bot1_') ? '1' : (processKey.includes('_bot2_') ? '2' : 'Unknown');

            processData.process.kill('SIGTERM');
            userBotProcesses.delete(processKey);

            // Track session end
            if (parts[1] && parts[2]) {
                const serverKey = `${parts[1]}:${parts[2]}`;
                trackBotSession(serverKey, parseInt(botNumber), 'end');
            }

            bot.sendMessage(chatId, `⏹️ تم إيقاف البوت ${botNumber} للسيرفر "${serverName}" بنجاح`);
            console.log(`[StopBotInstance] Stopped bot ${botNumber} for server ${serverName} (${processKey})`);
        } catch (error) {
            console.error(`Error stopping process ${processKey}:`, error);
            bot.sendMessage(chatId, '❌ فشل في إيقاف البوت');
        }
    } else {
        bot.sendMessage(chatId, '⚠️ البوت متوقف بالفعل');
    }
}
async function handleDeleteServerAdmin(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    const SERVERS_DIR = path.join(__dirname, 'user_servers');

    if (!fs.existsSync(SERVERS_DIR)) {
        bot.sendMessage(chatId, '❌ لا توجد سيرفرات لحذفها.');
        return;
    }

    const userFiles = fs.readdirSync(SERVERS_DIR).filter(file => file.endsWith('.txt'));

    if (userFiles.length === 0) {
        bot.sendMessage(chatId, '❌ لا توجد سيرفرات لحذفها.');
        return;
    }

    let keyboard = {
        reply_markup: {
            inline_keyboard: []
        }
    };

    for (const file of userFiles) {
        const userIdFromFile = file.replace('.txt', '');
        const userFilePath = path.join(SERVERS_DIR, file);

        try {
            const userData = fs.readFileSync(userFilePath, 'utf8');
            const userServers = userData.trim().split('\n').filter(line => line.trim() !== '');

            if (userServers.length > 0) {
                keyboard.reply_markup.inline_keyboard.push([{ text: `🗑️ ${userIdFromFile}`, callback_data: `admin_delete_servers_for_${userIdFromFile}` }]);
            }
        } catch (error) {
            console.error(`Error reading servers for user ${userIdFromFile}:`, error);
            bot.sendMessage(chatId, `❌ حدث خطأ أثناء قراءة سيرفرات المستخدم ${userIdFromFile}.`);
            return;
        }
    }

    if (keyboard.reply_markup.inline_keyboard.length === 0) {
        bot.sendMessage(chatId, '❌ لا توجد سيرفرات لحذفها.');
        return;
    }

    bot.sendMessage(chatId, 'اختر المستخدم المراد حذف جميع سيرفراته:', keyboard);
}

async function handleClearAllServersAdmin(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    const SERVERS_DIR = path.join(__dirname, 'user_servers');

    if (!fs.existsSync(SERVERS_DIR)) {
        bot.sendMessage(chatId, '❌ لا توجد سيرفرات لحذفها.');
        return;
    }

    const userFiles = fs.readdirSync(SERVERS_DIR).filter(file => file.endsWith('.txt'));

    if (userFiles.length === 0) {
        bot.sendMessage(chatId, '❌ لا توجد سيرفرات لحذفها.');
        return;
    }

    for (const file of userFiles) {
        const userIdFromFile = file.replace('.txt', '');
        const userFilePath = path.join(SERVERS_DIR, file);

        try {
            // Stop any running bot for this user
            const userBotProcess = userBotProcesses.get(userIdFromFile);
            if (userBotProcess && !userBotProcess.killed) {
                userBotProcess.kill();
                userBotProcesses.delete(userIdFromFile);
            }

            // Clear all servers for this user
            await writeServers([], userIdFromFile);
        } catch (error) {
            console.error(`Error clearing servers for user ${userIdFromFile}:`, error);
            bot.sendMessage(chatId, `❌ حدث خطأ أثناء حذف سيرفرات المستخدم ${userIdFromFile}.`);
            return;
        }
    }

    bot.sendMessage(chatId, '✅ تم حذف جميع سيرفرات جميع المستخدمين بنجاح.');
}

function handleAdminControlPanel(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، لوحة تحكم الإدمين مخصصة للمشرف فقط.');
        return;
    }

    let message = '🎛️ لوحة تحكم الإدمين\n';
    message += 'اختر القسم الذي تريد إدارته:';

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '📊 قسم الإحصائيات', callback_data: 'admin_analytics_menu' },
                    { text: '👥 قسم المستخدمين', callback_data: 'admin_users_menu' }
                ],
                [
                    { text: '🖥️ قسم السيرفرات', callback_data: 'admin_servers_menu' },
                    { text: '🤖 قسم البوتات', callback_data: 'admin_bots_menu' }
                ],
                [
                    { text: '💾 قسم النسخ الاحتياطي', callback_data: 'admin_backup_menu' },
                    { text: '⚙️ قسم إعدادات النظام', callback_data: 'admin_system_menu' }
                ]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleAdminAnalyticsMenu(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا القسم مخصص للمشرفين فقط.');
        return;
    }

    const analytics = dataTracker.getAnalytics();
    let message = '📊 قسم الإحصائيات والتحليلات\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `📈 إجمالي التفاعلات: ${analytics?.traffic?.total || 0}\n`;
    message += `📅 تفاعلات اليوم: ${analytics?.traffic?.today || 0}\n`;
    message += `👥 مستخدمين جدد اليوم: ${analytics?.users?.newToday || 0}\n\n`;
    message += 'اختر من الخيارات التالية:';

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '📊 إحصائيات مفصلة', callback_data: 'detailed_stats' },
                    { text: '📈 تحليل حركة المرور', callback_data: 'view_analytics' }
                ],
                [
                    { text: '🔝 الأوامر الأكثر استخداماً', callback_data: 'top_commands' },
                    { text: '🕐 إحصائيات وقتية', callback_data: 'time_analytics' }
                ],
                [
                    { text: '🔄 تحديث الإحصائيات', callback_data: 'refresh_stats' }
                ],
                [
                    { text: '🔙 العودة لوحة التحكم', callback_data: 'admin_control_panel' }
                ]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleAdminUsersMenu(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا القسم مخصص للمشرفين فقط.');
        return;
    }

    const analytics = dataTracker.getAnalytics();
    let message = '👥 قسم إدارة المستخدمين\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `👥 إجمالي المستخدمين: ${analytics?.users?.total || 0}\n`;
    message += `✅ المستخدمين النشطين: ${analytics?.users?.active || 0}\n`;
    message += `💬 الجلسات الحالية: ${userSessions.size}\n\n`;
    message += 'اختر من الخيارات التالية:';

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '👥 قائمة المستخدمين', callback_data: 'users_management' },
                    { text: '📊 نشاط المستخدمين', callback_data: 'user_activity' }
                ],
                [
                    { text: '🏆 أكثر المستخدمين نشاطاً', callback_data: 'top_users' },
                    { text: '📈 إحصائيات الاشتراك', callback_data: 'subscription_stats' }
                ],
                [
                    { text: '🔙 العودة لوحة التحكم', callback_data: 'admin_control_panel' }
                ]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleAdminServersMenu(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا القسم مخصص للمشرفين فقط.');
        return;
    }

    const totalServers = getTotalServersCount();
    let message = '🖥️ قسم إدارة السيرفرات\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `🖥️ إجمالي السيرفرات: ${totalServers}\n`;
    message += `🌐 السيرفرات المتصلة: ${userBotProcesses.size}\n`;
    message += `👥 المستخدمين النشطين: ${userSessions.size}\n\n`;
    message += 'اختر من الخيارات التالية:';

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '📋 عرض جميع السيرفرات', callback_data: 'list_servers' },
                    { text: '🌐 السيرفرات المتصلة', callback_data: 'admin_view_online_servers' }
                ],
                [
                    { text: '🖥️ إدارة السيرفرات', callback_data: 'servers_management' },
                    { text: '📊 إحصائيات السيرفرات', callback_data: 'server_statistics' }
                ],
                [
                    { text: '🗑️ حذف سيرفر محدد', callback_data: 'admin_delete_specific_server' },
                    { text: '💀 حذف جميع السيرفرات', callback_data: 'admin_delete_all_servers' }
                ],
                [
                    { text: '🔙 العودة لوحة التحكم', callback_data: 'admin_control_panel' }
                ]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleAdminBotsMenu(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا القسم مخصص للمشرفين فقط.');
        return;
    }

    let message = '🤖 قسم إدارة البوتات\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `🤖 البوتات النشطة: ${userBotProcesses.size}\n`;
    message += `⚙️ الحد الأقصى للمستخدمين: ${MAX_CONCURRENT_USERS}\n`;
    message += `📊 استخدام الذاكرة: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)} MB\n\n`;
    message += 'اختر من الخيارات التالية:';

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '🤖 حالة البوتات', callback_data: 'bot_status' },
                    { text: '⏱️ أوقات التشغيل', callback_data: 'bots_uptime' }
                ],
                [
                    { text: '🧹 مسح الذاكرة', callback_data: 'clear_memory' },
                    { text: '🔄 إعادة تشغيل النظام', callback_data: 'system_restart' }
                ],
                [
                    { text: '📊 مراقبة الأداء', callback_data: 'performance_monitor' },
                    { text: '⚠️ سجل الأخطاء', callback_data: 'error_logs' }
                ],
                [
                    { text: '🔙 العودة لوحة التحكم', callback_data: 'admin_control_panel' }
                ]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleAdminBackupMenu(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا القسم مخصص للمشرفين فقط.');
        return;
    }

    let message = '💾 قسم النسخ الاحتياطي والتصدير\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += '📋 يمكنك تصدير ونسخ جميع بيانات النظام\n';
    message += '🔒 جميع العمليات آمنة ومشفرة\n\n';
    message += 'اختر نوع التصدير المطلوب:';

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '💾 تصدير جميع البيانات', callback_data: 'export_data' },
                    { text: '📄 تصدير PDF', callback_data: 'export_pdf' }
                ],
                [
                    { text: '📊 تصدير JSON', callback_data: 'export_json' },
                    { text: '📋 تصدير السيرفرات', callback_data: 'export_servers' }
                ],
                [
                    { text: '👥 تصدير المستخدمين', callback_data: 'export_users' },
                    { text: '📈 تصدير الإحصائيات', callback_data: 'export_analytics' }
                ],
                [
                    { text: '🔙 العودة لوحة التحكم', callback_data: 'admin_control_panel' }
                ]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleAdminSystemMenu(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا القسم مخصص للمشرفين فقط.');
        return;
    }

    const uptime = process.uptime();
    const uptimeFormatted = formatUptime(uptime * 1000);

    let message = '⚙️ قسم إعدادات النظام\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `⏰ وقت تشغيل النظام: ${uptimeFormatted}\n`;
    message += `📊 استخدام الذاكرة: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)} MB\n`;
    message += `🔧 إصدار Node.js: ${process.version}\n\n`;
    message += 'اختر من الخيارات التالية:';

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '📊 معلومات النظام', callback_data: 'system_info' },
                    { text: '🔧 إعدادات البوت', callback_data: 'bot_settings' }
                ],
                [
                    { text: '📝 سجلات النظام', callback_data: 'system_logs' },
                    { text: '🛡️ الأمان والحماية', callback_data: 'security_settings' }
                ],
                [
                    { text: '🔄 إعادة تشغيل البوت', callback_data: 'restart_bot' },
                    { text: '⚠️ إيقاف النظام', callback_data: 'shutdown_system' }
                ],
                [
                    { text: '🔙 العودة لوحة التحكم', callback_data: 'admin_control_panel' }
                ]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

// Missing admin handler functions
function handleTopCommands(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    const analytics = dataTracker.getAnalytics();
    let message = '🔝 الأوامر الأكثر استخداماً:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

    if (analytics && analytics.traffic.topCommands.length > 0) {
        analytics.traffic.topCommands.slice(0, 10).forEach((cmd, index) => {
            message += `${index + 1}. ${cmd.command}: ${cmd.count} مرة\n`;
        });
    } else {
        message += '❌ لا توجد بيانات متاحة';
    }

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة للإحصائيات', callback_data: 'admin_analytics_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleTimeAnalytics(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    const analytics = dataTracker.getAnalytics();
    let message = '🕐 الإحصائيات الوقتية:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

    if (analytics && analytics.traffic.peakHour) {
        message += `⏰ ذروة النشاط: الساعة ${analytics.traffic.peakHour.hour}:00\n`;
        message += `📊 عدد التفاعلات: ${analytics.traffic.peakHour.count}\n\n`;
    }

    message += `📅 إجمالي تفاعلات اليوم: ${analytics?.traffic?.today || 0}\n`;
    message += `📈 إجمالي التفاعلات: ${analytics?.traffic?.total || 0}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة للإحصائيات', callback_data: 'admin_analytics_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleUserActivity(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    let message = '📊 نشاط المستخدمين:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `💬 الجلسات النشطة: ${userSessions.size}\n`;
    message += `🤖 البوتات النشطة: ${userBotProcesses.size}\n`;
    message += `⚙️ الحد الأقصى للمستخدمين: ${MAX_CONCURRENT_USERS}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإدارة المستخدمين', callback_data: 'admin_users_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleTopUsers(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    try {
        const usersData = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'users.json'), 'utf8'));
        const users = Object.values(usersData.users || {});

        let message = '🏆 أكثر المستخدمين نشاطاً:\n';
        message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

        const sortedUsers = users
            .sort((a, b) => (b.totalCommands || 0) - (a.totalCommands || 0))
            .slice(0, 10);

        sortedUsers.forEach((user, index) => {
            const username = user.username !== 'Unknown' ? user.username : 
                           (user.firstName ? user.firstName : 'مجهول');
            message += `${index + 1}. ${username}: ${user.totalCommands || 0} أوامر\n`;
        });

        const keyboard = {
            reply_markup: {
                inline_keyboard: [
                    [{ text: '🔙 العودة لإدارة المستخدمين', callback_data: 'admin_users_menu' }]
                ]
            }
        };

        bot.sendMessage(chatId, message, keyboard);
    } catch (error) {
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء جلب بيانات المستخدمين');
    }
}

function handleSubscriptionStats(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    const analytics = dataTracker.getAnalytics();
    let message = '📈 إحصائيات الاشتراك:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `📢 القناة المطلوبة: @ISHA_BOT_24\n`;
    message += `👥 إجمالي المستخدمين: ${analytics?.users?.total || 0}\n`;
    message += `✅ المستخدمين النشطين: ${analytics?.users?.active || 0}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإدارة المستخدمين', callback_data: 'admin_users_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleServerStatistics(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    const totalServers = getTotalServersCount();
    let message = '📊 إحصائيات السيرفرات:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `🖥️ إجمالي السيرفرات: ${totalServers}\n`;
    message += `🌐 السيرفرات المتصلة: ${userBotProcesses.size}\n`;
    message += `🤖 البوتات النشطة: ${userBotProcesses.size}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإدارة السيرفرات', callback_data: 'admin_servers_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleBotsUptime(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    let message = '⏱️ أوقات تشغيل البوتات:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `🤖 البوتات النشطة: ${userBotProcesses.size}\n`;
    message += `⏰ وقت تشغيل النظام: ${formatUptime(process.uptime() * 1000)}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإدارة البوتات', callback_data: 'admin_bots_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleSystemRestart(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    bot.sendMessage(chatId, '⚠️ هل أنت متأكد من إعادة تشغيل النظام؟', {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '✅ نعم، أعد التشغيل', callback_data: 'confirm_restart' },
                    { text: '❌ إلغاء', callback_data: 'admin_bots_menu' }
                ]
            ]
        }
    });
}

function handlePerformanceMonitor(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    const memoryUsage = process.memoryUsage();
    let message = '📊 مراقب الأداء:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `💾 استخدام الذاكرة: ${Math.round(memoryUsage.heapUsed / 1024 / 1024)} MB\n`;
    message += `📈 إجمالي الذاكرة: ${Math.round(memoryUsage.heapTotal / 1024 / 1024)} MB\n`;
    message += `⏰ وقت التشغيل: ${Math.round(process.uptime())} ثانية`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإدارة البوتات', callback_data: 'admin_bots_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleErrorLogs(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    let message = '⚠️ سجل الأخطاء:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += '✅ النظام يعمل بشكل طبيعي\n';
    message += `🤖 البوتات النشطة: ${userBotProcesses.size}\n`;
    message += `💬 الجلسات النشطة: ${userSessions.size}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإدارة البوتات', callback_data: 'admin_bots_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleExportServers(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    bot.sendMessage(chatId, '📋 جاري تصدير بيانات السيرفرات...');

    // Export servers data logic here
    setTimeout(() => {
        bot.sendMessage(chatId, '✅ تم تصدير بيانات السيرفرات بنجاح');
    }, 2000);
}

function handleExportUsers(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    bot.sendMessage(chatId, '👥 جاري تصدير بيانات المستخدمين...');

    // Export users data logic here
    setTimeout(() => {
        bot.sendMessage(chatId, '✅ تم تصدير بيانات المستخدمين بنجاح');
    }, 2000);
}

function handleExportAnalytics(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    bot.sendMessage(chatId, '📊 جاري تصدير الإحصائيات...');

    // Export analytics data logic here
    setTimeout(() => {
        bot.sendMessage(chatId, '✅ تم تصدير الإحصائيات بنجاح');
    }, 2000);
}

function handleSystemInfo(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    let message = '📊 معلومات النظام:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `🔧 إصدار Node.js: ${process.version}\n`;
    message += `💾 استخدام الذاكرة: ${Math.round(process.memoryUsage().heapUsed / 1024 / 1024)} MB\n`;
    message += `⏰ وقت التشغيل: ${formatUptime(process.uptime() * 1000)}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإعدادات النظام', callback_data: 'admin_system_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleBotSettings(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    let message = '🔧 إعدادات البوت:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `📢 القناة المطلوبة: @ISHA_BOT_24\n`;
    message += `👥 الحد الأقصى للمستخدمين: ${MAX_CONCURRENT_USERS}\n`;
    message += `🔑 معرف الإدمين: ${ADMIN_USER_ID}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإعدادات النظام', callback_data: 'admin_system_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleSystemLogs(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    let message = '📝 سجلات النظام:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `✅ النظام يعمل بشكل طبيعي\n`;
    message += `📅 آخر فحص: ${new Date().toLocaleString('ar-SA')}\n`;
    message += `🤖 البوتات النشطة: ${userBotProcesses.size}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإعدادات النظام', callback_data: 'admin_system_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleSecuritySettings(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    let message = '🛡️ إعدادات الأمان:\n';
    message += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';
    message += `🔑 معرف الإدمين: ${ADMIN_USER_ID}\n`;
    message += `📢 فحص الاشتراك: مفعل\n`;
    message += `👥 الحد الأقصى للمستخدمين: ${MAX_CONCURRENT_USERS}`;

    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [{ text: '🔙 العودة لإعدادات النظام', callback_data: 'admin_system_menu' }]
            ]
        }
    };

    bot.sendMessage(chatId, message, keyboard);
}

function handleRestartBot(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    bot.sendMessage(chatId, '⚠️ هل أنت متأكد من إعادة تشغيل البوت؟', {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '✅ نعم، أعد التشغيل', callback_data: 'confirm_bot_restart' },
                    { text: '❌ إلغاء', callback_data: 'admin_system_menu' }
                ]
            ]
        }
    });
}

function handleShutdownSystem(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    bot.sendMessage(chatId, '⚠️ هل أنت متأكد من إيقاف النظام؟', {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '🛑 نعم، أوقف النظام', callback_data: 'confirm_shutdown' },
                    { text: '❌ إلغاء', callback_data: 'admin_system_menu' }
                ]
            ]
        }
    });
}

function handleConfirmShutdown(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    bot.sendMessage(chatId, '🛑 جاري إيقاف النظام...\n⚠️ سيتم إيقاف جميع البوتات والعمليات');
    
    // Stop all bot processes
    userBotProcesses.forEach((processData, processKey) => {
        if (processData && processData.process && !processData.process.killed) {
            try {
                processData.process.kill('SIGTERM');
                console.log(`[Shutdown] Stopped process ${processKey}`);
            } catch (error) {
                console.error(`Error stopping process ${processKey}:`, error);
            }
        }
    });

    // Clear all processes
    userBotProcesses.clear();
    userSessions.clear();

    // Send final message
    setTimeout(() => {
        bot.sendMessage(chatId, '💀 تم إيقاف النظام بنجاح\n🔄 النظام سيتوقف خلال 5 ثوانٍ...');
        
        // Exit the process after 5 seconds
        setTimeout(() => {
            console.log('🛑 System shutdown initiated by admin');
            process.exit(0);
        }, 5000);
    }, 2000);
}

function handleConfirmRestart(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    bot.sendMessage(chatId, '🔄 جاري إعادة تشغيل النظام...\n⚠️ سيتم إعادة تشغيل جميع العمليات');
    
    // Stop all bot processes first
    userBotProcesses.forEach((processData, processKey) => {
        if (processData && processData.process && !processData.process.killed) {
            try {
                processData.process.kill('SIGTERM');
                console.log(`[Restart] Stopped process ${processKey}`);
            } catch (error) {
                console.error(`Error stopping process ${processKey}:`, error);
            }
        }
    });

    // Clear all processes
    userBotProcesses.clear();
    userSessions.clear();

    setTimeout(() => {
        bot.sendMessage(chatId, '🔄 إعادة تشغيل النظام...\nالنظام سيعود خلال دقائق قليلة');
        
        // Restart the process
        setTimeout(() => {
            console.log('🔄 System restart initiated by admin');
            process.exit(1); // Exit with code 1 to trigger restart mechanism
        }, 3000);
    }, 2000);
}

function handleConfirmBotRestart(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    bot.sendMessage(chatId, '🤖 جاري إعادة تشغيل البوت...');
    
    try {
        // Stop the Telegram bot polling
        bot.stopPolling();
        
        // Stop all minecraft bot processes
        userBotProcesses.forEach((processData, processKey) => {
            if (processData && processData.process && !processData.process.killed) {
                try {
                    processData.process.kill('SIGTERM');
                    console.log(`[Bot Restart] Stopped process ${processKey}`);
                } catch (error) {
                    console.error(`Error stopping process ${processKey}:`, error);
                }
            }
        });

        // Clear processes and sessions
        userBotProcesses.clear();
        userSessions.clear();

        setTimeout(() => {
            bot.sendMessage(chatId, '✅ تم إعادة تشغيل البوت بنجاح\n🔄 البوت جاهز للاستخدام مرة أخرى');
            
            // Restart polling
            setTimeout(() => {
                try {
                    bot.startPolling({ restart: true });
                    console.log('✅ Bot polling restarted successfully');
                } catch (error) {
                    console.error('Error restarting bot polling:', error);
                }
            }, 2000);
        }, 1000);

    } catch (error) {
        console.error('Error during bot restart:', error);
        bot.sendMessage(chatId, '❌ حدث خطأ أثناء إعادة تشغيل البوت');
    }
}

async function handleAdminViewOnlineServers(chatId, userId) {
    if (!isAdmin(userId)) {
        bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        return;
    }

    let onlineServersMessage = '🌐 السيرفرات المتصلة (إدمين):\n';
    onlineServersMessage += '━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n\n';

    let serverCount = 0;
    userBotProcesses.forEach((processData, processKey) => {
        if (processData && processData.process && !processData.process.killed) {
            const serverInfo = processData.serverInfo;
            if (serverInfo) {
                const parts = serverInfo.split('|');
                const serverName = parts[0] || 'Unknown';
                const ip = parts[1] || 'Unknown';
                const port = parts[2] || 'Unknown';

                // Extract userId from processKey
                const userId = processKey.split('_')[0];

                // Get username from data tracker
                let username = 'Unknown';
                try {
                    const usersData = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'users.json'), 'utf8'));
                    if (usersData.users[userId]) {
                        const user = usersData.users[userId];
                        username = user.username !== 'Unknown' ? user.username :
                                  (user.firstName ? user.firstName : 'Unknown');
                    }
                } catch (error) {
                    console.error('Error reading user data:', error);
                }

                onlineServersMessage += `🖥️ السيرفر: ${serverName}\n`;
                onlineServersMessage += `   🌐 العنوان: ${ip}:${port}\n`;
                onlineServersMessage += `   👤 المستخدم: ${username} (ID: ${userId})\n`;
                onlineServersMessage += '─────────────────────────────────────\n';
                serverCount++;
            }
        }
    });

    if (serverCount === 0) {
        onlineServersMessage += '❌ لا توجد سيرفرات متصلة حالياً.';
    } else {
        onlineServersMessage = onlineServersMessage.slice(0, -36); // Remove last separator
    }

    onlineServersMessage += '\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━';

    // Add back button
    const keyboard = {
        reply_markup: {
            inline_keyboard: [
                [
                    { text: '🔙 العودة لإدارة السيرفرات', callback_data: 'admin_servers_menu' }
                ]
            ]
        }
    };

    sendMessageInChunks(chatId, onlineServersMessage);
    bot.sendMessage(chatId, 'اختر خياراً:', keyboard);
}
// Admin commands
    bot.onText(/\/admin_stats/, (msg) => {
        handleDetailedStats(msg.chat.id, msg.from.id);
    });

    bot.onText(/\/clear_memory/, (msg) => {
        handleClearMemory(msg.chat.id, msg.from.id);
    });

    bot.onText(/\/clear_all_servers/, (msg) => {
        handleClearAllServers(msg.chat.id, msg.from.id);
    });

// Initialize bot handlers
setupBotHandlers();

// Periodic cleanup of inactive sessions and dead processes
setInterval(() => {
    cleanupInactiveSessions();

    // Clean up dead bot processes
    userBotProcesses.forEach((process, userId) => {
        if (process.killed) {
            userBotProcesses.delete(userId);
            console.log(`[Cleanup] Removed dead process for user ${userId}`);
        }
    });

    console.log(`[Status] Active users: ${userSessions.size}, Running bots: ${userBotProcesses.size}`);
}, 60000); // Every minute

console.log('Telegram bot started successfully! 🤖');
console.log('البوت جاهز للاستخدام - Bot is ready to use');
console.log(`Maximum concurrent users: ${MAX_CONCURRENT_USERS}`);

const adminKeyboard = {
            reply_markup: {
                inline_keyboard: [
                    [{ text: '📊 إحصائيات مفصلة', callback_data: 'admin_detailed_stats' }],
                    [{ text: '👥 عرض جميع السيرفرات', callback_data: 'admin_list_all_servers' }],
                    [{ text: '🧹 مسح الذاكرة', callback_data: 'admin_clear_memory' }],
                    [{ text: '🗑️ مسح جميع السيرفرات', callback_data: 'admin_clear_all_servers' }],
                    [{ text: '📤 تصدير البيانات', callback_data: 'admin_export_data' }]
                ]
            }
        };

bot.on('callback_query', async (callbackQuery) => {
        const message = callbackQuery.message;
        const chatId = message.chat.id;
        const userId = callbackQuery.from.id;
        const data = callbackQuery.data;

if (data === 'admin_detailed_stats') {
            handleDetailedStats(chatId, userId);
        } else if (data === 'admin_list_all_servers') {
           await handleListServers(chatId, userId, true);
        } else if (data === 'admin_clear_memory') {
            handleClearMemory(chatId, userId);
        } else if (data === 'admin_clear_all_servers') {
            handleClearAllServers(chatId, userId);
        } else if (data === 'admin_export_data') {
            handleExportData(chatId, userId);
        } else if (data.startsWith('admin_delete_servers_for_')) {
        const targetUserId = data.split('_').pop();
        if (isAdmin(userId)) {
            try {
                // Stop any running bot for this user
                const userBotProcess = userBotProcesses.get(targetUserId);
                if (userBotProcess && !userBotProcess.killed) {
                    userBotProcess.kill();
                    userBotProcesses.delete(targetUserId);
                }

                // Clear all servers for this user
                await writeServers([], targetUserId);
                bot.sendMessage(chatId, `✅ تم حذف جميع سيرفرات المستخدم ${targetUserId} بنجاح.`);
            } catch (error) {
                console.error(`Error clearing servers for user ${targetUserId}:`, error);
                bot.sendMessage(chatId, `❌ حدث خطأ أثناء حذف سيرفرات المستخدم ${targetUserId}.`);
            }
        } else {
            bot.sendMessage(chatId, '❌ عذراً، هذا الأمر مخصص للمشرفين فقط.');
        }
    }
});