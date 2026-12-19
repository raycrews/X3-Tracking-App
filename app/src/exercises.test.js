import test from "node:test";
import assert from "node:assert/strict";
import { addExercise, enabledExercises, moveExercise, normalizeExercises, reconcileExerciseSelection, renameExercise } from "./exercises.js";

function makeState() {
  return {
    document: { exercises: normalizeExercises(), workouts: [
      { date: "2026-09-25", dayType: "push", exercise: "Chest Press", fullReps: "20" },
    ] },
    currentDay: "push", selectedExercise: "Chest Press", date: "2026-09-25",
    editingKey: "2026-09-25__push__Chest Press",
  };
}

for (const day of ["push", "pull"]) {
  for (const custom of [false, true]) {
    test(`${day} ${custom ? "custom" : "built-in"} rename preserves all history fields and the other day`, () => {
      const state = makeState();
      const otherDay = day === "push" ? "pull" : "push";
      if (custom) addExercise(state.document, day, "Custom exercise");
      const index = custom ? 4 : 0;
      const oldName = state.document.exercises[day][index].name;
      addExercise(state.document, otherDay, oldName);
      state.currentDay = day;
      state.selectedExercise = oldName;
      state.editingKey = `2026-09-25__${day}__${oldName}`;
      const entry = { date: "2026-09-25", dayType: day, exercise: oldName, band: "White Short",
        fullReps: "20", intermediateReps: "5", shortReps: "2", notes: 'Keep, "all"\nnotes' };
      state.document.workouts = [entry, { ...entry, date: "2020-01-01" }, { ...entry, dayType: otherDay }];
      const before = structuredClone(state.document);
      const name = 'Renamed, "slow" <exercise>';
      assert.equal(renameExercise(state, day, oldName, ` ${name} `), true);
      before.exercises[day][index].name = name;
      before.workouts[0].exercise = before.workouts[1].exercise = name;
      assert.deepEqual(state.document, before);
      reconcileExerciseSelection(state);
      assert.equal(state.selectedExercise, name);
      assert.equal(state.editingKey, `2026-09-25__${day}__${name}`);
    });
  }
}

test("renaming a disabled exercise keeps its position, history, and another exercise's open form", () => {
  const state = makeState();
  state.document.exercises.push[0].enabled = false;
  reconcileExerciseSelection(state);
  const before = structuredClone(state);
  renameExercise(state, "push", "Chest Press", "Press");
  before.document.exercises.push[0].name = "Press";
  before.document.workouts[0].exercise = "Press";
  reconcileExerciseSelection(state);
  assert.deepEqual(state, before);
});

test("blank and case-insensitive duplicates reject atomically, including disabled targets", () => {
  const state = makeState();
  state.document.exercises.push[1].enabled = false;
  const before = structuredClone(state);
  for (const name of ["", " \t\n ", " TRICEP press "]) {
    assert.throws(() => renameExercise(state, "push", "Chest Press", name), /Enter|already exists/);
    assert.deepEqual(state, before);
  }
  assert.equal(renameExercise(state, "push", "Chest Press", " Chest Press "), false);
  assert.deepEqual(state, before);
  assert.equal(renameExercise(state, "push", "Chest Press", "CHEST PRESS"), true);
  assert.equal(state.selectedExercise, "CHEST PRESS");
  // A name on the other day remains valid.
  assert.equal(renameExercise(state, "push", "CHEST PRESS", "Deadlift"), true);
  assert.equal(state.document.exercises.pull[0].name, "Deadlift");
});

test("legacy documents receive independent copies of all eight enabled exercises", () => {
  const first = normalizeExercises();
  assert.deepEqual(first.push.map(({ name }) => name), ["Chest Press", "Tricep Press", "Overhead Press", "Front Squats"]);
  assert.deepEqual(first.pull.map(({ name }) => name), ["Deadlift", "Bicep Curl", "Bent Row", "Calf Raise"]);
  assert.ok([...first.push, ...first.pull].every(({ enabled }) => enabled));
  first.push[0].enabled = false;
  assert.equal(normalizeExercises().push[0].enabled, true);
});

test("adding trims names, rejects blanks and same-day duplicates including disabled exercises", () => {
  const { document } = makeState();
  document.exercises.push[0].enabled = false;
  assert.throws(() => addExercise(document, "push", " CHEST press "), /already exists/);
  assert.throws(() => addExercise(document, "pull", "  "), /Enter/);
  addExercise(document, "pull", " Chest Press ");
  addExercise(document, "push", ' Fly, "slow" <test> ');
  assert.equal(document.exercises.pull.at(-1).name, "Chest Press");
  assert.deepEqual(document.exercises.push.at(-1), { name: 'Fly, "slow" <test>', enabled: true });
});

test("normalization retains disabled state and deduplicates within each day", () => {
  const exercises = normalizeExercises({ push: [
    { name: " Fly ", enabled: false }, { name: "FLY", enabled: true }, { name: " " },
  ] });
  assert.deepEqual(exercises.push, [{ name: "Fly", enabled: false }]);
  assert.equal(exercises.pull.length, 4);
});

test("disabling selection clears edit target without changing history; re-enabling restores access", () => {
  const state = makeState();
  const history = structuredClone(state.document.workouts);
  state.document.exercises.push[0].enabled = false;
  reconcileExerciseSelection(state);
  assert.equal(state.selectedExercise, "Tricep Press");
  assert.equal(state.editingKey, null);
  assert.ok(!enabledExercises(state.document, "push").includes("Chest Press"));
  state.document.exercises.push[0].enabled = true;
  state.selectedExercise = "Chest Press";
  reconcileExerciseSelection(state);
  assert.ok(enabledExercises(state.document, "push").includes("Chest Press"));
  assert.deepEqual(state.document.workouts, history);
});

test("all disabled stays empty after normalization; adding an exercise selects it", () => {
  const state = makeState();
  state.document.exercises.push.forEach((exercise) => { exercise.enabled = false; });
  state.document.exercises = normalizeExercises(state.document.exercises);
  reconcileExerciseSelection(state);
  assert.deepEqual(enabledExercises(state.document, "push"), []);
  assert.equal(state.selectedExercise, null);
  assert.equal(state.editingKey, null);
  addExercise(state.document, "push", "Fly");
  reconcileExerciseSelection(state);
  assert.equal(state.selectedExercise, "Fly");
});

test("changes to another exercise or day preserve a valid selection and history edit", () => {
  const state = makeState();
  state.document.exercises.push[1].enabled = false;
  addExercise(state.document, "pull", "Shrug");
  reconcileExerciseSelection(state);
  assert.equal(state.selectedExercise, "Chest Press");
  assert.equal(state.editingKey, "2026-09-25__push__Chest Press");
  state.currentDay = "pull";
  reconcileExerciseSelection(state);
  assert.equal(state.selectedExercise, "Deadlift");
  assert.equal(state.editingKey, null);
});

test("switching to a file without the edited record clears stale edit state", () => {
  const state = makeState();
  state.document.workouts = [];
  reconcileExerciseSelection(state);
  assert.equal(state.selectedExercise, "Chest Press");
  assert.equal(state.editingKey, null);
});

for (const day of ["push", "pull"]) {
  test(`${day} moves stay within their day and preserve selection and workout history`, () => {
    const state = makeState();
    const otherDay = day === "push" ? "pull" : "push";
    const before = structuredClone(state);
    const names = state.document.exercises[day].map(({ name }) => name);
    assert.equal(moveExercise(state.document, day, 0, 1), true);
    assert.deepEqual(enabledExercises(state.document, day), [names[1], names[0], ...names.slice(2)]);
    reconcileExerciseSelection(state);
    assert.equal(state.selectedExercise, before.selectedExercise);
    assert.equal(state.editingKey, before.editingKey);
    assert.deepEqual(state.document.workouts, before.document.workouts);
    assert.deepEqual(state.document.exercises[otherDay], before.document.exercises[otherDay]);
    assert.equal(moveExercise(state.document, day, 1, -1), true);
    assert.deepEqual(state.document, before.document);
  });
}

test("moves at boundaries and invalid moves do nothing, including a one-exercise day", () => {
  const { document } = makeState();
  const before = structuredClone(document);
  for (const [day, index, direction] of [
    ["push", 0, -1], ["pull", 3, 1], ["push", -1, 1], ["push", 4, -1],
    ["push", 0.5, 1], ["push", 0, 2], ["other", 0, 1],
  ]) assert.equal(moveExercise(document, day, index, direction), false);
  assert.deepEqual(document, before);
  document.exercises.push = [{ name: "Solo", enabled: true }];
  assert.equal(moveExercise(document, "push", 0, -1), false);
  assert.equal(moveExercise(document, "push", 0, 1), false);
});

test("disabled exercises keep their ordered slots through moves, normalization, and re-enabling", () => {
  const { document } = makeState();
  document.exercises.push[1].enabled = false;
  moveExercise(document, "push", 2, -1);
  assert.deepEqual(enabledExercises(document, "push"), ["Chest Press", "Overhead Press", "Front Squats"]);
  // Disabled rows themselves can be moved, even when the whole day is disabled.
  document.exercises.push.forEach((exercise) => { exercise.enabled = false; });
  moveExercise(document, "push", 2, 1);
  document.exercises = normalizeExercises(document.exercises);
  assert.deepEqual(enabledExercises(document, "push"), []);
  document.exercises.push.forEach((exercise) => { exercise.enabled = true; });
  assert.deepEqual(enabledExercises(document, "push"), ["Chest Press", "Overhead Press", "Front Squats", "Tricep Press"]);
});
