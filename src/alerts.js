// Emits an alert once when a window crosses a threshold, or when its pace
// projects past 100%. A new reset cycle (different resetsAt) re-arms it.
export function levelFor(utilization, thresholds) {
  const [warn, critical] = thresholds;
  if (critical != null && utilization >= critical) return 'critical';
  if (warn != null && utilization >= warn) return 'warn';
  return 'ok';
}

export class AlertTracker {
  constructor({ thresholds = [80, 95] } = {}) {
    this.thresholds = [...thresholds].sort((a, b) => a - b);
    this.fired = new Map(); // key -> { cycle, max, pace }
  }

  evaluate(windows, now = Date.now()) {
    const out = [];
    for (const w of windows) {
      const cycle = w.resetsAt ?? 'none';
      let rec = this.fired.get(w.key);
      if (!rec || rec.cycle !== cycle) {
        rec = { cycle, max: -Infinity, pace: false };
        this.fired.set(w.key, rec);
      }
      const crossed = this.thresholds.filter((t) => w.utilization >= t && t > rec.max);
      if (crossed.length) {
        const threshold = crossed[crossed.length - 1];
        rec.max = threshold;
        out.push({ kind: 'threshold', key: w.key, label: w.label, threshold, utilization: w.utilization, at: now });
      }
      if (!rec.pace && w.projected != null && w.projected >= 100 && w.utilization < 100) {
        rec.pace = true;
        out.push({ kind: 'pace', key: w.key, label: w.label, projected: w.projected, utilization: w.utilization, at: now });
      }
    }
    return out;
  }
}
