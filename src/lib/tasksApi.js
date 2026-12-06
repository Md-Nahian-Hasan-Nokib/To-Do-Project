import { supabase } from '../supabaseClient';
import { LEGACY_TASK_COLUMNS, TASK_COLUMNS, isMissingColumn } from './taskUtils';

// Until supabase/schema.sql has been re-run, the tasks table has no assigned_to column. The app then
// reads the older column set and hides assignment, instead of failing to load any tasks at all.
let legacySchema = false;
export const taskColumns = () => (legacySchema ? LEGACY_TASK_COLUMNS : TASK_COLUMNS);
export const hasAssignmentColumns = () => !legacySchema;

/** All tasks the signed-in user can see, newest first. Returns { data, error, legacySchema }. */
export async function fetchTasks({ redetect = false } = {}) {
  // Checked again on each sign-in, so running schema.sql takes effect without clearing anything.
  if (redetect) legacySchema = false;
  const read = () => supabase.from('tasks').select(taskColumns()).order('created_at', { ascending: false });
  let result = await read();
  if (result.error && !legacySchema && isMissingColumn(result.error)) {
    legacySchema = true;
    result = await read();
  }
  return { data: result.data, error: result.error, legacySchema };
}
