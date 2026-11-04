-- Late responsibility for a vacant apartment (approved 2026-11-04, BRD §3.3):
-- an apartment that was VACANT on day 1 and gets a responsible person on or before this day of the month
-- is charged for that month (the month's expenses are re-allocated after a review); later → from next month.
-- 1 = only the person on day 1 counts (the original rule).
ALTER TABLE buildings
  ADD COLUMN late_join_cutoff_day SMALLINT NOT NULL DEFAULT 5 CHECK (late_join_cutoff_day BETWEEN 1 AND 28);
