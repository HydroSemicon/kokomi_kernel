import { ApiDiagnostics } from "./api-diagnostics.js";

// Separate local-only journal. Never pass transport headers or audio frames.
export function interactionTrace(file, secrets = []) {
    const journal = new ApiDiagnostics(file, { maxBytes: 32 * 1024 * 1024 });
    const values = secrets.filter(value => typeof value === "string" && value.length >= 6);
    function clean(key, value) {
        if (/^(authorization|api[_-]?key|xi-api-key|password|secret|token|access_token|control_token|signed_url|image_url|audio|encrypted_content)$/i.test(key)) return "[redacted]";
        if (typeof value !== "string") return value;
        if (key === "text" && /^[\s]*[{[]/.test(value)) {
            try { return JSON.stringify(JSON.parse(value), clean); } catch { /* plain text */ }
        }
        for (const secret of values) value = value.replaceAll(secret, "[redacted]");
        return value.replace(/(?:https?|wss):\/\/[^\s"]+\?[^\s"]+/gi, "[url with query]")
            .replace(/data:(?:image|audio)\/[^;]+;base64,[\w+/=]+/gi, "[media]")
            .replace(/Bearer\s+[\w.-]+|sk-[\w-]{15,}/gi, "[redacted]");
    }
    return {
        record(event, fields) {
            try { journal.record(event, JSON.parse(JSON.stringify(fields, clean))); }
            catch { console.warn("Interaction trace serialization failed"); }
        },
        get queue() { return journal.queue; },
    };
}
