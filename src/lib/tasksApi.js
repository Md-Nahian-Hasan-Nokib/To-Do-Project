import { supabase } from '../supabaseClient';
import { LEGACY_TASK_COLUMNS, TASK_COLUMNS, isMissingColumn } from './taskUtils';

// Until supabase/schema.sql has been re-run, the tasks table has no assigned_to column. The app then
// reads the older column set and hides assignment, instead of failing to load any tasks at all.
let legacySchema = false;
export const taskColumns = () => (legacySchema ? LEGACY_TASK_COLUMNS : TASK_COLUMNS);
export const hasAssignmentColumns = () => !legacySchema;

// Supabase returns at most 1000 rows per request by default, so tasks are read in pages.
const PAGE_SIZE = 1000;
const MAX_PAGES = 50;

async function readAllTasks() {
  const rows = [];
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const from = page * PAGE_SIZE;
    let result;
    try { result = await supabase.from('tasks').select(taskColumns()).order('created_at', { ascending: false }).order('id').range(from, from + PAGE_SIZE - 1); }
    catch (error) { return { data: null, error }; }
    if (result.error) return result;
    const data = result.data || [];
    rows.push(...data);
    if (data.length < PAGE_SIZE) break;
  }
  return { data: rows, error: null };
}

/** All tasks the signed-in user can see, newest first. Returns { data, error, legacySchema }. */
export async function fetchTasks({ redetect = false } = {}) {
  // Checked again on each sign-in, so running schema.sql takes effect without clearing anything.
  if (redetect) legacySchema = false;
  const read = readAllTasks;
  let result = await read();
  if (result.error && !legacySchema && isMissingColumn(result.error)) {
    legacySchema = true;
    result = await read();
  }
  return { data: result.data, error: result.error, legacySchema };
}
