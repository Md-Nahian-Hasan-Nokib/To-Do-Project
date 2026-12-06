import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../supabaseClient';
import { isMissingColumn, isNetworkFailure, isSchemaOutdated } from '../lib/taskUtils';

export const PENDING_INVITE_KEY = 'daylight-pending-workspace-invite';
const OUTDATED = 'This needs the latest supabase/schema.sql. Run it in the Supabase SQL Editor, then retry.';
// Messages raised by schema.sql functions are written for people; these are passed through as they are.
const READABLE = /^(Only the |The owner |That person|You are not|You already|Invalid (workspace name|space|email)|A task can only|This invitation)/;

/** Turn a failed space call into a sentence for the user. */
export function spaceErrorMessage(error, fallback) {
  if (!error) return '';
  const message = error.message || '';
  if (READABLE.test(message)) return `${message.replace(/\.$/, '')}.`;
  if (isSchemaOutdated(error)) return OUTDATED;
  if (isNetworkFailure(error)) return 'You’re offline. Reconnect, then try again.';
  return fallback;
}

export const inviteUrl = (token) => `${window.location.origin}/#invite=${token}`;

async function callSpaceFunction(name, args, fallback) {
  try {
    const { data, error } = await supabase.rpc(name, args);
    return error ? { error: spaceErrorMessage(error, fallback), raw: error } : { data };
  } catch (error) {
    return { error: spaceErrorMessage(error, fallback), raw: error };
  }
}
const listMembers = (workspaceId) => callSpaceFunction('list_workspace_members', { p_workspace_id: workspaceId }, 'Members couldn’t be loaded. Try again.');
const listInvites = (workspaceId) => callSpaceFunction('list_workspace_invites', { p_workspace_id: workspaceId }, 'Pending invitations couldn’t be loaded. Try again.');
const revokeInvite = (inviteId) => callSpaceFunction('revoke_workspace_invite', { p_invite_id: inviteId }, 'The invitation couldn’t be revoked. Try again.');
const removeMember = (workspaceId, userId) => callSpaceFunction('remove_workspace_member', { p_workspace_id: workspaceId, p_user_id: userId }, 'That member couldn’t be removed. Try again.');
const transfer = (workspaceId, userId) => callSpaceFunction('transfer_workspace_ownership', { p_workspace_id: workspaceId, p_new_owner: userId }, 'Ownership couldn’t be transferred. Try again.');

const SPACE_SELECT = 'role,workspace:workspaces(id,name,description,color)';
const LEGACY_SPACE_SELECT = 'role,workspace:workspaces(id,name)';

/** Shared spaces the user belongs to, invitation acceptance, and owner/member management. */
export default function useWorkspaces({ userId, onJoined, onError }) {
  const [workspaces, setWorkspaces] = useState([]);
  const [loaded, setLoaded] = useState(false);
  const callbacks = useRef({ onJoined, onError });
  useEffect(() => { callbacks.current = { onJoined, onError }; });

  const loadList = useCallback(async () => {
    let result = await supabase.from('workspace_members').select(SPACE_SELECT);
    if (result.error && isMissingColumn(result.error)) result = await supabase.from('workspace_members').select(LEGACY_SPACE_SELECT);
    if (result.error) return { error: result.error };
    const items = (result.data || [])
      .map((membership) => ({ description: '', color: 'pine', ...membership.workspace, role: membership.role }))
      .filter((workspace) => workspace.id)
      .sort((a, b) => a.name.localeCompare(b.name));
    setWorkspaces(items);
    setLoaded(true);
    return { items };
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      const inviteToken = new URLSearchParams(window.location.search).get('invite') || new URLSearchParams(window.location.hash.slice(1)).get('invite') || window.localStorage.getItem(PENDING_INVITE_KEY);
      if (inviteToken) {
        const { data: joinedId, error } = await supabase.rpc('accept_workspace_invite', { p_invite_token: inviteToken });
        window.history.replaceState({}, '', window.location.pathname);
        window.localStorage.removeItem(PENDING_INVITE_KEY);
        if (error) callbacks.current.onError(spaceErrorMessage(error, 'This invitation couldn’t be accepted. It may have expired, or it was sent to a different email.'));
        else if (joinedId) callbacks.current.onJoined(joinedId);
      }
      if (!active) return;
      const { error } = await loadList();
      if (active && error) callbacks.current.onError('Shared spaces couldn’t be loaded. Run the latest supabase/schema.sql in your Supabase project.');
    })();
    return () => { active = false; };
  }, [loadList]);

  // Joining, leaving, removals, renames and transfers made elsewhere show up without a reload.
  useEffect(() => {
    if (!userId) return undefined;
    const channel = supabase.channel(`spaces-${userId}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'workspace_members' }, () => { void loadList(); })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'workspaces' }, () => { void loadList(); })
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [userId, loadList]);

  const create = async ({ name, description = '', color = 'pine' }) => {
    let { data: workspaceId, error } = await supabase.rpc('create_space', { p_name: name, p_description: description, p_color: color });
    // Projects that haven't re-run schema.sql only have the original function (no description or colour).
    if (error && isSchemaOutdated(error)) ({ data: workspaceId, error } = await supabase.rpc('create_workspace', { workspace_name: name }));
    if (error) return { error: spaceErrorMessage(error, 'The space couldn’t be created. Check that the latest Supabase schema has been run.') };
    await loadList();
    return { workspaceId };
  };

  const createInvite = async (workspaceId, email) => {
    const { data: token, error } = await supabase.rpc('create_workspace_invite', { target_workspace_id: workspaceId, target_email: email });
    if (error) return { error: spaceErrorMessage(error, 'The invitation couldn’t be created. Only the owner of a space can invite people.') };
    return { link: inviteUrl(token) };
  };

  const update = useCallback(async (workspaceId, details) => {
    const result = await callSpaceFunction('update_workspace', { p_workspace_id: workspaceId, p_name: details.name, p_description: details.description, p_color: details.color }, 'The space couldn’t be saved. Try again.');
    if (!result.error) setWorkspaces((current) => current.map((workspace) => (workspace.id === workspaceId ? { ...workspace, ...details, name: details.name.trim(), description: details.description.trim() } : workspace)));
    return result;
  }, []);
  const transferOwnership = useCallback(async (workspaceId, newOwnerId) => {
    const result = await transfer(workspaceId, newOwnerId);
    if (!result.error) setWorkspaces((current) => current.map((workspace) => (workspace.id === workspaceId ? { ...workspace, role: 'member' } : workspace)));
    return result;
  }, []);
  const leave = useCallback(async (workspaceId) => {
    const result = await callSpaceFunction('leave_workspace', { p_workspace_id: workspaceId }, 'You couldn’t leave this space. Try again.');
    if (!result.error) setWorkspaces((current) => current.filter((workspace) => workspace.id !== workspaceId));
    return result;
  }, []);
  const remove = useCallback(async (workspaceId) => {
    const result = await callSpaceFunction('delete_workspace', { p_workspace_id: workspaceId }, 'The space couldn’t be deleted. Try again.');
    if (!result.error) setWorkspaces((current) => current.filter((workspace) => workspace.id !== workspaceId));
    return result;
  }, []);

  return { workspaces, loaded, loadList, create, createInvite, listMembers, listInvites, revokeInvite, removeMember, update, transferOwnership, leave, remove };
}
