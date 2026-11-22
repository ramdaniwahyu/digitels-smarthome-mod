import { SmartHomeBackend } from "../../backend/smarthome.js";
import { BotBackend, computeBotStats } from "../../backend/features/bot.js";

const app = new SmartHomeBackend();
await app.init();

const bot = new BotBackend(app);
await bot.init();
console.log("bot init:", bot.available, JSON.stringify(bot.lastError));

const settings = await bot.getSettings();
console.log("settings:", JSON.stringify(settings));

const tickets = await bot.listTickets();
console.log("ticket:", tickets.length);
console.log("stats:", JSON.stringify(computeBotStats(tickets)));

const logs = await bot.listLogs(10);
console.log("logs:", logs.length);

const status = await bot.status();
console.log("status service bot:", JSON.stringify(status));

process.exit(0);
