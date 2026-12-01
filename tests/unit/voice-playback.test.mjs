import assert from "node:assert/strict";
import { test } from "vitest";
import { VoicePlayback } from "../../src/lib/voice-playback.ts";

const waveform = { duration: 2, peaks: [[0, 0.5, 1, 0]] };
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function fixture(overrides = {}) {
  const events = [];
  const snapshots = [];
  const host = {
    async voiceAudioLease(id, playing, lease) {
      events.push({ kind: playing ? "acquire" : "release", id, lease });
    },
    async voiceAudioWaveform() { return waveform; },
    ...overrides,
  };
  const playback = new VoicePlayback(host, (id) => {
    events.push({ kind: "create", id });
    return Object.assign(new EventTarget(), {
      pause() { events.push({ kind: "pause", id }); },
      removeAttribute(name) { events.push({ kind: "remove", id, name }); },
      load() { events.push({ kind: "load", id }); },
    });
  }, (snapshot) => snapshots.push(snapshot));
  return { playback, events, snapshots, latest: () => snapshots.at(-1) };
}
const flush = () => new Promise((resolve) => setImmediate(resolve));

test("stop detaches media before releasing its exact lease", async () => {
  const f = fixture();
  await f.playback.play("one", "Voice one");
  const source = f.latest().source;
  assert.equal(source.label, "Voice one");
  assert.deepEqual(source.playback.waveform, waveform);
  await f.playback.stop();
  assert.deepEqual(f.events.map((event) => event.kind), [
    "acquire", "create", "pause", "remove", "load", "release",
  ]);
  assert.equal(f.events[0].lease, f.events.at(-1).lease);
  assert.deepEqual(f.latest(), { source: null, error: false });
});

test("a superseded waveform cannot create media or replace the latest source", async () => {
  const first = deferred();
  const f = fixture({ voiceAudioWaveform: (id) => id === "one" ? first.promise : Promise.resolve(waveform) });
  const old = f.playback.play("one", "One");
  await flush();
  await f.playback.play("two", "Two");
  first.resolve(waveform);
  await old;
  assert.equal(f.latest().source.id, "two");
  assert.deepEqual(f.events.filter((event) => event.kind === "create").map((event) => event.id), ["two"]);
  assert.ok(f.events.some((event) => event.kind === "release" && event.id === "one"));
});

test("stop during lease acquisition releases the late lease without reopening UI", async () => {
  const acquired = deferred();
  const calls = [];
  const f = fixture({
    voiceAudioLease(id, playing, lease) {
      calls.push({ id, playing, lease });
      return playing ? acquired.promise : Promise.resolve();
    },
  });
  const old = f.playback.play("one", "One");
  await flush();
  await f.playback.stop();
  const stopped = f.snapshots.length;
  acquired.resolve();
  await old;
  assert.equal(f.snapshots.length, stopped);
  assert.deepEqual(calls.map((call) => call.playing), [true, false]);
  assert.equal(calls[0].lease, calls[1].lease);
  assert.equal(f.events.length, 0);
});

test("late media errors cannot reopen stopped UI or mark a replacement as failed", async () => {
  const f = fixture();
  await f.playback.play("one", "One");
  const { media: oldMedia, onError: reportOldError } = f.latest().source.playback;
  await f.playback.stop();
  reportOldError();
  assert.deepEqual(f.latest(), { source: null, error: false });
  await f.playback.play("two", "Two");
  oldMedia.dispatchEvent(new Event("error"));
  reportOldError();
  assert.equal(f.latest().source.id, "two");
  assert.equal(f.latest().error, false);
  f.latest().source.playback.media.dispatchEvent(new Event("error"));
  assert.equal(f.latest().error, true);
});

test("a late waveform rejection during a source switch cannot replace the newer source", async () => {
  const release = deferred();
  const read = deferred();
  const f = fixture({
    voiceAudioWaveform: (id) => id === "one" ? read.promise : Promise.resolve(waveform),
    voiceAudioLease: (id, playing) => !playing && id === "one" ? release.promise : Promise.resolve(),
  });
  const old = f.playback.play("one", "One");
  await flush();
  const next = f.playback.play("two", "Two");
  read.reject(new Error("bad WAV"));
  await old;
  release.resolve();
  await Promise.all([old, next]);
  assert.equal(f.latest().source.id, "two");
  assert.equal(f.latest().error, false);
  assert.equal(f.snapshots.some((snapshot) => snapshot.error), false);
});

test("failed lease release remains owned and can be retried by stop", async () => {
  let attempts = 0;
  const f = fixture({
    async voiceAudioLease(_id, playing) {
      if (!playing && ++attempts === 1) throw new Error("IPC failed");
    },
  });
  await f.playback.play("one", "One");
  await f.playback.stop();
  assert.equal(f.latest().error, true);
  await f.playback.stop();
  assert.equal(attempts, 2);
  assert.deepEqual(f.latest(), { source: null, error: false });
});

test("dispose invalidates waveform and playback error callbacks without UI updates", async () => {
  const result = deferred();
  const f = fixture({ voiceAudioWaveform: () => result.promise });
  const pending = f.playback.play("one", "One");
  await flush();
  await f.playback.dispose();
  const count = f.snapshots.length;
  result.resolve(waveform);
  await pending;
  assert.equal(f.snapshots.length, count);
  assert.equal(f.events.some((event) => event.kind === "create"), false);
});

test("invalid nullable waveform is rejected before a media element is created", async () => {
  for (const invalid of [
    { duration: null, peaks: [[0]] },
    { duration: -1, peaks: [[0]] },
    { duration: 1, peaks: [] },
    { duration: 1, peaks: [[]] },
    { duration: 1, peaks: [[null]] },
  ]) {
    let result = invalid;
    const f = fixture({ voiceAudioWaveform: async () => result });
    await f.playback.play("one", "One");
    assert.deepEqual(f.latest(), { source: { id: "one", label: "One", transcript: undefined }, error: true });
    assert.deepEqual(f.events.map((event) => event.kind), ["acquire"]);
    result = waveform;
    await f.playback.toggle("one", "One");
    assert.equal(f.latest().source.id, "one");
    assert.equal(f.latest().error, false);
    assert.deepEqual(f.latest().source.playback.waveform, waveform);
    await f.playback.stop();
    assert.equal(f.events.at(-1).lease, f.events[0].lease);
  }
});

function libraryReferenceFixture(readWaveform) {
  const tokens = new Set();
  const calls = [];
  let deleted = false;
  const f = fixture({
    voiceAudioWaveform: readWaveform,
    async voiceAudioLease(id, acquire, token) {
      calls.push({ id, acquire, token });
      if (deleted) throw new Error("unknown audio");
      if (acquire) tokens.add(token);
      else {
        assert.ok(tokens.delete(token), "release must match an acquired lease");
        deleted = tokens.size === 0;
      }
    },
  });
  return { ...f, calls, deleted: () => deleted };
}

test("library reference survives waveform and media retries until the final stop", async () => {
  let reads = 0;
  const f = libraryReferenceFixture(async () => {
    if (++reads === 1) throw new Error("waveform unavailable");
    return waveform;
  });
  const play = () => f.playback.play("reference", "Voice", "Transcript");
  await play();
  assert.equal(f.latest().error, true);
  await play();
  const original = f.latest().source.playback;
  original.media.dispatchEvent(new Event("error"));
  assert.equal(f.latest().error, true);
  await play();
  original.onError();
  assert.equal(f.latest().error, false);
  assert.equal(f.latest().source.transcript, "Transcript");
  assert.notEqual(f.latest().source.playback.media, original.media);
  assert.equal(f.calls.length, 1);
  await f.playback.stop();
  assert.equal(f.deleted(), true);
  assert.deepEqual(f.calls[1], { ...f.calls[0], acquire: false });
  assert.equal(f.calls.length, 2);
});

for (const close of ["stop", "dispose"]) {
  test(`${close} releases the reference during a pending retry and ignores late media`, async () => {
    const retryRead = deferred();
    let reads = 0;
    const f = libraryReferenceFixture(() => ++reads === 1 ? waveform : retryRead.promise);
    await f.playback.play("reference", "Voice");
    f.latest().source.playback.onError();
    const retry = f.playback.play("reference", "Voice");
    await flush();
    assert.equal(reads, 2);
    await f.playback[close]();
    const snapshots = f.snapshots.length;
    retryRead.resolve(waveform);
    await retry;
    assert.equal(f.snapshots.length, snapshots);
    assert.equal(f.events.filter((event) => event.kind === "create").length, 1);
    assert.equal(f.deleted(), true);
    assert.equal(f.calls.length, 2);
    assert.deepEqual(f.calls[1], { ...f.calls[0], acquire: false });
  });
}

test("switching sources while a reference retry is pending releases only the old lease", async () => {
  const read = deferred();
  let referenceReads = 0;
  const f = fixture({
    voiceAudioWaveform: id => id === "reference" && ++referenceReads === 2 ? read.promise : waveform,
  });
  await f.playback.play("reference", "Voice");
  const oldError = f.latest().source.playback.onError;
  oldError();
  const retry = f.playback.play("reference", "Voice");
  await flush();
  await f.playback.play("newer", "Newer");
  read.reject(new Error("late reference failure"));
  await retry;
  oldError();
  assert.equal(f.latest().source.id, "newer");
  assert.equal(f.latest().error, false);
  const leases = f.events.filter(e => e.kind === "acquire" || e.kind === "release");
  assert.deepEqual(leases.map(e => [e.id, e.kind]), [
    ["reference", "acquire"], ["reference", "release"], ["newer", "acquire"],
  ]);
  assert.equal(leases[0].lease, leases[1].lease);
  await f.playback.dispose();
  assert.equal(f.events.at(-1).lease, leases[2].lease);
});


test("dispose also invalidates error callbacks from an already-ready source", async () => {
  const f = fixture();
  await f.playback.play("one", "One");
  const reportError = f.latest().source.playback.onError;
  const count = f.snapshots.length;
  await f.playback.dispose();
  reportError();
  assert.equal(f.snapshots.length, count);
  assert.deepEqual(f.events.slice(-4).map((event) => event.kind), ["pause", "remove", "load", "release"]);
});

test("an inline preview keeps its prepared audio when the webview requires another click", async () => {
  let attempts = 0;
  const leases = [];
  const media = Object.assign(new EventTarget(), {
    paused: true,
    ended: false,
    async play() {
      if (++attempts === 1) throw new DOMException("Playback needs a click", "NotAllowedError");
      this.paused = false;
    },
    pause() { this.paused = true; },
    removeAttribute() {},
    load() {},
  });
  let state;
  const playback = new VoicePlayback({
    async voiceAudioLease(id, playing, lease) { leases.push({ id, playing, lease }); },
    async voiceAudioWaveform() { return waveform; },
  }, () => media, (snapshot) => { state = snapshot; });
  await playback.toggle("sample", "Sample", undefined, true);
  assert.equal(state.source.playback.media, media);
  assert.equal(state.error, false);
  assert.equal(media.paused, true);
  await playback.toggle("sample", "Sample", undefined, true);
  assert.equal(media.paused, false);
  await playback.stop();
  assert.deepEqual(leases.map(({ playing }) => playing), [true, false]);
  assert.equal(leases[0].lease, leases[1].lease);
});


test("pausing while media startup is pending keeps the prepared preview", async () => {
  const f = fixture();
  await f.playback.play("sample", "Sample");
  const media = f.latest().source.playback.media;
  const startup = deferred();
  media.paused = true;
  media.play = () => startup.promise;
  const pending = f.playback.toggle("sample", "Sample");
  startup.reject(new DOMException("Interrupted by pause", "AbortError"));
  await pending;
  assert.equal(f.latest().error, false);
  assert.equal(f.latest().source.playback.media, media);
});
