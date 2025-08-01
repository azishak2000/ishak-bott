
# Local Development Setup for VS Code

## Prerequisites
- Node.js 18+ installed
- VS Code with recommended extensions

## Installation Steps

1. Clone/download the project to your local machine
2. Open in VS Code
3. Run: `npm install`
4. Configure your bot token in `bot-config.js`
5. Update settings in `settings.json` and `settings-bot2.json`

## Running Locally

### Start the Telegram Bot:
```bash
node start-telegram-bot.js
```

### Start Individual Minecraft Bot:
```bash
node index.js
```

### Start Multiple Bots:
```bash
node index.js --multi
```

## Local vs Replit Differences

- No automatic port forwarding (you'll need ngrok for external access)
- File paths are relative to your local directory
- No built-in secrets management
- Manual process management instead of Replit's workflow system

## Recommended VS Code Extensions

- Node.js Extension Pack
- JavaScript (ES6) code snippets
- GitLens
- Prettier - Code formatter

## Notes

- The bot token should be kept in `bot-config.js`
- Server data is stored in the `user_servers/` directory
- Logs and data are stored in the `data/` directory
- For production deployment, consider using Replit's deployment features
