import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { elevenAgentUpdate, validateElevenAgent } from "../src/live/eleven-agent.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const config = JSON.parse(await fs.readFile((process.env.ALICE_CONFIG_PATH ?? process.env.KOKOMI_CONFIG_PATH) ?? path.join(root, "config.json"), "utf8"));
const key = process.env.ELEVENLABS_API_KEY;
if (!key) throw new Error("Set ELEVENLABS_API_KEY in the local .env (ElevenAgents Read/Write)");
const endpoint = `${config.live.eleven.apiBaseUrl}/agents/${config.live.eleven.agentId}`;
async function request(method, body) {
    const response = await fetch(endpoint, { method, headers: { "xi-api-key": key, "Content-Type": "application/json" },
        signal: AbortSignal.timeout(15000), ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!response.ok) throw new Error(`ElevenAgents HTTP ${response.status}; verify convai_read / convai_write. No conversation was started.`);
    return response.json();
}
const before = await request("GET");
const control = await fs.readFile(path.join(root, "control_prompt.md"), "utf8");
const update = elevenAgentUpdate(before, config.live, control);
console.log(JSON.stringify({ agentId: before.agent_id, voicePreserved: before.conversation_config.tts.voice_id,
    model: update.conversation_config.realtime_model, tool: "ask_kernel (async)",
    maxSessionSeconds: config.live.eleven.maxSessionSeconds, apply: process.argv.includes("--apply") }));
if (process.argv.includes("--apply")) {
    const backup = path.join(root, "data/runtime/eleven-agent-backup.json");
    await fs.mkdir(path.dirname(backup), { recursive: true });
    // Preserve the original backup across repeated runs. It is ignored by Git.
    await fs.writeFile(backup, JSON.stringify(before, null, 2), { flag: "wx" }).catch((error) => {
        if (error.code !== "EEXIST") throw error;
    });
    await request("PATCH", update);
    const saved = await request("GET");
    validateElevenAgent(saved, config.live);
    console.log("Eleven agent configured. No conversation was started; voice, authentication and call limits were retained.");
} else console.log("Read-only preview. Use npm run eleven:setup -- --apply to publish the configuration.");
