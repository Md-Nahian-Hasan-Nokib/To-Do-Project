import { useCallback, useEffect, useState } from 'react';

/**
 * Members of the space being viewed, for assignment, the member filter and the overview.
 * Reloads when the space changes or `version` changes (membership updates arrive through it).
 */
export default function useSpaceMembers(workspaceId, listMembers, version) {
  const [state, setState] = useState({ workspaceId: null, members: [] });

  const reload = useCallback(async () => {
    if (!workspaceId) return;
    const { data, error } = await listMembers(workspaceId);
    if (!error) setState({ workspaceId, members: Array.isArray(data) ? data : [] });
  }, [workspaceId, listMembers]);

  useEffect(() => {
    if (!workspaceId) return undefined;
    const timer = window.setTimeout(() => { void reload(); }, 0);
    return () => window.clearTimeout(timer);
  }, [workspaceId, reload, version]);

  // Never show the previous space's members while the new list loads.
  const members = state.workspaceId === workspaceId ? state.members : [];
  return { members, reload };
}
