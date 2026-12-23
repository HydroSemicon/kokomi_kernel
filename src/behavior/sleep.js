function minutes(value) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error("Invalid sleep time");
    const [hours, mins] = value.split(":").map(Number);
    return hours * 60 + mins;
}

export function fixedSchedule({ bedtime, wakeTime, timeZone }) {
    const start = minutes(bedtime);
    const end = minutes(wakeTime);
    if (start === end) throw new Error("Sleep times must differ");
    const formatter = new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit" });
    return (now) => {
        const local = minutes(formatter.format(now));
        const night = start > end ? local >= start || local < end : local >= start && local < end;
        return { night, source: "fixed", bedtime, wakeTime, timeZone,
            minutesToWake: (end - local + 1440) % 1440 };
    };
}

export class SleepController {
    constructor(schedule, { clock = Date.now, onChange = () => {} } = {}) {
        this.schedule = schedule;
        this.clock = clock;
        this.onChange = onChange;
        this.until = null;
        this.epoch = 0;
    }

    wake() {
        const now = this.clock();
        if (this.snapshot(now).state === "sleeping") {
            const wake = now - now % 60000 + this.schedule(now).minutesToWake * 60000;
            this.until = Math.min(now + 1800000, wake);
        }
        return this.snapshot(now);
    }

    snapshot(now = this.clock()) {
        const { night, source, bedtime, wakeTime, timeZone } = this.schedule(now);
        if (!night || now >= this.until) this.until = null;
        const state = night && !this.until ? "sleeping" : "awake";
        const result = { state, source, bedtime, wakeTime, timeZone, until: this.until };
        const previous = this.previous;
        this.previous = result;
        if (previous && (previous.state !== state || previous.until !== this.until)) {
            this.epoch++;
            this.onChange(result, this.until ? "手動操作" : previous.until && night ? "一時覚醒終了" : "予定時刻");
        }
        return result;
    }
}
