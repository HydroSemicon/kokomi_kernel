import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { elevenAgentUpdate, validateElevenAgent } from "../src/live/eleven-agent.js";

const config = JSON.parse(await fs.readFile(new URL("../config.json", import.meta.url), "utf8")).live;

test("agent setup preserves voice, authentication, privacy and credit limits while enabling async Kernel tools", () => {
    const original = { conversation_config: { realtime_model: "eleven_realtime_v1_mini", agent: { language: "ja", prompt: { prompt: "old test prompt" } },
        tts: { voice_id: "existing_voice", stability: 0.6 }, conversation: { max_duration_seconds: 60 } },
        platform_settings: { auth: { enable_auth: true }, call_limits: { agent_concurrency_limit: 1, daily_limit: 5 },
            privacy: { record_voice: false }, queueing_config: { enabled: false } } };
    const before = structuredClone(original);
    const update = elevenAgentUpdate(original, config, "full control prompt");
    assert.equal(update.conversation_config.tts.voice_id, "existing_voice");
    assert.equal(update.conversation_config.tts.stability, 0.6);
    for (const key of ["auth", "call_limits", "privacy", "queueing_config"]) {
        assert.deepEqual(update.platform_settings[key], original.platform_settings[key]);
    }
    assert.equal(update.conversation_config.agent.prompt.tools[0].execution_mode, "async");
    assert.equal(update.conversation_config.agent.prompt.tools[0].expects_response, true);
    assert.ok(update.conversation_config.agent.prompt.prompt.includes("full control prompt"));
    assert.doesNotThrow(() => validateElevenAgent(update, config));
    assert.deepEqual(original, before);
});

test("preflight rejects a different model and missing required transcript/tool events", () => {
    const agent = elevenAgentUpdate({ conversation_config: { agent: { prompt: {} }, tts: { voice_id: "existing_voice" } } }, config, "control");
    agent.conversation_config.realtime_model = "eleven_realtime_v1_max";
    agent.conversation_config.conversation.client_events = ["audio"];
    assert.throws(() => validateElevenAgent(agent, config), /Realtime voice model.*user_transcript.*client_tool_call/);
});
