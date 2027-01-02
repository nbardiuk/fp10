// One timer and one in-flight operation per selected pair. A pause drains work
// already sent, but invalidates queued edits and any write still in preflight.
export class LiveLane {
  #slots;
  #io;
  #backoff;
  #timer;
  #active;
  #writes = new Map();
  #manual;
  #cursor = 0;
  #epoch = 0;
  #paused = true;

  constructor(slots, io, { backoff = 3000 } = {}) {
    this.#slots = slots.map((slot) => ({ ...slot, due: 0, failures: 0 }));
    this.#io = io;
    this.#backoff = backoff;
  }

  get paused() {
    return this.#paused;
  }
  get actionPending() {
    return Boolean(this.#manual || this.#active?.kind === 'manual');
  }
  #pendingWrite(key, { includeDraining = false } = {}) {
    const queued = this.#writes.get(key);
    if (queued) return queued;
    if (
      this.#active?.kind === 'write' &&
      this.#active.key === key &&
      (includeDraining || this.#active.epoch === this.#epoch)
    ) {
      return this.#active;
    }
  }
  pending(key, options) {
    return Boolean(this.#pendingWrite(key, options));
  }
  pendingValue(key) {
    return this.#pendingWrite(key)?.value;
  }

  setPaused(paused) {
    if (paused === this.#paused) return;
    this.#paused = paused;
    this.#epoch++;
    this.#writes.clear();
    this.#manual = undefined;
    this.#changed();
  }

  refresh() {
    for (const slot of this.#slots) {
      if (!slot.static || slot.failures) {
        slot.due = 0;
        slot.failures = 0;
      }
    }
    this.#changed();
  }

  retry(key) {
    const slot = this.#slots.find((entry) => entry.key === key);
    if (!slot) return;
    slot.failures = 0;
    this.readSoon(key);
  }

  readSoon(...keys) {
    for (const slot of this.#slots) {
      if (keys.includes(slot.key) && !slot.failures) {
        slot.due = 0;
        slot.urgent = true;
      }
    }
    this.#changed();
  }

  action(fn) {
    if (this.#paused || this.actionPending) return;
    this.#manual = fn;
    this.#changed();
  }

  edit(key, value, delay = 0) {
    if (this.#paused || !this.#io.canWrite(key)) return;
    const queued = this.#writes.get(key);
    const active = this.#active;
    if (active?.kind === 'write' && active.key === key && active.value === value && active.epoch === this.#epoch) {
      if (queued) {
        this.#writes.delete(key);
        this.#changed();
      }
      return;
    }
    const now = performance.now();
    const since = queued?.since ?? now;
    this.#writes.set(key, { kind: 'write', key, value, since, due: Math.min(now + delay, since + 280) });
    this.#changed();
  }

  discard(key) {
    if (this.#writes.delete(key)) this.#changed();
  }

  flush(key) {
    const queued = this.#writes.get(key);
    if (!queued) return;
    queued.due = 0;
    this.#changed();
  }

  #changed() {
    this.#schedule();
    this.#io.changed();
  }

  #schedule() {
    clearTimeout(this.#timer);
    if (this.#paused || this.#active) return;
    let next = Infinity;
    if (this.#manual) next = 0;
    else if (this.#writes.size) next = Math.min(...Array.from(this.#writes.values(), (job) => job.due));
    else
      for (const slot of this.#slots) {
        if (this.#io.applicable(slot.key)) next = Math.min(next, slot.due);
      }
    if (Number.isFinite(next)) this.#timer = setTimeout(() => void this.#step(), Math.max(0, next - performance.now()));
  }

  #readJob(now) {
    const ready = (slot) => slot.due <= now && this.#io.applicable(slot.key);
    const urgent = this.#slots.find((slot) => slot.urgent && ready(slot));
    if (urgent) return urgent;
    for (let count = 0; count < this.#slots.length; count++) {
      const slot = this.#slots[this.#cursor];
      this.#cursor = (this.#cursor + 1) % this.#slots.length;
      if (ready(slot)) return slot;
    }
  }

  async #step() {
    if (this.#paused || this.#active) return;
    const now = performance.now();
    let job;
    if (this.#manual) {
      job = { kind: 'manual', run: this.#manual };
      this.#manual = undefined;
    } else if (this.#writes.size) {
      job = Array.from(this.#writes.values()).find((candidate) => candidate.due <= now);
      if (job) this.#writes.delete(job.key);
    } else {
      const slot = this.#readJob(now);
      if (slot) job = { kind: 'read', key: slot.key, slot };
    }
    if (!job) return this.#schedule();
    job.epoch = this.#epoch;
    this.#active = job;
    const current = () => job.epoch === this.#epoch && !this.#paused;
    const maySend = () => current() && !this.#writes.has(job.key) && this.#io.canWrite(job.key);
    try {
      this.#io.changed();
      if (job.kind === 'read') {
        job.slot.urgent = false;
        await this.#io.read(job.key, current);
        if (current()) {
          job.slot.failures = 0;
          job.slot.due = job.slot.static ? Infinity : performance.now() + job.slot.period;
        }
      } else {
        const result =
          job.kind === 'write'
            ? maySend() && (await this.#io.write(job.key, job.value, maySend, current))
            : await job.run(current);
        if (current() && result && !this.#writes.has(job.key)) this.#io.result(job.key, result);
      }
    } catch (error) {
      if (current()) {
        if (job.kind === 'read') {
          if (!job.slot.failures) this.#io.pollError(job.key, error);
          const failures = ++job.slot.failures;
          job.slot.due =
            job.slot.static && failures >= 3
              ? Infinity
              : performance.now() + this.#backoff * 2 ** Math.min(failures - 1, 4);
        } else {
          this.#io.result(job.key, error.message, true);
        }
      }
    } finally {
      this.#active = undefined;
      for (const key of this.#writes.keys()) {
        if (!this.#io.canWrite(key)) this.#writes.delete(key);
      }
      this.#changed();
    }
  }
}
