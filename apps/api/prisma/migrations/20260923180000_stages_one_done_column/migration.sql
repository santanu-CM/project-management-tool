-- At most one completion column (is_done_column = true) per project.
-- Application create/update clears the previous flag in the same transaction;
-- this partial unique index is the hard guarantee against races/double-true.
CREATE UNIQUE INDEX stages_one_done_column_per_project
  ON stages (project_id)
  WHERE is_done_column = true;
