// Who has how much open work in a shared space, to suggest a fair person to assign.

/** Open tasks assigned to each member: Map(user id -> count), every member included. */
export function openWorkload(members, tasks) {
  const counts = new Map(members.map((member) => [member.user_id, 0]));
  tasks.forEach((task) => { if (!task.completed && task.assigned_to && counts.has(task.assigned_to)) counts.set(task.assigned_to, counts.get(task.assigned_to) + 1); });
  return counts;
}

/**
 * The member with the fewest open tasks, or null when everyone has the same amount (then there is
 * nothing to suggest). Ties go to the member listed first (the owner, then by joining date).
 */
export function suggestAssignee(members, tasks) {
  if (members.length < 2) return null;
  const counts = openWorkload(members, tasks);
  const values = [...counts.values()];
  if (Math.min(...values) === Math.max(...values)) return null;
  const fewest = Math.min(...values);
  const member = members.find((item) => counts.get(item.user_id) === fewest);
  return member ? { member, openCount: fewest, counts } : null;
}
