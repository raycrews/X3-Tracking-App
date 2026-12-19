const defaults = {
  push: ["Chest Press", "Tricep Press", "Overhead Press", "Front Squats"],
  pull: ["Deadlift", "Bicep Curl", "Bent Row", "Calf Raise"],
};

const nameKey = (name) => name.trim().toLowerCase();

export function normalizeExercises(exercises) {
  return Object.fromEntries(Object.entries(defaults).map(([day, names]) => {
    const seen = new Set();
    const list = (exercises?.[day] || []).filter((exercise) => {
      const key = nameKey(exercise.name || "");
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map(({ name, enabled }) => ({ name: name.trim(), enabled: enabled !== false }));
    return [day, list.length ? list : names.map((name) => ({ name, enabled: true }))];
  }));
}

export function enabledExercises(document, day) {
  return document.exercises[day].filter((exercise) => exercise.enabled).map(({ name }) => name);
}

export function addExercise(document, day, value) {
  const name = value.trim();
  if (!name) throw new Error("Enter an exercise name.");
  if (document.exercises[day].some((exercise) => nameKey(exercise.name) === nameKey(name))) {
    throw new Error("That exercise already exists for this day (including exercises turned off).");
  }
  document.exercises[day].push({ name, enabled: true });
}

export function renameExercise(state, day, oldName, value) {
  const list = state.document.exercises[day];
  const exercise = list?.find((item) => item.name === oldName);
  if (!exercise) throw new Error("That exercise no longer exists for this day.");
  const name = value.trim();
  if (!name) throw new Error("Enter an exercise name.");
  if (list.some((item) => item !== exercise && nameKey(item.name) === nameKey(name))) {
    throw new Error("That exercise already exists for this day (including exercises turned off).");
  }
  if (name === oldName) return false;

  // Validate first; update the exercise, all its history, and any open edit together.
  for (const entry of state.document.workouts) {
    if (entry.dayType !== day || entry.exercise !== oldName) continue;
    if (state.editingKey === `${entry.date}__${day}__${oldName}`) {
      state.editingKey = `${entry.date}__${day}__${name}`;
    }
    entry.exercise = name;
  }
  exercise.name = name;
  if (state.currentDay === day && state.selectedExercise === oldName) {
    state.selectedExercise = name;
  }
  return true;
}

export function moveExercise(document, day, index, direction) {
  const list = document.exercises[day];
  const target = index + direction;
  if (!Array.isArray(list) || !Number.isInteger(index) ||
      ![-1, 1].includes(direction) || index < 0 || index >= list.length ||
      target < 0 || target >= list.length) return false;
  // Include disabled exercises so hiding one never removes its saved position.
  [list[index], list[target]] = [list[target], list[index]];
  return true;
}

export function reconcileExerciseSelection(state) {
  const enabled = enabledExercises(state.document, state.currentDay);
  if (!enabled.includes(state.selectedExercise)) {
    state.selectedExercise = enabled[0] || null;
    state.editingKey = null;
  }
  // An edit must never carry over to a different exercise, day, or file.
  if (state.editingKey && !state.document.workouts.some((entry) =>
    entry.dayType === state.currentDay && entry.exercise === state.selectedExercise &&
    entry.date === state.date && `${entry.date}__${entry.dayType}__${entry.exercise}` === state.editingKey
  )) state.editingKey = null;
}
