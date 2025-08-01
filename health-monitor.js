
class HealthMonitor {
    constructor() {
        this.startTime = Date.now();
        this.checks = new Map();
        this.interval = null;
        this.isRunning = false;
    }

    start(intervalMs = 60000) {
        if (this.isRunning) {
            return;
        }

        this.isRunning = true;
        this.interval = setInterval(() => {
            this.performHealthCheck();
        }, intervalMs);

        console.log('🏥 Health monitor started');
    }

    stop() {
        if (this.interval) {
            clearInterval(this.interval);
            this.interval = null;
        }
        this.isRunning = false;
        console.log('🏥 Health monitor stopped');
    }

    performHealthCheck() {
        const memory = process.memoryUsage();
        const uptime = process.uptime();
        
        const health = {
            timestamp: new Date().toISOString(),
            uptime: uptime,
            memory: {
                heapUsed: Math.round(memory.heapUsed / 1024 / 1024),
                heapTotal: Math.round(memory.heapTotal / 1024 / 1024),
                external: Math.round(memory.external / 1024 / 1024)
            },
            cpu: process.cpuUsage(),
            status: 'healthy'
        };

        // Check for memory issues
        if (health.memory.heapUsed > 500) {
            health.status = 'warning';
            console.log('⚠️ High memory usage detected:', health.memory.heapUsed, 'MB');
        }

        this.checks.set(Date.now(), health);

        // Keep only last 100 checks
        if (this.checks.size > 100) {
            const oldestKey = Math.min(...this.checks.keys());
            this.checks.delete(oldestKey);
        }

        return health;
    }

    getHealthStatus() {
        const latest = Array.from(this.checks.values()).pop();
        return latest || this.performHealthCheck();
    }

    getHealthHistory() {
        return Array.from(this.checks.values());
    }
}

module.exports = new HealthMonitor();
