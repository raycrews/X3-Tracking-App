import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import * as exercises from "./exercises.js";

const { version: appVersion } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

// Run the real event handlers and render functions with small DOM/storage doubles.
// No browser or Tauri process is required for these integration checks.
async function appHarness() {
  const listeners = {};
  const app = { innerHTML: "" };
  const status = {};
  const history = {};
  const storage = new Map();
  const focused = [];
  const modal = { scrollTop: 120 };
  let save;
  let destroyed = 0;
  let acceptDiscard = false;
  const context = vm.createContext({
    ...exercises,
    appVersion,
    window: { addEventListener: (type, handler) => { listeners[type] = handler; }, confirm: () => acceptDiscard },
    getCurrentWindow: () => ({ destroy: async () => { destroyed++; } }),
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    document: {
      documentElement: { dataset: {} },
      addEventListener: (type, handler) => { listeners[type] = handler; },
      querySelector: (selector) => selector === "#app" ? app : selector === "#history-panel" ? history : selector === ".settings-modal" ? modal : { focus() { focused.push(selector); } },
      querySelectorAll: () => [status],
    },
    setTimeout: (callback) => { save = callback; return 1; },
    clearTimeout: () => { save = undefined; },
  });
  const source = readFileSync(new URL("./main.js", import.meta.url), "utf8")
    .replace(/^import .*;\r?$/gm, "").replace(/initialize\(\);\s*$/, "globalThis.ready = initialize();");
  vm.runInContext(source, context);
  await context.ready;
  const state = vm.runInContext("state", context);
  const click = async (dataset) => {
    const control = { dataset };
    control.closest = () => control;
    await listeners.click({ target: control });
  };
  const toggle = (day, index, enabled) => listeners.change({ target: {
    dataset: { action: "toggle-exercise", day, exerciseIndex: String(index) }, checked: enabled,
  } });
  return { app, state, status, history, storage, focused, modal, click, toggle, context, listeners,
    get destroyed() { return destroyed; },
    acceptDiscard: () => { acceptDiscard = true; },
    run: (source) => vm.runInContext(source, context),
    backend: (handler) => { context.backend = handler; vm.runInContext("callBackend = backend", context); },
    flushSave: async () => { const callback = save; save = undefined; await callback(); },
  };
}

test("Settings identifies the installed version", async () => {
  const h = await appHarness();
  await h.click({ action: "open-settings" });
  assert.ok(h.app.innerHTML.includes(`X3 Tracker v${appVersion}`));
});

test("Settings toggles update cards and history, use autosave, and survive reload", async () => {
  const h = await appHarness();
  await h.click({ action: "open-settings" });
  await h.click({ action: "show-settings-section", section: "exercises" });
  assert.match(h.app.innerHTML, /Push Days/);
  assert.match(h.app.innerHTML, /Pull Days/);
  assert.equal((h.app.innerHTML.match(/role="switch"/g) || []).length, 8);
  h.listeners.input({ target: { dataset: { field: "fullReps", exercise: "Chest Press" }, value: "20" } });
  const entry = h.state.document.workouts[0];
  h.toggle("push", 0, false);
  assert.equal(h.state.selectedExercise, "Tricep Press");
  assert.equal(h.state.editingKey, null);
  assert.doesNotMatch(h.app.innerHTML, /data-action="select-exercise" data-exercise="Chest Press"/);
  assert.match(h.app.innerHTML, /Tricep Press History/);
  assert.match(h.app.innerHTML, /Unsaved changes/);
  await h.flushSave();
  assert.match(h.status.innerHTML, /Saved/);
  const saved = JSON.parse(h.storage.get("x3-tracker-browser-preview"));
  assert.equal(saved.document.exercises.push[0].enabled, false);
  assert.equal(saved.document.workouts[0].fullReps, "20");
  await vm.runInContext('loadDataFile("Browser preview CSV")', h.context);
  assert.equal(h.state.document.exercises.push[0].enabled, false);
  h.toggle("push", 0, true);
  await h.click({ action: "select-exercise", exercise: "Chest Press" });
  assert.match(h.app.innerHTML, /Chest Press History/);
  assert.match(h.app.innerHTML, /class="history-row/);
  assert.equal(h.state.document.workouts[0].date, entry.date);
  assert.equal(h.state.document.workouts[0].fullReps, "20");
});

test("empty day clears history edit; custom exercise submission selects and saves; duplicates show an error", async () => {
  const h = await appHarness();
  h.listeners.input({ target: { dataset: { field: "fullReps", exercise: "Chest Press" }, value: "20" } });
  const originalDate = h.state.document.workouts[0].date;
  for (let i = 0; i < 4; i++) h.toggle("push", i, false);
  assert.equal(h.state.selectedExercise, null);
  assert.match(h.app.innerHTML, /No enabled exercises for this day/);
  assert.match(h.app.innerHTML, /<h2>History<\/h2>/);
  assert.doesNotMatch(h.app.innerHTML, /class="history-row/);
  h.listeners.change({ target: { dataset: { action: "change-date" }, value: "2026-01-01" } });
  assert.equal(h.state.document.workouts[0].date, originalDate);
  const error = {};
  const form = { dataset: { addExercise: "push" }, elements: { exerciseName: { value: ' Fly <slow> ' } }, querySelector: () => error };
  const submit = () => h.listeners.submit({ target: { closest: () => form }, preventDefault() {} });
  submit();
  assert.equal(h.state.selectedExercise, "Fly <slow>");
  assert.match(h.app.innerHTML, /Fly &lt;slow&gt; History/);
  assert.match(h.app.innerHTML, /Unsaved changes/);
  await h.flushSave();
  assert.equal(JSON.parse(h.storage.get("x3-tracker-browser-preview")).document.exercises.push.at(-1).name, "Fly <slow>");
  form.elements.exerciseName.value = " fly <SLOW> ";
  submit();
  assert.match(error.textContent, /already exists/);
  assert.equal(h.state.document.exercises.push.length, 5);
  await h.click({ action: "set-day", day: "pull" });
  assert.equal(h.state.selectedExercise, "Deadlift");
  assert.match(h.app.innerHTML, /Deadlift History/);
});

const cardNames = (h) => [...h.app.innerHTML.matchAll(/data-action="select-exercise" data-exercise="([^"]+)"/g)].map((match) => match[1]);
const move = (h, day, index, direction) => h.click({ action: "move-exercise", day, exerciseIndex: String(index), direction: String(direction) });

test("ordering controls have accessible names, native keyboard buttons, and disabled boundaries for both days", async () => {
  const h = await appHarness();
  await h.click({ action: "open-settings" });
  await h.click({ action: "show-settings-section", section: "exercises" });
  for (const day of ["push", "pull"]) {
    const buttons = [...h.app.innerHTML.matchAll(new RegExp(`<button[^>]*data-action="move-exercise" data-day="${day}"[^>]*>[^<]*</button>`, "g"))].map(([button]) => button);
    assert.equal(buttons.length, 8);
    buttons.forEach((button, index) => {
      assert.match(button, /type="button"/);
      assert.match(button, /aria-label="Move (Up|Down): .+ \((push|pull) day\)"/);
      assert.equal(/ disabled/.test(button), index === 0 || index === 7);
    });
  }
  h.state.document.exercises.push = [{ name: 'Solo <test> "name"', enabled: false }];
  vm.runInContext("render()", h.context);
  const buttons = h.app.innerHTML.match(/<button[^>]*data-action="move-exercise" data-day="push"[^>]*>/g);
  assert.equal(buttons.length, 2);
  assert.ok(buttons.every((button) => button.includes(" disabled")));
  assert.match(buttons[0], /Solo &lt;test&gt; &quot;name&quot;/);
});

test("moves update main-screen order, preserve edits and history, auto-save, and retain disabled slots after reload", async () => {
  const h = await appHarness();
  await h.click({ action: "open-settings" });
  await h.click({ action: "show-settings-section", section: "exercises" });
  h.listeners.input({ target: { dataset: { field: "fullReps", exercise: "Chest Press" }, value: "20" } });
  const workouts = JSON.stringify(h.state.document.workouts);
  const editingKey = h.state.editingKey;
  h.toggle("push", 1, false);
  await move(h, "push", 2, -1);
  assert.deepEqual(cardNames(h), ["Chest Press", "Overhead Press", "Front Squats"]);
  assert.equal(h.state.selectedExercise, "Chest Press");
  assert.equal(h.state.editingKey, editingKey);
  assert.equal(JSON.stringify(h.state.document.workouts), workouts);
  assert.match(h.app.innerHTML, /class="history-row/);
  assert.match(h.app.innerHTML, /Unsaved changes/);
  assert.match(h.focused.at(-1), /data-day="push".*data-exercise-index="1".*data-direction="-1"/);
  assert.equal(h.modal.scrollTop, 120);
  await move(h, "pull", 0, 1);
  assert.deepEqual(cardNames(h), ["Chest Press", "Overhead Press", "Front Squats"]);
  await h.flushSave();
  assert.match(h.status.innerHTML, /Saved/);
  await vm.runInContext('loadDataFile("Browser preview CSV")', h.context);
  assert.deepEqual(Array.from(h.state.document.exercises.push, ({ name, enabled }) => [name, enabled]), [
    ["Chest Press", true], ["Overhead Press", true], ["Tricep Press", false], ["Front Squats", true],
  ]);
  h.toggle("push", 2, true);
  assert.deepEqual(cardNames(h), ["Chest Press", "Overhead Press", "Tricep Press", "Front Squats"]);
  await h.click({ action: "set-day", day: "pull" });
  assert.deepEqual(cardNames(h), ["Bicep Curl", "Deadlift", "Bent Row", "Calf Raise"]);
  assert.equal(JSON.stringify(h.state.document.workouts), workouts);
});

test("focus follows the moved exercise at either boundary and invalid moves do not trigger saves", async () => {
  const h = await appHarness();
  await move(h, "push", 0, -1);
  assert.equal(h.state.status, "saved");
  assert.equal(h.focused.length, 0);
  await move(h, "push", 1, -1);
  assert.match(h.focused.at(-1), /data-exercise-index="0".*data-direction="1"/);
  await move(h, "push", 2, 1);
  assert.match(h.focused.at(-1), /data-exercise-index="3".*data-direction="-1"/);
});

const edit = (h, value) => h.listeners.input({ target: { dataset: { field: "fullReps", exercise: "Chest Press" }, value } });
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

const beginRename = (h, day = "push", index = 0) => h.click({ action: "edit-exercise", day, exerciseIndex: String(index) });
const typeRename = (h, value) => h.listeners.input({ target: { dataset: { renameName: "" }, value } });
function submitRename(h, value, day = "push") {
  const error = {};
  const form = { dataset: { renameExercise: day }, elements: { exerciseName: { value } }, querySelector: () => error };
  h.listeners.submit({ target: { closest: () => form }, preventDefault() {} });
  return error;
}

test("Edit opens a draft; Save updates selected history/form and queues one completed rename", async () => {
  const h = await appHarness();
  edit(h, "20");
  h.state.document.workouts.push({ ...h.state.document.workouts[0], date: "2020-01-01", notes: "Old history" });
  await h.flushSave();
  await h.click({ action: "open-settings" });
  await h.click({ action: "show-settings-section", section: "exercises" });
  assert.equal((h.app.innerHTML.match(/data-action="edit-exercise"/g) || []).length, 8);
  await beginRename(h);
  assert.match(h.app.innerHTML, /type="submit">Save/);
  assert.match(h.app.innerHTML, /data-action="cancel-exercise-rename">Cancel/);
  assert.equal(h.focused.at(-1), "[data-rename-name]");
  const before = JSON.stringify(h.state.document);
  const version = h.state.editVersion;
  typeRename(h, "Pr");
  typeRename(h, ' Press <slow> "new" ');
  assert.equal(JSON.stringify(h.state.document), before);
  assert.equal(h.state.editVersion, version);
  submitRename(h, ' Press <slow> "new" ');
  const name = 'Press <slow> "new"';
  assert.equal(h.state.exerciseRename, null);
  assert.equal(h.state.selectedExercise, name);
  assert.equal(h.state.editingKey, `${h.state.date}__push__${name}`);
  assert.equal(h.state.editVersion, version + 1);
  assert.ok(h.state.document.workouts.every((entry) => entry.exercise === name));
  assert.match(h.app.innerHTML, /Press &lt;slow&gt; &quot;new&quot; History/);
  assert.match(h.app.innerHTML, /data-exercise="Press &lt;slow&gt; &quot;new&quot;" data-field="fullReps" value="20"/);
  assert.match(h.app.innerHTML, /class="history-row is-selected"/);
  assert.match(h.app.innerHTML, /Unsaved changes/);
  assert.equal(h.modal.scrollTop, 120);
  await h.flushSave();
  assert.match(h.status.innerHTML, /Saved/);
  const saved = JSON.stringify(h.state.document);
  await h.run('loadDataFile("Browser preview CSV")');
  assert.equal(JSON.stringify(h.state.document), saved);
  assert.equal(h.state.selectedExercise, name);
  // Subsequent edits update the renamed record instead of creating an old-name record.
  h.listeners.input({ target: { dataset: { field: "fullReps", exercise: name }, value: "21" } });
  assert.equal(h.state.document.workouts.length, 2);
  assert.equal(h.state.document.workouts[0].fullReps, "21");
});

test("rejected names show an error without changing history, selection, or save state; Cancel discards draft", async () => {
  const h = await appHarness();
  edit(h, "20");
  h.toggle("push", 1, false);
  await h.flushSave();
  await beginRename(h);
  const before = JSON.stringify(h.state.document);
  const key = h.state.editingKey;
  const version = h.state.editVersion;
  for (const value of ["  ", " tricep PRESS "]) {
    typeRename(h, value);
    assert.match(submitRename(h, value).textContent, /Enter|already exists/);
    assert.equal(JSON.stringify(h.state.document), before);
    assert.equal(h.state.editingKey, key);
    assert.equal(h.state.selectedExercise, "Chest Press");
    assert.equal(h.state.editVersion, version);
    assert.equal(h.state.status, "saved");
  }
  typeRename(h, "Discard this");
  await h.click({ action: "cancel-exercise-rename" });
  assert.equal(h.state.exerciseRename, null);
  assert.equal(JSON.stringify(h.state.document), before);
  assert.equal(h.state.editVersion, version);
  assert.match(h.focused.at(-1), /data-action="edit-exercise".*data-day="push".*data-exercise-index="0"/);
  await beginRename(h);
  assert.equal(h.state.exerciseRename.value, "Chest Press");
  submitRename(h, " Chest Press ");
  assert.equal(h.state.editVersion, version);
});

test("disabled custom pull exercise rename survives moves and reload without changing the active push form", async () => {
  const h = await appHarness();
  edit(h, "20");
  exercises.addExercise(h.state.document, "pull", "Chest Press");
  h.state.document.workouts.push({ ...h.state.document.workouts[0], dayType: "pull" });
  h.toggle("pull", 4, false);
  const key = h.state.editingKey;
  await beginRename(h, "pull", 4);
  typeRename(h, "Custom pull press");
  await move(h, "pull", 4, -1);
  assert.equal(h.state.exerciseRename.value, "Custom pull press");
  submitRename(h, "Custom pull press", "pull");
  assert.equal(h.state.selectedExercise, "Chest Press");
  assert.equal(h.state.editingKey, key);
  assert.equal(h.state.document.workouts[0].exercise, "Chest Press");
  assert.equal(h.state.document.workouts[1].exercise, "Custom pull press");
  await h.flushSave();
  await h.run('loadDataFile("Browser preview CSV")');
  assert.equal(h.state.document.exercises.pull[3].name, "Custom pull press");
  assert.equal(h.state.document.exercises.pull[3].enabled, false);
  h.toggle("pull", 3, true);
  await h.click({ action: "set-day", day: "pull" });
  await h.click({ action: "select-exercise", exercise: "Custom pull press" });
  assert.match(h.app.innerHTML, /Custom pull press History/);
  assert.match(h.app.innerHTML, /class="history-row/);
});

test("a rename during an in-flight save uses the existing queue and chained revision", async () => {
  const h = await appHarness();
  const first = deferred();
  const requests = [];
  h.backend((command, args) => {
    assert.equal(command, "save_data_file");
    requests.push(args);
    return requests.length === 1 ? first.promise : Promise.resolve({ revision: "r2" });
  });
  edit(h, "20");
  const saving = h.flushSave();
  await beginRename(h);
  submitRename(h, "Press");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].document.exercises.push[0].name, "Chest Press");
  assert.equal(requests[0].document.workouts[0].exercise, "Chest Press");
  assert.equal(h.state.status, "saving");
  first.resolve({ revision: "r1" });
  await saving;
  assert.equal(requests.length, 2);
  assert.equal(requests[1].path, "Browser preview CSV");
  assert.equal(requests[1].expectedRevision, "r1");
  assert.equal(requests[1].document.exercises.push[0].name, "Press");
  assert.equal(requests[1].document.workouts[0].exercise, "Press");
  assert.equal(h.state.status, "saved");
});

test("closing Settings or loading another file clears uncommitted exercise names", async () => {
  const h = await appHarness();
  await beginRename(h);
  typeRename(h, "Discard");
  await h.click({ action: "close-settings" });
  assert.equal(h.state.exerciseRename, null);
  await beginRename(h);
  typeRename(h, "Discard on reload");
  await h.run('loadDataFile("Browser preview CSV")');
  assert.equal(h.state.exerciseRename, null);
  assert.equal(h.state.document.exercises.push[0].name, "Chest Press");
  assert.equal(h.state.editVersion, 0);
});

test("rapid edits during a delayed save are serialized with immutable snapshots and chained revisions", async () => {
  const h = await appHarness();
  const requests = [];
  h.backend((command, args) => {
    assert.equal(command, "save_data_file");
    const pending = deferred();
    requests.push({ args, ...pending });
    return pending.promise;
  });
  edit(h, "1");
  const saving = h.flushSave();
  edit(h, "2");
  edit(h, "30");
  h.toggle("push", 0, false);
  const alsoSaving = h.run("persistDocument()");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].args.document.workouts[0].fullReps, "1");
  assert.equal(requests[0].args.document.exercises.push[0].enabled, true);
  assert.equal(h.state.status, "saving");
  requests[0].resolve({ revision: "r1" });
  await tick();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].args.expectedRevision, "r1");
  assert.equal(requests[1].args.document.workouts[0].fullReps, "30");
  assert.equal(requests[1].args.document.exercises.push[0].enabled, false);
  assert.equal(h.state.status, "saving");
  assert.notEqual(h.state.editVersion, h.state.savedVersion);
  requests[1].resolve({ revision: "r2" });
  await Promise.all([saving, alsoSaving]);
  assert.equal(h.state.revision, "r2");
  assert.equal(h.state.status, "saved");
  assert.equal(h.run("hasPendingEdits()"), false);
});

for (const failure of ["Disk full", "The CSV file changed on another computer.", "Could not check CSV file before saving (it may be missing)"]) {
  test(`failed follow-up save retains latest edits and revision: ${failure}`, async () => {
    const h = await appHarness();
    const first = deferred();
    let saves = 0;
    h.backend(async () => {
      if (++saves === 1) return first.promise;
      throw new Error(failure);
    });
    edit(h, "1");
    const saving = h.flushSave();
    edit(h, "2");
    first.resolve({ revision: "r1" });
    await saving;
    const conflict = failure.includes("changed");
    assert.equal(h.state.status, conflict ? "conflict" : "error");
    assert.match(h.state.statusMessage, /Unsaved changes/);
    assert.equal(h.state.revision, "r1");
    assert.equal(h.state.document.workouts[0].fullReps, "2");
    assert.equal(h.run("hasPendingEdits()"), true);
    assert.equal(await h.run('loadDataFile("another.csv")'), false);
    assert.equal(h.state.path, "Browser preview CSV");
    let prevented = false;
    h.context.closeEvent = { preventDefault() { prevented = true; } };
    await h.run("handleCloseRequested(closeEvent)");
    assert.equal(prevented, true);
    assert.equal(h.destroyed, 0);
    // Export is recovery, not a successful save of the active document.
    h.backend(async (command, args) => {
      assert.equal(command, "export_data_file");
      assert.equal(args.document.workouts[0].fullReps, "2");
    });
    await h.click({ action: "export-copy" });
    assert.equal(h.state.status, conflict ? "conflict" : "error");
    assert.equal(h.run("hasPendingEdits()"), true);
    if (conflict) {
      edit(h, "3");
      assert.equal(await h.run("persistDocument()"), false);
      assert.equal(h.state.document.workouts[0].fullReps, "3");
    } else {
      h.backend(async (command, args) => {
        assert.equal(args.expectedRevision, "r1");
        return { revision: "r2" };
      });
      await h.click({ action: "retry-save" });
      assert.equal(h.state.status, "saved");
      assert.equal(h.run("hasPendingEdits()"), false);
    }
  });
}

test("switching waits for all writes; loading failure retains the active document", async () => {
  const h = await appHarness();
  const first = deferred();
  const calls = [];
  h.backend(async (command, args) => {
    calls.push(command);
    if (calls.length === 1) return first.promise;
    if (command === "save_data_file") {
      assert.equal(args.document.workouts[0].fullReps, "2");
      return { revision: "r2" };
    }
    throw new Error("Could not open selected file");
  });
  edit(h, "1");
  const saving = h.flushSave();
  edit(h, "2");
  const switching = h.run('loadDataFile("another.csv")');
  assert.equal(h.app.inert, true);
  assert.deepEqual(calls, ["save_data_file"]);
  first.resolve({ revision: "r1" });
  await Promise.all([saving, switching]);
  assert.deepEqual(calls, ["save_data_file", "save_data_file", "load_data_file"]);
  assert.equal(h.state.path, "Browser preview CSV");
  assert.equal(h.state.document.workouts[0].fullReps, "2");
  assert.equal(h.app.inert, false);
  h.backend(async () => ({ revision: "other", document: { workouts: [], bands: [] } }));
  assert.equal(await h.run('loadDataFile("another.csv")'), true);
  assert.equal(h.state.path, "another.csv");
  assert.equal(h.state.revision, "other");
});

test("close flushes queued edits before destroying the window and ignores repeated closes", async () => {
  const h = await appHarness();
  const first = deferred();
  const last = deferred();
  let saves = 0;
  h.backend(() => ++saves === 1 ? first.promise : last.promise);
  edit(h, "10");
  const saving = h.flushSave();
  edit(h, "20");
  let prevented = 0;
  h.context.closeEvent = { preventDefault() { prevented++; } };
  const closing = h.run("handleCloseRequested(closeEvent)");
  await h.run("handleCloseRequested(closeEvent)");
  assert.equal(prevented, 2);
  assert.equal(h.destroyed, 0);
  first.resolve({ revision: "r1" });
  await tick();
  assert.equal(saves, 2);
  assert.equal(h.destroyed, 0);
  last.resolve({ revision: "r2" });
  await Promise.all([saving, closing]);
  assert.equal(h.destroyed, 1);
  assert.equal(h.run("hasPendingEdits()"), false);
});

test("new-file failure keeps the active document and shows the backend collision error", async () => {
  const h = await appHarness();
  edit(h, "20");
  const document = h.state.document;
  const commands = [];
  h.backend(async (command) => {
    commands.push(command);
    if (command === "save_data_file") return { revision: "r1" };
    throw new Error("A file already exists at this path. Choose a different name.");
  });
  await h.click({ action: "new-file" });
  assert.deepEqual(commands, ["save_data_file", "create_data_file"]);
  assert.equal(h.state.document, document);
  assert.equal(h.state.path, "Browser preview CSV");
  assert.equal(h.state.revision, "r1");
  assert.match(h.state.statusMessage, /already exists/);
});

test("conflict reload requires explicit discard; failed reload keeps unsaved data", async () => {
  const h = await appHarness();
  edit(h, "20");
  h.backend(async () => { throw new Error("The CSV file changed on another computer."); });
  await h.flushSave();
  const document = h.state.document;
  h.backend(async () => { throw new Error("Cannot read CSV"); });
  await h.click({ action: "reload-file" });
  assert.equal(h.state.document, document);
  assert.match(h.state.statusMessage, /changed on another computer/);
  h.acceptDiscard();
  await h.click({ action: "reload-file" });
  assert.equal(h.state.document, document);
  assert.equal(h.run("hasPendingEdits()"), true);
  h.backend(async () => ({ revision: "r2", document: { workouts: [], bands: [] } }));
  await h.click({ action: "reload-file" });
  assert.equal(h.run("hasPendingEdits()"), false);
  assert.equal(h.state.document.workouts.length, 0);
});

test("browser unload warns whenever unsaved edits remain", async () => {
  const h = await appHarness();
  let prevented = 0;
  const event = { preventDefault() { prevented++; } };
  h.listeners.beforeunload(event);
  assert.equal(prevented, 0);
  edit(h, "20");
  h.listeners.beforeunload(event);
  assert.equal(prevented, 1);
  assert.equal(event.returnValue, "");
  await h.flushSave();
  h.listeners.beforeunload(event);
  assert.equal(prevented, 1);
});

test("opening a portal selection remembers the backend-verified host path", async () => {
  const h = await appHarness();
  h.backend(async (command, args) => {
    assert.equal(command, "load_data_file");
    assert.equal(args.path, "/run/user/1000/doc/abc/workouts.csv");
    return { path: "/home/me/workouts.csv", revision: "host-r1", document: { workouts: [], bands: [] } };
  });
  assert.equal(await h.run('loadDataFile("/run/user/1000/doc/abc/workouts.csv")'), true);
  assert.equal(h.state.path, "/home/me/workouts.csv");
  assert.equal(h.storage.get("x3-tracker-data-file"), h.state.path);
});

test("a successful portal save migrates the path before draining newer edits", async () => {
  const h = await appHarness();
  h.state.path = "/run/user/1000/doc/abc/workouts.csv";
  const first = deferred();
  const calls = [];
  h.backend(async (command, args) => {
    calls.push(args);
    if (calls.length === 1) return first.promise;
    assert.equal(args.path, "/home/me/workouts.csv");
    assert.equal(args.expectedRevision, "r1");
    return { path: args.path, revision: "r2" };
  });
  edit(h, "10");
  const saving = h.flushSave();
  edit(h, "20");
  first.resolve({ path: "/home/me/workouts.csv", revision: "r1" });
  await saving;
  assert.equal(calls.length, 2);
  assert.equal(h.state.path, "/home/me/workouts.csv");
  assert.equal(h.storage.get("x3-tracker-data-file"), h.state.path);
  assert.equal(h.state.revision, "r2");
  assert.equal(h.run("hasPendingEdits()"), false);
});

test("portal failure retains edits and path, blocks close, and permits a recovery export", async () => {
  const h = await appHarness();
  const portal = "/run/user/1000/doc/abc/workouts.csv";
  h.state.path = portal;
  const revision = h.state.revision;
  h.backend(async () => { throw new Error("This document-portal location cannot be saved safely. No CSV was overwritten. Use Export copy."); });
  edit(h, "30");
  await h.flushSave();
  assert.equal(h.state.path, portal);
  assert.equal(h.state.revision, revision);
  assert.equal(h.state.document.workouts[0].fullReps, "30");
  assert.equal(h.run("hasPendingEdits()"), true);
  assert.match(h.status.innerHTML, /No CSV was overwritten/);
  h.context.closeEvent = { preventDefault() {} };
  await h.run("handleCloseRequested(closeEvent)");
  assert.equal(h.destroyed, 0);
  h.run('chooseSavePath = async () => "/home/me/recovery.csv"');
  h.backend(async (command, args) => {
    assert.equal(command, "export_data_file");
    assert.equal(args.path, "/home/me/recovery.csv");
    assert.equal(args.document.workouts[0].fullReps, "30");
  });
  await h.click({ action: "export-copy" });
  assert.match(h.state.statusMessage, /Exported CSV copy/);
  assert.equal(h.state.path, portal);
  assert.equal(h.run("hasPendingEdits()"), true);
});

test("explicit host recovery keeps edits on collision and switches only after creating a new copy", async () => {
  const h = await appHarness();
  h.state.path = "/run/user/1000/doc/abc/workouts.csv";
  h.backend(async () => { throw new Error("This document-portal location cannot be saved safely."); });
  edit(h, "40");
  await h.flushSave();
  await h.click({ action: "open-settings" });
  await h.click({ action: "show-settings-section", section: "csv" });
  assert.match(h.app.innerHTML, /New recovery CSV path/);
  const originalPath = h.state.path;
  const originalRevision = h.state.revision;
  const originalDocument = h.state.document;
  h.backend(async (command, args) => {
    assert.equal(command, "create_data_file");
    assert.equal(args.path, "/home/me/recovery.csv");
    assert.equal(args.document.workouts[0].fullReps, "40");
    throw new Error("A file already exists at this path.");
  });
  assert.equal(await h.run('saveRecoveryCopy("/home/me/recovery.csv")'), false);
  assert.equal(h.state.document, originalDocument);
  assert.equal(h.state.path, originalPath);
  assert.equal(h.state.revision, originalRevision);
  assert.equal(h.run("hasPendingEdits()"), true);
  assert.match(h.state.statusMessage, /already exists/);
  assert.equal(await h.run('saveRecoveryCopy("/run/user/1000/doc/abc/new.csv")'), false);
  assert.equal(await h.run('saveRecoveryCopy("relative.csv")'), false);
  h.backend(async (command, args) => {
    assert.equal(command, "create_data_file");
    assert.equal(args.document.workouts[0].fullReps, "40");
    return { revision: "recovered", path: args.path };
  });
  const form = { dataset: { recoveryCopy: "" }, elements: { recoveryPath: { value: "/home/me/recovery.csv" } } };
  await h.listeners.submit({ target: { closest: () => form }, preventDefault() {} });
  assert.equal(h.state.path, "/home/me/recovery.csv");
  assert.equal(h.storage.get("x3-tracker-data-file"), h.state.path);
  assert.equal(h.state.revision, "recovered");
  assert.equal(h.state.document.workouts[0].fullReps, "40");
  assert.equal(h.run("hasPendingEdits()"), false);
  assert.doesNotMatch(h.app.innerHTML, /New recovery CSV path/);
});
