const burstInterval = 500;
const idleInterval = 6000;

function nonnegative(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function total(metrics, field) {
  if (!metrics.size) return null;
  let sum = 0;
  for (const process of metrics.values()) {
    if (process[field] === null) return null;
    sum += process[field];
  }
  return nonnegative(sum);
}

function createResourceSampler(getMetrics, now = () => performance.now()) {
  let previous;
  return () => {
    const time = now();
    const elapsed = previous ? time - previous.time : Infinity;
    if (elapsed < burstInterval) return previous.sample;

    const metrics = new Map();
    try {
      for (const metric of getMetrics()) {
        const { pid, creationTime } = metric;
        if (!Number.isInteger(pid) || pid <= 0) continue;
        const measured = elapsed < idleInterval && previous.metrics.has(pid)
          && previous.metrics.get(pid).creationTime === creationTime;
        const workingSet = nonnegative(metric.memory?.workingSetSize);
        metrics.set(pid, {
          creationTime,
          cpu: measured ? nonnegative(metric.cpu?.percentCPUUsage) : null,
          memory: workingSet === null ? null : workingSet / 1024,
        });
      }
    } catch {
      metrics.clear();
    }
    const sample = {
      cpu: total(metrics, 'cpu'), memory: total(metrics, 'memory'), processes: metrics.size,
      process: pid => metrics.get(pid),
    };
    previous = { time, metrics, sample };
    return sample;
  };
}

module.exports = { createResourceSampler };
