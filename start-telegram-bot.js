const fs = require('fs');
const path = require('path');

// Check if required files exist
const requiredFiles = ['telegram-bot.js', 'settings.json'];
const missingFiles = requiredFiles.filter(file => !fs.existsSync(file));

if (missingFiles.length > 0) {
    console.error('Missing required files:', missingFiles.join(', '));
    console.log('Please make sure all required files are present.');
    process.exit(1);
}

// Enhanced error handling for 24/7 operation
process.on('uncaughtException', (error) => {
    console.error('❌ Uncaught Exception:', error.message);

    // Handle bot conflict specifically
    if (error.message.includes('ETELEGRAM: 409 Conflict') || 
        error.message.includes('terminated by other getUpdates request')) {
        console.error('🚨 Bot conflict detected! Another bot instance is running.');
        console.log('🛑 Shutting down this instance to prevent conflicts...');
        process.exit(1);
    }

    console.log('🔄 Bot will continue running with enhanced error handling...');
    // Don't exit, just log the error for stability
});

process.on('unhandledRejection', (reason, promise) => {
    console.error('⚠️ Unhandled Rejection at:', promise, 'reason:', reason);

    // Handle bot conflict in promises
    if (reason && reason.toString().includes('ETELEGRAM: 409 Conflict')) {
        console.error('🚨 Bot conflict detected in promise! Another bot instance is running.');
        console.log('🛑 Shutting down this instance to prevent conflicts...');
        process.exit(1);
    }

    console.log('🔄 Bot will continue running with enhanced error handling...');
});

// Graceful shutdown handlers
process.on('SIGTERM', () => {
    console.log('📴 Received SIGTERM. Graceful shutdown...');
    // Give time for cleanup
    setTimeout(() => {
        process.exit(0);
    }, 2000);
});

process.on('SIGINT', () => {
    console.log('📴 Received SIGINT. Graceful shutdown...');
    // Give time for cleanup
    setTimeout(() => {
        process.exit(0);
    }, 2000);
});

// Start the bot with retry mechanism
function startBot() {
    try {
        console.log('🚀 Starting Telegram bot for 24/7 operation...');
        require('./telegram-bot.js');
        console.log('✅ Telegram bot started successfully!');

        

    } catch (error) {
        console.error('❌ Error starting bot:', error.message);
        console.log('🔄 Retrying in 10 seconds...');
        setTimeout(startBot, 10000);
    }
}

startBot();

// Enhanced health check and performance monitoring system
let healthCheckCount = 0;
setInterval(() => {
    healthCheckCount++;
    const memoryUsage = process.memoryUsage();
    const heapUsed = Math.round(memoryUsage.heapUsed / 1024 / 1024);
    const heapTotal = Math.round(memoryUsage.heapTotal / 1024 / 1024);
    const uptime = Math.round(process.uptime());

    console.log(`💚 Bot health check #${healthCheckCount} - ${new Date().toISOString()}`);
    console.log(`📊 Memory: ${heapUsed}MB/${heapTotal}MB | Uptime: ${uptime}s`);

    // Memory cleanup if usage is high
    if (heapUsed > 400) {
        console.log('⚠️ High memory usage detected, triggering cleanup...');
        if (global.gc) {
            global.gc();
            console.log('🧹 Garbage collection completed');
        }
    }

    // Advanced health metrics every 30 minutes
    if (healthCheckCount % 6 === 0) {
        const loadAvg = require('os').loadavg();
        const cpuUsage = process.cpuUsage();
        console.log(`📈 System Load: ${loadAvg[0].toFixed(2)} | CPU: ${cpuUsage.user + cpuUsage.system}μs`);
    }
}, 300000); // Every 5 minutes

// Keep alive for 24/7 operation
setInterval(() => {
    console.log(`💚 Keep-alive ping - Bot is running healthy`);
}, 600000); // Every 10 minutes

// Auto-restart mechanism for stability
let restartCount = 0;
const maxRestarts = 5;

process.on('exit', (code) => {
    if (code !== 0 && restartCount < maxRestarts) {
        restartCount++;
        console.log(`🔄 Bot crashed, restarting attempt ${restartCount}/${maxRestarts}...`);
        setTimeout(() => {
            require('child_process').spawn(process.argv[0], process.argv.slice(1), {
                stdio: 'inherit',
                detached: true
            });
        }, 5000);
    }
});

console.log('🤖 Bot system initialized and ready for 24/7 operation');