import { supabase } from '../supabaseClient';
import { FULL_TASK_COLUMNS, LEGACY_TASK_COLUMNS, TASK_COLUMNS, isMissingColumn } from './taskUtils';

// Until supabase/schema.sql has been re-run, the tasks table lacks the newest columns. The app then
// reads an older column set and hides what needs the missing ones (time estimates; on the oldest
// tables, assignment too), instead of failing to load any tasks at all.
const COLUMN_SETS = [FULL_TASK_COLUMNS, TASK_COLUMNS, LEGACY_TASK_COLUMNS];
let columnSet = 0;
export const taskColumns = () => COLUMN_SETS[columnSet];
export const hasAssignmentColumns = () => columnSet < 2;
export const hasEstimateColumn = () => columnSet === 0;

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
  if (redetect) columnSet = 0;
  let result = await readAllTasks();
  while (result.error && columnSet < COLUMN_SETS.length - 1 && isMissingColumn(result.error)) {
    columnSet += 1;
    result = await readAllTasks();
  }
  return { data: result.data, error: result.error, legacySchema: columnSet === 2 };
}
