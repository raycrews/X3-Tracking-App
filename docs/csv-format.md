# Workout CSV format

The header is `record_type,date,day_type,exercise,band,full_reps,intermediate_reps,short_reps,notes,name,enabled`.

- `workout` rows use the existing workout fields. Their `name` and `enabled` cells are empty.
- `band` rows store the band option in `name`.
- `exercise` rows store `push` or `pull` in `day_type`, the exercise name in `name`, and `true` or `false` in `enabled`. Other cells are empty. Row order determines exercise order within each day.

Settings > Exercises provides Move Up and Move Down buttons for each day. Moves auto-save using the existing exercise row order; no new column or migration is required. Existing files retain their per-day row order. The main screen shows enabled exercises in that order. Disabled exercises remain in the full ordered list and return to their saved position when enabled. Moving exercises never changes workout rows or history.

Each exercise also has Edit, with explicit Save and Cancel controls. Saving a trimmed, nonblank name updates that exercise and every matching workout row on its day, then auto-saves through the existing save queue. Dates, reps, bands, notes, enabled state, and list position stay intact. Names already used by another exercise on the same day (including disabled exercises) are rejected ignoring case; the other day is independent. Cancel and rejected names leave the document unchanged. Renaming uses the existing columns and requires no CSV migration.

The CSV writer quotes commas, quotes, and newlines in names and notes. Saving and exporting include all exercise settings and all workout records, including records belonging to disabled exercises.

Older CSV files without the `enabled` column or exercise rows remain readable. A day with no valid exercise rows receives its original four enabled exercises. To represent a day with no enabled exercises, keep its exercise rows with `enabled=false`. A missing or blank enabled value defaults to true; other values besides true/false produce a load error.

Exercise names are trimmed and compared case-insensitively within each day. The UI rejects duplicate additions, including names of disabled exercises. When loading or saving CSV settings containing duplicate names, the first occurrence wins. The same name may appear on both days. Workout records are not removed or renamed by this normalization.

Use the updated app on every computer sharing the CSV. Older app versions do not preserve exercise settings when saving, although workout rows remain compatible.

Settings changes do not delete workout history. Re-enable an exercise and select it to see its history within the chosen History date range. If the selected exercise is disabled, the first enabled exercise becomes selected; if none remain, the exercise and History panels show empty states. Adding or enabling an exercise selects it when the current day was empty.
