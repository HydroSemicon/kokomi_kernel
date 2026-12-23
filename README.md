# Alice Kernel

![Status](https://img.shields.io/badge/status-research%20prototype-6f42c1)
![Protocol](https://img.shields.io/badge/cognitive%20protocol-JSON%201.2-0b7285)
[![CI](https://github.com/taka-k22/kokomi_kernel/actions/workflows/test.yml/badge.svg?branch=codex%2Fbehavior-architecture)](https://github.com/taka-k22/kokomi_kernel/actions/workflows/test.yml?query=branch%3Acodex%2Fbehavior-architecture)
![Runtime](https://img.shields.io/badge/runtime-Node.js%20ESM-339933?logo=node.js&logoColor=white)
![License](https://img.shields.io/badge/license-MIT-blue)

Alice Kernel is the embodied-state and action-control layer for the Waifu 3.0 research platform. It converts real-world observations into persistent state, derives an explicit world model, supplies bounded cognitive context to an LLM, and closes the loop by recording the actual outcome of physical or external actions.

The Kernel exists to support research on how physical and physiological functions affect human–robot interaction. It is an experimental control and measurement substrate, not a general-purpose assistant framework.

## System status

| Area | Current state | Operational meaning |
| --- | --- | --- |
| Observation, state, and world model | Implemented | Typed observations become freshness-aware state and deterministic world facts |
| Cognitive protocol | Implemented | Compact JSON protocol 1.2 with correlated turns |
| Memory, social state, and drives | Implemented | Kernel-authoritative long-term state with proposal-based LLM writes |
| Action gate and outcome feedback | Implemented | One audited action per turn, with durable intention/outcome correlation |
| Voice conversation | Implemented | ElevenLabs Realtime agent, official browser SDK, server-owned async Kernel tools |
| Responses inference | Implemented | Audited JSON, camera snapshots, memory review, and optional public web search |
| Spontaneous behavior dispatch | Enabled | Autonomous speech review requires confirmed occupancy |
| Physical bindings | Partially integrated | BME280, brightness, vision, touch, LED, and tear paths exist; new body hardware remains planned |

## Sleep schedule

`behavior.sleep` sets a daily sleep interval from 23:00 inclusive to 07:00 exclusive
in Asia/Tokyo. The Kernel keeps voice sessions and typed requests available, requests
a quieter, sleepy speaking style and records sensor events without initiating
remarks or cough check-ins. Silence warnings remain visible without a beep.

The console header shows the state and next switch. **起こす（30分）** requests
temporary wakefulness until the earlier of 30 minutes or scheduled morning.
Restarting recomputes the schedule without restoring a manual override.
`GET /api/behavior/state` exposes `sleep`. Transitions are recorded as
`internal.sleep_changed` observations. Schedule selection lives in
`src/behavior/sleep.js` so future event-based scheduling can reuse the same behavior.

## Architectural model

```mermaid
flowchart LR
    subgraph Reality["Physical and social environment"]
        ENV["Temperature · humidity · pressure · light"]
        PEOPLE["People · identity · speech · touch"]
        BODY["Internal/body signals"]
    end

    subgraph Kernel["Alice Kernel"]
        OBS["Typed raw observations"]
        STATE["Persistent state\nknown · unknown · stale"]
        WORLD["Deterministic world model"]
        DRIVES["Functional drives"]
        MEMORY["Memory and social state"]
        PROPOSE["Bounded behavior proposals"]
        CONTEXT["Compact cognitive context\nJSON protocol 1.2"]
        AUDIT["LLM response audit"]
        GATE["Action gate"]
        EXEC["Action adapters"]
        OUTCOME["Observed action outcomes"]
    end

    LLM["Responses / control reasoning"]
    HARDWARE["Robot hardware and external services"]

    ENV --> OBS
    PEOPLE --> OBS
    BODY --> OBS
    OBS --> STATE
    STATE --> WORLD
    STATE --> DRIVES
    WORLD --> DRIVES
    OBS --> MEMORY
    WORLD --> PROPOSE
    DRIVES --> PROPOSE
    STATE --> CONTEXT
    WORLD --> CONTEXT
    DRIVES --> CONTEXT
    MEMORY --> CONTEXT
    PROPOSE --> CONTEXT
    CONTEXT --> LLM
    LLM --> AUDIT
    AUDIT --> GATE
    GATE --> EXEC
    EXEC --> HARDWARE
    HARDWARE --> OUTCOME
    OUTCOME --> OBS
```

### Authority boundaries

- Sensors and adapters own raw observations.
- The Kernel owns persistent physical state, world facts, action history, accepted memory, accepted social boundaries, and drive state.
- The LLM owns conversational interpretation and response selection for the current turn.
- Behavior proposals are options presented to cognition; they are never direct actuator commands.
- A requested action is not treated as completed until an execution outcome returns to the Kernel.
- Missing or stale evidence becomes `unknown`, not an inferred `false`.

## Runtime composition

| Component | Responsibility |
| --- | --- |
| `alice.js` | Runtime composition, HTTP surface, API backend, polling, execution dispatch, and service lifecycle |
| `src/behavior/` | Observation validation, state reduction, world derivation, drives, proposals, persistence, and action gating |
| `src/protocol/` | Strict audit of LLM response objects |
| `src/memory/` | Durable proposal-based memory with bounded retrieval |
| `src/social/` | Relationships, boundaries, commitments, and proposal decisions |
| `src/live/` | Live session, Responses inference, conversation journal and memory extraction |
| `dashboard/` | Operational status, events, manual action controls, and integrated microphone UI |
| `control_prompt.md` | Executable LLM-side behavioral and protocol policy |
| `config.json` | Runtime policy, thresholds, routes, providers, cooldowns, and safety limits |
| `test/` | Behavioral, protocol, persistence, safety, and speech regression contract |

Historical design material is under [`archives/`](archives/README.md). The Puppeteer and ElevenLabs version is available at commit `78127af`.

## Observation contract

Every accepted external event is normalized into a typed observation envelope:

```json
{
  "id": "obs_<uuid>",
  "type": "interaction.user_input",
  "source": "user_input_api",
  "observed_at": "ISO-8601 timestamp",
  "payload": {
    "text": "Hello"
  }
}
```

The observation layer enforces bounded identifiers, timestamps, payload shape, and source semantics before state mutation. Unsafe externally supplied identifiers and malformed values are rejected.

### Active observation families

| Family | Representative events | State effect |
| --- | --- | --- |
| Environment | BME280 and brightness samples | Temperature, humidity, pressure, and brightness facts |
| Vision | Person recognized, unknown, enrolled, or disappeared | Occupancy and visible-person state |
| Audio | Sound label and level | Last sound, quietness, and speaking activity |
| Touch | Petting started or ended | Contact state and touched body parts |
| Interaction | Typed or committed spoken user input | Current interaction and cognitive trigger |
| Homeostasis | Named normalized internal signals | Kernel drive inputs |
| Live conversation | Speech activity and a local transcript journal | Interaction recency, context, and memory evidence |
| Action | Intention and terminal outcome | Agency state and prediction match |

## Persistent state

State facts retain:

- value and unit;
- `known`, `unknown`, or stale status;
- observation time and source;
- confidence;
- originating observation ID;
- subsystem-specific metadata such as visible people or touched body parts.

Freshness policy is explicit:

| Evidence class | Freshness window |
| --- | ---: |
| Temperature, humidity, and pressure | 15 s |
| Brightness | 15 s |
| Sound classification | 5 s |
| Person evidence | 5 min |
| Touch evidence | 30 s |

When the applicable window expires, downstream facts lose certainty. The Kernel does not silently reinterpret expired evidence as a negative observation.

## World model

The world model is derived deterministically from state and includes provenance or an explicit reason for uncertainty.

| Derived fact | Source facts | Current rule |
| --- | --- | --- |
| Room occupancy | Fresh person evidence | Mirrors confirmed presence; otherwise unknown |
| Thermal condition | Temperature | Cold below 18 °C; warm from 27 °C; hot from 31 °C; otherwise comfortable |
| Lighting condition | Brightness | Dark below 40; bright from 75; otherwise normal |
| Environment quietness | Sound level | Quiet for `quiet` or `low`; otherwise false when known |
| Someone talking | Sound label | True only when the current known label is `speech` |
| Character being petted | Touch state | Mirrors fresh petting state |
| Last action status | Action outcome | Derived from the latest terminal outcome |

Rule-based derivation keeps the model inspectable and prevents free-form LLM text from becoming authoritative physical state.

## Drives and spontaneous behavior

The drive layer represents functional pressure rather than character dialogue.

### Current drives

- `thermal_comfort`: derived from the thermal world condition.
- `social_contact`: grows with time since meaningful interaction, is reduced when a person is present, and resets while the character is being petted.
- `sensory_rest`: increases under medium, high, or loud sound.
- external body signals: normalized values supplied by `internal.homeostasis_sample`.

Social contact reaches its configured maximum after four hours without meaningful interaction. External body signals expire after five minutes.

### Proposal types

The spontaneous engine can propose:

- greeting a newly visible person;
- responding to petting;
- mentioning uncomfortable temperature;
- considering lighting when the occupied room is dark;
- considering regulation of a dominant homeostatic drive.

Each proposal carries an ID, priority, reason, compact context, expiry time, cooldown key, and `cognitive_review_required` execution policy. Proposals expire after 30 seconds. Both spontaneous switches are enabled. New arrival, touch-start, impact, shaking and severe tilt proposals immediately request a read-only Responses review (including API usage). Occupancy, sleep, speech restrictions and conversation pacing still apply. Blocked proposals are checked every second. Thermal and accumulated motion needs are evaluated every five seconds, social contact every 30 seconds. A single review runs at a time. An invalidated proposal does not start a cooldown. A silent decision suppresses repeats for up to 10 seconds, while a delivered IMU suggestion suppresses the same stimulus for 30 seconds. Continuing severe tilt or shaking can be reviewed again after cooldown.

## Cognitive context protocol

The Kernel sends one compact object per cognitive turn:

```json
{
  "type": "cognitive_context",
  "protocol_version": "1.2",
  "turn_id": "obs_<uuid>",
  "trigger": {},
  "state": {},
  "world": {},
  "memory": [],
  "social": {},
  "drives": {},
  "last_action_outcome": {},
  "behavior_proposals": []
}
```

Optional blocks are omitted when empty. High-volume provenance remains in Kernel storage; the LLM receives a compact projection sufficient for the current decision.

Cognitive contexts carry no persona ID or version. Legacy persona settings are unused.

### Turn correlation

A complete Responses output must match the request’s `turn_id`. For a Live delegation the Kernel also checks the session, revision and expiry before executing a side effect or delivering a result.

## LLM response protocol

Control responses use `turn_id`, `result`, `actions`, and `requests`. Responses enforces the JSON shape and the Kernel checks ranges and operation-specific constraints. Memory extraction and review each use their own schema.

### Actions

| Type | Exact parameters | Constraints |
| --- | --- | --- |
| `tear` | `speed`, `duration` | Both integers from 0 to 255 |
| `led_change` | `color` | `#RRGGBB` |
| `bluesky_post` | `text` | Non-empty, maximum 300 characters |
| `remember_person` | `track_id`, `name` | Valid visible track; bounded non-control-character name |

Public posting and face enrollment require current-turn authorization. Negative or ambiguous language never grants authorization. Spontaneous turns cannot execute unarmed external actions.

### Requests

String sensor requests are `temperature`, `humidity`, `pressure`, and `brightness`.

Object requests are:

- `vision` with the exact task `describe_scene`;
- `kernel_query` for `state`, `world`, `drives`, `social`, `memory`, or `action`;
- `web_search` with a standalone public query, available for user requests when enabled.

Memory queries require a non-empty query string. Other query text is optional and limited to 500 characters.

## Memory and social state

The Kernel uses a hybrid authority model:

- the voice provider retains session context, and the Kernel supplies selected recent transcripts to Responses;
- the Kernel stores durable, inspectable memory and social state;
- LLM output may propose new records but cannot directly make them authoritative;
- accepted near-duplicate memories supersede older records without deleting history;
- social boundaries constrain later action decisions;
- commitments remain explicit and inspectable.

Memory retrieval is bounded to five relevant records per context. Stored records include evidence event IDs and confidence, preserving the distinction between grounded memory and conversational invention.

## Action gate and outcome feedback

The action path is:

```mermaid
sequenceDiagram
    participant LLM
    participant Audit
    participant Gate as Action gate
    participant Adapter
    participant Device
    participant State

    LLM->>Audit: Complete correlated JSON
    Audit->>Gate: Validated action
    Gate->>Gate: Authorization, cooldown, duplicate, turn checks
    Gate->>State: Durable intention
    Gate->>Adapter: Execute one action
    Adapter->>Device: JSON command
    Device-->>Adapter: Success, failure, or uncertain result
    Adapter->>State: Durable terminal outcome
    State-->>LLM: Outcome in a later cognitive context
```

The gate permits at most one action per turn. Duplicate requests are suppressed for 30 seconds, with action-specific cooldowns:

| Action | Cooldown |
| --- | ---: |
| Tear | 10 s |
| LED change | 2 s |
| Bluesky post | 5 min |
| Remember person | 1 min |

An unfinished intention recovered after restart becomes an explicit unknown/interrupted outcome. The system never converts a mere request into evidence that an actuator actually succeeded.

## Voice I/O

The default `config.live.provider: "elevenlabs"` uses the previously created Japanese Eleven Realtime
Mini agent and its existing voice. The Kernel retains OpenAI Responses (`gpt-6-luna`) for audited
control JSON, image analysis, web search and memory extraction/review. An optional local voice profile is scoped to Eleven startup.
The full `control_prompt.md`, selected past records, a new-session boundary and qualitative body
context are supplied before the voice agent speaks. An asynchronous `ask_kernel` tool requests
backend work while ordinary conversation continues. Browser tool results and fabricated transcripts
are rejected; the Kernel owns the Eleven WebSocket and action authorization.

With Node.js 22, run `npm ci`, then set server-only `ELEVENLABS_API_KEY` (ElevenAgents Read/Write,
`convai_read` / `convai_write`) and `OPENAI_API_KEY` (Responses Write, `api.responses.write`) in `.env`.
Preview the existing agent changes with `npm run eleven:setup`, and publish them with
`npm run eleven:setup -- --apply`. Setup preserves the voice, authentication and call limits;
it adds the async tool, startup overrides, required events and PCM audio formats. The original
agent configuration is backed up to ignored local runtime data. Setup does not start a conversation.
Start with `npm start`, open `http://localhost:3000/`, and use **会話開始** / **会話終了**.
The SDK and resampler are served locally; no CDN or public callback tunnel is required.
`live.eleven.maxSessionSeconds` defaults to 600, and `toolTimeoutSeconds` to 120.
Restart the Kernel and start a new conversation after changing the model or control prompt.

For an explicit rollback, set `live.provider` to `"openai"`; the retained OpenAI configuration uses
`gpt-live-1.1` / `harema` and also requires OpenAI Live Write. There is no automatic provider fallback.

Conversation transcripts persist locally. `memory.extraction.intervalSeconds` (default **60 seconds**)
controls background extraction. Explicit, grounded user facts can be accepted automatically;
uncertain/conflicting records stay pending. Pending permissions are never automatically enabled.
Live memories use self-contained summaries with separate source quotes. A second backend review
checks whether each normalized memory follows from the conversation before automatic acceptance.
The console's **長期記憶** section lists accepted records and pending candidates. In a terminal,
run `npm run memory:list` (accepted long-term memory) or `npm run memory:list -- --status pending`.
The Live client warns on screen and with a local beep after 60 seconds of silence in both directions;
the threshold and repeat interval are configurable in `config.live`.
Browser DevTools exposes `alice.memory()` and `alice.liveDiagnostics()` for read-only inspection.
`config.live.enabled: false` disables voice while typed requests and kernel inference remain available.

See [the Eleven migration specification](ELEVEN_CONVERSATION.md), [runtime configuration](config.json),
[Eleven session service](src/live/eleven-session-service.js), and [Eleven regression tests](test/eleven-session.test.js).

## Perception and physical integration

| Interface | Current binding | Semantics |
| --- | --- | --- |
| BME280 | Active, one-second polling | Temperature, humidity, and pressure |
| CdS brightness | Active, one-second polling | Raw brightness and lighting condition |
| Vision / DeepSORT | Console-managed process or manual launch, with HTTP event input | Resolved identity, enrollment, and disappearance |
| Camera snapshot | Active on-demand request | Image attached to the same LLM vision turn |
| Touch | Active event input | Bound body part and petting lifecycle |
| Audio classification | Active event input | Sound label, level, confidence, quietness, and speech activity |
| BEATs cough detection | Kernel-managed Python process and dedicated HTTP input | Console ON/OFF, finalized cough observation, and rate-limited caring response through Responses / Live |
| LED | Active action output | Audited `#RRGGBB` command and returned outcome |
| Tear actuator | Active action output | Audited speed/duration command and returned outcome |
| Bluesky | Active guarded action | Explicitly authorized public post |
| Face enrollment | Active guarded action | Explicitly authorized track-to-name binding |
| Nine-axis IMU | BNO055 stream | Motion and posture observations |
| eFlesh | Planned | Contact location, intensity, and duration |
| Ethanol cell and flow path | Planned | Calibrated physiological measurement and flow-state observations |
| Sneeze classifier | Planned | Environment-specific event recognition rather than generic YAMNet dependence |

## HTTP surface

| Method | Route | Function |
| --- | --- | --- |
| GET | `/` | Operations dashboard |
| GET | `/api/dashboard/status` | Operational service and state snapshot |
| GET | `/api/dashboard/events` | Recent event stream |
| POST | `/api/dashboard/actions` | Guarded manual LED or tear action |
| POST | `/yolo_event` | Resolved person event |
| POST | `/touch_sensor_input` | Touch lifecycle event |
| POST | `/audio_classification` | Sound classification event |
| POST | `/api/perception/beats/cough` | Finalized BEATs cough event |
| GET / POST | `/api/perception/beats/cough-detection` | Cough detection status and persistent ON/OFF control |
| POST | `/api/perception/beats/heartbeat` | BEATs bridge process status |
| GET / POST | `/api/perception/vision/deepsort` | DeepSORT process status and persistent ON/OFF control |
| GET | `/api/perception/vision/deepsort/stream` | Unmodified annotated MJPEG camera stream |
| GET | `/api/perception/pose/stream` | Read-only BNO055 NDJSON stream for the dashboard |
| GET / POST | `/api/perception/vision/deepsort/face-events` | Vision face/person event delivery status and local-console switch |
| POST | `/internal_state` | Normalized homeostatic signals |
| GET | `/api/behavior/state` | State, world, drives, social state, action state, and proposals |
| POST | `/api/behavior/tick` | Explicit behavior evaluation tick |
| GET | `/api/memory/proposals` | Pending memory proposals |
| POST | `/api/memory/proposals/:id/decision` | Accept or reject a memory proposal |
| GET | `/api/social/proposals` | Pending social proposals |
| POST | `/api/social/proposals/:id/decision` | Accept or reject a social proposal |
| POST | `/user_input` | Typed user input and normal cognitive-turn creation |

The runtime server listens on port 3000.

For cough detection, run `npm start` and enable **咳検出** in the dashboard.
The Kernel automatically starts the cough-only model from `../embodied-YAMNet`
and stops it when switched OFF or when the Kernel shuts down. Start a Live
conversation for spoken check-ins. Configure the microphone and CPU/CUDA in
`config.json` under `coughDetection.detector`.
See [the detector bridge](src/perception/beats-cough-bridge.js),
[cough event service](src/perception/cough-service.js), and [runtime configuration](config.json)
for microphone, CPU, process lifecycle, and endpoint configuration.

To manage DeepSORT, start the Kernel and turn on **人物認識** in the local
dashboard at `http://localhost:3000/dashboard/`. With the default Windows
layout, the Kernel runs `../embodied-vision/deepsort-py311/Scripts/python.exe`
with `../embodied-vision/deepsort.py` from the Embodied Vision directory.
Set `vision.deepSort.directory` in `config.json` if the repository is elsewhere.
An optional `vision.deepSort.python` path is resolved relative to that directory.

The switch defaults to OFF. The Kernel saves the setting beside the observation
log and restores it at startup. Switching OFF or shutting down the Kernel stops
the managed process. The dashboard reports when the process starts, including
the time it takes to load the models. After an unexpected exit, switch OFF and
back ON to retry. Managed DeepSORT binds to the loopback host and port in
`vision.snapshotUrl` and sends events to the Kernel's configured Vision event
endpoint. For a custom Vision port, set the same port in `faceMemory.enrollUrl`.
To move from manual to managed operation, stop the manually launched service
before switching ON. For manual operation, leave the switch OFF.

On the [dashboard](http://localhost:3000/dashboard/), **モニター** shows the
annotated DeepSORT camera on the left and the BNO055 3D pose monitor on the
right. Below 768 CSS pixels the panels stack. The console draws the model
alongside relative roll, pitch and yaw in degrees, sensor and rendering rates
in Hz, and connection status. Open **計測の詳細** for receive rate, sequence
gaps, spike count, calibration levels and a link to the standalone HAL viewer
for changing the reference pose. The recognition switches are
directly below the monitors, followed by conversation and recent events.
**通信履歴** contains the filters and the JSON display setting.

Managed DeepSORT sets
`VISION_DISPLAY_ENABLED=false`, so no OpenCV desktop window opens. Camera frames
are relayed from `/stream/annotated` without decoding, re-encoding, or a new FPS
limit; the Vision service's `VISION_UI_STREAM_FPS` setting remains in effect
(30 FPS by default). The stream origin follows `vision.snapshotUrl`; optionally
set `vision.streamUrl` to override its URL. Closing the page releases the camera
connection. Repeated dashboard updates do not restart either monitor.

Use **顔認識イベントの送信** to replace the desktop window's **E to toggle**
control. Alternatively, focus the camera panel and press **E**. This changes
`/face-events` on the existing Vision service and leaves camera streaming and
recognition running. The control reads the current upstream state, including
changes made in the standalone Vision console. A failed request is shown as
unknown until a later read confirms the state; writes are never retried
automatically. Switching requires the local Kernel console. If
`VISION_EVENT_SEND_ENABLED=false` disables delivery globally, the switch is
disabled and displays OFF. This event-delivery switch is separate from
**人物認識**, which starts and stops the whole managed process. Its state remains
owned by Vision and is not persisted by the Kernel.

Set `dashboard.poseMonitorUrl` to the BNO055 service base URL (default
`http://192.168.0.118:5002/`). The Kernel must be able to reach the service.
It relays `api/stream` from that base without polling or writing to HAL.
The dashboard's Web Worker decodes the NDJSON feed. Canvas rendering uses
`quaternion_rel_wxyz` in HAL order, with shortest-arc interpolation on each
animation frame. Angle readouts use `rpy_rel_deg`. A sensor error, disconnect,
invalid orientation or 2.5 seconds without a fresh pose clears the model and
readouts. Heartbeats do not refresh the pose. The worker reconnects automatically,
and **再接続** starts a new connection immediately. Viewing the model does not
control the independent Kernel subscription.

With imu.enabled, use the updated embodied-hal bno055_pose.py. Each connection
anchors HAL monotonic time to /api/status age_s and boot_id. The Kernel keeps
hal_unix_s for diagnostics and rejects samples older than one second.
With the torso stationary in normal posture,
copy the displayed gravity XYZ into imu.upright, set imu.confirmed to true
and restart. The vector is normalized. Until confirmed, tilt is diagnostic
only and quiet motion alone permits recovery. Viewer recenter has no effect.
Motion requires fresh motion XYZ vectors, boot_id, seq, monotonic_s and unix_s.
At least 11 samples per half-second are required. Missing evidence expires
after one second. Transitions and 60-second summaries are logged; restart
discards live IMU state. Provisional thresholds: 25/65/150 degrees, 2 m/s²
oscillating RMS and 2.5 g impact. Load increases by 0.15/s during shaking
and 0.30 per impact, then halves every 30 s after two seconds of recovery.
These are synthetic drives, not measurements of injury or emotion.

The relay tests verify unchanged bytes, delivery before the source finishes,
continued streaming beyond the connection timeout, and disconnect cleanup.
Actual camera FPS and pose receive/render Hz require comparison on the target
hardware with the standalone consoles; automated fixtures do not measure those.

## Persistence and recovery

- Durable semantic observations are appended to `data/runtime/observations.jsonl`.
- High-rate sensor values are checkpointed at one-minute intervals instead of logging every sample.
- Startup replay is bounded to 20,000 events.
- Replay rebuilds state without replaying old spontaneous proposals.
- Incomplete action intentions are reconciled into explicit terminal diagnostic states.
- Legacy ASR, TTS, and filler events remain readable in historical logs but no longer create runtime voice state.
- Accepted memory and social records use separate runtime stores.
- Runtime data is intentionally excluded from source control.

## Operational observability

The dashboard exposes:

- service health and degradation;
- latest typed state and derived world facts;
- pending behavior proposals;
- action intentions and outcomes;
- Live connection state and Responses status;
- recent endpoint activity and errors;
- manual guarded LED and tear actions.

Events preserve turn, observation, output, and intention identifiers so latency and causal chains can be reconstructed.

## Safety invariants

1. No malformed or unknown LLM field reaches an adapter.
2. A control response must match its request and any Live delegation must still be current.
3. No turn executes more than one action.
4. No public or identity-changing action is authorized by ambiguous language.
5. No spontaneous turn performs an external action unless explicitly armed by policy.
6. No stale sensor fact silently becomes false.
7. No action request is reported as success without a returned outcome.
8. Search results cannot issue an actuator command.

## Verification contract

Run `npm test` for regression coverage of:

- action authorization, cooldowns, one-action limits, and restart diagnostics;
- observation validation, state reduction, freshness, and world derivation;
- behavior proposal priority, expiry, cooldown, leasing, and occupancy safety;
- event checkpointing, replay, and interrupted-output reconciliation;
- cognitive-context projection and correlated LLM response auditing;
- memory and social proposal validation and acceptance;
- Responses payloads, image attachment, search citations, and mismatched turn rejection;
- Live session ownership, closing/reconnection races, context budgets, timestamped delegation,
  grounded memory extraction, durable retries, independent control and memory jobs, and isolated Kernel startup.

## License

The repository is licensed under the [MIT License](LICENSE).
