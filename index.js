const mineflayer = require('mineflayer');
const { Vec3 } = require('vec3');
const Movements = require('mineflayer-pathfinder').Movements;
const pathfinder = require('mineflayer-pathfinder').pathfinder;
const { GoalBlock } = require('mineflayer-pathfinder').goals;
const net = require('net');

// Load config based on bot number - moved to be accessible globally
const botNumber = process.env.BOT_NUMBER || '1';
const configFile = botNumber === '2' ? './settings-bot2.json' : './settings.json';
const config = require(configFile);
const express = require('express');
const fs = require('fs').promises;
const fsSync = require('fs');
const path = require('path');
const performanceOptimizer = require('./performance-optimizer');

// Optimize Express app with compression and better settings
const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '1mb' }));
let serverStarted = false;

// Middleware for performance tracking
app.use((req, res, next) => {
  const startTime = Date.now();
  performanceOptimizer.recordRequest();

  res.on('finish', () => {
    const responseTime = Date.now() - startTime;
    performanceOptimizer.recordResponseTime(responseTime);
  });

  next();
});

// Only start Express server if this is not a spawned child process
if (!process.env.CHILD_PROCESS) {
  app.get('/', (req, res) => {
    res.send('Multi-Server Bot is running');
  });



  const server = app.listen(8000, '0.0.0.0', () => {
    console.log('✅ Express server started on 0.0.0.0:8000');
    console.log('🌐 Server is accessible externally');
    console.log('📊 Web Dashboard available on port 5000');
    serverStarted = true;
  }).on('error', (err) => {
    console.error('❌ Server error:', err.message);
    if (err.code === 'EADDRINUSE') {
      console.log('🔄 Port 8000 is busy, trying port 3000...');
      server.listen(3000, '0.0.0.0');
    }
  });

  // Handle server shutdown gracefully
  process.on('SIGTERM', () => {
    console.log('📴 Shutting down Express server...');
    server.close(() => {
      console.log('✅ Express server closed');
    });
  });
}

// Store multiple bot instances with connection management
const activeBots = new Map();
const MAX_CONCURRENT_BOTS = 100; // Limit total concurrent bot connections
const connectionQueue = new Map(); // Queue for pending connections

// Global bed tracking for coordination between bots
const globalUsedBeds = new Map();

// Enhanced function to check if server is online with multiple validation methods
async function checkServerOnline(host, port) {
  return new Promise((resolve) => {
    const timeout = 8000; // Increased to 8 second timeout
    const socket = new net.Socket();
    let resolved = false;

    const cleanup = () => {
      if (!resolved) {
        resolved = true;
        socket.destroy();
      }
    };

    const timer = setTimeout(() => {
      cleanup();
      console.log(`\x1b[33m[ServerCheck] Timeout checking ${host}:${port}\x1b[0m`);
      resolve(false);
    }, timeout);

    socket.setTimeout(timeout);

    socket.on('connect', () => {
      if (!resolved) {
        resolved = true;
        clearTimeout(timer);
        socket.destroy();
        console.log(`\x1b[32m[ServerCheck] ✅ ${host}:${port} is online\x1b[0m`);
        resolve(true);
      }
    });

    socket.on('timeout', () => {
      cleanup();
      clearTimeout(timer);
      console.log(`\x1b[33m[ServerCheck] Connection timeout to ${host}:${port}\x1b[0m`);
      resolve(false);
    });

    socket.on('error', (error) => {
      cleanup();
      clearTimeout(timer);
      console.log(`\x1b[33m[ServerCheck] Connection error to ${host}:${port}: ${error.code || error.message}\x1b[0m`);
      resolve(false);
    });

    try {
      // Enhanced connection setup
      socket.setKeepAlive(true, 0);
      socket.setNoDelay(true);
      socket.connect(parseInt(port), host);
    } catch (error) {
      cleanup();
      clearTimeout(timer);
      console.log(`\x1b[31m[ServerCheck] Failed to initiate connection to ${host}:${port}: ${error.message}\x1b[0m`);
      resolve(false);
    }
  });
}

async function readAllServers(userId = null) {
  try {
    const SERVERS_DIR = path.join(__dirname, 'user_servers');
    const allServers = [];

    if (!fsSync.existsSync(SERVERS_DIR)) {
      return [];
    }

    if (userId) {
      // Read only servers for specific user
      const userFilePath = path.join(SERVERS_DIR, `${userId}.txt`);
      if (fsSync.existsSync(userFilePath)) {
        const userData = await fs.readFile(userFilePath, 'utf8');
        const userServers = userData.trim().split('\n').filter(line => line.trim() !== '');
        allServers.push(...userServers);
      }
    } else {
      // Read servers from all users (admin functionality) - optimized with concurrent reads
      const userFiles = (await fs.readdir(SERVERS_DIR)).filter(file => file.endsWith('.txt'));
      const readPromises = userFiles.map(async (file) => {
        try {
          const userFilePath = path.join(SERVERS_DIR, file);
          const userData = await fs.readFile(userFilePath, 'utf8');
          return userData.trim().split('\n').filter(line => line.trim() !== '');
        } catch (error) {
          console.error(`Error reading ${file}:`, error);
          return [];
        }
      });

      const results = await Promise.all(readPromises);
      results.forEach(servers => allServers.push(...servers));
    }
    return allServers;
  } catch (error) {
    console.error('Error reading servers:', error);
    return [];
  }
}

function createBot(serverInfo, serverIndex, userId = null) {
  const [name, ip, port] = serverInfo.split('|');
  const serverKey = `${ip}:${port}`;

  // Bot number already declared globally

  // Check if bot already exists for this server
  if (activeBots.has(serverKey)) {
    console.log(`\x1b[33m[SingleBot] Bot already connected to ${name}. Skipping duplicate connection.\x1b[0m`);
    return null;
  }

  // Enhanced server validation before attempting connection
  console.log(`\x1b[36m[Connection] Pre-validating server ${name} (${ip}:${port})...\x1b[0m`);

  // Validate IP/hostname format
  const ipRegex = /^(?:[0-9]{1,3}\.){3}[0-9]{1,3}$|^[a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9\-]{0,61}[a-zA-Z0-9])?)*$/;
  if (!ipRegex.test(ip)) {
    console.log(`\x1b[31m[Connection] Invalid IP/hostname format: ${ip}\x1b[0m`);
    return null;
  }

  // Validate port range
  const portNum = parseInt(port);
  if (isNaN(portNum) || portNum < 1 || portNum > 65535) {
    console.log(`\x1b[31m[Connection] Invalid port number: ${port}\x1b[0m`);
    return null;
  }

  // Check connection limits
  if (activeBots.size >= MAX_CONCURRENT_BOTS) {
    console.log(`\x1b[33m[SingleBot] Connection limit reached (${MAX_CONCURRENT_BOTS}). Queuing connection to ${name}\x1b[0m`);

    if (!connectionQueue.has(serverKey)) {
      connectionQueue.set(serverKey, { serverInfo, serverIndex, timestamp: Date.now() });
    }
    return null;
  }

  console.log(`\x1b[36m[SingleBot] Creating bot for server: ${name} (${ip}:${port}) [${activeBots.size + 1}/${MAX_CONCURRENT_BOTS}]\x1b[0m`);
  const baseUsername = config['bot-account']['username'];
  const botUsername = botNumber === '1' ? baseUsername : `${baseUsername}_${botNumber}`;

  // Enhanced bot configuration for stronger connections
  const botConfig = {
    username: botUsername,
    password: config['bot-account']['password'],
    auth: config['bot-account']['type'],
    host: ip,
    port: parseInt(port),
    version: config.server.version,
    connectTimeout: 120000, // 2 minutes for initial connection
    checkTimeoutInterval: 30000, // Check every 30 seconds
    keepAlive: true,
    hideErrors: false,
    skipValidation: false,
    stream: false,
    // Longer timeouts for stability
    closeTimeout: 60000, // 1 minute close timeout
    noPongTimeout: 300000, // 5 minute pong timeout (much longer)
    compressionThreshold: 256,
    onMsLegacy: false,
    // Enhanced network optimization
    tcpNoDelay: true,
    keepAlive: true,
    keepAliveInitialDelay: 30000, // 30 second initial delay
    // Additional stability settings
    packetThrottleTimeout: 100,
    respawn: true
  };

  // Add retry logic with exponential backoff
  let connectionAttempts = 0;
  const maxRetries = 5;
  const baseDelay = 5000; // 5 seconds base delay

  // Declare mcData variable in broader scope
  let mcData = null;
  let defaultMove = null;

  const createBotWithRetry = async () => {
    try {
      connectionAttempts++;
      console.log(`\x1b[36m[Connection] Attempt ${connectionAttempts}/${maxRetries} for ${name}\x1b[0m`);

      // Pre-connection server availability check
      const isServerOnline = await checkServerOnline(ip, port);
      if (!isServerOnline) {
        throw new Error(`Server ${name} is not responding to connection checks`);
      }

      console.log(`\x1b[32m[Connection] Server ${name} is responding, proceeding with bot connection...\x1b[0m`);

      const bot = mineflayer.createBot(botConfig);

        bot.loadPlugin(pathfinder);
        mcData = require('minecraft-data')(bot.version);
        defaultMove = new Movements(bot, mcData);

        // Enhanced socket monitoring
        if (bot._client && bot._client.socket) {
          const socket = bot._client.socket;

          // Configure socket for better performance
          socket.setKeepAlive(true, 60000); // 1 minute keepalive
          socket.setNoDelay(true);
          socket.setTimeout(300000); // 5 minute socket timeout

          // Monitor socket events
          socket.on('timeout', () => {
            console.log(`\x1b[33m[Socket] Bot ${botNumber} socket timeout for ${name}\x1b[0m`);
          });

          socket.on('error', (error) => {
            console.log(`\x1b[31m[Socket] Bot ${botNumber} socket error for ${name}: ${error.code || error.message}\x1b[0m`);
          });

          socket.on('close', (hadError) => {
            console.log(`\x1b[33m[Socket] Bot ${botNumber} socket closed for ${name}, hadError: ${hadError}\x1b[0m`);
          });

          // Add buffer monitoring
          socket.on('drain', () => {
            console.log(`\x1b[36m[Socket] Bot ${botNumber} socket buffer drained for ${name}\x1b[0m`);
          });
        }

        // Add connection success validation
        bot.once('login', () => {
          console.log(`\x1b[32m[Connection] Bot ${botNumber} successfully logged into ${name}\x1b[0m`);

          // Additional socket configuration after login
          if (bot._client && bot._client.socket) {
            const socket = bot._client.socket;

            // Optimize for Minecraft traffic
            try {
              if (socket.setMaxSendSegment) {
                socket.setMaxSendSegment(1460); // Standard Ethernet MSS
              }

              // Set receive buffer size if available
              if (socket.setRecvBufferSize) {
                socket.setRecvBufferSize(65536); // 64KB
              }

              // Set send buffer size if available
              if (socket.setSendBufferSize) {
                socket.setSendBufferSize(65536); // 64KB
              }

            } catch (err) {
              console.log(`\x1b[33m[Socket] Bot ${botNumber} socket optimization warning: ${err.message}\x1b[0m`);
            }
          }
        });

        // Enhanced connection monitoring
        bot.once('connect', () => {
          console.log(`\x1b[32m[Connection] Bot ${botNumber} established TCP connection to ${name}\x1b[0m`);
        });

        // Monitor bot client state
        bot.on('packet', (data, meta) => {
          // Track last packet time for connection health
          bot._lastPacketTime = Date.now();
        });

        return bot;

    } catch (error) {
      console.log(`\x1b[31m[Connection] Attempt ${connectionAttempts} failed for ${name}: ${error.message}\x1b[0m`);

      if (connectionAttempts < maxRetries) {
        const delay = baseDelay * Math.pow(2, connectionAttempts - 1); // Exponential backoff
        console.log(`\x1b[33m[Connection] Retrying in ${delay / 1000} seconds...\x1b[0m`);

        await new Promise(resolve => setTimeout(resolve, delay));
        return createBotWithRetry();
      } else {
        console.log(`\x1b[31m[Connection] All ${maxRetries} attempts failed for ${name}\x1b[0m`);
        throw error;
      }
    }
  };

  // Execute bot creation with retry logic
  const botPromise = createBotWithRetry();

  return botPromise.then(bot => {
    if (!bot) return null;

    let pendingPromise = Promise.resolve();

  function sendRegister(password) {
      return new Promise((resolve, reject) => {
        bot.chat(`/register ${password} ${password}`);
        console.log(`[Auth Bot] Sent /register command.`);

        const timeout = setTimeout(() => {
          reject(`Registration timeout for bot`);
        }, 10000);

        bot.once('chat', (username, message) => {
          clearTimeout(timeout);
          console.log(`[ChatLog Bot] <${username}> ${message}`);

          if (message.includes('successfully registered') || message.includes('already registered')) {
            console.log(`[INFO Bot] Registration confirmed.`);
            resolve();
          } else if (message.includes('Invalid command')) {
            reject(`Registration failed for bot: Invalid command. Message: "${message}"`);
          } else {
            resolve(); // Continue anyway
          }
        });
      });
    }

    function sendLogin(password) {
      return new Promise((resolve, reject) => {
        bot.chat(`/login ${password}`);
        console.log(`[Auth Bot] Sent /login command.`);

        const timeout = setTimeout(() => {
          reject(`Login timeout for bot`);
        }, 10000);

        bot.once('chat', (username, message) => {
          clearTimeout(timeout);
          console.log(`[ChatLog Bot] <${username}> ${message}`);

          if (message.includes('successfully logged in')) {
            console.log(`[INFO Bot] Login successful.`);
            resolve();
          } else if (message.includes('Invalid password')) {
            reject(`Login failed for bot: Invalid password. Message: "${message}"`);
          } else if (message.includes('not registered')) {
            reject(`Login failed for bot: Not registered. Message: "${message}"`);
          } else {
            resolve(); // Continue anyway
          }
        });
      });
    }

  bot.once('spawn', () => {
    console.log(`\x1b[32m[AfkBot] ✅ Bot ${botNumber} successfully connected and spawned on server: ${name}\x1b[0m`);
    console.log(`\x1b[36m[AfkBot] 🎮 Bot ${botNumber} is now active and running on ${ip}:${port}\x1b[0m`);

    // Send notification to Telegram
    if (process.env.TELEGRAM_CHAT_ID) {
      const TelegramBot = require('node-telegram-bot-api');
      const config = require('./bot-config');
      const telegramBot = new TelegramBot(config.BOT_TOKEN);

      telegramBot.sendMessage(process.env.TELEGRAM_CHAT_ID, `✅ البوت ${botNumber} دخل السيرفر بنجاح! 🎮`).catch(err => {
        console.error('Error sending Telegram message:', err);
      });
    }

    // Set bot settings after spawn
    if (bot.settings) {
      bot.settings.colorsEnabled = false;
    }

    if (config.utils['auto-auth'].enabled) {
      console.log(`[INFO Bot] Started auto-auth module`);

      const password = config.utils['auto-auth'].password;

      pendingPromise = pendingPromise
        .then(() => sendRegister(password))
        .then(() => sendLogin(password))
        .catch(error => console.error(`[ERROR Bot${serverIndex + 1}]`, error));
    }

    if (config.utils['chat-messages'].enabled) {
      console.log(`[INFO Bot] Started chat-messages module`);
      const messages = config.utils['chat-messages']['messages'];

      if (config.utils['chat-messages'].repeat) {
        const delay = config.utils['chat-messages']['repeat-delay'];
        let i = 0;

        let msg_timer = setInterval(() => {
          if (!bot.entity || isSleeping || isInBed) return; // Check if bot is still connected or sleeping

          bot.chat(`${messages[i]}`);

          if (i + 1 === messages.length) {
            i = 0;
          } else {
            i++;
          }
        }, delay * 1000);

        bot.on('end', () => {
          clearInterval(msg_timer);
        });
      } else {
        messages.forEach((msg) => {
          bot.chat(`${msg}`);
        });
      }
    }

    const pos = config.position;

    if (config.position.enabled) {
      console.log(
        `\x1b[32m[Afk Bot] Starting to move to target location (${pos.x}, ${pos.y}, ${pos.z})\x1b[0m`
      );
      bot.pathfinder.setMovements(defaultMove);
      bot.pathfinder.setGoal(new GoalBlock(pos.x, pos.y, pos.z));
    }

    if (config.utils['anti-afk'].enabled) {
      console.log(`[AntiAFK] Starting HYPER-ACTIVE movement system for maximum activity!`);

      let afkActions = ['jump', 'forward', 'back', 'left', 'right', 'sprint'];
      let complexActions = ['forward', 'back', 'left', 'right'];
      let isMoving = false;
      let movementPattern = 0;

      // Store all intervals for proper cleanup
      const intervals = [];

      // HYPER-ACTIVE anti-AFK system - much more movement!
      const hyperActiveInterval = setInterval(() => {
        if (!bot.entity || isMoving) return;

        isMoving = true;

        // Stop all previous actions first
        afkActions.forEach(action => bot.setControlState(action, false));
        bot.setControlState('sneak', false);
        bot.setControlState('sprint', false);

        // More complex movement patterns
        const actionCount = Math.random() < 0.5 ? 3 : Math.random() < 0.8 ? 4 : 5;
        const actionSequence = [];

        // Create more dynamic movement sequences
        for (let i = 0; i < actionCount; i++) {
          if (Math.random() < 0.7) {
            actionSequence.push(complexActions[Math.floor(Math.random() * complexActions.length)]);
          } else {
            actionSequence.push(afkActions[Math.floor(Math.random() * afkActions.length)]);
          }
        }

        let sequenceIndex = 0;

        const performNextAction = () => {
          if (sequenceIndex < actionSequence.length && bot.entity) {
            const action = actionSequence[sequenceIndex];
            bot.setControlState(action, true);

            // More frequent sprinting for extra movement
            if (Math.random() < 0.6) {
              bot.setControlState('sprint', true);
            }

            // Much more frequent sneaking
            if (config.utils['anti-afk'].sneak && Math.random() < 0.7) {
              bot.setControlState('sneak', true);
            }

            // MUCH more jumping - almost constant!
            if (Math.random() < 0.8) {
              bot.setControlState('jump', true);
              setTimeout(() => {
                if (bot.entity) bot.setControlState('jump', false);
              }, 150 + Math.random() * 200);
            }

            // Constant look around - much more dynamic
            if (Math.random() < 0.9) {
              const yaw = bot.entity.yaw + (Math.random() - 0.5) * 2.5;
              const pitch = bot.entity.pitch + (Math.random() - 0.5) * 1.5;
              bot.look(yaw, pitch);
            }

            // Random circle movements
            if (Math.random() < 0.4) {
              movementPattern++;
              const circleActions = ['left', 'forward', 'right', 'forward'];
              const circleAction = circleActions[movementPattern % 4];
              bot.setControlState(circleAction, true);
              setTimeout(() => {
                if (bot.entity) bot.setControlState(circleAction, false);
              }, 200 + Math.random() * 300);
            }

            sequenceIndex++;

            // Longer action duration for more visible movement
            setTimeout(() => {
              if (bot.entity) {
                bot.setControlState(action, false);
                bot.setControlState('sprint', false);
                if (config.utils['anti-afk'].sneak) {
                  bot.setControlState('sneak', false);
                }
              }

              if (sequenceIndex < actionSequence.length) {
                setTimeout(performNextAction, 50 + Math.random() * 100);
              } else {
                isMoving = false;
              }
            }, 700 + Math.random() * 600);
          } else {
            isMoving = false;
          }
        };

        performNextAction();

      }, 8000 + Math.random() * 4000); // Every 8-12 seconds - reduced frequency
      intervals.push(hyperActiveInterval);

      // CONSTANT micro-movements
      const constantMovementInterval = setInterval(() => {
        if (!bot.entity || isMoving) return;

        // MUCH higher frequency micro movements
        if (Math.random() < 0.8) {
          const microAction = afkActions[Math.floor(Math.random() * afkActions.length)];
          bot.setControlState(microAction, true);

          // Add sprint to micro movements too
          if (Math.random() < 0.4) {
            bot.setControlState('sprint', true);
          }

          setTimeout(() => {
            if (bot.entity) {
              bot.setControlState(microAction, false);
              bot.setControlState('sprint', false);
            }
          }, 100 + Math.random() * 150);
        }

        // CONSTANT look around
        if (Math.random() < 0.9) {
          const yaw = bot.entity.yaw + (Math.random() - 0.5) * 2.0;
          const pitch = bot.entity.pitch + (Math.random() - 0.5) * 1.2;
          bot.look(yaw, pitch);
        }

        // Random jumping in micro movements
        if (Math.random() < 0.6) {
          bot.setControlState('jump', true);
          setTimeout(() => {
            if (bot.entity) bot.setControlState('jump', false);
          }, 100);
        }

      }, 5000 + Math.random() * 3000); // Every 5-8 seconds - reduced frequency
      intervals.push(constantMovementInterval);

      // SUPER frequent heartbeat activity
      const superHeartbeatInterval = setInterval(() => {
        if (!bot.entity) return;

        try {
          // Much higher frequency activity
          if (Math.random() < 0.7) {
            const quickAction = afkActions[Math.floor(Math.random() * afkActions.length)];
            bot.setControlState(quickAction, true);

            // Add sprint to heartbeat
            if (Math.random() < 0.5) {
              bot.setControlState('sprint', true);
            }

            setTimeout(() => {
              if (bot.entity) {
                bot.setControlState(quickAction, false);
                bot.setControlState('sprint', false);
              }
            }, 60 + Math.random() * 80);
          }

          // Constant head movement
          if (Math.random() < 0.8) {
            const yaw = bot.entity.yaw + (Math.random() - 0.5) * 1.8;
            bot.look(yaw, bot.entity.pitch);
          }
        } catch (error) {
          // Ignore errors
        }
      }, 15000 + Math.random() * 10000); // Every 15-25 seconds - much less frequent
      intervals.push(superHeartbeatInterval);

      // Add random walking patterns
      const walkingPatternInterval = setInterval(() => {
        if (!bot.entity || isMoving) return;

        // Random walking in patterns
        if (Math.random() < 0.6) {
          const patterns = [
            ['forward', 'right', 'back', 'left'], // Square
            ['forward', 'forward', 'right', 'right'], // Rectangle
            ['left', 'forward', 'right', 'back'], // Circle
            ['jump', 'forward', 'jump', 'back'] // Jump pattern
          ];

          const selectedPattern = patterns[Math.floor(Math.random() * patterns.length)];
          let patternIndex = 0;

          const executePattern = () => {
            if (patternIndex < selectedPattern.length && bot.entity) {
              const action = selectedPattern[patternIndex];
              bot.setControlState(action, true);

              if (Math.random() < 0.7) {
                bot.setControlState('sprint', true);
              }

              setTimeout(() => {
                if (bot.entity) {
                  bot.setControlState(action, false);
                  bot.setControlState('sprint', false);
                }

                patternIndex++;
                if (patternIndex < selectedPattern.length) {
                  setTimeout(executePattern, 300 + Math.random() * 200);
                }
              }, 400 + Math.random() * 300);
            }
          };

          executePattern();
        }
      }, 20000 + Math.random() * 10000); // Every 20-30 seconds - reduced frequency
      intervals.push(walkingPatternInterval);

      // Clean up intervals when bot ends
      bot.on('end', () => {
        intervals.forEach(interval => clearInterval(interval));
        console.log(`[AntiAFK] Cleaned up ${intervals.length} intervals for bot ${botNumber}`);
      });
    }

    // Sleep mode state - shared between bots
    let isSleeping = false;
    let lastTimeOfDay = null;

    // Add bed check
    let isInBed = false;

    // Store placed bed position
    let placedBedPosition = null;

    // Bot coordination for sleep  
    let shouldCoordinateSleep = true;

    // Function to track bed usage globally
    const trackUsedBed = (bedPosition) => {
        const bedKey = `${bedPosition.x},${bedPosition.y},${bedPosition.z}`;
        globalUsedBeds.set(bedKey, {
            botNumber: botNumber,
            userId: userId,
            timestamp: Date.now()
        });
        placedBedPosition = bedPosition;
        console.log(`[AfkBot] Bot ${botNumber} is now using bed at: ${bedPosition}`);
    };

    // Function to check if bed is available
    const isBedAvailable = (bedPosition) => {
        const bedKey = `${bedPosition.x},${bedPosition.y},${bedPosition.z}`;
        const bedData = globalUsedBeds.get(bedKey);

        if (!bedData) return true; // Bed is free

        // Check if bed usage is stale (more than 2 minutes old)
        if (Date.now() - bedData.timestamp > 120000) {
            globalUsedBeds.delete(bedKey);
            return true;
        }

        // Bed is occupied by another bot
        return false;
    };

    // Enhanced bed discovery that avoids occupied beds
    const findAndSleep = async () => {
        if (isInBed) return; // Already in bed

        // Check if it's still night before starting sleep sequence
        if (bot.time && bot.time.timeOfDay < 13000 && bot.time.timeOfDay > 0) {
            console.log(`[AfkBot] Bot ${botNumber} - It's no longer night (${bot.time.timeOfDay} ticks), canceling sleep attempt`);
            isSleeping = false;
            return;
        }

        console.log(`[AfkBot] Bot ${botNumber} starting coordinated bed discovery...`);

        // Get bed block data for MC 1.12.1
        let bedId = mcData.blocksByName.bed?.id;
        if (!bedId) {
            console.log(`[AfkBot] Bot ${botNumber} - Bed block type not found for MC 1.12.1`);
            return;
        }

        console.log(`[AfkBot] Bot ${botNumber} searching for available beds (ID: ${bedId})...`);

        // Smart bed discovery with coordination
        const discoverBeds = () => {
            const validBeds = [];
            const botPos = bot.entity.position;

            // Progressive search with validation
            const searchRadii = [8, 16, 24, 32, 48];

            for (const radius of searchRadii) {
                try {
                    const foundBeds = bot.findBlocks({
                        matching: bedId,
                        maxDistance: radius,
                        count: 50
                    });

                    console.log(`[AfkBot] Bot ${botNumber} - Radius ${radius}: Found ${foundBeds.length} beds`);

                    for (const bedPos of foundBeds) {
                        // Skip if already found this bed
                        if (validBeds.some(b => b.x === bedPos.x && b.y === bedPos.y && b.z === bedPos.z)) {
                            continue;
                        }

                        // Check if bed is available (not occupied by another bot)
                        if (!isBedAvailable(bedPos)) {
                            console.log(`[AfkBot] Bot ${botNumber} - Bed at ${bedPos} is occupied by another bot, skipping`);
                            continue;
                        }

                        // Validate bed block
                        const bedBlock = bot.blockAt(bedPos);
                        if (!bedBlock || (bedBlock.name !== 'bed' && !bedBlock.name.includes('bed'))) {
                            continue;
                        }

                        // Check accessibility
                        const abovePos = bedPos.offset(0, 1, 0);
                        const aboveBlock = bot.blockAt(abovePos);
                        const isAccessible = !aboveBlock || aboveBlock.name === 'air';

                        // Check surrounding area for accessibility
                        const surroundingPositions = [
                            bedPos.offset(1, 0, 0), bedPos.offset(-1, 0, 0),
                            bedPos.offset(0, 0, 1), bedPos.offset(0, 0, -1)
                        ];

                        let accessibleSides = 0;
                        for (const pos of surroundingPositions) {
                            const block = bot.blockAt(pos);
                            const aboveBlock = bot.blockAt(pos.offset(0, 1, 0));
                            if ((!block || block.name === 'air') && (!aboveBlock || aboveBlock.name === 'air')) {
                                accessibleSides++;
                            }
                        }

                        // Calculate distance and pathfinding score
                        const distance = botPos.distanceTo(bedPos);
                        const heightDiff = Math.abs(botPos.y - bedPos.y);

                        // Score bed based on accessibility and distance
                        const score = (isAccessible ? 50 : 0) + 
                                    (accessibleSides * 10) + 
                                    Math.max(0, 100 - distance) + 
                                    Math.max(0, 20 - heightDiff);

                        validBeds.push({
                            position: bedPos,
                            block: bedBlock,
                            distance: distance,
                            score: score,
                            accessible: isAccessible,
                            accessibleSides: accessibleSides
                        });
                    }

                    // If we found enough good beds, stop searching
                    if (validBeds.length >= 10) break;

                } catch (err) {
                    console.log(`[AfkBot] Bot ${botNumber} - Error searching radius ${radius}: ${err.message}`);
                }
            }

            // Sort beds by score (best first)
            validBeds.sort((a, b) => b.score - a.score);

            console.log(`[AfkBot] Bot ${botNumber} - Found ${validBeds.length} available beds, top scores: ${validBeds.slice(0, 3).map(b => b.score.toFixed(1)).join(', ')}`);

            return validBeds;
        };

        const validBeds = discoverBeds();

        if (validBeds.length === 0) {
            console.log(`[AfkBot] Bot ${botNumber} - No available beds found`);
            return;
        }

        // Try beds with staggered approach for Bot 2
        const maxAttempts = Math.min(validBeds.length, botNumber === '1' ? 3 : 5);
        const startIndex = botNumber === '1' ? 0 : 1; // Bot 2 starts from second best bed

        for (let i = startIndex; i < maxAttempts + startIndex && i < validBeds.length; i++) {
            const bedData = validBeds[i];
            const bedPos = bedData.position;

            // Double-check bed availability before attempting
            if (!isBedAvailable(bedPos)) {
                console.log(`[AfkBot] Bot ${botNumber} - Bed at ${bedPos} became occupied, trying next bed`);
                continue;
            }

            console.log(`[AfkBot] Bot ${botNumber} trying bed ${i + 1} at ${bedPos} (score: ${bedData.score.toFixed(1)}, dist: ${bedData.distance.toFixed(1)})`);

            try {
                // Check if it's still night
                if (bot.time && bot.time.timeOfDay < 13000 && bot.time.timeOfDay > 0) {
                    console.log(`[AfkBot] Bot ${botNumber} - Day has started, stopping sleep attempts`);
                    isSleeping = false;
                    return;
                }

                // Reserve the bed immediately to prevent conflicts
                trackUsedBed(bedPos);

                // Move to bed if needed
                if (bedData.distance > 2.5) {
                    console.log(`[AfkBot] Bot ${botNumber} moving to bed (${bedData.distance.toFixed(1)} blocks away)...`);

                    try {
                        // Use pathfinding that doesn't break blocks
                        const movements = new Movements(bot, mcData);
                        movements.allow1by1towers = false;
                        movements.canDig = false;
                        movements.canPlace = false;
                        bot.pathfinder.setMovements(movements);

                        bot.pathfinder.setGoal(new GoalBlock(bedPos.x, bedPos.y, bedPos.z));

                        // Wait for movement with timeout
                        await new Promise((resolve) => {
                            let waitTime = 0;
                            const maxWaitTime = Math.min(10000, bedData.distance * 1500);
                            const checkMovement = () => {
                                const currentDistance = bot.entity.position.distanceTo(bedPos);
                                if (currentDistance <= 3 || waitTime > maxWaitTime) {
                                    console.log(`[AfkBot] Bot ${botNumber} movement complete. Distance: ${currentDistance.toFixed(2)}`);
                                    resolve();
                                } else {
                                    waitTime += 250;
                                    setTimeout(checkMovement, 250);
                                }
                            };
                            checkMovement();
                        });
                    } catch (moveErr) {
                        console.log(`[AfkBot] Bot ${botNumber} movement failed: ${moveErr.message}, trying to sleep anyway...`);
                    }
                }

                // Re-validate bed still exists
                const currentBedBlock = bot.blockAt(bedPos);
                if (!currentBedBlock || (currentBedBlock.name !== 'bed' && !currentBedBlock.name.includes('bed'))) {
                    console.log(`[AfkBot] Bot ${botNumber} - Bed at ${bedPos} no longer exists, trying next bed...`);
                    continue;
                }

                // Look at bed and attempt to sleep
                console.log(`[AfkBot] Bot ${botNumber} attempting to sleep in bed at ${bedPos}`);

                await bot.lookAt(bedPos.offset(0.5, 0.5, 0.5));
                await new Promise(resolve => setTimeout(resolve, 300));

                // Sleep attempt with validation
                try {
                    await bot.sleep(currentBedBlock);
                    isInBed = true;

                    console.log(`[AfkBot] Bot ${botNumber} successfully sleeping!`);

                    console.log(`[AfkBot] Bot ${botNumber} is now sleeping peacefully`);

                    return;

                } catch (sleepErr) {
                    console.log(`[AfkBot] Bot ${botNumber} sleep attempt failed: ${sleepErr.message}`);

                    if (sleepErr.message.includes("it's not night") || sleepErr.message.includes("thunderstorm")) {
                        console.log(`[AfkBot] Bot ${botNumber} - Day has started, stopping attempts`);
                        isSleeping = false;
                        return;
                    }

                    // Release bed reservation on failure
                    const bedKey = `${bedPos.x},${bedPos.y},${bedPos.z}`;
                    globalUsedBeds.delete(bedKey);

                    // Try next bed
                    continue;
                }

            } catch (err) {
                console.log(`[AfkBot] Bot ${botNumber} error with bed: ${err.message}`);

                // Release bed reservation on error
                const bedKey = `${bedPos.x},${bedPos.y},${bedPos.z}`;
                globalUsedBeds.delete(bedKey);

                continue;
            }
        }

        console.log(`[AfkBot] Bot ${botNumber} tried ${maxAttempts} beds but couldn't sleep`);
    };

    // Automatic nightfall sleep functionality - coordinated for both bots
    const checkTimeOfDay = () => {
      if (!bot.time || typeof bot.time.timeOfDay === 'undefined') return;

      const timeOfDay = bot.time.timeOfDay;
      const isNight = timeOfDay >= 13000 || timeOfDay < 0; // Night is 13000-24000 (wraps to 0)
      const isDay = timeOfDay >= 0 && timeOfDay < 13000; // Day is 0-12999

      // Auto-sleep at nightfall (when night starts) - only Bot 2 sleeps
    if (isNight && !isSleeping && !isInBed && config.utils['sleep-mode']['auto-nightfall']) {
      // Only sleep if we just transitioned to night (prevent multiple sleep attempts)
      if (lastTimeOfDay !== null && lastTimeOfDay < 13000 && timeOfDay >= 13000) {

        if (botNumber === '2') {
          // Only Bot 2 sleeps
          isSleeping = true;
          console.log(`\x1b[33m[AfkBot] 🌙 Bot ${botNumber} starting sleep sequence at ${timeOfDay} ticks for ${name}\x1b[0m`);

          setTimeout(() => {
            if (isSleeping && !isInBed) { // Only if still trying to sleep
              findAndSleep();
            }
          }, 2000); // 2 second delay for Bot 2
        } else {
          // Bot 1 stays awake
          console.log(`\x1b[36m[AfkBot] 🌙 Bot ${botNumber} staying awake during night for ${name}\x1b[0m`);
        }
      }
    }

      lastTimeOfDay = timeOfDay;
    };

    // Check time more frequently for better accuracy
    const timeCheckInterval = setInterval(() => {
      if (bot.entity && config.utils['sleep-mode']['auto-nightfall']) {
        checkTimeOfDay();
      }
    }, 10000); // Check every 10 seconds instead of 30

    // Periodic memory cleanup to prevent memory leaks
    const memoryCleanupInterval = setInterval(() => {
      if (global.gc && Math.random() < 0.3) {
        try {
          global.gc();
          const memUsage = process.memoryUsage();
          const heapUsed = Math.round(memUsage.heapUsed / 1024 / 1024);
          console.log(`\x1b[36m[Memory] Bot ${botNumber} - Memory cleanup: ${heapUsed}MB used\x1b[0m`);
        } catch (gcError) {
          // Ignore GC errors
        }
      }
    }, 300000); // Every 5 minutes

    // Enhanced connection monitor with health checks and heartbeat
    const connectionMonitor = setInterval(() => {
      if (!bot.entity) {
        console.log(`\x1b[31m[Monitor] Bot ${botNumber} lost connection to ${name}\x1b[0m`);
        clearInterval(connectionMonitor);
        return;
      }

      // Comprehensive health checks
      try {
        // Check bot health metrics
        const health = bot.health || 20;
        const food = bot.food || 20;
        const position = bot.entity.position;

        console.log(`\x1b[36m[Health] Bot ${botNumber} - HP: ${health}/20, Food: ${food}/20, Pos: ${Math.round(position.x)},${Math.round(position.y)},${Math.round(position.z)}\x1b[0m`);

        // Connection heartbeat - send keep-alive packet
        try {
          if (bot._client && bot._client.socket) {
            bot._client.socket.setKeepAlive(true, 30000);
          }
        } catch (heartbeatError) {
          console.log(`\x1b[33m[Heartbeat] Bot ${botNumber} heartbeat failed: ${heartbeatError.message}\x1b[0m`);
        }

        // Gentle keep-alive movement (less frequent)
        if (Math.random() < 0.1) {
          const currentYaw = bot.entity.yaw;
          bot.look(currentYaw + (Math.random() - 0.5) * 0.05, bot.entity.pitch);
        }

      } catch (monitorError) {
        console.log(`\x1b[33m[Monitor] Bot ${botNumber} health check error: ${monitorError.message}\x1b[0m`);
      }
    }, 60000); // Check every 60 seconds (less frequent to reduce load)

    bot.on('sleep', () => {
        console.log(`[AfkBot] Bot ${botNumber} is now sleeping.`);
    });

    bot.on('wake', () => {
        console.log(`[AfkBot] Bot ${botNumber} has woken up.`);

        // Reset sleep state when bot naturally wakes up
        isSleeping = false;
        isInBed = false;

        // Clear the bed from global tracking when waking up
        if (placedBedPosition) {
            const bedKey = `${placedBedPosition.x},${placedBedPosition.y},${placedBedPosition.z}`;
            globalUsedBeds.delete(bedKey);
            console.log(`[AfkBot] Bot ${botNumber} released bed at ${placedBedPosition}`);
        }

        // Clear any tracked bed position
        placedBedPosition = null;

        // Bot has woken up naturally

        console.log(`\x1b[32m[AfkBot] 🌅 Bot ${botNumber} woke up naturally for ${name}\x1b[0m`);
        console.log(`[AfkBot] Bot ${botNumber} woke up, bed preserved and not broken.`);
    });

    // Clean up intervals when bot ends
    bot.on('end', () => {
      clearInterval(timeCheckInterval);
      clearInterval(memoryCleanupInterval);
      if (typeof connectionMonitor !== 'undefined') {
        clearInterval(connectionMonitor);
      }
      console.log(`\x1b[36m[Cleanup] Bot ${botNumber} - All intervals cleared\x1b[0m`);
    });

    // Chat logging only (no commands)
    bot.on('chat', (username, message) => {
      if (config.utils['chat-log']) {
        console.log(`[ChatLog] <${username}> ${message}`);
      }
    });
  });

  bot.on('goal_reached', () => {
    console.log(
      `\x1b[32m[AfkBot] Bot arrived at the target location. ${bot.entity.position}\x1b[0m`
    );
  });

  bot.on('death', () => {
    console.log(
      `\x1b[33m[AfkBot] Bot has died and was respawned at ${bot.entity.position}\x1b[0m`
    );
  });

  bot.on('end', (reason) => {
    const botNumber = process.env.BOT_NUMBER || '1';
    console.log(`\x1b[31m[AfkBot] Connection ended for ${name} (Bot ${botNumber}). Reason: ${reason}\x1b[0m`);

    // Clean up bot instance immediately
    activeBots.delete(serverKey);

    // Force garbage collection if available
    if (global.gc && Math.random() < 0.3) {
      global.gc();
      console.log('🧹 Triggered garbage collection after disconnection');
    }

    // Check if we should attempt reconnection
    const shouldReconnect = !process.env.SHUTDOWN_BOTS && 
                           reason !== 'disconnect.quitting' && 
                           reason !== 'disconnect.kicked';

    if (shouldReconnect) {
      console.log(`\x1b[33m[AfkBot] 🔄 Bot ${botNumber} will attempt to reconnect to ${name} in 30 seconds...\x1b[0m`);

      // Send reconnection notification to Telegram
      if (process.env.TELEGRAM_CHAT_ID) {
        const TelegramBot = require('node-telegram-bot-api');
        const config = require('./bot-config');
        const telegramBot = new TelegramBot(config.BOT_TOKEN);

        telegramBot.sendMessage(process.env.TELEGRAM_CHAT_ID, `🔄 البوت ${botNumber} انقطع من السيرفر ${name}\n⏳ سيحاول إعادة الاتصال خلال 30 ثانية...`).catch(err => {
          console.error('Error sending Telegram message:', err);
        });
      }

      // Attempt reconnection after delay
      // Enhanced reconnection with progressive delays and multiple validation attempts
      const attemptReconnection = async (attempt = 1, maxAttempts = 5) => {
        if (process.env.SHUTDOWN_BOTS || activeBots.has(serverKey)) {
          return;
        }

        const baseDelay = 15000; // 15 seconds base delay
        const progressiveDelay = baseDelay * Math.min(attempt, 4); // Cap at 4x delay

        console.log(`\x1b[36m[Reconnect] Attempt ${attempt}/${maxAttempts} for Bot ${botNumber} to ${name} in ${progressiveDelay/1000}s...\x1b[0m`);

        setTimeout(async () => {
          if (process.env.SHUTDOWN_BOTS || activeBots.has(serverKey)) {
            return;
          }

          try {
            // Multiple server validation checks
            const validationChecks = [];
            for (let i = 0; i < 3; i++) {
              validationChecks.push(checkServerOnline(ip, port));
              await new Promise(resolve => setTimeout(resolve, 1000)); // 1 second between checks
            }

            const results = await Promise.all(validationChecks);
            const onlineCount = results.filter(result => result === true).length;

            console.log(`\x1b[36m[Reconnect] Server validation: ${onlineCount}/3 checks passed for ${name}\x1b[0m`);

            if (onlineCount >= 2) { // Require at least 2/3 checks to pass
              console.log(`\x1b[32m[Reconnect] ✅ Server ${name} validated as online, reconnecting Bot ${botNumber}...\x1b[0m`);

              createBot(serverInfo, serverIndex, userId);

              // Send success notification
              if (process.env.TELEGRAM_CHAT_ID) {
                const TelegramBot = require('node-telegram-bot-api');
                const config = require('./bot-config');
                const telegramBot = new TelegramBot(config.BOT_TOKEN);

                telegramBot.sendMessage(process.env.TELEGRAM_CHAT_ID, `🔄 البوت ${botNumber} يعيد الاتصال بالسيرفر ${name}\n✅ تم التحقق من أن السيرفر متاح`).catch(err => {
                  console.error('Error sending Telegram message:', err);
                });
              }

            } else if (attempt < maxAttempts) {
              console.log(`\x1b[33m[Reconnect] ⚠️ Server ${name} validation failed (${onlineCount}/3), retrying...\x1b[0m`);
              attemptReconnection(attempt + 1, maxAttempts);
            } else {
              console.log(`\x1b[31m[Reconnect] ❌ All reconnection attempts failed for Bot ${botNumber} to ${name}\x1b[0m`);

              if (process.env.TELEGRAM_CHAT_ID) {
                const TelegramBot = require('node-telegram-bot-api');
                const config = require('./bot-config');
                const telegramBot = new TelegramBot(config.BOT_TOKEN);

                telegramBot.sendMessage(process.env.TELEGRAM_CHAT_ID, `❌ فشل في إعادة الاتصال للسيرفر ${name}\n🔴 البوت ${botNumber} توقف نهائياً بعد ${maxAttempts} محاولات`).catch(err => {
                  console.error('Error sending Telegram message:', err);
                });
              }
            }

          } catch (error) {
            console.log(`\x1b[31m[Reconnect] ❌ Error during reconnection attempt ${attempt}: ${error.message}\x1b[0m`);

            if (attempt < maxAttempts) {
              attemptReconnection(attempt + 1, maxAttempts);
            }
          }
        }, progressiveDelay);
      };

      // Start reconnection process
      attemptReconnection();

    } else {
      console.log(`\x1b[31m[AfkBot] 🛑 Bot ${botNumber} STOPPED - No reconnection will be attempted\x1b[0m`);

      // Send final stop notification to Telegram
      if (process.env.TELEGRAM_CHAT_ID) {
        const TelegramBot = require('node-telegram-bot-api');
        const config = require('./bot-config');
        const telegramBot = new TelegramBot(config.BOT_TOKEN);

        telegramBot.sendMessage(process.env.TELEGRAM_CHAT_ID, `🔴 الاتصال انقطع للسيرفر ${name}\n🛑 البوت ${botNumber} توقف نهائياً ولن يعيد الاتصال.`).catch(err => {
          console.error('Error sending Telegram message:', err);
        });
      }
    }

    console.log(`\x1b[31m[AfkBot] Bot ${botNumber} disconnection handling complete for ${name}\x1b[0m`);
  });

    return bot;
  }).catch(error => {
    console.error(`\x1b[31m[Connection] Failed to create bot for ${name}: ${error.message}\x1b[0m`);
    return null;
  });

  bot.on('kicked', (reason) => {
    console.log(
      '\x1b[33m',
      `[AfkBot] Bot was kicked from ${name}. Reason: \n${reason}`,
      '\x1b[0m'
    );

    // Store the kick reason for logging but still allow reconnection
    const reasonStr = JSON.stringify(reason);
    bot._lastError = reasonStr;
    bot._lastKickReason = reasonStr;

    // Log but don't prevent reconnection - we want persistent connection
    if (reasonStr.includes('timeout') || reasonStr.includes('disconnect.timeout')) {
      console.log(`\x1b[33m[AfkBot] Timeout kick for ${name}, will retry connection...\x1b[0m`);
    } else if (reasonStr.includes('banned') || reasonStr.includes('whitelist')) {
      console.log(`\x1b[31m[AfkBot] Server access issue for ${name}, will still retry...\x1b[0m`);
    } else {
      console.log(`\x1b[33m[AfkBot] General kick for ${name}, preparing to reconnect...\x1b[0m`);
    }
  });

  bot.on('error', (err) => {
    const botNumber = process.env.BOT_NUMBER || '1';
    console.log(`\x1b[31m[ERROR Bot] ${err.message} (Code: ${err.code || 'unknown'})\x1b[0m`);

    // Store error for logging
    bot._lastError = err.message;

    // Handle timeout and connection errors gracefully
    if (err.code === 'EPIPE' || err.code === 'ETIMEDOUT' || err.code === 'ECONNRESET') {
      console.log(`\x1b[33m[ERROR Bot] ⚠️ Network error ${err.code} for ${name} - will allow reconnection\x1b[0m`);
      return;
    }

    // Handle severe connection errors - stop reconnection only for these
    if (err.code === 'ECONNREFUSED' || err.code === 'ENOTFOUND' || err.code === 'ENETUNREACH') {
      console.log(`\x1b[31m[ERROR Bot] ❌ Severe network error ${err.code} for ${name} - Server appears offline\x1b[0m`);
      console.log(`\x1b[31m[ERROR Bot] 🛑 Bot ${botNumber} stopped due to severe network error - no reconnection\x1b[0m`);
      activeBots.delete(serverKey);

      // Double-check server status and log result
      checkServerOnline(ip, port).then(isOnline => {
        if (!isOnline) {
          console.log(`\x1b[31m[ERROR Bot] ✅ Confirmed: Server ${name} is OFFLINE\x1b[0m`);
          console.log(`\x1b[33m[ERROR Bot] 💡 Please start the server before attempting to reconnect\x1b[0m`);
        } else {
          console.log(`\x1b[33m[ERROR Bot] ⚠️ Server shows online but connection failed - possible connection issue\x1b[0m`);
        }
      }).catch(checkError => {
        console.log(`\x1b[31m[ERROR Bot] ❌ Cannot verify server status: ${checkError.message}\x1b[0m`);
        console.log(`\x1b[31m[ERROR Bot] 🛑 Assuming server is offline\x1b[0m`);
      });
    } else if (err.code === 'ECONNRESET' || err.code === 'ETIMEDOUT') {
      // These are temporary connection issues - allow reconnection
      console.log(`\x1b[33m[ERROR Bot] ⚠️ Temporary connection error ${err.code} for ${name} - will allow reconnection\x1b[0m`);
    } else if (err.message.includes('Invalid session') || err.message.includes('Disconnected')) {
      console.log(`\x1b[33m[ERROR Bot] ⚠️ Session error for ${name} - stopping reconnection attempts\x1b[0m`);
      activeBots.delete(serverKey);
    } else {
      // For unknown errors, log but allow reconnection attempt
      console.log(`\x1b[33m[ERROR Bot] ⚠️ Unknown error ${err.code || 'unknown'} for ${name} - will allow reconnection attempt\x1b[0m`);
    }
  });

  // Store bot instance
  activeBots.set(serverKey, {
    bot: bot,
    serverInfo: serverInfo,
    serverIndex: serverIndex,
    createdAt: Date.now()
  });

  // Process queued connections if any
  processConnectionQueue();

  return bot;
}

function startSingleBot() {
  // Load settings based on bot number
  const settingsFile = process.env.SETTINGS_FILE || 'settings.json';
  const settings = JSON.parse(fsSync.readFileSync(settingsFile, 'utf8'));
  const serverInfo = `${settings.server.ip}|${settings.server.ip}|${settings.server.port}`;

  console.log(`\x1b[36m[SingleBot] Starting bot for server: ${settings.server.ip}:${settings.server.port}\x1b[0m`);

  const serverKey = `${settings.server.ip}:${settings.server.port}`;

  if (!activeBots.has(serverKey)) {
    createBot(serverInfo, 0);
  } else {
    console.log(`\x1b[33m[SingleBot] Bot already connected to ${settings.server.ip}\x1b[0m`);
  }
}

function startMultiBots(userId = null) {
  // Read servers for specific user or all servers
  const allServers = readAllServers(userId);

  if (allServers.length === 0) {
    console.log('\x1b[33m[MultiBots] No servers found to connect to.\x1b[0m');
    return;
  }

  if (userId) {
    console.log(`\x1b[36m[MultiBots] Starting bots for user ${userId} - ${allServers.length} servers...\x1b[0m`);
  } else {
    console.log(`\x1b[36m[MultiBots] Starting bots for ${allServers.length} servers...\x1b[0m`);
  }

  allServers.forEach((serverInfo, index) => {
    const [name, ip, port] = serverInfo.split('|');
    const serverKey = `${ip}:${port}`;

    // Removed check to allow multiple bots on same server
    setTimeout(() => {
      createBot(serverInfo, index, userId);
    }, index * 2000); // Stagger connections by 2 seconds
  });
}

function stopAllBots() {
  console.log('\x1b[31m[SingleBot] Stopping bot...\x1b[0m');

  activeBots.forEach((botData, serverKey) => {
    try {
      botData.bot.quit('Bot shutdown');
    } catch (error) {
      console.error(`Error stopping bot for ${serverKey}:`, error);
    }
  });

  activeBots.clear();
  console.log('\x1b[31m[SingleBot] Bot stopped.\x1b[0m');
}

function clearAllBotsFromMemory() {
  console.log('\x1b[31m[Memory] Clearing all bots from memory...\x1b[0m');

  activeBots.forEach((botData, serverKey) => {
    try {
      if (botData.bot && botData.bot.entity) {
        botData.bot.quit('Memory cleanup');
      }
    } catch (error) {
      console.error(`Error disconnecting bot for ${serverKey}:`, error);
    }
  });

  activeBots.clear();
  console.log('\x1b[32m[Memory] All bots cleared from memory successfully.\x1b[0m');
}

function processConnectionQueue() {
  if (connectionQueue.size === 0 || activeBots.size >= MAX_CONCURRENT_BOTS) {
    return;
  }

  // Process oldest queued connection
  const oldestEntry = Array.from(connectionQueue.entries())
    .sort(([,a], [,b]) => a.timestamp - b.timestamp)[0];

  if (oldestEntry) {
    const [serverKey, queueData] = oldestEntry;
    connectionQueue.delete(serverKey);

    console.log(`\x1b[32m[Queue] Processing queued connection to ${queueData.serverInfo.split('|')[0]}\x1b[0m`);
    setTimeout(() => createBot(queueData.serverInfo, queueData.serverIndex), 1000);
  }
}

function getBotsStatus() {
  const status = [];
  activeBots.forEach((botData, serverKey) => {
    const [name] = botData.serverInfo.split('|');
    const isConnected = botData.bot.entity ? 'Connected' : 'Disconnected';
    const uptime = Math.floor((Date.now() - botData.createdAt) / 1000);
    status.push(`${name} (${serverKey}): ${isConnected} [${uptime}s]`);
  });

  if (connectionQueue.size > 0) {
    status.push(`\n--- Queued: ${connectionQueue.size} connections ---`);
  }

  return status;
}

// Export functions for telegram bot to use
module.exports = {
  startSingleBot,
  startMultiBots,
  stopAllBots,
  getBotsStatus,
  clearAllBotsFromMemory,
  activeBots
};

// Check if we should start multiple bots or single bot
const args = process.argv.slice(2);
if (args.includes('--multi')) {
  // Check if user parameter is provided
  const userArg = args.find(arg => arg.startsWith('--user='));
  const userId = userArg ? userArg.split('=')[1] : null;
  startMultiBots(userId);
} else {
  // Start single bot when script runs (based on settings.json)
  startSingleBot();
}

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n\x1b[31m[SingleBot] Received SIGINT, shutting down gracefully...\x1b[0m');
  process.env.SHUTDOWN_BOTS = 'true';
  stopAllBots();
  setTimeout(() => {
    process.exit(0);
  }, 3000);
});

process.on('SIGTERM', () => {
  console.log('\n\x1b[31m[SingleBot] Received SIGTERM, shutting down gracefully...\x1b[0m');
  process.env.SHUTDOWN_BOTS = 'true';
  stopAllBots();
  setTimeout(() => {
    process.exit(0);
  }, 3000);
});