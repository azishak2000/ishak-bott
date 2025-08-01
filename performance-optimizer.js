class PerformanceOptimizer {
    constructor() {
        this.requestCount = 0;
        this.responseTimes = [];
        this.startTime = Date.now();
    }

    recordRequest() {
        this.requestCount++;
    }

    recordResponseTime(responseTime) {
        this.responseTimes.push(responseTime);
        // Keep only last 100 response times to prevent memory leak
        if (this.responseTimes.length > 100) {
            this.responseTimes.shift();
        }
    }

    getAverageResponseTime() {
        if (this.responseTimes.length === 0) return 0;
        const sum = this.responseTimes.reduce((a, b) => a + b, 0);
        return sum / this.responseTimes.length;
    }

    getStats() {
        return {
            requestCount: this.requestCount,
            averageResponseTime: this.getAverageResponseTime(),
            uptime: Date.now() - this.startTime
        };
    }
}

module.exports = new PerformanceOptimizer();