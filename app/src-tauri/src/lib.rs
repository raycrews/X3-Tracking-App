use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};

#[cfg(target_os = "linux")]
mod portal_paths;

fn data_path(path: &Path, creating: bool) -> Result<PathBuf, String> {
    #[cfg(target_os = "linux")]
    return portal_paths::resolve(path, creating);
    #[cfg(not(target_os = "linux"))]
    {
        let _ = creating;
        Ok(path.to_owned())
    }
}

// Serialize revision checks and commits within this process, including exports.
static FILE_WRITES: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkoutEntry {
    date: String,
    day_type: String,
    exercise: String,
    band: String,
    full_reps: String,
    intermediate_reps: String,
    short_reps: String,
    notes: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct DataDocument {
    workouts: Vec<WorkoutEntry>,
    bands: Vec<String>,
    #[serde(default)]
    exercises: ExerciseLists,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct Exercise {
    name: String,
    enabled: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
struct ExerciseLists {
    push: Vec<Exercise>,
    pull: Vec<Exercise>,
}

impl Default for ExerciseLists {
    fn default() -> Self {
        let list = |names: &[&str]| {
            names
                .iter()
                .map(|name| Exercise {
                    name: (*name).into(),
                    enabled: true,
                })
                .collect()
        };
        Self {
            push: list(&[
                "Chest Press",
                "Tricep Press",
                "Overhead Press",
                "Front Squats",
            ]),
            pull: list(&["Deadlift", "Bicep Curl", "Bent Row", "Calf Raise"]),
        }
    }
}

fn normalize_exercises(exercises: &[Exercise], defaults: Vec<Exercise>) -> Vec<Exercise> {
    let mut result: Vec<Exercise> = Vec::new();
    for exercise in exercises {
        let name = exercise.name.trim();
        if !name.is_empty()
            && !result
                .iter()
                .any(|existing| existing.name.to_lowercase() == name.to_lowercase())
        {
            result.push(Exercise {
                name: name.into(),
                enabled: exercise.enabled,
            });
        }
    }
    if result.is_empty() {
        defaults
    } else {
        result
    }
}

#[derive(Default, Deserialize, Serialize)]
struct CsvRecord {
    record_type: String,
    date: String,
    day_type: String,
    exercise: String,
    band: String,
    full_reps: String,
    intermediate_reps: String,
    short_reps: String,
    notes: String,
    name: String,
    // Missing in older CSV files; only exercise rows use this column.
    #[serde(default)]
    enabled: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LoadedData {
    document: DataDocument,
    revision: String,
    path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct SaveResult {
    revision: String,
    path: String,
}

fn revision_for(bytes: &[u8]) -> String {
    let mut hash = 0xcbf29ce484222325_u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{}-{hash:016x}", bytes.len())
}

fn normalize_bands(bands: &[String]) -> Vec<String> {
    let mut result = Vec::new();
    for band in bands {
        let value = band.trim();
        if !value.is_empty() && !result.iter().any(|existing| existing == value) {
            result.push(value.to_owned());
        }
    }
    result
}

fn csv_bytes(document: &DataDocument) -> Result<Vec<u8>, String> {
    let mut writer = csv::Writer::from_writer(Vec::new());

    for name in normalize_bands(&document.bands) {
        writer
            .serialize(CsvRecord {
                record_type: "band".into(),
                date: String::new(),
                day_type: String::new(),
                exercise: String::new(),
                band: String::new(),
                full_reps: String::new(),
                intermediate_reps: String::new(),
                short_reps: String::new(),
                notes: String::new(),
                name,
                enabled: String::new(),
            })
            .map_err(|error| error.to_string())?;
    }

    let defaults = ExerciseLists::default();
    for (day, exercises) in [
        (
            "push",
            normalize_exercises(&document.exercises.push, defaults.push),
        ),
        (
            "pull",
            normalize_exercises(&document.exercises.pull, defaults.pull),
        ),
    ] {
        for exercise in exercises {
            writer
                .serialize(CsvRecord {
                    record_type: "exercise".into(),
                    day_type: day.into(),
                    name: exercise.name,
                    enabled: exercise.enabled.to_string(),
                    ..CsvRecord::default()
                })
                .map_err(|error| error.to_string())?;
        }
    }

    for workout in &document.workouts {
        writer
            .serialize(CsvRecord {
                record_type: "workout".into(),
                date: workout.date.clone(),
                day_type: workout.day_type.clone(),
                exercise: workout.exercise.clone(),
                band: workout.band.clone(),
                full_reps: workout.full_reps.clone(),
                intermediate_reps: workout.intermediate_reps.clone(),
                short_reps: workout.short_reps.clone(),
                notes: workout.notes.clone(),
                name: String::new(),
                enabled: String::new(),
            })
            .map_err(|error| error.to_string())?;
    }

    writer.flush().map_err(|error| error.to_string())?;
    writer.into_inner().map_err(|error| error.to_string())
}

fn parse_csv(bytes: &[u8]) -> Result<DataDocument, String> {
    if bytes.is_empty() {
        return Ok(DataDocument {
            workouts: Vec::new(),
            bands: Vec::new(),
            exercises: ExerciseLists::default(),
        });
    }

    let mut reader = csv::Reader::from_reader(bytes);
    let mut workouts = Vec::new();
    let mut bands = Vec::new();
    let mut exercises = ExerciseLists {
        push: Vec::new(),
        pull: Vec::new(),
    };

    for result in reader.deserialize::<CsvRecord>() {
        let row = result.map_err(|error| format!("Could not read CSV row: {error}"))?;
        match row.record_type.as_str() {
            "exercise" => {
                let list = match row.day_type.as_str() {
                    "push" => &mut exercises.push,
                    "pull" => &mut exercises.pull,
                    _ => return Err(format!("Invalid exercise day: {}", row.day_type)),
                };
                let enabled = match row.enabled.trim().to_lowercase().as_str() {
                    "" | "true" => true,
                    "false" => false,
                    _ => return Err(format!("Invalid enabled state for exercise: {}", row.name)),
                };
                list.push(Exercise {
                    name: row.name,
                    enabled,
                });
            }
            "band" => bands.push(row.name),
            "workout" => workouts.push(WorkoutEntry {
                date: row.date,
                day_type: row.day_type,
                exercise: row.exercise,
                band: row.band,
                full_reps: row.full_reps,
                intermediate_reps: row.intermediate_reps,
                short_reps: row.short_reps,
                notes: row.notes,
            }),
            _ => {}
        }
    }

    let defaults = ExerciseLists::default();
    Ok(DataDocument {
        workouts,
        bands: normalize_bands(&bands),
        exercises: ExerciseLists {
            push: normalize_exercises(&exercises.push, defaults.push),
            pull: normalize_exercises(&exercises.pull, defaults.pull),
        },
    })
}

fn check_revision(path: &Path, expected: &str) -> Result<(), String> {
    let current = fs::read(path).map_err(|error| {
        format!("Could not check CSV file before saving (it may be missing): {error}")
    })?;
    if revision_for(&current) != expected {
        return Err("The CSV file changed on another computer. Export your unsaved changes before reloading.".into());
    }
    Ok(())
}

fn write_csv(path: &Path, bytes: &[u8], expected: Option<&str>) -> Result<(), String> {
    write_csv_with(path, bytes, expected, |temp, destination, replace| {
        if replace {
            temp.persist(destination)
        } else {
            temp.persist_noclobber(destination)
        }
        .map(|_| ())
        .map_err(|error| {
            // Dropping PersistError also drops its NamedTempFile and cleans up.
            if error.error.kind() == std::io::ErrorKind::AlreadyExists {
                "A file already exists at this path. Choose a different name; the existing file was not replaced.".into()
            } else {
                format!("Could not replace/create CSV file: {}", error.error)
            }
        })
    })
}

fn write_csv_with(
    path: &Path,
    bytes: &[u8],
    expected: Option<&str>,
    commit: impl FnOnce(tempfile::NamedTempFile, &Path, bool) -> Result<(), String>,
) -> Result<(), String> {
    let _guard = FILE_WRITES.lock().map_err(|error| error.to_string())?;
    if let Some(revision) = expected {
        check_revision(path, revision)?;
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    let mut temp = tempfile::Builder::new()
        .prefix(".x3-save-")
        .tempfile_in(parent)
        .map_err(|error| format!("Could not create temporary file: {error}"))?;
    temp.write_all(bytes)
        .map_err(|error| format!("Could not write temporary file: {error}"))?;
    if expected.is_some() {
        let permissions = fs::metadata(path)
            .map_err(|error| format!("Could not read CSV permissions: {error}"))?
            .permissions();
        temp.as_file()
            .set_permissions(permissions)
            .map_err(|error| format!("Could not preserve CSV permissions: {error}"))?;
    }
    temp.as_file()
        .sync_all()
        .map_err(|error| format!("Could not sync temporary file: {error}"))?;
    // Recheck after staging, as close to replacement as possible. This is not
    // a cross-machine compare-and-swap; see docs/data-safety.md for the limits.
    if let Some(revision) = expected {
        check_revision(path, revision)?;
    }
    // Same-directory rename on Unix, MoveFileExW(REPLACE_EXISTING) on Windows.
    // Never truncate/copy over or unlink the live file. No copy fallback.
    commit(temp, path, expected.is_some())
}

#[tauri::command]
fn load_data_file(path: String) -> Result<LoadedData, String> {
    let path = data_path(Path::new(&path), false)?;
    let bytes = fs::read(&path).map_err(|error| format!("Could not open CSV file: {error}"))?;
    let document = parse_csv(&bytes)?;
    Ok(LoadedData {
        document,
        revision: revision_for(&bytes),
        path: path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
fn save_data_file(
    path: String,
    document: DataDocument,
    expected_revision: Option<String>,
) -> Result<SaveResult, String> {
    let expected =
        expected_revision.ok_or("A revision is required to save an existing CSV file.")?;
    let bytes = csv_bytes(&document)?;
    let path = data_path(Path::new(&path), false)?;
    write_csv(&path, &bytes, Some(&expected))?;
    Ok(SaveResult {
        revision: revision_for(&bytes),
        path: path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
fn create_data_file(path: String, document: DataDocument) -> Result<SaveResult, String> {
    let bytes = csv_bytes(&document)?;
    let path = data_path(Path::new(&path), true)?;
    write_csv(&path, &bytes, None)?;
    Ok(SaveResult {
        revision: revision_for(&bytes),
        path: path.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
fn export_data_file(path: String, document: DataDocument) -> Result<(), String> {
    let bytes = csv_bytes(&document)?;
    let path = data_path(Path::new(&path), true)?;
    // Copies also use no-clobber publication, so exporting cannot bypass the
    // active file's revision checks or overwrite another file accidentally.
    write_csv(&path, &bytes, None)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![
            load_data_file,
            save_data_file,
            create_data_file,
            export_data_file
        ])
        .run(tauri::generate_context!())
        .expect("error while running X3 Workout Tracker");
}

#[cfg(test)]
mod tests {
    use super::*;

    const LEGACY: &str = "record_type,date,day_type,exercise,band,full_reps,intermediate_reps,short_reps,notes,name\nband,,,,,,,,,White Short\nworkout,2026-09-25,push,Chest Press,White Short,20,5,2,Keep this history,\n";

    #[test]
    fn create_at_existing_path_preserves_every_byte() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("existing.csv");
        // Include invalid UTF-8: refusing creation must not parse or rewrite it.
        let original = b"\xef\xbb\xbfuntouched\r\n\x00\xff";
        fs::write(&path, original).unwrap();
        let error = create_data_file(
            path.to_string_lossy().into(),
            parse_csv(LEGACY.as_bytes()).unwrap(),
        )
        .err()
        .unwrap();
        assert!(error.contains("already exists"), "{error}");
        assert_eq!(fs::read(&path).unwrap(), original);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn create_and_save_round_trip_with_revision_checks() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("new.csv").to_string_lossy().to_string();
        let mut document = parse_csv(LEGACY.as_bytes()).unwrap();
        let created = create_data_file(path.clone(), document.clone()).unwrap();
        assert_eq!(created.revision, revision_for(&fs::read(&path).unwrap()));
        document.workouts[0].full_reps = "30".into();
        let saved = save_data_file(
            path.clone(),
            document.clone(),
            Some(created.revision.clone()),
        )
        .unwrap();
        let bytes = fs::read(&path).unwrap();
        assert_eq!(saved.revision, revision_for(&bytes));
        assert_eq!(parse_csv(&bytes).unwrap().workouts[0].full_reps, "30");
        assert!(
            save_data_file(path.clone(), document.clone(), Some(created.revision))
                .err()
                .unwrap()
                .contains("changed on another computer")
        );
        assert!(save_data_file(path.clone(), document, None).is_err());
        assert_eq!(fs::read(&path).unwrap(), bytes);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn missing_active_file_is_not_recreated() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("missing.csv");
        fs::write(&path, LEGACY).unwrap();
        let loaded = load_data_file(path.to_string_lossy().into()).unwrap();
        fs::remove_file(&path).unwrap();
        let error = save_data_file(
            path.to_string_lossy().into(),
            loaded.document,
            Some(loaded.revision),
        )
        .err()
        .unwrap();
        assert!(error.contains("missing"));
        assert!(!path.exists());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    }

    #[test]
    fn failed_replacement_keeps_original_and_cleans_staged_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("live.csv");
        fs::write(&path, LEGACY).unwrap();
        let revision = revision_for(LEGACY.as_bytes());
        let error = write_csv_with(
            &path,
            b"replacement",
            Some(&revision),
            |temp, destination, replace| {
                assert!(replace);
                assert_eq!(destination, path);
                assert_eq!(temp.path().parent(), path.parent());
                assert_eq!(fs::read(temp.path()).unwrap(), b"replacement");
                assert_eq!(fs::read(destination).unwrap(), LEGACY.as_bytes());
                // A real OS rename failure (destination is an existing directory),
                // injected at the commit boundary after the full staging path.
                temp.persist(dir.path())
                    .map(|_| ())
                    .map_err(|error| error.to_string())
            },
        )
        .unwrap_err();
        assert!(!error.is_empty());
        assert_eq!(fs::read(&path).unwrap(), LEGACY.as_bytes());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(windows)]
    #[test]
    fn windows_sharing_violation_preserves_live_csv() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("locked.csv");
        fs::write(&path, LEGACY).unwrap();
        // Allow readers, but deny deletion/rename, like another app holding CSV open.
        let _held = fs::OpenOptions::new()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        let error = write_csv(
            &path,
            b"replacement",
            Some(&revision_for(LEGACY.as_bytes())),
        )
        .unwrap_err();
        assert!(error.contains("Could not replace"), "{error}");
        assert_eq!(fs::read(&path).unwrap(), LEGACY.as_bytes());
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn creation_race_does_not_clobber_winner() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("race.csv");
        write_csv_with(&path, b"ours", None, |temp, destination, replace| {
            assert!(!replace);
            fs::write(destination, b"other writer wins").unwrap();
            temp.persist_noclobber(destination)
                .map(|_| ())
                .map_err(|error| error.to_string())
        })
        .unwrap_err();
        assert_eq!(fs::read(&path).unwrap(), b"other writer wins");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[test]
    fn export_cannot_overwrite_an_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("export.csv");
        fs::write(&path, LEGACY).unwrap();
        assert!(export_data_file(path.to_string_lossy().into(), parse_csv(b"").unwrap()).is_err());
        assert_eq!(fs::read(&path).unwrap(), LEGACY.as_bytes());
    }

    #[test]
    fn legacy_csv_loads_with_all_default_exercises_enabled() {
        let document = parse_csv(LEGACY.as_bytes()).unwrap();
        assert_eq!(document.exercises, ExerciseLists::default());
        assert_eq!(document.workouts.len(), 1);
        assert_eq!(document.workouts[0].full_reps, "20");
        assert_eq!(document.bands, ["White Short"]);
        let reloaded = parse_csv(&csv_bytes(&document).unwrap()).unwrap();
        assert_eq!(reloaded.exercises, ExerciseLists::default());
        assert_eq!(reloaded.workouts[0].notes, "Keep this history");
    }

    #[test]
    fn empty_and_header_only_csv_use_defaults() {
        for bytes in [b"".as_slice(), LEGACY.lines().next().unwrap().as_bytes()] {
            let document = parse_csv(bytes).unwrap();
            assert_eq!(document.exercises, ExerciseLists::default());
            assert!(document.workouts.is_empty());
        }
    }

    #[test]
    fn disabled_days_custom_names_and_history_round_trip() {
        let mut document = parse_csv(LEGACY.as_bytes()).unwrap();
        for exercise in &mut document.exercises.push {
            exercise.enabled = false;
        }
        let name = "Fly, \"slow\"\nvariation";
        document.exercises.pull.push(Exercise {
            name: name.into(),
            enabled: true,
        });
        let mut custom_workout = document.workouts[0].clone();
        custom_workout.day_type = "pull".into();
        custom_workout.exercise = name.into();
        document.workouts.push(custom_workout);
        let mut reloaded = parse_csv(&csv_bytes(&document).unwrap()).unwrap();
        assert_eq!(reloaded.exercises, document.exercises);
        assert_eq!(reloaded.workouts.len(), 2);
        assert_eq!(reloaded.workouts[1].exercise, name);
        reloaded.exercises.push[0].enabled = true;
        let restored = parse_csv(&csv_bytes(&reloaded).unwrap()).unwrap();
        assert!(restored.exercises.push[0].enabled);
        assert_eq!(restored.workouts[0].exercise, "Chest Press");
        assert_eq!(restored.workouts[0].notes, "Keep this history");
    }

    #[test]
    fn renamed_exercises_and_history_survive_csv_save_and_reload() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("renamed.csv").to_string_lossy().to_string();
        // Start from an older CSV without exercise settings or an enabled column.
        fs::write(&path, LEGACY).unwrap();
        let loaded = load_data_file(path.clone()).unwrap();
        let mut document = loaded.document;
        let original = document.workouts[0].clone();
        document.exercises.push[0].enabled = false;
        document.exercises.pull.push(Exercise {
            name: "Chest Press".into(),
            enabled: true,
        });
        let mut other_day = original.clone();
        other_day.day_type = "pull".into();
        document.workouts.push(other_day);
        let mut older = original.clone();
        older.date = "2020-01-01".into();
        document.workouts.push(older);

        // The frontend submits the completed rename as one document snapshot.
        let name = "Press, \"slow\" <variation>";
        document.exercises.push[0].name = name.into();
        for entry in &mut document.workouts {
            if entry.day_type == "push" && entry.exercise == "Chest Press" {
                entry.exercise = name.into();
            }
        }
        // Exercise settings and workout names also support renaming custom rows.
        document.exercises.pull[4].name = "Custom pull press".into();
        document.workouts[1].exercise = "Custom pull press".into();
        let saved = save_data_file(path.clone(), document.clone(), Some(loaded.revision)).unwrap();
        let reloaded = load_data_file(path).unwrap();
        assert_eq!(reloaded.revision, saved.revision);
        assert_eq!(reloaded.document.exercises, document.exercises);
        assert_eq!(reloaded.document.exercises.push[0].name, name);
        assert!(!reloaded.document.exercises.push[0].enabled);
        assert_eq!(reloaded.document.exercises.push[1].name, "Tricep Press");
        assert_eq!(
            reloaded.document.exercises.pull[4].name,
            "Custom pull press"
        );
        // Compare every serialized field, including dates, reps, bands, and notes.
        assert_eq!(
            csv_bytes(&reloaded.document).unwrap(),
            csv_bytes(&document).unwrap()
        );
        assert_eq!(reloaded.document.workouts[0].exercise, name);
        assert_eq!(reloaded.document.workouts[2].exercise, name);
        assert_eq!(reloaded.document.workouts[1].exercise, "Custom pull press");
        assert_eq!(reloaded.document.workouts[0].notes, original.notes);
    }

    #[test]
    fn csv_exercise_names_are_trimmed_and_deduplicated_per_day() {
        let csv = "record_type,date,day_type,exercise,band,full_reps,intermediate_reps,short_reps,notes,name,enabled\nexercise,,push,,,,,,, Fly ,false\nexercise,,push,,,,,,,FLY,true\nexercise,,pull,,,,,,,Fly,true\n";
        let document = parse_csv(csv.as_bytes()).unwrap();
        assert_eq!(
            document.exercises.push,
            vec![Exercise {
                name: "Fly".into(),
                enabled: false
            }]
        );
        assert_eq!(
            document.exercises.pull,
            vec![Exercise {
                name: "Fly".into(),
                enabled: true
            }]
        );
        assert_eq!(
            parse_csv(&csv_bytes(&document).unwrap()).unwrap().exercises,
            document.exercises
        );
    }

    #[test]
    fn missing_day_defaults_and_invalid_exercise_rows_report_errors() {
        let csv = "record_type,date,day_type,exercise,band,full_reps,intermediate_reps,short_reps,notes,name,enabled\nexercise,,push,,,,,,,Fly,false\n";
        let document = parse_csv(csv.as_bytes()).unwrap();
        assert_eq!(document.exercises.pull, ExerciseLists::default().pull);
        assert!(parse_csv(csv.replace(",push,", ",other,").as_bytes())
            .unwrap_err()
            .contains("Invalid exercise day"));
        assert!(parse_csv(csv.replace("false", "maybe").as_bytes())
            .unwrap_err()
            .contains("Invalid enabled state"));
    }

    #[test]
    fn reordered_days_and_disabled_positions_round_trip_without_changing_workouts() {
        let mut document = parse_csv(LEGACY.as_bytes()).unwrap();
        document.exercises.push[1].enabled = false;
        document.exercises.push.swap(1, 2);
        document.exercises.pull.swap(0, 1);
        let workouts_before = csv_bytes(&DataDocument {
            exercises: ExerciseLists::default(),
            ..document.clone()
        })
        .unwrap();
        let bytes = csv_bytes(&document).unwrap();
        let mut reloaded = parse_csv(&bytes).unwrap();
        assert_eq!(reloaded.exercises, document.exercises);
        assert_eq!(reloaded.exercises.push[2].name, "Tricep Press");
        assert!(!reloaded.exercises.push[2].enabled);
        assert_eq!(reloaded.exercises.pull[0].name, "Bicep Curl");
        reloaded.exercises.push[2].enabled = true;
        let restored = parse_csv(&csv_bytes(&reloaded).unwrap()).unwrap();
        assert_eq!(restored.exercises, reloaded.exercises);
        // Comparing serialized documents with the same settings covers every workout field.
        assert_eq!(
            csv_bytes(&DataDocument {
                exercises: ExerciseLists::default(),
                ..restored
            })
            .unwrap(),
            workouts_before
        );
    }

    #[test]
    fn existing_interleaved_exercise_rows_keep_per_day_order_on_save() {
        let csv = "record_type,date,day_type,exercise,band,full_reps,intermediate_reps,short_reps,notes,name,enabled\nexercise,,pull,,,,,,,Calf Raise,true\nexercise,,push,,,,,,,Front Squats,false\nworkout,2026-09-25,push,Chest Press,White Short,20,5,2,Keep this history,,\nexercise,,push,,,,,,,Chest Press,true\nexercise,,pull,,,,,,,Deadlift,false\nexercise,,push,,,,,,,Tricep Press,true\n";
        let document = parse_csv(csv.as_bytes()).unwrap();
        assert_eq!(
            document
                .exercises
                .push
                .iter()
                .map(|exercise| exercise.name.as_str())
                .collect::<Vec<_>>(),
            ["Front Squats", "Chest Press", "Tricep Press"]
        );
        assert_eq!(
            document
                .exercises
                .pull
                .iter()
                .map(|exercise| exercise.name.as_str())
                .collect::<Vec<_>>(),
            ["Calf Raise", "Deadlift"]
        );
        let reloaded = parse_csv(&csv_bytes(&document).unwrap()).unwrap();
        assert_eq!(reloaded.exercises, document.exercises);
        assert_eq!(reloaded.workouts[0].exercise, "Chest Press");
        assert_eq!(reloaded.workouts[0].notes, "Keep this history");
    }

    #[test]
    fn exercise_rows_without_enabled_column_keep_their_original_order() {
        let csv = format!("{LEGACY}exercise,,push,,,,,,,Front Squats\nexercise,,pull,,,,,,,Bent Row\nexercise,,push,,,,,,,Chest Press\nexercise,,pull,,,,,,,Deadlift\n");
        let document = parse_csv(csv.as_bytes()).unwrap();
        assert_eq!(document.exercises.push[0].name, "Front Squats");
        assert_eq!(document.exercises.push[1].name, "Chest Press");
        assert_eq!(document.exercises.pull[0].name, "Bent Row");
        assert_eq!(document.exercises.pull[1].name, "Deadlift");
        assert!(document
            .exercises
            .push
            .iter()
            .chain(&document.exercises.pull)
            .all(|exercise| exercise.enabled));
        let reloaded = parse_csv(&csv_bytes(&document).unwrap()).unwrap();
        assert_eq!(reloaded.exercises, document.exercises);
        assert_eq!(reloaded.workouts[0].notes, "Keep this history");
    }
}
