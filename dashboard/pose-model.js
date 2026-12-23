// Unit quaternions use the HAL's [w, x, y, z] order. Interpolate along the
// shorter arc, including when the sensor sends the opposite sign for q.
export function interpolate(from, to, t) {
    const dot = from.reduce((sum, v, i) => sum + v * to[i], 0);
    const sign = dot < 0 ? -1 : 1;
    const angle = Math.acos(Math.min(1, Math.abs(dot)));
    const weight = (s) => angle < .001 ? s : Math.sin(s * angle) / Math.sin(angle);
    const a = weight(1 - t), b = sign * weight(t);
    const q = from.map((v, i) => v * a + to[i] * b);
    const length = Math.hypot(...q);
    return q.map((v) => v / length);
}

export function rotate([w, i, j, k], [x, y, z]) {
    const tx = 2 * (j * z - k * y);
    const ty = 2 * (k * x - i * z);
    const tz = 2 * (i * y - j * x);
    return [
        x + w * tx + j * tz - k * ty,
        y + w * ty + k * tx - i * tz,
        z + w * tz + i * ty - j * tx,
    ];
}

// Match the standalone HAL viewer's camera (yaw, then elevation).
const cz = Math.cos(-.55), sz = Math.sin(-.55);
const cx = Math.cos(-.67), sx = Math.sin(-.67);
function camera([x, y, z]) {
    const depth = x * sz + y * cz;
    return [x * cz - y * sz, depth * cx - z * sx, depth * sx + z * cx];
}

const corners = [[-1.7, -1.06], [1.7, -1.06], [1.8, -.96], [1.8, .96],
    [1.7, 1.06], [-1.7, 1.06], [-1.8, .96], [-1.8, -.96]];
const axes = [
    { label: "X", end: [2.15, 0, 0], color: "#ce0000" },
    { label: "Y", end: [0, 1.85, 0], color: "#197a4b" },
    { label: "Z", end: [0, 0, 2.05], color: "#0017c1" },
];

function path(ctx, points, fill, stroke) {
    ctx.beginPath();
    for (const [x, y] of points) ctx.lineTo(x, y);
    if (fill) {
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();
    }
    ctx.strokeStyle = stroke;
    ctx.stroke();
}

export function drawPose(canvas, rotation) {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(width * dpr), h = Math.round(height * dpr);
    if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    const size = Math.min(width, height);
    const project = ([x, y, z]) => {
        const scale = size * .88 / (5 - z);
        return [width / 2 + x * scale, height / 2 - y * scale, z];
    };
    const vertex = (point) => project(camera(rotate(rotation, point)));

    // Fixed reference grid behind the rotating board.
    ctx.lineWidth = 1;
    for (let i = -10; i <= 10; i++) {
        const spacing = size / 9;
        const x = width / 2 + i * spacing, y = height / 2 + i * spacing;
        path(ctx, [[x, 0], [x, height]], null, "#dceaf6");
        path(ctx, [[0, y], [width, y]], null, "#dceaf6");
    }

    // Depth-sort the two faces and the eight chamfered edges of the board.
    const top = corners.map(([x, y]) => vertex([x, y, .12]));
    const bottom = corners.map(([x, y]) => vertex([x, y, -.12]));
    const faces = [{ points: top, color: "#c5d7fb" }, { points: bottom, color: "#9db7f9" }];
    for (let i = 0; i < corners.length; i++) {
        const j = (i + 1) % corners.length;
        faces.push({ points: [top[i], top[j], bottom[j], bottom[i]], color: i % 4 === 0 ? "#3460fb" : "#0031d8" });
    }
    for (const face of faces) face.depth = face.points.reduce((sum, point) => sum + point[2], 0) / face.points.length;
    ctx.lineWidth = 1.25;
    for (const face of faces.sort((a, b) => a.depth - b.depth)) {
        path(ctx, face.points, face.color, "#00118f");
        if (face.points !== top) continue;
        for (const x of [-1.52, 1.52]) {
            for (const y of [-.8, .8]) {
                const hole = Array.from({ length: 16 }, (_, index) => {
                    const angle = index * Math.PI / 8;
                    return vertex([x + .1 * Math.cos(angle), y + .1 * Math.sin(angle), .12]);
                });
                path(ctx, hole, "#f0f9ff", "#264af4");
            }
        }
        const chip = [[-.36, -.33], [.36, -.33], [.36, .33], [-.36, .33]];
        path(ctx, chip.map(([x, y]) => vertex([x, y, .12])), "#00118f", "#00118f");
    }

    // Axis overlays share the board's projection. Keep labels upright and
    // legible even when an axis points towards the viewer.
    const origin = vertex([0, 0, 0]);
    ctx.font = '700 14px "Noto Sans JP", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    const labels = [];
    for (const { end, label, color } of axes) {
        const point = vertex(end);
        const angle = Math.atan2(point[1] - origin[1], point[0] - origin[0]);
        ctx.lineWidth = 5;
        path(ctx, [origin, point], null, "white");
        ctx.lineWidth = 2.5;
        path(ctx, [origin, point], null, color);
        let x = Math.max(10, Math.min(width - 10, point[0] + Math.cos(angle) * 11));
        const y = Math.max(10, Math.min(height - 10, point[1] + Math.sin(angle) * 11));
        for (const other of labels) {
            if (Math.abs(other.x - x) < 16 && Math.abs(other.y - y) < 18) {
                x = other.x + (other.x > width / 2 ? -18 : 18);
            }
        }
        labels.push({ x, y, label, color });
    }
    for (const { x, y, label, color } of labels) {
        ctx.lineWidth = 4;
        ctx.strokeStyle = "white";
        ctx.strokeText(label, x, y);
        ctx.fillStyle = color;
        ctx.fillText(label, x, y);
    }
}
