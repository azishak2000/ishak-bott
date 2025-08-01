const fs = require('fs');
const path = require('path');

class DataTracker {
    constructor() {
        this.dataDir = path.join(__dirname, 'data');
        this.ensureDataDirectory();
        this.initializeFiles();
    }

    ensureDataDirectory() {
        if (!fs.existsSync(this.dataDir)) {
            fs.mkdirSync(this.dataDir, { recursive: true });
        }
    }

    initializeFiles() {
        const files = {
            'users.json': { users: {} },
            'traffic.json': { commands: {}, total: 0, today: 0, lastReset: new Date().toDateString() },
            'followers.json': { followers: {} },
            'user_activities.json': { activities: [] },
            'server_stats.json': { servers: {} }
        };

        Object.entries(files).forEach(([filename, defaultContent]) => {
            const filePath = path.join(this.dataDir, filename);
            if (!fs.existsSync(filePath)) {
                fs.writeFileSync(filePath, JSON.stringify(defaultContent, null, 2));
            }
        });
    }

    trackUser(userId, userInfo) {
        try {
            const usersData = this.readFile('users.json');
            if (!usersData.users[userId]) {
                usersData.users[userId] = {
                    id: userId,
                    username: userInfo.username || 'Unknown',
                    firstName: userInfo.first_name || 'Unknown',
                    lastSeen: new Date().toISOString(),
                    totalCommands: 0,
                    joinDate: new Date().toISOString()
                };
            } else {
                usersData.users[userId].lastSeen = new Date().toISOString();
                usersData.users[userId].username = userInfo.username || usersData.users[userId].username;
                usersData.users[userId].firstName = userInfo.first_name || usersData.users[userId].firstName;
            }
            this.writeFile('users.json', usersData);
        } catch (error) {
            console.error('Error tracking user:', error);
        }
    }

    trackCommand(userId, command, metadata = {}) {
        try {
            // Update user command count
            const usersData = this.readFile('users.json');
            if (usersData.users[userId]) {
                usersData.users[userId].totalCommands = (usersData.users[userId].totalCommands || 0) + 1;
                this.writeFile('users.json', usersData);
            }

            // Update traffic data
            const trafficData = this.readFile('traffic.json');
            const today = new Date().toDateString();

            if (trafficData.lastReset !== today) {
                trafficData.today = 0;
                trafficData.lastReset = today;
            }

            trafficData.commands[command] = (trafficData.commands[command] || 0) + 1;
            trafficData.total += 1;
            trafficData.today += 1;

            this.writeFile('traffic.json', trafficData);
        } catch (error) {
            console.error('Error tracking command:', error);
        }
    }

    trackFollower(userId, action) {
        try {
            const followersData = this.readFile('followers.json');
            followersData.followers[userId] = {
                action: action,
                timestamp: new Date().toISOString()
            };
            this.writeFile('followers.json', followersData);
        } catch (error) {
            console.error('Error tracking follower:', error);
        }
    }

    trackServerAction(userId, action, serverInfo) {
        try {
            const serverData = this.readFile('server_stats.json');
            
            // Ensure servers object exists
            if (!serverData.servers) {
                serverData.servers = {};
            }
            
            const serverId = `${serverInfo.ip}:${serverInfo.port}`;

            if (!serverData.servers[serverId]) {
                serverData.servers[serverId] = {
                    name: serverInfo.name,
                    ip: serverInfo.ip,
                    port: serverInfo.port,
                    actions: [],
                    usageCount: 0
                };
            }

            serverData.servers[serverId].actions.push({
                userId: userId,
                action: action,
                timestamp: new Date().toISOString()
            });

            if (action === 'bot_started') {
                serverData.servers[serverId].usageCount += 1;
            }

            this.writeFile('server_stats.json', serverData);
        } catch (error) {
            console.error('Error tracking server action:', error);
        }
    }

    getAnalytics() {
        try {
            const usersData = this.readFile('users.json');
            const trafficData = this.readFile('traffic.json');
            const followersData = this.readFile('followers.json');
            const serverData = this.readFile('server_stats.json');

            // Ensure all data objects have required properties
            const users = Object.values(usersData.users || {});
            const today = new Date();
            today.setHours(0, 0, 0, 0);

            const newToday = users.filter(user => {
                if (!user.joinDate) return false;
                const joinDate = new Date(user.joinDate);
                return joinDate >= today;
            }).length;

            const topCommands = Object.entries(trafficData.commands || {})
                .map(([command, count]) => ({ command, count }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 10);

            // Ensure servers object exists before accessing it
            const servers = serverData.servers || {};
            const mostUsedServer = Object.values(servers)
                .sort((a, b) => (b.usageCount || 0) - (a.usageCount || 0))[0];

            return {
                users: {
                    total: users.length,
                    active: users.filter(user => {
                        if (!user.lastSeen) return false;
                        const lastSeen = new Date(user.lastSeen);
                        return (Date.now() - lastSeen.getTime()) < 24 * 60 * 60 * 1000; // Active in last 24h
                    }).length,
                    newToday: newToday
                },
                traffic: {
                    total: trafficData.total || 0,
                    today: trafficData.today || 0,
                    topCommands: topCommands,
                    peakHour: null // Could be implemented with more detailed tracking
                },
                followers: {
                    total: Object.keys(followersData.followers || {}).length,
                    active: Object.keys(followersData.followers || {}).length
                },
                servers: {
                    totalAdded: Object.keys(servers).length,
                    active: Object.keys(servers).length,
                    mostUsed: mostUsedServer ? {
                        name: mostUsedServer.name,
                        usageCount: mostUsedServer.usageCount
                    } : null
                },
                activities: {
                    recent: [],
                    activeSessions: 0
                }
            };
        } catch (error) {
            console.error('Error getting analytics:', error);
            return {
                users: { total: 0, active: 0, newToday: 0 },
                traffic: { total: 0, today: 0, topCommands: [], peakHour: null },
                followers: { total: 0, active: 0 },
                servers: { totalAdded: 0, active: 0, mostUsed: null },
                activities: { recent: [], activeSessions: 0 }
            };
        }
    }

    exportAllData() {
        try {
            const exportData = {
                users: this.readFile('users.json'),
                traffic: this.readFile('traffic.json'),
                followers: this.readFile('followers.json'),
                servers: this.readFile('server_stats.json'),
                exportDate: new Date().toISOString()
            };

            const exportPath = path.join(__dirname, `data_export_${Date.now()}.json`);
            fs.writeFileSync(exportPath, JSON.stringify(exportData, null, 2));
            return exportPath;
        } catch (error) {
            console.error('Error exporting data:', error);
            return null;
        }
    }

    readFile(filename) {
        try {
            const filePath = path.join(this.dataDir, filename);
            const data = fs.readFileSync(filePath, 'utf8');
            return JSON.parse(data);
        } catch (error) {
            console.error(`Error reading ${filename}:`, error);
            return {};
        }
    }

    writeFile(filename, data) {
        try {
            const filePath = path.join(this.dataDir, filename);
            fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
        } catch (error) {
            console.error(`Error writing ${filename}:`, error);
        }
    }
}

module.exports = DataTracker;